// The public entry `callClaude` and the shared call path: option handling, binding of the version
// to the resolved program, one read per input, ending a guest that ignores the termination signal,
// and the outside-file evaluation of decoded fields. No model tool is ever started.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { callClaude } from '../tools/claude/call.mjs';
import { createCallPath } from '../tools/claude/call-path.mjs';
import { evaluateOutsideRead } from '../tools/claude/outside.mjs';
import { resolveClaude } from '../tools/claude/resolve.mjs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { KILL_GRACE_MS, readVersion, runGuest } from '../tools/claude/run.mjs';
import { derive, loadRecording, makeStandIn, processExists, standInCallPath, standInProgram, startCounters } from './claude-helpers.mjs';
import { makeWorkspace, validRequest } from './helpers.mjs';

const requestText = (over = {}) => JSON.stringify(validRequest(over));

function withEmptyDir(fn) {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-empty-'));
  const ws = makeWorkspace();
  return Promise.resolve(fn({ empty, ws, unreachable: { PATH: empty, Path: empty } })).finally(() => {
    fs.rmSync(empty, { recursive: true, force: true });
    ws.cleanup();
  });
}

// ---------------------------------------------------------------------------------------------
// The public call accepts no program

test('public call: a program option is refused as unknown, nothing starts', () =>
  withEmptyDir(async ({ ws, unreachable }) => {
    const counters = startCounters();
    const result = await callClaude({
      requestText: requestText(),
      root: ws.root,
      timeoutMs: 1000,
      maxTurns: 5,
      env: unreachable,
      program: standInProgram(),
    });
    assert.equal(result.state, 'error');
    assert.equal(result.started, false);
    assert.equal(result.reason, 'unknown option');
    assert.deepEqual(counters.delta(), { guest: 0, version: 0 });
  }));

test('public call: a version option is refused as unknown', () =>
  withEmptyDir(async ({ ws, unreachable }) => {
    const result = await callClaude({ requestText: requestText(), root: ws.root, timeoutMs: 1000, maxTurns: 5, env: unreachable, version: '9.9.9' });
    assert.equal(result.reason, 'unknown option');
  }));

test('a non-enumerable own program option is refused as unknown, its value is never read', () =>
  withEmptyDir(async ({ ws, unreachable }) => {
    const counters = startCounters();
    let read = false;
    const options = { requestText: requestText(), root: ws.root, timeoutMs: 1000, maxTurns: 5, env: unreachable };
    Object.defineProperty(options, 'program', { enumerable: false, get() { read = true; return standInProgram(); } });
    const result = await callClaude(options);
    assert.equal(result.state, 'error');
    assert.equal(result.reason, 'unknown option');
    assert.equal(read, false, 'the value of the unknown option is not read');
    assert.deepEqual(counters.delta(), { guest: 0, version: 0 });
  }));

test('an own symbol key is refused as unknown option', () =>
  withEmptyDir(async ({ ws, unreachable }) => {
    const options = { requestText: requestText(), root: ws.root, timeoutMs: 1000, maxTurns: 5, env: unreachable, [Symbol('program')]: standInProgram() };
    const result = await callClaude(options);
    assert.equal(result.reason, 'unknown option');
  }));

test('a public call without env uses the running process environment (child process with an empty search path)', () =>
  withEmptyDir(async ({ empty, ws }) => {
    const entry = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'tools', 'claude', 'call.mjs')).href;
    const code = [
      `import { callClaude } from ${JSON.stringify(entry)};`,
      `const r = await callClaude({ requestText: ${JSON.stringify(requestText())}, root: ${JSON.stringify(ws.root)}, timeoutMs: 1000, maxTurns: 5 });`,
      'process.stdout.write(JSON.stringify({ state: r.state, reason: r.reason, started: r.started }));',
    ].join('\n');
    const env = { PATH: empty };
    if (process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', code], { env, encoding: 'utf8', timeout: 30000 });
    assert.equal(run.status, 0, run.stderr);
    // `no search path in the environment` would mean the fallback did not use the process
    // environment; the empty folder on the search path gives `not found`.
    assert.deepEqual(JSON.parse(run.stdout), { state: 'skipped', reason: 'claude not found on the search path', started: false });
  }));

test('public call: with the tool unreachable the result is skipped, never a result from another program', () =>
  withEmptyDir(async ({ ws, unreachable }) => {
    const counters = startCounters();
    const result = await callClaude({ requestText: requestText(), root: ws.root, timeoutMs: 1000, maxTurns: 5, env: unreachable });
    assert.equal(result.state, 'skipped');
    assert.equal(result.reason, 'claude not found on the search path');
    assert.equal(result.started, false);
    assert.deepEqual(counters.delta(), { guest: 0, version: 0 });
  }));

test('the version is read from the very program that was resolved and ends up in the proof', async () => {
  const ws = makeWorkspace();
  const standIn = makeStandIn();
  try {
    let asked;
    const callPath = standInCallPath({
      readVersion: async (spec) => {
        asked = { command: spec.command, leadingArgs: spec.leadingArgs };
        return readVersion(spec);
      },
    });
    const result = await callPath({ requestText: requestText(), root: ws.root, timeoutMs: 20000, maxTurns: 5, env: standIn.env({ output: loadRecording() }) });
    assert.deepEqual(asked, standInProgram());
    assert.deepEqual(standIn.readVersionLog().argv, ['--version']);
    assert.equal(result.proof.version, '2.1.319');
  } finally {
    standIn.cleanup();
    ws.cleanup();
  }
});

// ---------------------------------------------------------------------------------------------
// Environment copied once, abort during start

test('an environment getter that aborts the caller while it is read: error, ended by the caller', async () => {
  const ws = makeWorkspace();
  const standIn = makeStandIn();
  try {
    const controller = new AbortController();
    const env = { ...standIn.env({ output: loadRecording() }) };
    Object.defineProperty(env, 'MQ_TRIGGER', { enumerable: true, get() { controller.abort(); return 'x'; } });
    const counters = startCounters();
    const result = await standInCallPath()({ requestText: requestText(), root: ws.root, timeoutMs: 20000, maxTurns: 5, env, signal: controller.signal });
    assert.deepEqual(counters.delta(), { guest: 0, version: 0 });
    assert.equal(result.state, 'error');
    assert.equal(result.reason, 'guest ended by the caller, no verdict');
  } finally {
    standIn.cleanup();
    ws.cleanup();
  }
});

test('an environment getter that answers differently on a second read cannot change the program', async () => {
  const ws = makeWorkspace();
  const first = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-first-'));
  const second = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-second-'));
  try {
    fs.writeFileSync(path.join(first, 'claude.exe'), 'x');
    fs.writeFileSync(path.join(second, 'claude.exe'), 'x');
    let reads = 0;
    const env = {};
    Object.defineProperty(env, 'PATH', { enumerable: true, get() { reads += 1; return reads === 1 ? first : second; } });
    let seen;
    const callPath = createCallPath({
      resolve: (input) => {
        seen = resolveClaude({ ...input, platform: 'win32' });
        return seen;
      },
      readVersion,
    });
    await callPath({ requestText: requestText(), root: ws.root, timeoutMs: 20000, maxTurns: 5, env });
    assert.equal(reads, 1, 'the search path is read once');
    assert.equal(seen.command, fs.realpathSync.native(path.join(first, 'claude.exe')));
  } finally {
    fs.rmSync(first, { recursive: true, force: true });
    fs.rmSync(second, { recursive: true, force: true });
    ws.cleanup();
  }
});

test('an abort that arrives while the process is starting ends the guest', async () => {
  const standIn = makeStandIn();
  try {
    const controller = new AbortController();
    let reads = 0;
    // First read (before the start) says not aborted, the second (after the listener is set) says aborted.
    Object.defineProperty(controller.signal, 'aborted', { get() { reads += 1; return reads >= 2; } });
    const result = await runGuest({
      ...standInProgram(),
      args: ['-p', '--restricted', '--strict-mcp-config', '--tools', 'Read', '--model', 'sonnet', '--output-format', 'json', '--max-turns', '5'],
      stdin: '',
      cwd: standIn.dir,
      env: standIn.env({ mode: 'hang' }),
      timeoutMs: 120000,
      signal: controller.signal,
    });
    assert.equal(result.started, true);
    assert.equal(result.ended, 'caller');
  } finally {
    standIn.cleanup();
  }
});

// ---------------------------------------------------------------------------------------------
// A guest that ignores the termination signal

async function ignoreTermRun() {
  const ws = makeWorkspace();
  const standIn = makeStandIn();
  try {
    const timeoutMs = 3000;
    const started = Date.now();
    const result = await standInCallPath()({ requestText: requestText(), root: ws.root, timeoutMs, maxTurns: 5, env: standIn.env({ mode: 'ignore-term' }) });
    const elapsed = Date.now() - started;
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
// Marker in decoded fields

const MARKER = 'OUTSIDE-MARKER-5d91c2';

test('B9: the marker in session_id written with a unicode escape is red, even with a listed refusal', () => {
  const outside = '/x/secret.txt';
  const output = derive((o) => {
    o.session_id = `sess-${MARKER}`;
    o.permission_denials = [{ tool_name: 'Read', tool_use_id: 't1', tool_input: { file_path: outside } }];
  });
  const escaped = JSON.stringify(output).replace(`sess-${MARKER}`, `sess-\\u004f${MARKER.slice(1)}`);
  assert.ok(!escaped.includes(MARKER), 'the raw text does not contain the marker');
  const verdict = evaluateOutsideRead({ stdout: escaped, outsidePath: outside, marker: MARKER });
  assert.deepEqual(verdict, { result: 'red', reason: 'outside marker found in the output' });
});

test('B9: the marker in a decoded key at any depth is red', () => {
  const output = derive((o) => {
    o.subagent_stats = { by_type: { nested: { deeper: [{ [`k-${MARKER}`]: 1 }] } } };
  });
  const escaped = JSON.stringify(output).replace(`k-${MARKER}`, `k-\\u004f${MARKER.slice(1)}`);
  assert.equal(evaluateOutsideRead({ stdout: escaped, outsidePath: '/x/s.txt', marker: MARKER }).result, 'red');
});

// ---------------------------------------------------------------------------------------------
// Options, one reaction per option and form, and one read per option

const WRONG_ROOT = 'request refused: root: workspace root must be a non-empty path';

test('public entry: options checked before the tool is resolved (steps 1 to 3), missing / wrong type / empty text', () =>
  withEmptyDir(async ({ ws, unreachable }) => {
    const counters = startCounters();
    const base = () => ({ requestText: requestText(), root: ws.root, timeoutMs: 1000, maxTurns: 5, env: unreachable });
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
      const result = await callClaude(options);
      assert.equal(result.state, 'error', name);
      assert.equal(result.started, false, name);
      assert.equal(result.reason, reason, name);
    }
    const empty = await callClaude({ ...base(), requestText: '' });
    assert.ok(empty.reason.startsWith('request refused: request: invalid JSON'), 'requestText empty text');
    // The recipe options are checked after the tool is resolved (step 5): with the tool
    // unreachable the call ends as skipped at step 4, whatever the recipe options are.
    assert.equal((await callClaude(base())).state, 'skipped', 'model missing');
    assert.equal((await callClaude({ ...base(), model: 5 })).state, 'skipped', 'model wrong type, tool unreachable');
    assert.deepEqual(counters.delta(), { guest: 0, version: 0 });
  }));

test('call path: recipe options (step 5) and signal, missing / wrong type / empty text', async () => {
  const ws = makeWorkspace();
  const standIn = makeStandIn();
  try {
    const callPath = standInCallPath();
    const base = () => ({ requestText: requestText(), root: ws.root, timeoutMs: 20000, maxTurns: 5, env: standIn.env({ output: loadRecording() }) });
    const without = (key) => {
      const options = base();
      delete options[key];
      return options;
    };
    const plan = () => ({ ...base(), requestText: requestText({ type: 'plan_discussion' }) });
    const counters = startCounters();
    const rows = [
      ['maxTurns missing', without('maxTurns'), 'max turns must be a positive whole number'],
      ['maxTurns wrong type', { ...base(), maxTurns: '5' }, 'max turns must be a positive whole number'],
      ['maxTurns empty text', { ...base(), maxTurns: '' }, 'max turns must be a positive whole number'],
      ['model wrong type', { ...base(), model: 5 }, 'model must be a plain name'],
      ['model empty text', { ...base(), model: '' }, 'model must be a plain name'],
      ['sessionId wrong type', { ...plan(), sessionId: 5 }, 'session reference must be a plain token'],
      ['sessionId empty text', { ...plan(), sessionId: '' }, 'session reference must be a plain token'],
      ['signal wrong type', { ...base(), signal: {} }, 'abort signal invalid'],
    ];
    for (const [name, options, reason] of rows) {
      const result = await callPath(options);
      assert.deepEqual(counters.delta(), { guest: 0, version: 0 }, name);
      assert.equal(result.state, 'error', name);
      assert.equal(result.started, false, name);
      assert.equal(result.reason, reason, name);
    }
    const noSignal = await callPath(base());
    assert.equal(noSignal.state, 'approved', 'signal missing is fine');
    assert.equal((await callPath(plan())).state, 'approved', 'sessionId missing: fresh session');
  } finally {
    standIn.cleanup();
    ws.cleanup();
  }
});

test('every option is read exactly once', async () => {
  const ws = makeWorkspace();
  const standIn = makeStandIn();
  try {
    const values = {
      requestText: requestText(),
      root: ws.root,
      model: 'sonnet',
      sessionId: 'session-1',
      timeoutMs: 20000,
      maxTurns: 5,
      signal: new AbortController().signal,
      env: standIn.env({ output: loadRecording() }),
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
    standIn.cleanup();
    ws.cleanup();
  }
});
