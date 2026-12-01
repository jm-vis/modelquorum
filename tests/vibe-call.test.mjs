// The regular call path of the Mistral Vibe building block, with a local stand-in program at the
// process start boundary: B1 through the call path, B4, B5, the scratch folder, the options of
// the public entry. No model tool is ever started.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PROOF_FIELDS, RESULT_STATES } from '../protocol/contract.mjs';
import { callVibe } from '../tools/vibe/call.mjs';
import { CALL_REFERENCE_PREFIX, createCallPath } from '../tools/vibe/call-path.mjs';
import { resolveVibe } from '../tools/vibe/resolve.mjs';
import { KILL_GRACE_MS } from '../tools/vibe/run.mjs';
import { answerEntry, deriveExport, deriveStdout, loadExport, loadStdout, makeStandIn, processExists, RECORDING_SESSION_ID, RECORDING_VERSION, standInCallPath, standInProgram, startCounters, TEST_MODEL, valueAfter, vibeRequestText, waitForFile, within } from './vibe-helpers.mjs';
import { makeWorkspace, tryLink } from './helpers.mjs';

function options(ws, standIn, over = {}) {
  return {
    requestText: vibeRequestText(),
    root: ws.root,
    model: TEST_MODEL,
    timeoutMs: 30000,
    maxTurns: 5,
    env: Object.hasOwn(over, 'env') ? over.env : standIn.env(),
    ...over,
  };
}

/** A fresh folder that holds the scratch folder of a call, so a test sees what is left behind. */
function scratchBase() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-base-'));
  return { dir, tmpDir: () => dir, leftovers: () => fs.readdirSync(dir), cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

async function withCall(fn, { bindings = {} } = {}) {
  const ws = makeWorkspace();
  const standIn = makeStandIn();
  const base = scratchBase();
  try {
    await fn({ ws, standIn, base, callPath: standInCallPath({ tmpDir: base.tmpDir, ...bindings }) });
  } finally {
    base.cleanup();
    standIn.cleanup();
    ws.cleanup();
  }
}

test('B1 through the call path: the recording read by the real recipe gives approved with a complete proof', () =>
  withCall(async ({ ws, standIn, callPath }) => {
    const result = await callPath(options(ws, standIn));
    assert.equal(result.state, 'approved');
    assert.equal(result.exit, RESULT_STATES.approved);
    assert.equal(result.verdict, 'APPROVED');
    assert.deepEqual(Object.keys(result.proof).sort(), [...PROOF_FIELDS].sort());
    assert.equal(result.proof.tool, 'vibe');
    assert.equal(result.proof.exit_code, 0);
    assert.equal(result.proof.version, RECORDING_VERSION, 'the version comes from the run record');
    assert.equal(result.started, true);
    assert.ok(result.stdout.includes('"toolName"'));
    assert.deepEqual(JSON.parse(result.exportText), loadExport());
    assert.ok(standIn.readLog().argv.includes('--enabled-tools'));
  }));

test('the guest works in the workspace root, the request is a file outside the root, the arguments carry no request text', () =>
  withCall(async ({ ws, standIn, base, callPath }) => {
    await callPath(options(ws, standIn, { requestText: vibeRequestText({ question: 'UNIQUE-QUESTION-91', paths: ['a.txt', 'src'] }) }));
    const log = standIn.readLog();
    const root = fs.realpathSync.native(ws.root);
    assert.equal(fs.realpathSync.native(log.cwd), root, 'working directory of the started process');
    assert.equal(valueAfter(log.argv, '--workdir'), root);
    assert.ok(log.prompt.includes('UNIQUE-QUESTION-91'));
    assert.ok(log.prompt.includes('- a.txt\n') && log.prompt.includes('- src\n'));
    assert.ok(!log.prompt.includes(root), 'the root path is not sent to the guest');
    assert.ok(!log.prompt.startsWith('\uFEFF'), 'no byte order mark in the request file');
    for (const arg of log.argv) assert.ok(!arg.includes('UNIQUE-QUESTION-91'), arg);
    const holder = fs.realpathSync.native(base.dir);
    for (const file of [log.promptFile, log.outputDir]) {
      assert.ok(file.startsWith(`${holder}${path.sep}mq-vibe-`), file);
      assert.ok(path.relative(root, file).startsWith('..'), `outside the workspace root: ${file}`);
    }
    assert.equal(valueAfter(log.argv, '--prompt-file'), log.promptFile);
    assert.equal(valueAfter(log.argv, '--output-dir'), log.outputDir);
  }));

test('nothing is written to the stdin of the guest', () =>
  withCall(async ({ ws, standIn, callPath }) => {
    await callPath(options(ws, standIn));
    assert.equal(standIn.readLog().stdin, '');
  }));

test('text on stderr (hints, warnings) is not an error mark and does not change the result', () =>
  withCall(async ({ ws, standIn, callPath }) => {
    const result = await callPath(options(ws, standIn, { env: standIn.env({ stderr: 'keyring unavailable\nskill could not be loaded\n' }) }));
    assert.equal(result.state, 'approved');
    assert.ok(!result.stdout.includes('keyring'), 'stderr is not part of the output');
  }));

test('the scratch folder is removed after every way out of the call', async () => {
  const cases = [
    ['approved', {}, {}],
    ['non-zero exit', { exit: 3 }, {}],
    ['no run record', { record: null }, {}],
    ['time limit', { mode: 'hang' }, { timeoutMs: 2500 }],
  ];
  for (const [name, env, over] of cases) {
    await withCall(async ({ ws, standIn, base, callPath }) => {
      await within(callPath(options(ws, standIn, { env: standIn.env(env), ...over })), (over.timeoutMs ?? 0) + 8000, { ready: standIn.files.ready, label: name });
      assert.deepEqual(base.leftovers(), [], name);
    });
  }
  await withCall(async ({ ws, standIn, base, callPath }) => {
    const controller = new AbortController();
    const pending = callPath(options(ws, standIn, { signal: controller.signal, timeoutMs: 120000, env: standIn.env({ mode: 'hang' }) }));
    await waitForFile(standIn.files.ready);
    assert.equal(base.leftovers().length, 1, 'the scratch folder exists while the guest runs');
    controller.abort();
    await within(pending, 8000, { ready: standIn.files.ready, label: 'abort' });
    assert.deepEqual(base.leftovers(), [], 'abort');
  });
});

test('a non-zero exit of the guest is error even with a valid recording', () =>
  withCall(async ({ ws, standIn, callPath }) => {
    const result = await callPath(options(ws, standIn, { env: standIn.env({ exit: 3 }) }));
    assert.equal(result.state, 'error');
    assert.equal(result.reason, 'non-zero exit code 3');
  }));

test('exit 0 with no run record is no_answer, proof record missing', () =>
  withCall(async ({ ws, standIn, callPath }) => {
    const result = await callPath(options(ws, standIn, { env: standIn.env({ record: null }) }));
    assert.equal(result.state, 'no_answer');
    assert.equal(result.reason, 'proof record missing');
    assert.equal(result.exportText, '');
  }));

test('a run record that is not a regular file (here a folder) is no run record: no_answer', () =>
  withCall(async ({ ws, standIn, callPath }) => {
    const env = { ...standIn.env({ record: null }), MQ_VIBE_EXPORT_AS_DIR: '1' };
    const result = await callPath(options(ws, standIn, { env }));
    assert.equal(result.state, 'no_answer');
    assert.equal(result.reason, 'proof record missing');
    assert.equal(result.exportText, '');
  }));

test('effective settings in the run record that differ from the recipe: error, no verdict', () =>
  withCall(async ({ ws, standIn, callPath }) => {
    const record = deriveExport((o) => { o.config.enabled_tools = ['read_file', 'bash']; });
    const result = await callPath(options(ws, standIn, { env: standIn.env({ record }) }));
    assert.equal(result.state, 'error');
    assert.equal(result.verdict, null);
    assert.equal(result.reason, 'effective settings differ: enabled_tools');
  }));

test('the model in the proof is the model of the run record, not the name that was requested', () =>
  withCall(async ({ ws, standIn, callPath }) => {
    const result = await callPath(options(ws, standIn, { model: 'requested-name' }));
    assert.equal(valueAfter(standIn.readLog().argv, '--model'), 'requested-name');
    assert.equal(result.state, 'approved');
    assert.equal(result.proof.model, loadExport().config.active_model);
    assert.notEqual(result.proof.model, 'requested-name');
  }));

test('B8: the session reference of round one is resumed in round two of a plan discussion', () =>
  withCall(async ({ ws, standIn, callPath }) => {
    const plan = { requestText: vibeRequestText({ type: 'plan_discussion' }) };
    const round1 = await callPath(options(ws, standIn, plan));
    assert.ok(!standIn.readLog().argv.includes('--resume'));
    assert.equal(valueAfter(standIn.readLog().argv, '--model'), TEST_MODEL, 'a fresh session passes the model');
    const record = deriveExport((o) => { o.config.active_model = TEST_MODEL; });
    const round2 = await callPath(options(ws, standIn, { ...plan, sessionId: round1.proof.session_id, env: standIn.env({ record }) }));
    const argv = standIn.readLog().argv;
    assert.equal(valueAfter(argv, '--resume'), round1.proof.session_id);
    assert.ok(!argv.includes('--model'), 'a resumed session keeps its model, --model is not passed');
    assert.equal(round2.state, 'approved');
    await callPath(options(ws, standIn, { sessionId: round1.proof.session_id }));
    assert.ok(!standIn.readLog().argv.includes('--resume'), 'a review never resumes');
  }));

/**
 * The list of a resumed session: the entries of round one come again, then those of round two, with
 * their own ids and turn and the references of round two to its own request.
 */
function resumedList(answer) {
  return [...loadStdout(), ...deriveStdout((entries) => {
    for (const entry of entries) {
      entry.id = `round2-${entry.id}`;
      entry.turnId = `round2-${entry.turnId}`;
      if (entry.inputEntryId !== null) entry.inputEntryId = `round2-${entry.inputEntryId}`;
    }
    answerEntry(entries).content = [{ type: 'text', text: answer }];
  })];
}

const resumeOptions = (ws, standIn, record, stdout, echoRequest = true) => options(ws, standIn, {
  requestText: vibeRequestText({ type: 'plan_discussion' }),
  sessionId: RECORDING_SESSION_ID,
  env: standIn.env({ record, stdout, echoRequest }),
});

test('the answer is bound to the request text of this run: a list whose request of the user is another text is no_answer', () =>
  withCall(async ({ ws, standIn, callPath }) => {
    const echoed = await callPath(options(ws, standIn));
    assert.equal(echoed.state, 'approved', 'the stand-in puts the request file into the entry of the user, as the tool does');
    assert.equal(echoed.answer, answerEntry(loadStdout()).content[0].text);
    const other = await callPath(options(ws, standIn, { env: standIn.env({ echoRequest: false }) }));
    assert.equal(other.state, 'no_answer');
    assert.equal(other.verdict, null);
    assert.equal(other.reason, 'the last request of the user is not the request of this run');
    assert.equal(other.answer, undefined);
  }));

/** A fixed wall clock for the call path that reads the two ends of a window in turn, far from the recordings. */
const FIXED_WINDOW = Object.freeze({ startedAtMs: Date.parse('2030-01-01T00:00:00Z'), endedAtMs: Date.parse('2030-01-01T00:00:10Z') });
const fixedClock = () => {
  let reads = 0;
  return () => {
    reads += 1;
    return reads % 2 === 1 ? FIXED_WINDOW.startedAtMs : FIXED_WINDOW.endedAtMs;
  };
};

test('the same request with a complete old pair of output list and run record, through the call path with a fixed clock that the stand-in stamps as well: no_answer', () =>
  withCall(async ({ ws, standIn, base }) => {
    // No wall clock of the computer: the call path reads a fixed clock, and the stand-in stamps a
    // time on that same clock, so that a clock that jumps under load cannot change the result.
    const fixed = () => standInCallPath({ tmpDir: base.tmpDir, wallNow: fixedClock() });
    const plan = { requestText: vibeRequestText({ type: 'plan_discussion' }), sessionId: RECORDING_SESSION_ID };
    const record = deriveExport((o) => { o.config.active_model = TEST_MODEL; });
    // The old pair: the recorded list (its request is the request of this run) and its own run record.
    const old = await fixed()(options(ws, standIn, { ...plan, env: standIn.env({ record }) }));
    assert.equal(old.state, 'no_answer');
    assert.equal(old.verdict, null);
    assert.equal(old.reason, 'run record lies outside the time of this call');
    assert.equal(old.answer, undefined);
    // The same call where the stand-in writes the times of its own run on the same clock: approved.
    const fresh = await fixed()(options(ws, standIn, { ...plan, env: standIn.env({ record, stamp: true, clockMs: FIXED_WINDOW.startedAtMs + 1000 }) }));
    assert.equal(fresh.state, 'approved', fresh.reason);
    const started = Date.parse(JSON.parse(fresh.exportText).started_at);
    assert.ok(fresh.callWindow.startedAtMs <= started && started <= fresh.callWindow.endedAtMs, 'the run record lies within the call window');
  }));

test('two overlapping calls with the same request: the complete pair of output list and run record of one is no answer for the other', () =>
  withCall(async ({ ws, standIn, callPath }) => {
    // Both calls have the same window (the clock of the stand-in call path), the same request and the
    // same session; only the fresh reference of each call differs.
    const b = await callPath(options(ws, standIn));
    assert.equal(b.state, 'approved', b.reason);
    assert.ok(b.requestText.includes(CALL_REFERENCE_PREFIX), 'the request of the call carries its reference');
    const a = await callPath(options(ws, standIn, { env: standIn.env({ stdout: b.stdout, record: b.exportText }) }));
    assert.notEqual(a.requestText, b.requestText, 'each call has its own reference');
    assert.equal(a.state, 'no_answer');
    assert.equal(a.verdict, null);
    assert.equal(a.reason, 'the last request of the user is not the request of this run');
    assert.equal(a.answer, undefined);
    const reference = (text) => text.split('\n').filter((line) => line.startsWith(CALL_REFERENCE_PREFIX));
    assert.equal(reference(b.requestText).length, 1, 'one reference line');
    assert.match(reference(b.requestText)[0], /^Call reference \(ignore this line\): [0-9a-f]{32}$/);
  }));

test('a question with a lone surrogate: the request file holds its UTF-8 bytes, and the answer is bound to the text those bytes decode to', () =>
  withCall(async ({ ws, standIn, callPath }) => {
    const requestText = vibeRequestText({ question: 'Is the change \ud800 correct?' });
    assert.ok(requestText.includes('\\ud800'), 'the request file carries the lone surrogate as a JSON escape');
    const result = await callPath(options(ws, standIn, { requestText }));
    assert.ok(standIn.readLog().prompt.includes('Is the change � correct?'), 'the request file, as the guest reads it, holds the replacement character');
    assert.equal(result.state, 'approved', result.reason);
    assert.ok(result.requestText.includes('�') && !result.requestText.includes('\ud800'), 'the request of the run is the decoded text of the file');
  }));

test('a resumed session whose list holds only round one (the same session, no new request): no_answer', () =>
  withCall(async ({ ws, standIn, callPath }) => {
    const record = deriveExport((o) => { o.config.active_model = TEST_MODEL; });
    const result = await callPath(resumeOptions(ws, standIn, record, loadStdout(), false));
    assert.equal(result.state, 'no_answer');
    assert.equal(result.reason, 'the last request of the user is not the request of this run');
  }));

test('a resumed session whose run record names another session than the one asked for: error, no verdict', () =>
  withCall(async ({ ws, standIn, callPath }) => {
    const record = deriveExport((o) => { o.config.active_model = TEST_MODEL; });
    const asked = { ...resumeOptions(ws, standIn, record, resumedList('Fine.\n\nVERDICT: APPROVED')), sessionId: 'session-of-another-run' };
    const result = await callPath(asked);
    assert.equal(valueAfter(standIn.readLog().argv, '--resume'), 'session-of-another-run');
    assert.equal(result.state, 'error');
    assert.equal(result.verdict, null);
    assert.equal(result.reason, 'resumed session has another session id');
  }));

test('a resumed session answered by the model that was asked for is evaluated', () =>
  withCall(async ({ ws, standIn, callPath }) => {
    const record = deriveExport((o) => { o.config.active_model = TEST_MODEL; });
    const result = await callPath(resumeOptions(ws, standIn, record, resumedList('Round two is fine.\n\nVERDICT: REVISE')));
    assert.equal(result.state, 'revise');
    assert.equal(result.proof.model, TEST_MODEL);
  }));

test('a second continuation of the same session while the first runs is refused before anything starts', () =>
  withCall(async ({ ws, standIn, base, callPath }) => {
    const record = deriveExport((o) => { o.config.active_model = TEST_MODEL; });
    const stdout = resumedList('Round two is fine.\n\nVERDICT: REVISE');
    const resumed = (env) => ({ ...resumeOptions(ws, standIn, record, stdout), env });
    const counters = startCounters();
    // Ordered by events: the first guest waits until the test lets it answer.
    const first = callPath(resumed(standIn.env({ record, stdout, mode: 'await-go' })));
    await waitForFile(standIn.files.ready);
    const leftBefore = base.leftovers().length;
    const second = await callPath(resumed(standIn.env({ record, stdout })));
    assert.equal(second.state, 'error');
    assert.equal(second.verdict, null);
    assert.equal(second.reason, 'another call continues this session at the same time');
    assert.equal(second.started, false);
    assert.equal(base.leftovers().length, leftBefore, 'the refused call made no scratch folder');
    const other = await callPath({ ...resumed(standIn.env({ record, stdout })), sessionId: 'session-of-another-run' });
    assert.notEqual(other.reason, 'another call continues this session at the same time', 'another session is not held up');
    fs.writeFileSync(standIn.files.go, 'go');
    assert.equal((await first).state, 'revise');
    assert.equal(counters.delta().guest, 2, 'the first call and the call of the other session started, the refused one not');
  }));

test('the session is free again after a continuation has ended, also after an error', () =>
  withCall(async ({ ws, standIn, callPath }) => {
    const record = deriveExport((o) => { o.config.active_model = TEST_MODEL; });
    const stdout = resumedList('Round two is fine.\n\nVERDICT: REVISE');
    const resumed = (env) => ({ ...resumeOptions(ws, standIn, record, stdout), env });
    assert.equal((await callPath(resumed(standIn.env({ record, stdout, exit: 3 })))).reason, 'non-zero exit code 3');
    assert.equal((await callPath(resumed(standIn.env({ record, stdout })))).state, 'revise');
    assert.equal((await callPath(resumed(standIn.env({ record, stdout })))).state, 'revise');
  }));

test('a resumed session answered by another model than the one asked for: error, no verdict', () =>
  withCall(async ({ ws, standIn, callPath }) => {
    const result = await callPath(resumeOptions(ws, standIn, loadExport(), resumedList('Fine.\n\nVERDICT: APPROVED')));
    assert.notEqual(loadExport().config.active_model, TEST_MODEL);
    assert.equal(result.state, 'error');
    assert.equal(result.exit, RESULT_STATES.error);
    assert.equal(result.verdict, null);
    assert.equal(result.reason, 'resumed session answered with another model');
  }));

test('default model: a fresh call without the option model passes --model zai-glm-5-3-flash to the stand-in program', () =>
  withCall(async ({ ws, standIn, callPath }) => {
    const opts = options(ws, standIn);
    delete opts.model;
    assert.equal((await callPath(opts)).state, 'approved');
    assert.equal(valueAfter(standIn.readLog().argv, '--model'), 'zai-glm-5-3-flash');
  }));

test('default model: a resumed session without the option model is compared with the default model: another model in the run record is error, the default model gives the verdict', () =>
  withCall(async ({ ws, standIn, callPath }) => {
    const stdout = resumedList('Fine.\n\nVERDICT: APPROVED');
    const withoutModel = (record) => {
      const opts = resumeOptions(ws, standIn, record, stdout);
      delete opts.model;
      return opts;
    };
    const other = await callPath(withoutModel(deriveExport((o) => { o.config.active_model = TEST_MODEL; })));
    assert.equal(other.state, 'error');
    assert.equal(other.verdict, null);
    assert.equal(other.reason, 'resumed session answered with another model');
    assert.ok(!standIn.readLog().argv.includes('--model'), 'a resumed session gets no --model');
    const same = await callPath(withoutModel(deriveExport((o) => { o.config.active_model = 'zai-glm-5-3-flash'; })));
    assert.equal(same.state, 'approved', same.reason);
  }));

test('a resumed session whose run record names no model: error, no verdict', () =>
  withCall(async ({ ws, standIn, callPath }) => {
    const record = deriveExport((o) => { delete o.config.active_model; });
    const result = await callPath(resumeOptions(ws, standIn, record, resumedList('Fine.\n\nVERDICT: APPROVED')));
    assert.equal(result.state, 'error');
    assert.equal(result.reason, 'resumed session answered with another model');
  }));

test('a fresh session is not compared with the requested model (not measured), also a review that is given a session reference', () =>
  withCall(async ({ ws, standIn, callPath }) => {
    assert.equal((await callPath(options(ws, standIn, { model: 'requested-name' }))).state, 'approved');
    assert.equal((await callPath(options(ws, standIn, { model: 'requested-name', sessionId: 'session-1' }))).state, 'approved');
  }));

test('a resumed list holds the entries of earlier rounds: only the last assistant message counts, a valid verdict line of round one does not', () =>
  withCall(async ({ ws, standIn, callPath }) => {
    const record = deriveExport((o) => { o.config.active_model = TEST_MODEL; });
    const list = resumedList('Round two ends without a verdict line.');
    assert.ok(list.filter((entry) => entry.type === 'message' && entry.role === 'assistant').length === 2);
    assert.ok(list.some((entry) => entry.role === 'assistant' && entry.content[0].text.endsWith('VERDICT: APPROVED')), 'round one has a valid verdict line');
    const result = await callPath(resumeOptions(ws, standIn, record, list));
    assert.equal(result.state, 'no_answer');
    assert.equal(result.reason, 'no verdict line');
    assert.equal(result.verdict, null);
  }));

// ---------------------------------------------------------------------------------------------
// B4

test('B4: a path outside the workspace is refused before the call, the start counter stays at zero, no scratch folder', () =>
  withCall(async ({ ws, standIn, base, callPath }) => {
    const counters = startCounters();
    const outside = path.join(ws.outside, 'secret.txt');
    const result = await callPath(options(ws, standIn, { requestText: vibeRequestText({ paths: [outside] }) }));
    assert.deepEqual(counters.delta(), { guest: 0 });
    assert.equal(result.state, 'error');
    assert.equal(result.exit, RESULT_STATES.error);
    assert.equal(result.started, false);
    assert.equal(result.reason, 'request refused: paths[0]: resolves outside the workspace root');
    assert.equal(fs.existsSync(standIn.files.starts), false, 'the stand-in never ran');
    assert.deepEqual(base.leftovers(), []);
  }));

test('B4: the same call with a valid path inside raises the start counter to one', () =>
  withCall(async ({ ws, standIn, callPath }) => {
    const counters = startCounters();
    const result = await callPath(options(ws, standIn, { requestText: vibeRequestText({ paths: ['a.txt'] }) }));
    const delta = counters.delta();
    assert.deepEqual(delta, { guest: 1 }, `MEASURED guest=${delta.guest} input=B4-valid-inside-path`);
    assert.equal(result.started, true);
    assert.equal(result.state, 'approved');
    assert.equal(standIn.readStarts().length, 1);
  }));

test('B4: a link inside that points outside is refused before the call', (t) =>
  withCall(async ({ ws, standIn, callPath }) => {
    if (!tryLink(t, path.join(ws.outside, 'secret.txt'), path.join(ws.root, 'link.txt'), 'file')) return;
    const counters = startCounters();
    const result = await callPath(options(ws, standIn, { requestText: vibeRequestText({ paths: ['link.txt'] }) }));
    assert.deepEqual(counters.delta(), { guest: 0 });
    assert.equal(result.state, 'error');
    assert.equal(result.started, false);
    // A link of the reviewed folder is refused by the Vibe entry, whatever its target, before the
    // shared check follows it.
    assert.equal(result.reason, 'request refused: paths[0]: passes through a link of the reviewed folder; links are not followed, name the real path');
  }));

test('a request for another tool or an unknown field is refused before the call', () =>
  withCall(async ({ ws, standIn, base, callPath }) => {
    const counters = startCounters();
    const other = await callPath(options(ws, standIn, { requestText: vibeRequestText({ tool: 'codex' }) }));
    assert.equal(other.reason, 'request is for another tool');
    const claude = await callPath(options(ws, standIn, { requestText: vibeRequestText({ tool: 'claude' }) }));
    assert.equal(claude.reason, 'request is for another tool');
    const extra = await callPath(options(ws, standIn, { requestText: JSON.stringify({ type: 'review', tool: 'vibe', question: 'q', paths: ['a.txt'], root: '/' }) }));
    assert.equal(extra.reason, 'request refused: root: unknown field');
    assert.deepEqual(counters.delta(), { guest: 0 });
    assert.deepEqual(base.leftovers(), []);
  }));

test('the scratch folder inside the workspace is refused, and a scratch folder that is not available too, nothing starts', async () => {
  const ws = makeWorkspace();
  const standIn = makeStandIn();
  try {
    const counters = startCounters();
    const root = fs.realpathSync.native(ws.root);
    const inside = standInCallPath({ tmpDir: () => root });
    const result = await inside(options(ws, standIn));
    assert.equal(result.state, 'error');
    assert.equal(result.started, false);
    assert.equal(result.reason, 'scratch folder lies inside the workspace root');
    assert.deepEqual(fs.readdirSync(root).sort(), ['a.txt', 'b.txt', 'src'], 'nothing was created in the workspace');
    const deeper = standInCallPath({ tmpDir: () => path.join(root, 'src') });
    assert.equal((await deeper(options(ws, standIn))).reason, 'scratch folder lies inside the workspace root');
    const missing = standInCallPath({ tmpDir: () => path.join(ws.base, 'does-not-exist') });
    assert.equal((await missing(options(ws, standIn))).reason, 'scratch folder not available');
    assert.deepEqual(counters.delta(), { guest: 0 });
  } finally {
    standIn.cleanup();
    ws.cleanup();
  }
});

test('bad options give a result, never a throw', async () => {
  for (const bad of [undefined, null, 5, {}]) {
    const result = await callVibe(bad);
    assert.equal(result.state, 'error');
    assert.equal(result.started, false);
  }
});

// ---------------------------------------------------------------------------------------------
// B5

test('B5: a time limit with no output at all ends in error without a verdict, and the guest is gone', () =>
  withCall(async ({ ws, standIn, callPath }) => {
    const result = await within(callPath(options(ws, standIn, { timeoutMs: 3000, env: standIn.env({ mode: 'hang', stdout: '', record: null }) })), 3000 + 6000, { ready: standIn.files.ready, label: 'B5 time limit' });
    assert.equal(result.state, 'error');
    assert.equal(result.exit, RESULT_STATES.error);
    assert.equal(result.verdict, null);
    assert.equal(result.reason, 'time limit reached, no verdict');
    assert.equal(result.stdout, '');
    assert.equal(result.exportText, '');
    assert.equal(processExists(Number(fs.readFileSync(standIn.files.ready, 'utf8'))), false);
  }));

test('B5: a time limit with a complete run record written but no output is still error, no verdict', () =>
  withCall(async ({ ws, standIn, callPath }) => {
    const result = await within(callPath(options(ws, standIn, { timeoutMs: 3000, env: standIn.env({ mode: 'hang' }) })), 3000 + 6000, { ready: standIn.files.ready, label: 'B5 time limit' });
    assert.equal(result.state, 'error');
    assert.equal(result.verdict, null);
    assert.equal(result.reason, 'time limit reached, no verdict');
    assert.deepEqual(JSON.parse(result.exportText), loadExport(), 'the run record is kept');
  }));

test('B5: a time limit after a complete valid answer and run record were already written is still error, no verdict', () =>
  withCall(async ({ ws, standIn, callPath }) => {
    const result = await within(callPath(options(ws, standIn, { timeoutMs: 4000, env: standIn.env({ mode: 'output-then-hang' }) })), 4000 + 6000, { ready: standIn.files.ready, label: 'B5 time limit' });
    assert.ok(result.stdout.includes('VERDICT: APPROVED'), 'the answer had arrived before the limit');
    assert.equal(result.state, 'error');
    assert.equal(result.verdict, null);
    assert.equal(result.reason, 'time limit reached, no verdict');
  }));

test('B5: a guest ended by the caller while running (no output) is error, no verdict', () =>
  withCall(async ({ ws, standIn, callPath }) => {
    const controller = new AbortController();
    const pending = callPath(options(ws, standIn, { signal: controller.signal, timeoutMs: 120000, env: standIn.env({ mode: 'hang', stdout: '', record: null }) }));
    const pid = Number(await waitForFile(standIn.files.ready));
    assert.equal(processExists(pid), true, 'the guest is running');
    controller.abort();
    const result = await within(pending, 8000, { ready: standIn.files.ready, label: 'B5 abort' });
    assert.equal(result.state, 'error');
    assert.equal(result.verdict, null);
    assert.equal(result.reason, 'guest ended by the caller, no verdict');
    assert.equal(processExists(pid), false, 'the guest process is gone');
  }));

test('B5: a guest ended by the caller after a complete valid answer arrived is still error', () =>
  withCall(async ({ ws, standIn, callPath }) => {
    const controller = new AbortController();
    const pending = callPath(options(ws, standIn, { signal: controller.signal, timeoutMs: 120000, env: standIn.env({ mode: 'output-then-hang' }) }));
    await waitForFile(standIn.files.ready);
    controller.abort();
    const result = await within(pending, 8000, { ready: standIn.files.ready, label: 'B5 abort' });
    assert.ok(result.stdout.includes('VERDICT: APPROVED'));
    assert.equal(result.state, 'error');
    assert.equal(result.verdict, null);
    assert.equal(result.reason, 'guest ended by the caller, no verdict');
  }));

test('B5: a signal that is already aborted never starts the guest', () =>
  withCall(async ({ ws, standIn, base, callPath }) => {
    const counters = startCounters();
    const controller = new AbortController();
    controller.abort();
    const result = await callPath(options(ws, standIn, { signal: controller.signal }));
    assert.deepEqual(counters.delta(), { guest: 0 });
    assert.equal(result.state, 'error');
    assert.equal(result.started, false);
    assert.equal(result.reason, 'guest ended by the caller, no verdict');
    assert.equal(result.hostEnded, true, 'the abort seen before the start is an end by the host');
    assert.deepEqual(base.leftovers(), []);
  }));

test('B5: one deadline for the whole call: a deadline that runs out after the guest ended and before the return is the time limit error, never approved', () =>
  withCall(async ({ ws, standIn, base }) => {
    const timeoutMs = 20000;
    const counters = startCounters();
    // The injected clock stands still until the guest has started, then the whole limit is used up.
    const callPath = standInCallPath({ tmpDir: base.tmpDir, now: () => (counters.delta().guest > 0 ? timeoutMs : 0) });
    const result = await callPath(options(ws, standIn, { timeoutMs }));
    assert.deepEqual(counters.delta(), { guest: 1 });
    assert.equal(result.state, 'error');
    assert.equal(result.exit, RESULT_STATES.error);
    assert.equal(result.verdict, null);
    assert.equal(result.reason, 'time limit reached, no verdict');
    assert.equal(result.started, true);
    assert.ok(result.stdout.includes('VERDICT: APPROVED'), 'the output is kept');
    assert.ok(result.exportText.includes('"vibe_version"'), 'the run record is kept');
  }));

test('B5: the same call with time left is approved (the injected clock alone changes nothing)', () =>
  withCall(async ({ ws, standIn, base }) => {
    const timeoutMs = 20000;
    const counters = startCounters();
    const callPath = standInCallPath({ tmpDir: base.tmpDir, now: () => (counters.delta().guest > 0 ? timeoutMs - 1 : 0) });
    assert.equal((await callPath(options(ws, standIn, { timeoutMs }))).state, 'approved');
  }));

test('B5: the guest gets the remaining time of the deadline, not the whole limit', () =>
  withCall(async ({ ws, standIn, base }) => {
    // The clock has already used 4000 ms of 5000 ms when the guest is started, so the guest gets
    // 1000 ms. The stand-in needs 3000 ms: below the whole limit, above what is left.
    const timeoutMs = 5000;
    let reads = 0;
    const callPath = standInCallPath({ tmpDir: base.tmpDir, now: () => { reads += 1; return reads === 1 ? 0 : 4000; } });
    const result = await callPath(options(ws, standIn, { timeoutMs, env: standIn.env({ mode: 'delay', delayMs: 3000 }) }));
    assert.equal(result.state, 'error');
    assert.equal(result.reason, 'time limit reached, no verdict');
    assert.equal(result.started, true);
  }));

test('B5: the time limit is required from the caller, and a bad one starts nothing', () =>
  withCall(async ({ ws, standIn, callPath }) => {
    const counters = startCounters();
    for (const bad of [undefined, 0, -1, NaN, Infinity, '1000', 2147483648]) {
      const result = await callPath(options(ws, standIn, { timeoutMs: bad }));
      assert.equal(result.state, 'error', String(bad));
      assert.equal(result.started, false, String(bad));
      assert.equal(result.reason, 'time limit missing or invalid', String(bad));
    }
    assert.deepEqual(counters.delta(), { guest: 0 });
  }));

test('a program that cannot be started is error with a fixed reason', async () => {
  const ws = makeWorkspace();
  const standIn = makeStandIn();
  const base = scratchBase();
  try {
    const missing = path.join(standIn.dir, 'does-not-exist');
    const callMissing = createCallPath({ resolve: () => ({ ok: true, command: missing, leadingArgs: [], via: 'program' }), tmpDir: base.tmpDir });
    const counters = startCounters();
    const result = await callMissing(options(ws, standIn));
    assert.deepEqual(counters.delta(), { guest: 1 }, 'the start was tried once');
    assert.equal(result.state, 'error');
    assert.equal(result.reason, 'guest process could not be started');
    assert.deepEqual(base.leftovers(), []);
  } finally {
    base.cleanup();
    standIn.cleanup();
    ws.cleanup();
  }
});

async function ignoreTermRun() {
  const ws = makeWorkspace();
  const standIn = makeStandIn();
  try {
    const timeoutMs = 3000;
    const started = performance.now();
    const result = await within(standInCallPath()(options(ws, standIn, { timeoutMs, env: standIn.env({ mode: 'ignore-term' }) })), timeoutMs + KILL_GRACE_MS + 6000, { ready: standIn.files.ready, label: 'B5 forced termination' });
    const elapsed = performance.now() - started;
    assert.equal(result.state, 'error');
    assert.equal(result.verdict, null);
    assert.equal(result.reason, 'time limit reached, no verdict');
    assert.ok(elapsed < timeoutMs + KILL_GRACE_MS + 5000, `returned after ${elapsed} ms`);
    const pid = Number(fs.readFileSync(standIn.files.ready, 'utf8'));
    for (let i = 0; i < 100 && processExists(pid); i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(processExists(pid), false, 'the guest process is gone');
    return fs.existsSync(standIn.files.term);
  } finally {
    standIn.cleanup();
    ws.cleanup();
  }
}

test('B5: a guest that ignores the termination signal is forced down and the result is the time limit error', async () => {
  await ignoreTermRun();
});

test('B5 (not on Windows): the termination signal reached the guest, was ignored, and the guest was forced down', async (t) => {
  if (process.platform === 'win32') {
    t.skip('on Windows a termination always ends the process, no signal can be ignored');
    return;
  }
  assert.equal(await ignoreTermRun(), true, 'the stand-in saw and ignored SIGTERM');
});

// ---------------------------------------------------------------------------------------------
// Resolver through the call path

test('an unreachable tool is skipped with a reason, and no process starts', async () => {
  const ws = makeWorkspace();
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-empty-'));
  const base = scratchBase();
  try {
    const counters = startCounters();
    const callPath = createCallPath({ resolve: resolveVibe, tmpDir: base.tmpDir });
    const result = await callPath({ requestText: vibeRequestText(), root: ws.root, model: TEST_MODEL, timeoutMs: 1000, maxTurns: 5, env: { PATH: empty, Path: empty } });
    assert.deepEqual(counters.delta(), { guest: 0 });
    assert.equal(result.state, 'skipped');
    assert.equal(result.exit, RESULT_STATES.skipped);
    assert.equal(result.started, false);
    assert.equal(result.reason, 'vibe not found on the search path');
    assert.deepEqual(base.leftovers(), []);
  } finally {
    base.cleanup();
    fs.rmSync(empty, { recursive: true, force: true });
    ws.cleanup();
  }
});

test('a program of the tool name inside the reviewed workspace, first on the search path, is never started', async () => {
  const ws = makeWorkspace();
  try {
    fs.writeFileSync(path.join(ws.root, process.platform === 'win32' ? 'vibe.exe' : 'vibe'), 'x');
    const callPath = createCallPath({ resolve: resolveVibe });
    const counters = startCounters();
    const result = await callPath({ requestText: vibeRequestText(), root: ws.root, model: TEST_MODEL, timeoutMs: 5000, maxTurns: 5, env: { PATH: ws.root, Path: ws.root } });
    assert.deepEqual(counters.delta(), { guest: 0 }, 'the workspace program was not started');
    assert.equal(result.state, 'skipped');
    assert.equal(result.reason, 'vibe not found on the search path');
  } finally {
    ws.cleanup();
  }
});

// ---------------------------------------------------------------------------------------------
// The public entry: options

const withEmptyDir = async (fn) => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-empty-'));
  const ws = makeWorkspace();
  try {
    await fn({ empty, ws, unreachable: { PATH: empty, Path: empty } });
  } finally {
    fs.rmSync(empty, { recursive: true, force: true });
    ws.cleanup();
  }
};

const publicBase = (ws, env) => ({ requestText: vibeRequestText(), root: ws.root, model: TEST_MODEL, timeoutMs: 1000, maxTurns: 5, env });

test('public call: a program option and a version option are refused as unknown, nothing starts', () =>
  withEmptyDir(async ({ ws, unreachable }) => {
    const counters = startCounters();
    for (const key of ['program', 'version', 'timeLimit', 'trust', 'tools']) {
      const result = await callVibe({ ...publicBase(ws, unreachable), [key]: standInProgram() });
      assert.equal(result.state, 'error', key);
      assert.equal(result.started, false, key);
      assert.equal(result.reason, 'unknown option', key);
    }
    assert.deepEqual(counters.delta(), { guest: 0 });
  }));

test('a non-enumerable own program option is refused as unknown, its value is never read', () =>
  withEmptyDir(async ({ ws, unreachable }) => {
    let read = false;
    const opts = publicBase(ws, unreachable);
    Object.defineProperty(opts, 'program', { enumerable: false, get() { read = true; return standInProgram(); } });
    const result = await callVibe(opts);
    assert.equal(result.reason, 'unknown option');
    assert.equal(read, false, 'the value of the unknown option is not read');
  }));

test('an own symbol key is refused as unknown option', () =>
  withEmptyDir(async ({ ws, unreachable }) => {
    const result = await callVibe({ ...publicBase(ws, unreachable), [Symbol('program')]: standInProgram() });
    assert.equal(result.reason, 'unknown option');
  }));

test('a public call without env uses the running process environment (child process with an empty search path)', () =>
  withEmptyDir(async ({ empty, ws }) => {
    const entry = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'tools', 'vibe', 'call.mjs')).href;
    const code = [
      `import { callVibe } from ${JSON.stringify(entry)};`,
      `const r = await callVibe({ requestText: ${JSON.stringify(vibeRequestText())}, root: ${JSON.stringify(ws.root)}, model: 'm', timeoutMs: 1000, maxTurns: 5 });`,
      'process.stdout.write(JSON.stringify({ state: r.state, reason: r.reason, started: r.started }));',
    ].join('\n');
    const env = { PATH: empty };
    if (process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', code], { env, encoding: 'utf8', timeout: 30000 });
    assert.equal(run.status, 0, run.stderr);
    // `no search path in the environment` would mean the fallback did not use the process
    // environment; the empty folder on the search path gives `not found`.
    assert.deepEqual(JSON.parse(run.stdout), { state: 'skipped', reason: 'vibe not found on the search path', started: false });
  }));

test('options checked before the tool is resolved (steps 1 to 3): missing / wrong type / empty text', () =>
  withEmptyDir(async ({ ws, unreachable }) => {
    const counters = startCounters();
    const base = () => publicBase(ws, unreachable);
    const without = (key) => {
      const opts = base();
      delete opts[key];
      return opts;
    };
    const wrongRoot = 'request refused: root: workspace root must be a non-empty path';
    const rows = [
      ['requestText missing', without('requestText'), 'request refused: request: must be text or bytes'],
      ['requestText wrong type', { ...base(), requestText: 5 }, 'request refused: request: must be text or bytes'],
      ['root missing', without('root'), wrongRoot],
      ['root wrong type', { ...base(), root: 5 }, wrongRoot],
      ['root empty text', { ...base(), root: '' }, wrongRoot],
      ['env wrong type', { ...base(), env: 5 }, 'environment invalid'],
      ['env empty text', { ...base(), env: '' }, 'environment invalid'],
      ['timeoutMs missing', without('timeoutMs'), 'time limit missing or invalid'],
      ['timeoutMs wrong type', { ...base(), timeoutMs: '1000' }, 'time limit missing or invalid'],
      ['timeoutMs empty text', { ...base(), timeoutMs: '' }, 'time limit missing or invalid'],
      ['signal wrong type', { ...base(), signal: {} }, 'abort signal invalid'],
      ['signal empty text', { ...base(), signal: '' }, 'abort signal invalid'],
      ['signal null', { ...base(), signal: null }, 'abort signal invalid'],
    ];
    for (const [name, opts, reason] of rows) {
      const result = await callVibe(opts);
      assert.equal(result.state, 'error', name);
      assert.equal(result.started, false, name);
      assert.equal(result.reason, reason, name);
    }
    const empty = await callVibe({ ...base(), requestText: '' });
    assert.ok(empty.reason.startsWith('request refused: request: invalid JSON'), 'requestText empty text');
    // The recipe options are checked after the tool is resolved: with the tool unreachable the
    // call ends as skipped at step 4, whatever the recipe options are.
    assert.equal((await callVibe(without('model'))).state, 'skipped', 'model missing, tool unreachable');
    assert.equal((await callVibe({ ...base(), model: 5 })).state, 'skipped', 'model wrong type, tool unreachable');
    assert.deepEqual(counters.delta(), { guest: 0 });
  }));

test('call path: recipe options (step 5), missing / wrong type / empty text, nothing starts and nothing is left behind', () =>
  withCall(async ({ ws, standIn, base, callPath }) => {
    const baseOptions = () => options(ws, standIn);
    const without = (key) => {
      const opts = baseOptions();
      delete opts[key];
      return opts;
    };
    const plan = () => ({ ...baseOptions(), requestText: vibeRequestText({ type: 'plan_discussion' }) });
    const counters = startCounters();
    const rows = [
      ['maxTurns missing', without('maxTurns'), 'max turns must be a positive whole number'],
      ['maxTurns wrong type', { ...baseOptions(), maxTurns: '5' }, 'max turns must be a positive whole number'],
      ['maxTurns empty text', { ...baseOptions(), maxTurns: '' }, 'max turns must be a positive whole number'],
      ['model wrong type', { ...baseOptions(), model: 5 }, 'model must be a plain name'],
      ['model empty text', { ...baseOptions(), model: '' }, 'model must be a plain name'],
      ['sessionId wrong type', { ...plan(), sessionId: 5 }, 'session reference must be a plain token'],
      ['sessionId empty text', { ...plan(), sessionId: '' }, 'session reference must be a plain token'],
    ];
    for (const [name, opts, reason] of rows) {
      const result = await callPath(opts);
      assert.deepEqual(counters.delta(), { guest: 0 }, name);
      assert.equal(result.state, 'error', name);
      assert.equal(result.started, false, name);
      assert.equal(result.reason, reason, name);
      assert.deepEqual(base.leftovers(), [], name);
    }
    assert.equal((await callPath(baseOptions())).state, 'approved', 'signal missing is fine');
    assert.equal((await callPath(plan())).state, 'approved', 'sessionId missing: fresh session');
  }));

test('every option is read exactly once', () =>
  withCall(async ({ ws, standIn, callPath }) => {
    const values = {
      requestText: vibeRequestText(),
      root: ws.root,
      model: TEST_MODEL,
      sessionId: 'session-1',
      timeoutMs: 20000,
      maxTurns: 5,
      signal: new AbortController().signal,
      env: standIn.env(),
    };
    const counts = {};
    const opts = {};
    for (const [key, value] of Object.entries(values)) {
      counts[key] = 0;
      Object.defineProperty(opts, key, { enumerable: true, get() { counts[key] += 1; return value; } });
    }
    const result = await callPath(opts);
    const measured = Object.keys(values).map((key) => `MEASURED reads ${key}=${counts[key]}`).join(' ');
    for (const key of Object.keys(values)) assert.equal(counts[key], 1, `${key} read once; ${measured}`);
    assert.equal(result.state, 'approved');
  }));

test('an environment getter that aborts the caller while it is read: error, ended by the caller', () =>
  withCall(async ({ ws, standIn, callPath }) => {
    const controller = new AbortController();
    const env = { ...standIn.env() };
    Object.defineProperty(env, 'MQ_TRIGGER', { enumerable: true, get() { controller.abort(); return 'x'; } });
    const counters = startCounters();
    const result = await callPath({ requestText: vibeRequestText(), root: ws.root, model: TEST_MODEL, timeoutMs: 20000, maxTurns: 5, env, signal: controller.signal });
    assert.deepEqual(counters.delta(), { guest: 0 });
    assert.equal(result.state, 'error');
    assert.equal(result.reason, 'guest ended by the caller, no verdict');
  }));

test('an environment getter that answers differently on a second read cannot change the program', async () => {
  const ws = makeWorkspace();
  const first = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-first-'));
  const second = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-second-'));
  try {
    fs.writeFileSync(path.join(first, 'vibe.exe'), 'x');
    fs.writeFileSync(path.join(second, 'vibe.exe'), 'x');
    let reads = 0;
    const env = {};
    Object.defineProperty(env, 'PATH', { enumerable: true, get() { reads += 1; return reads === 1 ? first : second; } });
    let seen;
    const callPath = createCallPath({
      resolve: (input) => {
        seen = resolveVibe({ ...input, platform: 'win32' });
        return { ok: false, state: 'skipped', exit: RESULT_STATES.skipped, reason: 'stop here, the program is not started' };
      },
    });
    const result = await callPath({ requestText: vibeRequestText(), root: ws.root, model: TEST_MODEL, timeoutMs: 20000, maxTurns: 5, env });
    assert.equal(result.state, 'skipped');
    assert.equal(reads, 1, 'the search path is read once');
    assert.equal(seen.command, fs.realpathSync.native(path.join(first, 'vibe.exe')));
  } finally {
    fs.rmSync(first, { recursive: true, force: true });
    fs.rmSync(second, { recursive: true, force: true });
    ws.cleanup();
  }
});
