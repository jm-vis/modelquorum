// The regular call path of the Codex building block, with a local stand-in program at the process
// start boundary: B1 through the call path, B4, B5, B8, the session evidence and the boundary
// through the call path. No model tool is ever started.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PROOF_FIELDS, RESULT_STATES } from '../protocol/contract.mjs';
import { callCodex } from '../tools/codex/call.mjs';
import { createCallPath } from '../tools/codex/call-path.mjs';
import { resolveCodex } from '../tools/codex/resolve.mjs';
import { LINK_TEXT } from '../tools/codex/request-links.mjs';
import { KILL_GRACE_MS, STDERR_CAPTURE_LIMIT, STDOUT_CAPTURE_LIMIT } from '../tools/codex/run.mjs';
import { ANSWER_FILE_LIMIT, SESSION_FILE_LIMIT, readBoundedFile, readSessionFile } from '../tools/codex/session.mjs';
import {
  FIXTURE_ANSWER,
  FIXTURE_MODEL,
  FIXTURE_THREAD_ID,
  FIXTURE_VERSION,
  FIXED_WALL_MS,
  fixedWallClock,
  deriveEvents,
  emptyEnv,
  loadRollout,
  makeRig,
  makeStandIn,
  materialize,
  processExists,
  standInCallPath,
  standInProgram,
  startCounters,
  toLines,
  waitForFile,
  withinControlDeadline,
} from './codex-helpers.mjs';

const callStandIn = standInCallPath();

const answerFileOf = (entry) => entry.argv[entry.argv.indexOf('-o') + 1];

test('B1 through the call path: the recording read by the real recipe gives approved with a complete proof', async () => {
  const rig = makeRig();
  try {
    rig.writeSession();
    const counters = startCounters();
    const result = await callStandIn(rig.options());
    assert.deepEqual(counters.delta(), { guest: 1 });
    assert.equal(result.state, 'approved');
    assert.equal(result.exit, RESULT_STATES.approved);
    assert.equal(result.verdict, 'APPROVED');
    assert.deepEqual(Object.keys(result.proof).sort(), [...PROOF_FIELDS].sort());
    assert.equal(result.proof.version, FIXTURE_VERSION);
    assert.equal(result.proof.model, FIXTURE_MODEL);
    assert.equal(result.proof.session_id, FIXTURE_THREAD_ID);
    assert.equal(result.proof.exit_code, 0);
    assert.equal(result.started, true);
    assert.ok(result.stdout.includes('"thread.started"'));
    assert.equal(result.answer, FIXTURE_ANSWER);
    const log = rig.standIn.readLog();
    assert.equal(log.length, 1, 'the tool was started once: no version start');
    assert.ok(!log[0].argv.includes('--version'));
    assert.ok(log[0].argv.includes('--ignore-user-config'));
  } finally {
    rig.cleanup();
  }
});

test('the guest runs in the workspace root and gets the request text on stdin', async () => {
  const rig = makeRig();
  try {
    rig.writeSession();
    await callStandIn(rig.options({ request: { question: 'UNIQUE-QUESTION-91' } }));
    const [entry] = rig.standIn.readLog();
    assert.ok(entry.stdin.includes('UNIQUE-QUESTION-91'));
    assert.equal(fs.realpathSync.native(entry.cwd), rig.work, 'working directory of the started process');
    for (const arg of entry.argv) assert.ok(!arg.includes('UNIQUE-QUESTION-91'), arg);
  } finally {
    rig.cleanup();
  }
});

test('child search path: empty, relative, drive-relative and workspace entries are left out, entries outside stay as given', async () => {
  const rig = makeRig();
  try {
    rig.writeSession();
    const outsideDir = fs.realpathSync.native(rig.ws.outside);
    const quoted = process.platform === 'win32' ? `"${outsideDir}"` : outsideDir;
    const entries = [rig.ws.root, path.join(rig.ws.root, 'src'), path.join(rig.ws.root, 'not-there-yet'), '.', '', 'relative-bin', path.join(rig.ws.outside, '..', 'workspace', 'src'), outsideDir, quoted];
    if (process.platform === 'win32') entries.push('C:relative-bin', '\\rooted-without-drive');
    const link = path.join(rig.ws.outside, 'into-workspace');
    try {
      fs.symlinkSync(rig.ws.root, link, process.platform === 'win32' ? 'junction' : 'dir');
      entries.push(link);
    } catch {
      // without a link the other entries still show the rule
    }
    const env = rig.env();
    for (const key of Object.keys(env)) if (key.toUpperCase() === 'PATH') delete env[key];
    env.PATH = entries.join(path.delimiter);
    const result = await callStandIn(rig.options({ env }));
    assert.equal(result.state, 'approved');
    const [entry] = rig.standIn.readLog();
    assert.deepEqual(entry.searchPath, [[outsideDir, quoted].join(path.delimiter)]);
  } finally {
    rig.cleanup();
  }
});

test('the answer file lies outside the workspace root, and its folder is removed after the call', async () => {
  const rig = makeRig();
  try {
    rig.writeSession();
    const result = await callStandIn(rig.options());
    assert.equal(result.state, 'approved');
    const file = answerFileOf(rig.standIn.readLog()[0]);
    assert.ok(path.isAbsolute(file));
    const relative = path.relative(rig.work, file);
    assert.ok(relative.startsWith('..') || path.isAbsolute(relative), `the answer file ${file} is outside ${rig.work}`);
    assert.equal(fs.existsSync(path.dirname(file)), false, 'the folder of the answer file is removed');
  } finally {
    rig.cleanup();
  }
});

test('an answer file location inside the workspace root is refused before the call', async () => {
  const rig = makeRig();
  try {
    const counters = startCounters();
    // The temp folder itself is the workspace root, so the folder made for the answer lies inside it.
    const result = await callStandIn({
      requestText: JSON.stringify({ type: 'second_opinion', tool: 'codex', question: 'Q?', paths: [] }),
      root: os.tmpdir(),
      timeoutMs: 20000,
      env: rig.env(),
    });
    assert.deepEqual(counters.delta(), { guest: 0 });
    assert.equal(result.state, 'error');
    assert.equal(result.started, false);
    assert.equal(result.reason, 'answer file location is inside the workspace root');
    assert.equal(rig.standIn.readLog().length, 0);
  } finally {
    rig.cleanup();
  }
});

test('a non-zero exit of the guest is error even with a valid recording on stdout', async () => {
  const rig = makeRig();
  try {
    rig.writeSession();
    const result = await callStandIn(rig.options({ env: rig.env({ exit: 3 }) }));
    assert.equal(result.state, 'error');
    assert.equal(result.reason, 'non-zero exit code 3');
  } finally {
    rig.cleanup();
  }
});

test('the answer is read from the answer file: another verdict there decides, a missing file is no_answer', async () => {
  const rig = makeRig();
  try {
    rig.writeSession();
    const revise = await callStandIn(rig.options({ env: rig.env({ answer: 'Not fine.\n\nVERDICT: REVISE' }) }));
    assert.equal(revise.state, 'revise', 'the answer file and the final message of the run both say REVISE');
    assert.equal(revise.answer, 'Not fine.\n\nVERDICT: REVISE');
    const missing = await callStandIn(rig.options({ env: rig.env({ answer: null }) }));
    assert.equal(missing.state, 'no_answer');
    assert.equal(missing.reason, 'answer is empty');
    assert.equal(missing.answer, '');
    assert.equal(missing.answerValid, true, 'a missing answer file lost nothing');
  } finally {
    rig.cleanup();
  }
});

test('round form 8 through the call path: an answer file that is not the final message of this run is no_answer', async () => {
  const rig = makeRig();
  try {
    rig.writeSession();
    // the output of the run carries the recorded final message; the answer file carries another text
    const result = await callStandIn(rig.options({ env: rig.env({ events: toLines(deriveEvents(() => {})), answer: 'An older answer.\n\nVERDICT: APPROVED' }) }));
    assert.equal(result.state, 'no_answer');
    assert.equal(result.verdict, null);
    assert.equal(result.reason, 'answer file is not the final message of this run');
  } finally {
    rig.cleanup();
  }
});

test('round form 11 through the call path: an answer path that is a link to an older file is not read, no_answer', async (t) => {
  const rig = makeRig();
  try {
    rig.writeSession();
    const older = path.join(rig.standIn.dir, 'older-answer.txt');
    fs.writeFileSync(older, FIXTURE_ANSWER);
    try {
      fs.symlinkSync(older, path.join(rig.standIn.dir, 'probe-link'), 'file');
      fs.rmSync(path.join(rig.standIn.dir, 'probe-link'));
    } catch (error) {
      t.skip(`link creation not permitted on this machine (${error && error.code})`);
      return;
    }
    const result = await callStandIn(rig.options({ env: rig.env({ answerLink: older }) }));
    assert.equal(result.answerValid, false);
    assert.equal(result.answer, '');
    assert.equal(result.state, 'no_answer');
    assert.equal(result.reason, 'answer is empty');
  } finally {
    rig.cleanup();
  }
});

test('B8: a plan discussion resumes the thread of the previous round, review and second opinion never do', async () => {
  const rig = makeRig();
  try {
    rig.writeSession();
    const plan = { request: { type: 'plan_discussion' } };
    const round1 = await callStandIn(rig.options(plan));
    assert.ok(!rig.standIn.readLog()[0].argv.includes('resume'));
    await callStandIn(rig.options({ ...plan, sessionId: round1.proof.session_id }));
    const argv = rig.standIn.readLog()[1].argv;
    assert.equal(argv[0], 'exec');
    assert.equal(argv[1], 'resume', 'resume and the thread id directly after exec');
    assert.equal(argv[2], round1.proof.session_id);
    assert.equal(argv[argv.length - 1], '-');
    assert.ok(argv.indexOf('-o') > 2, 'the options come after the thread id');
    assert.equal(argv.filter((arg) => arg === 'resume').length, 1);
    assert.ok(argv.includes('--ignore-user-config'));
    assert.ok(argv.includes('default_permissions="mqguest"'));
    for (const type of ['review', 'second_opinion']) {
      await callStandIn(rig.options({ request: { type }, sessionId: round1.proof.session_id }));
      assert.ok(!rig.standIn.readLog().at(-1).argv.includes('resume'), type);
    }
  } finally {
    rig.cleanup();
  }
});

/** The lines of round two of a resumed thread, as the tool adds them to the session file. */
function roundTwo(rig) {
  const lines = rig.rollout();
  return toLines([{ type: 'event_msg', payload: { type: 'task_started' } }, lines.find((line) => line.type === 'turn_context'), lines.find((line) => line.payload.role === 'user'), lines.find((line) => line.payload.type === 'task_complete')]);
}

test('round form 12 through the call path: a resumed round that the tool adds to the session file is approved', async () => {
  const rig = makeRig();
  try {
    const file = rig.writeSession();
    const plan = { request: { type: 'plan_discussion' }, sessionId: FIXTURE_THREAD_ID };
    const result = await callStandIn(rig.options({ ...plan, env: rig.env({ appendSession: { file, text: roundTwo(rig) } }) }));
    assert.equal(rig.standIn.readLog()[0].argv[1], 'resume');
    assert.equal(result.state, 'approved');
    assert.equal(result.proof.session_id, FIXTURE_THREAD_ID);
    assert.equal(result.proof.duration_ms, 8352);
  } finally {
    rig.cleanup();
  }
});

test('round form 19 through the call path: two overlapping calls with the same request, the complete pair of one is no answer of the other', async () => {
  const rig = makeRig();
  try {
    rig.writeSession();
    // Call A: its guest waits and then plays the output of the same thread, but does not write the
    // session file. Call B, started while A runs: its guest writes the round of the thread with its
    // own request. A sees a complete round in its window, with the request of B.
    const first = makeStandIn();
    try {
      // A waits for its go file; B runs once A's guest is running, and A answers once B has ended.
      const envA = { ...first.env({ mode: 'wait-go' }), CODEX_HOME: rig.home.dir };
      const pendingA = callStandIn(rig.options({ env: envA }));
      await waitForFile(first.files.ready);
      const resultB = await callStandIn(rig.options());
      fs.writeFileSync(first.files.go, 'go');
      const resultA = await withinControlDeadline(pendingA, CONTROL_MS, 'call A');
      assert.equal(resultB.state, 'approved', 'B is approved with its own round');
      assert.equal(resultA.state, 'no_answer');
      assert.equal(resultA.verdict, null);
      assert.equal(resultA.reason, 'the request of the round is not the request of this call');
      const [stdinA] = first.readLog().map((entry) => entry.stdin);
      const [stdinB] = rig.standIn.readLog().map((entry) => entry.stdin);
      assert.notEqual(stdinA, stdinB, 'the same request, two call references');
      assert.equal(stdinA.replace(/Call reference: [0-9a-f]{32}/, ''), stdinB.replace(/Call reference: [0-9a-f]{32}/, ''));
    } finally {
      first.cleanup();
    }
  } finally {
    rig.cleanup();
  }
});

test('the request text carries a fresh call reference of its own line, a new one per call', async () => {
  const rig = makeRig();
  try {
    rig.writeSession();
    await callStandIn(rig.options());
    rig.writeSession();
    await callStandIn(rig.options());
    const references = rig.standIn.readLog().map((entry) => entry.stdin.split('\n').filter((line) => /^Call reference: [0-9a-f]{32} \(it needs no answer\)\.$/.test(line)));
    assert.equal(references[0].length, 1);
    assert.equal(references[1].length, 1);
    assert.notEqual(references[0][0], references[1][0]);
  } finally {
    rig.cleanup();
  }
});

test('round form 3 through the call path: a resumed run whose round is not added to the session file is no_answer', async () => {
  const rig = makeRig();
  try {
    rig.writeSession();
    const result = await callStandIn(rig.options({ request: { type: 'plan_discussion' }, sessionId: FIXTURE_THREAD_ID, env: rig.env({ stamp: '' }) }));
    assert.equal(result.started, true);
    assert.equal(result.state, 'no_answer');
    assert.equal(result.reason, 'the session file does not show one complete round of this run');
  } finally {
    rig.cleanup();
  }
});

test('round form 2 through the call path: a resumed run that shows another thread id is error', async () => {
  const rig = makeRig();
  try {
    const other = '00000000-0000-4000-8000-0000000000dd';
    const file = rig.home.writeSession({ threadId: other, text: toLines(rig.rollout()) });
    const result = await callStandIn(rig.options({ request: { type: 'plan_discussion' }, sessionId: other, env: rig.env({ appendSession: { file, text: roundTwo(rig) } }) }));
    assert.equal(result.state, 'error');
    assert.equal(result.verdict, null);
    assert.equal(result.reason, 'resumed session has another session id');
  } finally {
    rig.cleanup();
  }
});

test('round form 13 through the call path: a resumed thread without a session file before the start starts nothing', async () => {
  const rig = makeRig();
  try {
    const counters = startCounters();
    const result = await callStandIn(rig.options({ request: { type: 'plan_discussion' }, sessionId: FIXTURE_THREAD_ID }));
    assert.deepEqual(counters.delta(), { guest: 0 });
    assert.equal(result.state, 'error');
    assert.equal(result.started, false);
    assert.equal(result.reason, 'resumed session: session file not found before the start');
  } finally {
    rig.cleanup();
  }
});

// ---------------------------------------------------------------------------------------------
// Two calls that resume the same thread at the same time (preventing it is the caller's duty)

test('two calls resuming the same thread at the same time: each gets its own round or no verdict, never the round of the other', async () => {
  const rig = makeRig();
  try {
    const file = rig.writeSession();
    const plan = { request: { type: 'plan_discussion' }, sessionId: FIXTURE_THREAD_ID };
    // A adds its round at its start and answers late; B starts while A runs and adds its round. A
    // then sees two rounds after the content it read before its start.
    const first = makeStandIn();
    try {
      // A starts and waits for its go file; B runs only once A's guest is running (A has read what it
      // read before its start), and A answers only once B has ended: the order is that of events.
      const envA = { ...first.env({ mode: 'wait-go', appendSession: { file, text: roundTwo(rig) } }), CODEX_HOME: rig.home.dir };
      const pendingA = callStandIn(rig.options({ ...plan, env: envA }));
      await waitForFile(first.files.ready);
      const resultB = await callStandIn(rig.options({ ...plan, env: rig.env({ appendSession: { file, text: roundTwo(rig) } }) }));
      fs.writeFileSync(first.files.go, 'go');
      const resultA = await withinControlDeadline(pendingA, CONTROL_MS, 'call A');
      assert.equal(resultB.state, 'approved', 'B: the one round added after what it read is its own');
      assert.equal(resultA.state, 'no_answer');
      assert.equal(resultA.verdict, null);
      assert.equal(resultA.reason, 'the session file does not show one complete round of this run');
    } finally {
      first.cleanup();
    }
  } finally {
    rig.cleanup();
  }
});

test('two calls resuming the same thread at the same time: a round added by the other call alone is no round of this call', async () => {
  const rig = makeRig();
  try {
    const file = rig.writeSession();
    const plan = { request: { type: 'plan_discussion' }, sessionId: FIXTURE_THREAD_ID };
    // A adds nothing and answers late; B adds its round while A runs: A sees one complete round in
    // its time window, with the request of B.
    const first = makeStandIn();
    try {
      // A starts and waits for its go file; B runs only once A's guest is running (A has read what it
      // read before its start), and A answers only once B has ended: the order is that of events.
      const envA = { ...first.env({ mode: 'wait-go' }), CODEX_HOME: rig.home.dir };
      const pendingA = callStandIn(rig.options({ ...plan, env: envA }));
      await waitForFile(first.files.ready);
      const resultB = await callStandIn(rig.options({ ...plan, env: rig.env({ appendSession: { file, text: roundTwo(rig) } }) }));
      fs.writeFileSync(first.files.go, 'go');
      const resultA = await withinControlDeadline(pendingA, CONTROL_MS, 'call A');
      assert.equal(resultB.state, 'approved');
      assert.equal(resultA.state, 'no_answer');
      assert.equal(resultA.verdict, null);
      assert.equal(resultA.reason, 'the request of the round is not the request of this call');
    } finally {
      first.cleanup();
    }
  } finally {
    rig.cleanup();
  }
});

// ---------------------------------------------------------------------------------------------
// Read limit of the files the guest process writes (session file, answer file)

/**
 * Watch the read path of this process for the files whose path matches: the bytes read through an
 * opened file (`openSync` and `readSync`) and the whole-file reads (`readFileSync`). `fstatSize`
 * replaces the size the open file reports (a file that grows while it is read). `restore` puts the
 * functions back.
 */
function watchReads(matches, { fstatSize } = {}) {
  const original = { openSync: fs.openSync, readSync: fs.readSync, readFileSync: fs.readFileSync, fstatSync: fs.fstatSync };
  const watched = new Set();
  const seen = { bytes: 0, whole: 0 };
  fs.openSync = (...args) => {
    const fd = original.openSync(...args);
    // a file number is used again after a close: it counts for the file opened last under it
    if (matches(String(args[0]))) watched.add(fd);
    else watched.delete(fd);
    return fd;
  };
  fs.readSync = (...args) => {
    const got = original.readSync(...args);
    if (watched.has(args[0])) seen.bytes += got;
    return got;
  };
  fs.readFileSync = (...args) => {
    if (matches(String(args[0]))) seen.whole += 1;
    return original.readFileSync(...args);
  };
  fs.fstatSync = (...args) => {
    const stat = original.fstatSync(...args);
    return fstatSize !== undefined && watched.has(args[0]) ? { size: fstatSize } : stat;
  };
  return {
    seen,
    restore() {
      Object.assign(fs, original);
    },
  };
}

test('read limit: a session file larger than the read limit is not read, no_answer with its reason, no verdict', async () => {
  const rig = makeRig();
  let watch;
  try {
    const file = rig.writeSession();
    const limit = 256;
    assert.ok(fs.statSync(file).size > 2 * limit, 'the session file is well above the test limit');
    assert.ok(Buffer.byteLength(FIXTURE_ANSWER) < limit, 'the answer stays below it');
    watch = watchReads((entry) => path.basename(entry) === path.basename(file));
    const result = await standInCallPath({ readLimit: limit })(rig.options());
    watch.restore();
    assert.equal(result.started, true);
    assert.equal(result.state, 'no_answer');
    assert.equal(result.verdict, null);
    assert.equal(result.reason, 'session file is larger than the read limit');
    assert.equal(watch.seen.whole, 0, 'the session file is never read whole');
    assert.equal(watch.seen.bytes, 0, 'no byte of a session file above the limit is read');
    assert.equal((await callStandIn(rig.options())).state, 'approved', 'control: the same run with the default limit');
  } finally {
    if (watch) watch.restore();
    rig.cleanup();
  }
});

test('read limit: an answer file larger than the read limit is not read, no_answer, the answer source incomplete', async () => {
  const rig = makeRig();
  let watch;
  try {
    const file = rig.writeSession();
    const limit = fs.statSync(file).size + 8192;
    const long = `${'x'.repeat(4 * limit)}\n\nVERDICT: APPROVED`;
    watch = watchReads((entry) => entry.includes('mq-codex-answer-') && path.basename(entry) === 'answer.txt');
    const result = await standInCallPath({ readLimit: limit })(rig.options({ env: rig.env({ answer: long }) }));
    watch.restore();
    assert.equal(result.state, 'no_answer');
    assert.equal(result.verdict, null);
    assert.equal(result.reason, 'answer file is larger than the read limit');
    assert.equal(result.answerValid, false);
    assert.equal(result.answer, '');
    assert.equal(watch.seen.whole, 0, 'the answer file is never read whole');
    assert.equal(watch.seen.bytes, 0, 'no byte of an answer file above the limit is read');
  } finally {
    if (watch) watch.restore();
    rig.cleanup();
  }
});

test('read limit: a file far larger than the limit is refused before a byte is read, and never read whole', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-read-limit-'));
  let watch;
  try {
    const file = path.join(dir, 'source.txt');
    const limit = 64;
    fs.writeFileSync(file, 'y'.repeat(100 * limit));
    watch = watchReads((entry) => entry === file);
    const result = readBoundedFile(file, limit);
    watch.restore();
    assert.deepEqual(result, { ok: false, over: true });
    assert.equal(watch.seen.whole, 0);
    assert.equal(watch.seen.bytes, 0);
  } finally {
    if (watch) watch.restore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('read limit: a file that is larger than the size it reported (it grows while it is read) is read up to limit + 1 bytes, then refused', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-read-limit-'));
  let watch;
  try {
    const file = path.join(dir, 'source.txt');
    const limit = 64;
    fs.writeFileSync(file, 'y'.repeat(100 * limit));
    watch = watchReads((entry) => entry === file, { fstatSize: 0 });
    const result = readBoundedFile(file, limit);
    watch.restore();
    assert.deepEqual(result, { ok: false, over: true });
    assert.equal(watch.seen.whole, 0);
    assert.equal(watch.seen.bytes, limit + 1, 'reading ends at the one test byte after the limit');
  } finally {
    if (watch) watch.restore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('read limit: a file of exactly the limit is read, one byte more is over, an invalid limit reads nothing', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-read-limit-'));
  try {
    const file = path.join(dir, 'source.txt');
    fs.writeFileSync(file, 'abcdefgh');
    const exact = readBoundedFile(file, 8);
    assert.equal(exact.ok, true);
    assert.equal(Buffer.from(exact.bytes).toString('utf8'), 'abcdefgh');
    assert.deepEqual(readBoundedFile(file, 7), { ok: false, over: true });
    for (const limit of [0, -1, 1.5, SESSION_FILE_LIMIT + 1, '8', undefined]) assert.deepEqual(readBoundedFile(file, limit), { ok: false, over: false }, String(limit));
    assert.deepEqual(readBoundedFile(path.join(dir, 'missing.txt'), 8), { ok: false, over: false });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('amount limits: the byte limit of each source is the measured value', () => {
  const MiB = 1024 * 1024;
  assert.equal(STDOUT_CAPTURE_LIMIT, 2 * MiB);
  assert.equal(SESSION_FILE_LIMIT, 4 * MiB);
  assert.equal(ANSWER_FILE_LIMIT, 2 * MiB);
  assert.equal(STDERR_CAPTURE_LIMIT, 256 * 1024);
});

test('amount limits: without a bound limit each source has its own: an answer file above 2 MiB is not read', async () => {
  const rig = makeRig();
  try {
    rig.writeSession();
    const long = `${'x'.repeat(ANSWER_FILE_LIMIT)}\n\nVERDICT: APPROVED`;
    const result = await callStandIn(rig.options({ env: rig.env({ answer: long, events: toLines(deriveEvents(() => {})) }) }));
    assert.equal(result.state, 'no_answer');
    assert.equal(result.reason, 'answer file is larger than the read limit');
    assert.equal(result.answerValid, false);
  } finally {
    rig.cleanup();
  }
});

test('amount limits: without a bound limit each source has its own: a session file above 4 MiB is not read', async () => {
  const rig = makeRig();
  try {
    rig.writeSession((lines) => lines.push({ type: 'event_msg', payload: { type: 'padding', text: 'y'.repeat(SESSION_FILE_LIMIT) } }));
    const result = await callStandIn(rig.options());
    assert.equal(result.state, 'no_answer');
    assert.equal(result.reason, 'session file is larger than the read limit');
  } finally {
    rig.cleanup();
  }
});

test('wall clock: the window of the run is read from the bound wall clock, at its start and at its end', async () => {
  const rig = makeRig();
  try {
    rig.writeSession();
    // the round stamped two seconds before the bound clock lies before the window, two seconds
    // after it lies after the window
    for (const shift of [-2000, 2000]) {
      const env = { ...rig.env(), MQ_STAND_IN_CLOCK: String(FIXED_WALL_MS + shift) };
      const result = await callStandIn(rig.options({ env }));
      assert.equal(result.state, 'no_answer', String(shift));
      assert.equal(result.reason, 'the round in the session file lies outside the time of this run', String(shift));
    }
    assert.equal((await callStandIn(rig.options())).state, 'approved', 'control: the round stamped with the bound clock');
  } finally {
    rig.cleanup();
  }
});

test('amount limits: an output above 2 MiB is not complete, no verdict', async () => {
  const rig = makeRig();
  try {
    rig.writeSession();
    const events = toLines(deriveEvents((list) => list.splice(1, 0, { type: 'item.completed', item: { id: 'pad', type: 'reasoning', text: 'z'.repeat(STDOUT_CAPTURE_LIMIT) } })));
    const result = await callStandIn(rig.options({ env: rig.env({ events }) }));
    assert.equal(result.stdoutComplete, false);
    assert.equal(result.state, 'no_answer');
    assert.equal(result.reason, 'the output is not complete');
  } finally {
    rig.cleanup();
  }
});

test('read limit: a resumed thread whose session file is larger than the read limit starts nothing', async () => {
  const rig = makeRig();
  try {
    rig.writeSession();
    const counters = startCounters();
    const result = await standInCallPath({ readLimit: 64 })(rig.options({ request: { type: 'plan_discussion' }, sessionId: FIXTURE_THREAD_ID }));
    assert.deepEqual(counters.delta(), { guest: 0 });
    assert.equal(result.state, 'error');
    assert.equal(result.reason, 'resumed session: session file is larger than the read limit before the start');
  } finally {
    rig.cleanup();
  }
});

// ---------------------------------------------------------------------------------------------
// B4

test('B4: a path outside the workspace is refused before the call, the guest counter stays at zero', async () => {
  const rig = makeRig();
  try {
    const counters = startCounters();
    const outside = path.join(rig.ws.outside, 'secret.txt');
    const result = await callStandIn(rig.options({ request: { paths: [outside] } }));
    assert.deepEqual(counters.delta(), { guest: 0 });
    assert.equal(result.state, 'error');
    assert.equal(result.exit, RESULT_STATES.error);
    assert.equal(result.started, false);
    assert.equal(result.reason, 'request refused: paths[0]: resolves outside the workspace root');
    assert.equal(rig.standIn.readLog().length, 0, 'the stand-in never ran');
  } finally {
    rig.cleanup();
  }
});

test('B4: the same call with a valid path inside raises the guest counter to one', async () => {
  const rig = makeRig();
  try {
    rig.writeSession();
    const counters = startCounters();
    const result = await callStandIn(rig.options({ request: { paths: ['a.txt'] } }));
    const delta = counters.delta();
    assert.deepEqual(delta, { guest: 1 }, `MEASURED guest=${delta.guest} input=B4-valid-inside-path`);
    assert.equal(result.started, true);
    assert.equal(result.state, 'approved');
  } finally {
    rig.cleanup();
  }
});

test('B4: a link inside that points outside is refused before the call', async (t) => {
  const rig = makeRig();
  try {
    const link = path.join(rig.ws.root, 'link.txt');
    try {
      fs.symlinkSync(path.join(rig.ws.outside, 'secret.txt'), link, 'file');
    } catch (error) {
      t.skip(`link creation not permitted on this machine (${error && error.code})`);
      return;
    }
    const counters = startCounters();
    const result = await callStandIn(rig.options({ request: { paths: ['link.txt'] } }));
    assert.deepEqual(counters.delta(), { guest: 0 });
    assert.equal(result.state, 'error');
    assert.equal(result.started, false);
    // the link rule of this building block refuses it before the shared check would follow it
    assert.equal(result.reason, `request refused: paths[0]: ${LINK_TEXT}`);
  } finally {
    rig.cleanup();
  }
});

test('a request for another tool or an unknown field is refused before the call', async () => {
  const rig = makeRig();
  try {
    const counters = startCounters();
    const other = await callStandIn(rig.options({ request: { tool: 'claude' } }));
    assert.equal(other.reason, 'request is for another tool');
    const extra = await callStandIn(rig.options({ requestText: JSON.stringify({ type: 'review', tool: 'codex', question: 'Q?', paths: ['a.txt'], root: '/' }) }));
    assert.equal(extra.reason, 'request refused: root: unknown field');
    assert.deepEqual(counters.delta(), { guest: 0 });
  } finally {
    rig.cleanup();
  }
});

test('bad options give a result, never a throw', async () => {
  for (const bad of [undefined, null, 5, {}]) {
    const result = await callCodex(bad);
    assert.equal(result.state, 'error');
    assert.equal(result.started, false);
  }
});

// ---------------------------------------------------------------------------------------------
// B5

/** The control deadline of a test whose guest is ended by a time limit or an abort (see `withinControlDeadline`). */
const CONTROL_MS = 15000;

test('B5: a time limit with no output at all ends in error without a verdict, and the guest is gone', async () => {
  const rig = makeRig();
  try {
    rig.writeSession();
    const result = await withinControlDeadline(callStandIn(rig.options({ timeoutMs: 3000, env: rig.env({ mode: 'hang' }) })), CONTROL_MS, 'the call with a 3000 ms time limit', rig.standIn.files.ready);
    assert.equal(result.state, 'error');
    assert.equal(result.exit, RESULT_STATES.error);
    assert.equal(result.verdict, null);
    assert.equal(result.reason, 'time limit reached, no verdict');
    assert.equal(result.stdout, '');
    assert.equal(processExists(Number(fs.readFileSync(rig.standIn.files.ready, 'utf8'))), false);
    assert.equal(fs.existsSync(path.dirname(answerFileOf(rig.standIn.readLog()[0]))), false, 'the answer folder is removed also here');
  } finally {
    rig.cleanup();
  }
});

test('B5: a time limit after a complete valid answer was already written is still error, no verdict', async () => {
  const rig = makeRig();
  try {
    rig.writeSession();
    const result = await withinControlDeadline(callStandIn(rig.options({ timeoutMs: 4000, env: rig.env({ mode: 'output-then-hang' }) })), CONTROL_MS, 'the call with a 4000 ms time limit', rig.standIn.files.ready);
    assert.ok(result.stdout.includes('turn.completed'), 'the output had arrived before the limit');
    assert.equal(result.state, 'error');
    assert.equal(result.verdict, null);
    assert.equal(result.reason, 'time limit reached, no verdict');
  } finally {
    rig.cleanup();
  }
});

test('B5: a guest ended by the caller while running (no output) is error, no verdict', async () => {
  const rig = makeRig();
  try {
    rig.writeSession();
    const controller = new AbortController();
    const pending = callStandIn(rig.options({ signal: controller.signal, timeoutMs: 120000, env: rig.env({ mode: 'hang' }) }));
    const pid = Number(await waitForFile(rig.standIn.files.ready));
    assert.equal(processExists(pid), true, 'the guest is running');
    controller.abort();
    const result = await withinControlDeadline(pending, CONTROL_MS, 'the call after the abort', rig.standIn.files.ready);
    assert.equal(result.state, 'error');
    assert.equal(result.verdict, null);
    assert.equal(result.reason, 'guest ended by the caller, no verdict');
    assert.equal(processExists(pid), false, 'the guest process is gone');
  } finally {
    rig.cleanup();
  }
});

test('B5: a guest ended by the caller after a complete valid answer arrived is still error', async () => {
  const rig = makeRig();
  try {
    rig.writeSession();
    const controller = new AbortController();
    const pending = callStandIn(rig.options({ signal: controller.signal, timeoutMs: 120000, env: rig.env({ mode: 'output-then-hang' }) }));
    await waitForFile(rig.standIn.files.ready);
    controller.abort();
    const result = await withinControlDeadline(pending, CONTROL_MS, 'the call after the abort', rig.standIn.files.ready);
    assert.ok(result.stdout.includes('turn.completed'));
    assert.equal(result.state, 'error');
    assert.equal(result.verdict, null);
    assert.equal(result.reason, 'guest ended by the caller, no verdict');
  } finally {
    rig.cleanup();
  }
});

test('B5: a signal that is already aborted never starts the guest', async () => {
  const rig = makeRig();
  try {
    const counters = startCounters();
    const controller = new AbortController();
    controller.abort();
    const result = await callStandIn(rig.options({ signal: controller.signal }));
    assert.deepEqual(counters.delta(), { guest: 0 });
    assert.equal(result.state, 'error');
    assert.equal(result.started, false);
    assert.equal(result.reason, 'guest ended by the caller, no verdict');
  } finally {
    rig.cleanup();
  }
});

test('B5: a deadline that runs out after the guest ended is the time limit error, and the evaluation does not run', async () => {
  const rig = makeRig();
  try {
    rig.writeSession();
    const timeoutMs = 20000;
    const counters = startCounters();
    const reads = [];
    // The clock stands still until the guest has started, then the whole limit is used up.
    const callPath = createCallPath({
      resolve: () => ({ ok: true, ...standInProgram(), via: 'stand-in' }), wallClock: fixedWallClock,
      now: () => (counters.delta().guest > 0 ? timeoutMs : 0),
      readSession: (input) => {
        reads.push(input.threadId);
        return readSessionFile(input);
      },
    });
    const result = await callPath(rig.options({ timeoutMs }));
    assert.deepEqual(counters.delta(), { guest: 1 });
    assert.deepEqual(reads, [], 'the session file is never read: the evaluation did not run');
    assert.equal(result.state, 'error');
    assert.equal(result.exit, RESULT_STATES.error);
    assert.equal(result.verdict, null);
    assert.equal(result.reason, 'time limit reached, no verdict');
    assert.equal(result.started, true);
    assert.ok(result.stdout.includes('turn.completed'), 'the output is kept');
  } finally {
    rig.cleanup();
  }
});

test('B5: a deadline that runs out during the evaluation is the time limit error at the return, never approved', async () => {
  const rig = makeRig();
  try {
    rig.writeSession();
    const timeoutMs = 20000;
    let late = false;
    // The clock stands still until the session file is read (step 9), then the whole limit is used up.
    const callPath = createCallPath({
      resolve: () => ({ ok: true, ...standInProgram(), via: 'stand-in' }), wallClock: fixedWallClock,
      now: () => (late ? timeoutMs : 0),
      readSession: (input) => {
        late = true;
        return readSessionFile(input);
      },
    });
    const result = await callPath(rig.options({ timeoutMs }));
    assert.equal(late, true, 'the evaluation ran');
    assert.equal(result.state, 'error');
    assert.equal(result.verdict, null);
    assert.equal(result.reason, 'time limit reached, no verdict');
    assert.ok(result.stdout.includes('turn.completed'), 'the output is kept');
  } finally {
    rig.cleanup();
  }
});

test('B5: an abort that arrives during the evaluation is the caller error at the return, never approved', async () => {
  const rig = makeRig();
  try {
    rig.writeSession();
    const controller = new AbortController();
    const callPath = createCallPath({
      resolve: () => ({ ok: true, ...standInProgram(), via: 'stand-in' }), wallClock: fixedWallClock,
      readSession: (input) => {
        controller.abort();
        return readSessionFile(input);
      },
    });
    const result = await callPath(rig.options({ signal: controller.signal }));
    assert.equal(result.state, 'error');
    assert.equal(result.verdict, null);
    assert.equal(result.reason, 'guest ended by the caller, no verdict');
  } finally {
    rig.cleanup();
  }
});

test('sources: an answer folder that cannot be removed is error after any earlier result, the first cause kept', async () => {
  const rig = makeRig();
  try {
    rig.writeSession();
    const folders = [];
    const callPath = createCallPath({
      resolve: () => ({ ok: true, ...standInProgram(), via: 'stand-in' }), wallClock: fixedWallClock,
      remove: (folder) => {
        folders.push(folder);
        throw new Error('held open');
      },
    });
    const approved = await callPath(rig.options());
    assert.equal(approved.state, 'error');
    assert.equal(approved.verdict, null);
    assert.equal(approved.reason, 'answer folder could not be removed');
    assert.ok(approved.stdout.includes('turn.completed'), 'the output is kept');
    const failed = await callPath(rig.options({ env: rig.env({ exit: 3 }) }));
    assert.equal(failed.reason, 'answer folder could not be removed; first cause: non-zero exit code 3');
    const refused = await callPath(rig.options({ model: '--full-auto' }));
    assert.equal(refused.reason, 'answer folder could not be removed; first cause: model must be a plain name', 'also when the call ends before the start');
    assert.equal(folders.length, 3);
    for (const folder of folders) fs.rmSync(folder, { recursive: true, force: true });
    // a removal that does not throw but leaves the folder behind is the same
    const leaving = createCallPath({ resolve: () => ({ ok: true, ...standInProgram(), via: 'stand-in' }), wallClock: fixedWallClock, remove: (folder) => folders.push(folder) });
    assert.equal((await leaving(rig.options())).reason, 'answer folder could not be removed');
    fs.rmSync(folders.at(-1), { recursive: true, force: true });
  } finally {
    rig.cleanup();
  }
});

test('B5: the same call with time left is approved (the injected clock alone changes nothing)', async () => {
  const rig = makeRig();
  try {
    rig.writeSession();
    const callPath = createCallPath({ resolve: () => ({ ok: true, ...standInProgram(), via: 'stand-in' }), wallClock: fixedWallClock, now: () => 0 });
    assert.equal((await callPath(rig.options())).state, 'approved');
  } finally {
    rig.cleanup();
  }
});

test('B5: the guest gets the remaining time of the one deadline, not a fresh time limit', async () => {
  const rig = makeRig();
  try {
    const timeoutMs = 20000;
    let reads = 0;
    // The first read is the start of the deadline, every later read is 18500 ms after it.
    const callPath = createCallPath({ resolve: () => ({ ok: true, ...standInProgram(), via: 'stand-in' }), wallClock: fixedWallClock, now: () => (reads++ === 0 ? 0 : 18500) });
    const started = performance.now();
    const result = await withinControlDeadline(callPath(rig.options({ timeoutMs, env: rig.env({ mode: 'hang' }) })), CONTROL_MS, 'the call with 1500 ms left', rig.standIn.files.ready);
    const elapsed = performance.now() - started;
    assert.equal(result.reason, 'time limit reached, no verdict');
    assert.ok(elapsed < 10000, `MEASURED elapsed=${elapsed} ms, the remaining time was 1500 ms of 20000`);
  } finally {
    rig.cleanup();
  }
});

test('B5: no time is left before the guest starts: nothing starts', async () => {
  const rig = makeRig();
  try {
    let reads = 0;
    const counters = startCounters();
    const callPath = createCallPath({ resolve: () => ({ ok: true, ...standInProgram(), via: 'stand-in' }), wallClock: fixedWallClock, now: () => (reads++ === 0 ? 0 : 99999) });
    const result = await callPath(rig.options({ timeoutMs: 1000 }));
    assert.deepEqual(counters.delta(), { guest: 0 });
    assert.equal(result.state, 'error');
    assert.equal(result.started, false);
    assert.equal(result.reason, 'time limit reached, no verdict');
  } finally {
    rig.cleanup();
  }
});

test('B5: the time limit is required from the caller, and a bad one starts nothing', async () => {
  const rig = makeRig();
  try {
    const counters = startCounters();
    for (const bad of [undefined, 0, -1, NaN, Infinity, '1000', 2147483648]) {
      const result = await callStandIn(rig.options({ timeoutMs: bad }));
      assert.equal(result.state, 'error', String(bad));
      assert.equal(result.started, false, String(bad));
      assert.equal(result.reason, 'time limit missing or invalid', String(bad));
    }
    assert.deepEqual(counters.delta(), { guest: 0 });
  } finally {
    rig.cleanup();
  }
});

test('a program that cannot be started is error with a fixed reason', async () => {
  const rig = makeRig();
  try {
    const missing = path.join(rig.standIn.dir, 'does-not-exist');
    const callMissing = createCallPath({ resolve: () => ({ ok: true, command: missing, leadingArgs: [], via: 'program' }) });
    const counters = startCounters();
    const result = await callMissing(rig.options());
    assert.deepEqual(counters.delta(), { guest: 1 }, 'the start was tried once');
    assert.equal(result.state, 'error');
    assert.equal(result.reason, 'guest process could not be started');
  } finally {
    rig.cleanup();
  }
});

// ---------------------------------------------------------------------------------------------
// Resolver through the call path: an unreachable tool is skipped

test('an unreachable tool is skipped with a reason, and no process starts', async () => {
  const rig = makeRig();
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-empty-'));
  try {
    const counters = startCounters();
    const result = await callCodex(rig.options({ env: emptyEnv(empty) }));
    assert.deepEqual(counters.delta(), { guest: 0 });
    assert.equal(result.state, 'skipped');
    assert.equal(result.exit, RESULT_STATES.skipped);
    assert.equal(result.started, false);
    assert.equal(result.reason, process.platform === 'win32' ? 'codex not found on the search path or in the app program folder' : 'codex locations are measured on Windows only');
  } finally {
    fs.rmSync(empty, { recursive: true, force: true });
    rig.cleanup();
  }
});

test('R1: a program of the tool name inside the reviewed workspace, first on the search path, is never started', async () => {
  const rig = makeRig();
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-empty-'));
  try {
    fs.writeFileSync(path.join(rig.ws.root, process.platform === 'win32' ? 'codex.exe' : 'codex'), 'x');
    const callPath = createCallPath({ resolve: resolveCodex });
    const counters = startCounters();
    const result = await callPath(rig.options({ env: { PATH: rig.ws.root, Path: rig.ws.root, LOCALAPPDATA: empty } }));
    assert.deepEqual(counters.delta(), { guest: 0 }, 'the workspace program was not started');
    assert.equal(result.state, 'skipped');
  } finally {
    fs.rmSync(empty, { recursive: true, force: true });
    rig.cleanup();
  }
});

// ---------------------------------------------------------------------------------------------
// The session file and the boundary through the call path

test('a session file that is not there is no_answer, also with a valid approved answer', async () => {
  const rig = makeRig();
  try {
    const result = await callStandIn(rig.options());
    assert.equal(rig.standIn.readLog().length, 1, 'the guest ran');
    assert.equal(result.started, true);
    assert.equal(result.state, 'no_answer');
    assert.equal(result.exit, RESULT_STATES.no_answer);
    assert.equal(result.verdict, null);
    assert.equal(result.reason, 'session file not found');
    assert.equal(Object.hasOwn(result.proof, 'version'), false);
  } finally {
    rig.cleanup();
  }
});

test('the session file of another thread does not stand in for the thread of the run', async () => {
  const rig = makeRig();
  try {
    rig.home.writeSession({ threadId: '00000000-0000-4000-8000-0000000000bb', text: toLines(rig.rollout()) });
    const result = await callStandIn(rig.options());
    assert.equal(result.state, 'no_answer');
    assert.equal(result.reason, 'session file not found');
  } finally {
    rig.cleanup();
  }
});

test('B9 (a) through the call path: a session file that shows another working folder is error', async () => {
  const rig = makeRig();
  try {
    rig.home.writeSession({ text: toLines(materialize(loadRollout(), { work: path.join(os.tmpdir(), 'another-folder'), codexHome: rig.home.dir })) });
    const result = await callStandIn(rig.options());
    assert.equal(result.state, 'error');
    assert.equal(result.verdict, null);
    assert.equal(result.reason, 'boundary: an entry lies outside the workspace root');
  } finally {
    rig.cleanup();
  }
});

test('B9 (a) through the call path: a session file that shows an open network is error', async () => {
  const rig = makeRig();
  try {
    rig.writeSession((lines) => { lines.find((line) => line.type === 'turn_context').payload.permission_profile.network = 'enabled'; });
    const result = await callStandIn(rig.options());
    assert.equal(result.state, 'error');
    assert.equal(result.reason, 'boundary: the network is not restricted');
  } finally {
    rig.cleanup();
  }
});

test('B9 (a) through the call path: the workspace root given through a link is accepted in its canonical form', async (t) => {
  const rig = makeRig();
  try {
    const link = path.join(rig.ws.base, 'link-to-workspace');
    try {
      fs.symlinkSync(rig.ws.root, link, 'junction');
    } catch (error) {
      t.skip(`link creation not permitted on this machine (${error && error.code})`);
      return;
    }
    rig.writeSession();
    const result = await callStandIn(rig.options({ root: link }));
    assert.equal(result.state, 'approved');
  } finally {
    rig.cleanup();
  }
});

test('the session file is only read: its bytes are the same after the call', async () => {
  const rig = makeRig();
  try {
    const file = rig.writeSession();
    const before = fs.readFileSync(file);
    await callStandIn(rig.options({ env: rig.env({ stamp: '' }) }));
    assert.deepEqual(fs.readFileSync(file), before);
  } finally {
    rig.cleanup();
  }
});

test('the tool home comes from the environment passed in: without CODEX_HOME the folder .codex in the home folder', async () => {
  const rig = makeRig();
  const outer = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-userhome-'));
  try {
    const inner = path.join(outer, '.codex');
    const folder = path.join(inner, 'sessions', '2026', '10', '14');
    fs.mkdirSync(folder, { recursive: true });
    const file = path.join(folder, `rollout-2026-10-14T08-21-09-${FIXTURE_THREAD_ID}.jsonl`);
    fs.writeFileSync(file, toLines(materialize(loadRollout(), { work: rig.work, codexHome: inner })));
    const env = { ...rig.standIn.env({ stamp: file }), USERPROFILE: outer, HOME: outer };
    for (const key of Object.keys(env)) if (key.toUpperCase() === 'CODEX_HOME') delete env[key];
    const result = await callStandIn(rig.options({ env }));
    assert.equal(result.state, 'approved');
    assert.equal(result.proof.version, FIXTURE_VERSION);
  } finally {
    fs.rmSync(outer, { recursive: true, force: true });
    rig.cleanup();
  }
});

test('a tool home that cannot be determined leaves no session file: no_answer', async () => {
  const rig = makeRig();
  try {
    rig.writeSession();
    const result = await callStandIn(rig.options({ env: { ...rig.env(), CODEX_HOME: 'relative/home' } }));
    assert.equal(result.state, 'no_answer');
    assert.equal(result.reason, 'codex home not determined');
  } finally {
    rig.cleanup();
  }
});

test('the call passes the environment of the caller on, and the tool home of the caller is used', async () => {
  const rig = makeRig();
  try {
    rig.writeSession();
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-otherhome-'));
    try {
      const env = { ...rig.env(), CODEX_HOME: other };
      const result = await callStandIn(rig.options({ env }));
      assert.equal(result.reason, 'session file not found', 'the file of the first home is not looked at');
    } finally {
      fs.rmSync(other, { recursive: true, force: true });
    }
  } finally {
    rig.cleanup();
  }
});

test('the events of the stand-in cannot make the answer: events without an answer file and with an approved message are no_answer', async () => {
  const rig = makeRig();
  try {
    rig.writeSession();
    const events = toLines(deriveEvents(() => {}));
    const result = await callStandIn(rig.options({ env: rig.env({ events, answer: null }) }));
    assert.ok(result.stdout.includes('VERDICT: APPROVED'));
    assert.equal(result.state, 'no_answer');
  } finally {
    rig.cleanup();
  }
});

/** Wait up to `ms` for a process to end; true when it is gone. */
async function goneWithin(pid, ms) {
  for (let waited = 0; waited < ms && processExists(pid); waited += 50) await new Promise((resolve) => setTimeout(resolve, 50));
  return !processExists(pid);
}

test('B5 (not on Windows): a guest that ignores the termination signal is forced down after the grace period and the result is settled', async (t) => {
  if (process.platform === 'win32') {
    t.skip('on Windows a termination always ends the process, no signal can be ignored; the forced end is covered by the next test');
    return;
  }
  const rig = makeRig();
  try {
    rig.writeSession();
    const timeoutMs = 3000;
    const started = performance.now();
    // Without the settlement after the grace period the call would wait for a process that never ends.
    const result = await withinControlDeadline(callStandIn(rig.options({ timeoutMs, env: rig.env({ mode: 'ignore-term' }) })), timeoutMs + KILL_GRACE_MS + 8000, 'the call with a guest that ignores SIGTERM', rig.standIn.files.ready);
    const elapsed = performance.now() - started;
    assert.equal(fs.existsSync(rig.standIn.files.term), true, 'the stand-in saw and ignored SIGTERM');
    assert.equal(result.state, 'error');
    assert.equal(result.verdict, null);
    assert.equal(result.reason, 'time limit reached, no verdict');
    assert.ok(elapsed < timeoutMs + KILL_GRACE_MS + 5000, `returned after ${elapsed} ms`);
    // Without the forced end the process would still run after the result.
    assert.equal(await goneWithin(Number(fs.readFileSync(rig.standIn.files.ready, 'utf8')), 3000), true, 'the guest process is gone (forced down)');
  } finally {
    // a stand-in that was not forced down is ended here, so that no process outlives the test
    if (fs.existsSync(rig.standIn.files.ready)) {
      try {
        process.kill(Number(fs.readFileSync(rig.standIn.files.ready, 'utf8')), 'SIGKILL');
      } catch {
        // gone already
      }
    }
    rig.cleanup();
  }
});

test('B5 (not on Windows): a guest whose output a child keeps open is settled after the grace period, without waiting for the output to end', async (t) => {
  if (process.platform === 'win32') {
    t.skip('on Windows the output pipe of this stand-in ended with the process although a child inherited it, so the close event comes and the case cannot be made here');
    return;
  }
  const rig = makeRig();
  try {
    rig.writeSession();
    const timeoutMs = 3000;
    const started = performance.now();
    // The guest ends at once, but a child of it holds the output pipe: the close event of the guest
    // does not come. Only the settlement after the grace period ends the call.
    const result = await withinControlDeadline(callStandIn(rig.options({ timeoutMs, env: rig.env({ mode: 'orphan-stdout' }) })), timeoutMs + KILL_GRACE_MS + 8000, 'the call whose output a child keeps open', rig.standIn.files.ready);
    const elapsed = performance.now() - started;
    assert.equal(result.state, 'error');
    assert.equal(result.verdict, null);
    assert.equal(result.reason, 'time limit reached, no verdict');
    assert.ok(elapsed < timeoutMs + KILL_GRACE_MS + 5000, `returned after ${elapsed} ms`);
  } finally {
    // the child that holds the pipe is ended here, so that no process outlives the test
    if (fs.existsSync(rig.standIn.files.ready)) {
      try {
        process.kill(Number(fs.readFileSync(rig.standIn.files.ready, 'utf8')), 'SIGKILL');
      } catch {
        // gone already
      }
    }
    rig.cleanup();
  }
});

test('B5 (not on Windows): a run that ends without an exit code (ended by a signal it did not get from the call) is error, no verdict', async (t) => {
  if (process.platform === 'win32') {
    t.skip('on Windows a process always ends with an exit code; a run without one exists only where signals end processes');
    return;
  }
  const rig = makeRig();
  try {
    rig.writeSession();
    const result = await withinControlDeadline(callStandIn(rig.options({ env: rig.env({ mode: 'self-kill' }) })), CONTROL_MS, 'the call with a guest that kills itself');
    assert.ok(result.stdout.includes('turn.completed'), 'the complete output had arrived');
    assert.equal(result.state, 'error');
    assert.equal(result.verdict, null);
    assert.equal(result.reason, 'guest ended without an exit code');
  } finally {
    rig.cleanup();
  }
});

test('B5: a guest that ignores the termination signal ends with the time limit error and the process is gone', async () => {
  const rig = makeRig();
  try {
    rig.writeSession();
    const timeoutMs = 3000;
    const started = performance.now();
    const result = await withinControlDeadline(callStandIn(rig.options({ timeoutMs, env: rig.env({ mode: 'ignore-term' }) })), timeoutMs + KILL_GRACE_MS + 8000, 'the call with a 3000 ms time limit', rig.standIn.files.ready);
    const elapsed = performance.now() - started;
    assert.equal(result.state, 'error');
    assert.equal(result.verdict, null);
    assert.equal(result.reason, 'time limit reached, no verdict');
    assert.ok(elapsed < timeoutMs + 2000 + 5000, `returned after ${elapsed} ms`);
    const pid = Number(fs.readFileSync(rig.standIn.files.ready, 'utf8'));
    for (let i = 0; i < 100 && processExists(pid); i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(processExists(pid), false, 'the guest process is gone');
  } finally {
    rig.cleanup();
  }
});
