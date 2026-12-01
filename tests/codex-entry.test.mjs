// The public entry `callCodex` and the shared call path: option handling, no option for a program or
// a version, one read per input, and the options table of tools/codex/README.md. No model tool is
// ever started, and the real resolver only ever sees environments without the app program folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { callCodex } from '../tools/codex/call.mjs';
import { CALL_OPTIONS, createCallPath } from '../tools/codex/call-path.mjs';
import { resolveCodex } from '../tools/codex/resolve.mjs';
import { STDOUT_CAPTURE_LIMIT, runGuest } from '../tools/codex/run.mjs';
import { FIXTURE_THREAD_ID, emptyEnv, fixedWallClock, makeRig, makeStandIn, standInCallPath, standInProgram, startCounters, waitForFile, withinControlDeadline } from './codex-helpers.mjs';
import { makeWorkspace } from './helpers.mjs';

const requestText = (over = {}) => JSON.stringify({ type: 'review', tool: 'codex', question: 'Is the change correct?', paths: ['a.txt'], ...over });

const NOT_FOUND = process.platform === 'win32' ? 'codex not found on the search path or in the app program folder' : 'codex locations are measured on Windows only';

function withEmptyDir(fn) {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-empty-'));
  const ws = makeWorkspace();
  return Promise.resolve(fn({ empty, ws, unreachable: emptyEnv(empty) })).finally(() => {
    fs.rmSync(empty, { recursive: true, force: true });
    ws.cleanup();
  });
}

// ---------------------------------------------------------------------------------------------
// The public call accepts no program, no version and no turn limit

test('the options of the call are exactly the documented ones', () => {
  assert.deepEqual([...CALL_OPTIONS].sort(), ['env', 'model', 'requestText', 'root', 'sessionId', 'signal', 'thinking', 'timeoutMs']);
});

test('public call: a program option is refused as unknown, nothing starts', () =>
  withEmptyDir(async ({ ws, unreachable }) => {
    const counters = startCounters();
    const result = await callCodex({ requestText: requestText(), root: ws.root, timeoutMs: 1000, env: unreachable, program: standInProgram() });
    assert.equal(result.state, 'error');
    assert.equal(result.started, false);
    assert.equal(result.reason, 'unknown option');
    assert.deepEqual(counters.delta(), { guest: 0 });
  }));

test('public call: a version option and a turn limit option are refused as unknown', () =>
  withEmptyDir(async ({ ws, unreachable }) => {
    for (const extra of [{ version: '9.9.9' }, { maxTurns: 5 }, { sandbox: 'read-only' }, { args: ['--full-auto'] }]) {
      const result = await callCodex({ requestText: requestText(), root: ws.root, timeoutMs: 1000, env: unreachable, ...extra });
      assert.equal(result.reason, 'unknown option', Object.keys(extra)[0]);
      assert.equal(result.started, false);
    }
  }));

test('a non-enumerable own program option is refused as unknown, its value is never read', () =>
  withEmptyDir(async ({ ws, unreachable }) => {
    const counters = startCounters();
    let read = false;
    const options = { requestText: requestText(), root: ws.root, timeoutMs: 1000, env: unreachable };
    Object.defineProperty(options, 'program', { enumerable: false, get() { read = true; return standInProgram(); } });
    const result = await callCodex(options);
    assert.equal(result.state, 'error');
    assert.equal(result.reason, 'unknown option');
    assert.equal(read, false, 'the value of the unknown option is not read');
    assert.deepEqual(counters.delta(), { guest: 0 });
  }));

test('an own symbol key is refused as unknown option', () =>
  withEmptyDir(async ({ ws, unreachable }) => {
    const options = { requestText: requestText(), root: ws.root, timeoutMs: 1000, env: unreachable, [Symbol('program')]: standInProgram() };
    assert.equal((await callCodex(options)).reason, 'unknown option');
  }));

test('a public call without env uses the running process environment (child process with an empty search path)', () =>
  withEmptyDir(async ({ empty, ws }) => {
    const entry = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'tools', 'codex', 'call.mjs')).href;
    const code = [
      `import { callCodex } from ${JSON.stringify(entry)};`,
      `const r = await callCodex({ requestText: ${JSON.stringify(requestText())}, root: ${JSON.stringify(ws.root)}, timeoutMs: 1000 });`,
      'process.stdout.write(JSON.stringify({ state: r.state, reason: r.reason, started: r.started }));',
    ].join('\n');
    // The child sees an empty search path and no app folder: the real tool cannot be found.
    const env = { PATH: empty };
    if (process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', code], { env, encoding: 'utf8', timeout: 30000 });
    assert.equal(run.status, 0, run.stderr);
    // `workspace root missing`-like reasons would mean the fallback did not use the process environment.
    assert.deepEqual(JSON.parse(run.stdout), { state: 'skipped', reason: NOT_FOUND, started: false });
  }));

test('public call: with the tool unreachable the result is skipped, never a result from another program', () =>
  withEmptyDir(async ({ ws, unreachable }) => {
    const counters = startCounters();
    const result = await callCodex({ requestText: requestText(), root: ws.root, timeoutMs: 1000, env: unreachable });
    assert.equal(result.state, 'skipped');
    assert.equal(result.reason, NOT_FOUND);
    assert.equal(result.started, false);
    assert.deepEqual(counters.delta(), { guest: 0 });
  }));

// ---------------------------------------------------------------------------------------------
// Environment copied once, abort during start

test('an environment getter that aborts the caller while it is read: error, ended by the caller', async () => {
  const rig = makeRig();
  try {
    rig.writeSession();
    const controller = new AbortController();
    const env = { ...rig.env() };
    Object.defineProperty(env, 'MQ_TRIGGER', { enumerable: true, get() { controller.abort(); return 'x'; } });
    const counters = startCounters();
    const result = await standInCallPath()({ requestText: requestText(), root: rig.ws.root, timeoutMs: 20000, env, signal: controller.signal });
    assert.deepEqual(counters.delta(), { guest: 0 });
    assert.equal(result.state, 'error');
    assert.equal(result.reason, 'guest ended by the caller, no verdict');
  } finally {
    rig.cleanup();
  }
});

test('an environment getter that answers differently on a second read cannot change the program', async () => {
  const ws = makeWorkspace();
  const first = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-first-'));
  const second = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-second-'));
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-empty-'));
  try {
    fs.writeFileSync(path.join(first, 'codex.exe'), 'x');
    fs.writeFileSync(path.join(second, 'codex.exe'), 'x');
    let reads = 0;
    const env = { LOCALAPPDATA: empty };
    Object.defineProperty(env, 'PATH', { enumerable: true, get() { reads += 1; return reads === 1 ? first : second; } });
    let seen;
    const callPath = createCallPath({
      resolve: (input) => {
        seen = resolveCodex({ ...input, platform: 'win32' });
        return { ok: false, state: 'skipped', exit: 13, reason: 'resolution only' };
      },
    });
    await callPath({ requestText: requestText(), root: ws.root, timeoutMs: 20000, env });
    assert.equal(reads, 1, 'the search path is read once');
    assert.equal(seen.command, fs.realpathSync.native(path.join(first, 'codex.exe')));
  } finally {
    for (const dir of [first, second, empty]) fs.rmSync(dir, { recursive: true, force: true });
    ws.cleanup();
  }
});

/** The measured argument list for a direct start of the stand-in, with the answer file in `answerDir`. */
const startArgs = (answerDir) => [
  'exec', '--enable', 'prefer_mxc', '--skip-git-repo-check', '--ignore-user-config', '--model', 'm', '--json',
  '-c', 'default_permissions="mqguest"',
  '-c', 'permissions.mqguest.filesystem={":minimal"="read", ":workspace_roots"={"."="read"}}',
  '-o', path.join(answerDir, 'answer.txt'), '-',
];

/** A stand-in, a working directory and an answer folder for direct starts through `runGuest`. */
async function withDirectStart(fn) {
  const standIn = makeStandIn();
  const answer = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-answer-'));
  try {
    return await fn({ standIn, cwd: fs.realpathSync.native(standIn.dir), args: startArgs(answer) });
  } finally {
    fs.rmSync(answer, { recursive: true, force: true });
    standIn.cleanup();
  }
}

test('an abort that arrives while the process is starting ends the guest (no event reaches the listener, the interval reads it)', () =>
  withDirectStart(async ({ standIn, cwd, args }) => {
    const controller = new AbortController();
    let reads = 0;
    // The first read (before the start) says not aborted, every later read says aborted; no abort
    // event is ever sent, so only a read of the state after the start can see it.
    Object.defineProperty(controller.signal, 'aborted', { get() { reads += 1; return reads >= 2; } });
    const run = runGuest({ ...standInProgram(), args, stdin: '', cwd, env: standIn.env({ mode: 'hang' }), timeoutMs: 5000, signal: controller.signal });
    const result = await withinControlDeadline(run, 15000, 'the direct start', standIn.files.ready);
    assert.equal(result.started, true);
    assert.equal(result.ended, 'caller', 'not the time limit of 5000 ms');
  }));

test('an abort whose event an earlier listener stops is still heard: the signal is read at a short interval', async () => {
  const rig = makeRig();
  try {
    rig.writeSession();
    const controller = new AbortController();
    // A listener of the caller that is registered first and stops the event for every later listener.
    controller.signal.addEventListener('abort', (event) => event.stopImmediatePropagation());
    const pending = standInCallPath()(rig.options({ signal: controller.signal, timeoutMs: 8000, env: rig.env({ mode: 'hang' }) }));
    await waitForFile(rig.standIn.files.ready);
    controller.abort();
    const result = await withinControlDeadline(pending, 15000, 'the call after the abort', rig.standIn.files.ready);
    assert.equal(result.state, 'error');
    assert.equal(result.reason, 'guest ended by the caller, no verdict', 'not the time limit of 8000 ms');
  } finally {
    rig.cleanup();
  }
});

test('an already aborted signal ends the call at step 2: the program is not even resolved', async () => {
  const rig = makeRig();
  try {
    let resolved = 0;
    const callPath = createCallPath({ resolve: () => { resolved += 1; return { ok: true, ...standInProgram(), via: 'stand-in' }; }, wallClock: fixedWallClock });
    const controller = new AbortController();
    controller.abort();
    const result = await callPath(rig.options({ signal: controller.signal }));
    assert.equal(result.reason, 'guest ended by the caller, no verdict');
    assert.equal(resolved, 0, 'nothing after step 2 ran');
  } finally {
    rig.cleanup();
  }
});

// ---------------------------------------------------------------------------------------------
// The start boundary checks its own inputs (runGuest is the one start, whoever calls it)

test('runGuest: without a bound wall clock the window of the run is the clock of the machine, a bound one is used as it is', () =>
  withDirectStart(async ({ standIn, cwd, args }) => {
    const before = Date.now();
    const result = await runGuest({ ...standInProgram(), args, stdin: '', cwd, env: standIn.env(), timeoutMs: 20000 });
    const after = Date.now();
    assert.equal(result.ended, 'exit');
    assert.ok(result.window.startedMs >= before - 60000 && result.window.endedMs <= after + 60000, JSON.stringify(result.window));
    const bound = await runGuest({ ...standInProgram(), args, stdin: '', cwd, env: standIn.env(), timeoutMs: 20000, wallClock: () => 7 });
    assert.deepEqual(bound.window, { startedMs: 7, endedMs: 7 });
    const refused = await runGuest({ ...standInProgram(), args, stdin: '', cwd, env: standIn.env(), timeoutMs: 20000, wallClock: 7 });
    assert.equal(refused.reason, 'wall clock invalid');
    assert.equal(refused.started, false);
  }));

test('runGuest: an already aborted signal starts nothing', () =>
  withDirectStart(async ({ standIn, cwd, args }) => {
    const controller = new AbortController();
    controller.abort();
    const counters = startCounters();
    const result = await runGuest({ ...standInProgram(), args, stdin: '', cwd, env: standIn.env(), timeoutMs: 5000, signal: controller.signal });
    assert.deepEqual(counters.delta(), { guest: 0 });
    assert.equal(result.started, false);
    assert.equal(result.ended, 'caller');
    assert.equal(standIn.readLog().length, 0);
  }));

test('runGuest: its own checks of the working directory, the request text, the time limit and the signal, each before any start', () =>
  withDirectStart(async ({ standIn, cwd, args }) => {
    const base = () => ({ ...standInProgram(), args, stdin: '', cwd, env: standIn.env(), timeoutMs: 5000 });
    const rows = [
      ['working directory missing', { cwd: undefined }, 'working directory missing'],
      ['working directory empty', { cwd: '' }, 'working directory missing'],
      ['working directory not text', { cwd: 5 }, 'working directory missing'],
      ['request text missing', { stdin: undefined }, 'request text must be text'],
      ['request text not text', { stdin: Buffer.from('x') }, 'request text must be text'],
      ['time limit missing', { timeoutMs: undefined }, 'time limit missing or invalid'],
      ['time limit zero', { timeoutMs: 0 }, 'time limit missing or invalid'],
      ['time limit not a number', { timeoutMs: '5000' }, 'time limit missing or invalid'],
      ['time limit too large', { timeoutMs: 2147483648 }, 'time limit missing or invalid'],
      ['signal not a signal', { signal: {} }, 'abort signal invalid'],
      ['signal null', { signal: null }, 'abort signal invalid'],
    ];
    const counters = startCounters();
    for (const [name, over, reason] of rows) {
      const result = await runGuest({ ...base(), ...over });
      assert.equal(result.started, false, name);
      assert.equal(result.ended, 'refused', name);
      assert.equal(result.reason, reason, name);
    }
    assert.deepEqual(counters.delta(), { guest: 0 });
    assert.equal(standIn.readLog().length, 0);
  }));

test('runGuest: stdout beyond the capture limit is read and dropped, and the output is marked not complete', () =>
  withDirectStart(async ({ standIn, cwd, args }) => {
    const env = standIn.env();
    const limited = await withinControlDeadline(runGuest({ ...standInProgram(), args, stdin: '', cwd, env, timeoutMs: 10000, stdoutLimit: 100 }), 20000, 'the direct start with a small limit');
    assert.equal(limited.ended, 'exit', 'the guest was not blocked by a full pipe');
    assert.equal(Buffer.byteLength(limited.stdout, 'utf8') <= 100, true);
    assert.equal(limited.stdoutComplete, false);
    const full = await withinControlDeadline(runGuest({ ...standInProgram(), args, stdin: '', cwd, env, timeoutMs: 10000 }), 20000, 'the direct start with the default limit');
    assert.equal(full.stdoutComplete, true);
    for (const bad of [0, -1, 1.5, '100', STDOUT_CAPTURE_LIMIT + 1]) {
      const refused = await runGuest({ ...standInProgram(), args, stdin: '', cwd, env, timeoutMs: 10000, stdoutLimit: bad });
      assert.equal(refused.reason, 'output limit invalid', String(bad));
      assert.equal(refused.started, false, String(bad));
    }
  }));

test('runGuest: without an environment the child gets the environment of the running process', () =>
  withDirectStart(async ({ cwd, args }) => {
    // The stand-in without its settings writes nothing and ends with exit code 0.
    const result = await withinControlDeadline(runGuest({ ...standInProgram(), args, stdin: '', cwd, timeoutMs: 10000 }), 20000, 'the direct start without env');
    assert.equal(result.started, true, result.reason);
    assert.equal(result.ended, 'exit');
    assert.equal(result.exitCode, 0);
  }));

// ---------------------------------------------------------------------------------------------
// Options, one reaction per option and form, and one read per option

const WRONG_ROOT = 'request refused: root: workspace root must be a non-empty path';

test('public entry: options checked before the tool is resolved (steps 1 to 3), missing / wrong type / empty text', () =>
  withEmptyDir(async ({ ws, unreachable }) => {
    const counters = startCounters();
    const base = () => ({ requestText: requestText(), root: ws.root, timeoutMs: 1000, env: unreachable });
    const without = (key) => {
      const options = base();
      delete options[key];
      return options;
    };
    const rows = [
      ['requestText missing', without('requestText'), 'request refused: request: must be text or bytes'],
      ['requestText wrong type', { ...base(), requestText: 5 }, 'request refused: request: must be text or bytes'],
      ['root missing', without('root'), WRONG_ROOT],
      ['root wrong type', { ...base(), root: 5 }, WRONG_ROOT],
      ['root empty text', { ...base(), root: '' }, WRONG_ROOT],
      ['env wrong type', { ...base(), env: 5 }, 'environment invalid'],
      ['env empty text', { ...base(), env: '' }, 'environment invalid'],
      ['timeoutMs missing', without('timeoutMs'), 'time limit missing or invalid'],
      ['timeoutMs wrong type', { ...base(), timeoutMs: '1000' }, 'time limit missing or invalid'],
      ['timeoutMs empty text', { ...base(), timeoutMs: '' }, 'time limit missing or invalid'],
      ['signal wrong type', { ...base(), signal: {} }, 'abort signal invalid'],
      ['signal empty text', { ...base(), signal: '' }, 'abort signal invalid'],
      ['signal null', { ...base(), signal: null }, 'abort signal invalid'],
    ];
    for (const [name, options, reason] of rows) {
      const result = await callCodex(options);
      assert.equal(result.state, 'error', name);
      assert.equal(result.started, false, name);
      assert.equal(result.reason, reason, name);
    }
    const empty = await callCodex({ ...base(), requestText: '' });
    assert.ok(empty.reason.startsWith('request refused: request: invalid JSON'), 'requestText empty text');
    // The recipe options are checked after the tool is resolved (step 5): with the tool
    // unreachable the call ends as skipped at step 4, whatever the recipe options are.
    assert.equal((await callCodex(base())).state, 'skipped', 'model missing');
    assert.equal((await callCodex({ ...base(), model: 5 })).state, 'skipped', 'model wrong type, tool unreachable');
    assert.equal((await callCodex({ ...base(), sessionId: 5 })).state, 'skipped', 'sessionId wrong type, tool unreachable');
    assert.deepEqual(counters.delta(), { guest: 0 });
  }));

test('call path: recipe options (step 5), missing / wrong type / empty text', async () => {
  const rig = makeRig();
  try {
    rig.writeSession();
    const callPath = standInCallPath();
    const base = () => ({ requestText: requestText(), root: rig.ws.root, timeoutMs: 20000, env: rig.env() });
    const plan = () => ({ ...base(), requestText: requestText({ type: 'plan_discussion' }) });
    const counters = startCounters();
    const rows = [
      ['model wrong type', { ...base(), model: 5 }, 'model must be a plain name'],
      ['model empty text', { ...base(), model: '' }, 'model must be a plain name'],
      ['model that reads as a flag', { ...base(), model: '--full-auto' }, 'model must be a plain name'],
      ['sessionId wrong type', { ...plan(), sessionId: 5 }, 'session reference must be a plain identifier'],
      ['sessionId empty text', { ...plan(), sessionId: '' }, 'session reference must be a plain identifier'],
      ['sessionId with path characters', { ...plan(), sessionId: '../x' }, 'session reference must be a plain identifier'],
      ['signal wrong type', { ...base(), signal: {} }, 'abort signal invalid'],
    ];
    for (const [name, options, reason] of rows) {
      const result = await callPath(options);
      assert.deepEqual(counters.delta(), { guest: 0 }, name);
      assert.equal(result.state, 'error', name);
      assert.equal(result.started, false, name);
      assert.equal(result.reason, reason, name);
    }
    const noSignal = await callPath(base());
    assert.equal(noSignal.state, 'approved', 'signal missing is fine');
    assert.equal((await callPath(plan())).state, 'approved', 'sessionId missing: fresh thread');
    const review = await callPath({ ...base(), sessionId: 5 });
    assert.equal(review.state, 'approved', 'sessionId is ignored for a review');
  } finally {
    rig.cleanup();
  }
});

test('every option is read exactly once', async () => {
  const rig = makeRig();
  try {
    rig.writeSession();
    const values = {
      requestText: requestText(),
      root: rig.ws.root,
      model: 'gpt-6.2-astra',
      sessionId: FIXTURE_THREAD_ID,
      timeoutMs: 20000,
      signal: new AbortController().signal,
      env: rig.env(),
    };
    const counts = {};
    const options = {};
    for (const [key, value] of Object.entries(values)) {
      counts[key] = 0;
      Object.defineProperty(options, key, { enumerable: true, get() { counts[key] += 1; return value; } });
    }
    const result = await standInCallPath()(options);
    const measured = Object.keys(values).map((key) => `MEASURED reads ${key}=${counts[key]}`).join(' ');
    for (const key of Object.keys(values)) assert.equal(counts[key], 1, `${key} read once; ${measured}`);
    assert.equal(result.state, 'approved');
  } finally {
    rig.cleanup();
  }
});
