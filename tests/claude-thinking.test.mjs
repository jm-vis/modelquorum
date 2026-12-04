// The thinking level of Claude Code: the recipe (`--effort <level>`), the start check, the call path
// that hands `thinking` to the recipe, and the environment copy of the one call. No model tool is ever
// started; the call path runs against the local stand-in program.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { validateRequest } from '../protocol/validate.mjs';
import { CALL_OPTIONS } from '../tools/claude/call-path.mjs';
import { EFFORT_VARIABLE, THINKING_LEVELS, buildCall, checkStartArguments } from '../tools/claude/recipe.mjs';
import { loadRecording, makeStandIn, standInCallPath, startCounters } from './claude-helpers.mjs';
import { makeWorkspace, validRequest } from './helpers.mjs';

const LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];
const BASE_ARGS = ['-p', '--restricted', '--strict-mcp-config', '--tools', 'Read', '--model', 'claude-fable-5-2', '--output-format', 'json', '--max-turns', '5'];
const LEVEL_REFUSED = 'thinking level must be one of low, medium, high, xhigh, max';

const canon = (ws) => fs.realpathSync.native(ws.root);

function validated(ws, over = {}) {
  const checked = validateRequest(JSON.stringify(validRequest(over)), ws.root);
  assert.equal(checked.ok, true);
  return checked.request;
}

function withWorkspace(fn) {
  const ws = makeWorkspace();
  try {
    return fn(ws);
  } finally {
    ws.cleanup();
  }
}

// ---------------------------------------------------------------------------------------------
// Recipe

test('THINKING_LEVELS names exactly the five levels of Claude Code, frozen; EFFORT_VARIABLE names the variable that would override --effort', () => {
  assert.deepEqual([...THINKING_LEVELS], LEVELS);
  assert.equal(Object.isFrozen(THINKING_LEVELS), true);
  assert.equal(EFFORT_VARIABLE, 'CLAUDE_CODE_EFFORT_LEVEL');
});

test('recipe without a level: the argument list is character for character the list of 0.2.0, with no --effort', () =>
  withWorkspace((ws) => {
    for (const type of ['review', 'second_opinion', 'plan_discussion']) {
      const call = buildCall({ root: canon(ws), maxTurns: 5, request: validated(ws, { type }) });
      assert.equal(call.ok, true, type);
      assert.deepEqual(call.args, BASE_ARGS, type);
      const explicit = buildCall({ root: canon(ws), maxTurns: 5, request: validated(ws, { type }), thinking: undefined });
      assert.deepEqual(explicit.args, BASE_ARGS, `${type}: thinking undefined`);
    }
  }));

test('recipe with each of the five levels: --effort <level> after the list of 0.2.0, once; the start check accepts the fresh list', () =>
  withWorkspace((ws) => {
    for (const level of LEVELS) {
      const call = buildCall({ root: canon(ws), maxTurns: 5, request: validated(ws), thinking: level });
      assert.equal(call.ok, true, level);
      assert.deepEqual(call.args, [...BASE_ARGS, '--effort', level], level);
      assert.deepEqual(checkStartArguments(call.args), { ok: true }, level);
    }
  }));

test('recipe: a resumed plan discussion gets no level; the first round of the same discussion gets it', () =>
  withWorkspace((ws) => {
    const request = validated(ws, { type: 'plan_discussion' });
    const resumed = buildCall({ root: canon(ws), maxTurns: 5, request, sessionId: 'session-from-round-one', thinking: 'high' });
    assert.equal(resumed.ok, true);
    assert.deepEqual(resumed.args, [...BASE_ARGS, '--resume', 'session-from-round-one']);
    assert.deepEqual(checkStartArguments(resumed.args), { ok: true });
    const first = buildCall({ root: canon(ws), maxTurns: 5, request, thinking: 'high' });
    assert.deepEqual(first.args, [...BASE_ARGS, '--effort', 'high']);
  }));

test('recipe: a level outside the five is refused with a fixed text, also for a resumed session', () =>
  withWorkspace((ws) => {
    for (const bad of ['quatsch', 'High', 'MAX', '', ' high', 'high ', '--max', 5, null, true]) {
      assert.deepEqual(buildCall({ root: canon(ws), maxTurns: 5, request: validated(ws), thinking: bad }), { ok: false, reason: LEVEL_REFUSED }, String(bad));
    }
    const request = validated(ws, { type: 'plan_discussion' });
    assert.deepEqual(buildCall({ root: canon(ws), maxTurns: 5, request, sessionId: 'session-from-round-one', thinking: 'quatsch' }), { ok: false, reason: LEVEL_REFUSED });
  }));

// ---------------------------------------------------------------------------------------------
// Start check

for (const [name, args, reason] of [
  ['--effort twice', [...BASE_ARGS, '--effort', 'high', '--effort', 'high'], 'start refused: flag repeated'],
  ['--effort twice with two levels', [...BASE_ARGS, '--effort', 'low', '--effort=max'], 'start refused: flag repeated'],
  ['--effort with a value outside the five', [...BASE_ARGS, '--effort', 'quatsch'], `start refused: ${LEVEL_REFUSED}`],
  ['--effort with an upper-case level', [...BASE_ARGS, '--effort', 'High'], `start refused: ${LEVEL_REFUSED}`],
  ['--effort with an empty value', [...BASE_ARGS, '--effort', ''], `start refused: ${LEVEL_REFUSED}`],
  ['--effort without a value', [...BASE_ARGS, '--effort'], 'start refused: value missing'],
  ['--effort together with --resume', [...BASE_ARGS, '--resume', 'session-from-round-one', '--effort', 'high'], 'start refused: thinking level with resume (a resumed session gets no level)'],
  ['--resume after --effort', [...BASE_ARGS, '--effort', 'low', '--resume', 'session-from-round-one'], 'start refused: thinking level with resume (a resumed session gets no level)'],
]) {
  test(`start check refuses: ${name}`, () => {
    assert.deepEqual(checkStartArguments(args), { ok: false, reason });
  });
}

// ---------------------------------------------------------------------------------------------
// Call path

test('call path: thinking is a call option', () => {
  assert.ok(CALL_OPTIONS.includes('thinking'));
});

test('call path: the option thinking reaches the argument list of the recipe; nothing starts when the test stops the call before the start', async () => {
  const ws = makeWorkspace();
  const standIn = makeStandIn();
  try {
    for (const level of LEVELS) {
      const seen = [];
      const callPath = standInCallPath({ build: (input) => {
        const call = buildCall(input);
        seen.push({ thinking: input.thinking, call });
        return { ok: false, reason: 'stopped by the test before the start' };
      } });
      const counters = startCounters();
      const result = await callPath({ requestText: JSON.stringify(validRequest()), root: ws.root, timeoutMs: 20000, maxTurns: 5, thinking: level, env: standIn.env({ output: '{}' }) });
      assert.deepEqual(counters.delta(), { guest: 0, version: 0 }, level);
      assert.equal(result.started, false, level);
      assert.equal(result.reason, 'stopped by the test before the start', level);
      assert.equal(seen.length, 1, level);
      assert.equal(seen[0].thinking, level, `${level}: the recipe gets the option`);
      assert.deepEqual(seen[0].call.args, [...BASE_ARGS, '--effort', level], level);
    }
    assert.equal(fs.existsSync(standIn.files.log), false, 'the stand-in never ran');
  } finally {
    standIn.cleanup();
    ws.cleanup();
  }
});

test('call path: the option thinking is read once', async () => {
  const ws = makeWorkspace();
  const standIn = makeStandIn();
  try {
    let reads = 0;
    const options = { requestText: JSON.stringify(validRequest()), root: ws.root, timeoutMs: 20000, maxTurns: 5, env: standIn.env({ output: '{}' }) };
    Object.defineProperty(options, 'thinking', { enumerable: true, get() { reads += 1; return reads === 1 ? 'low' : 'quatsch'; } });
    let received;
    const callPath = standInCallPath({ build: (input) => {
      received = input.thinking;
      return { ok: false, reason: 'stopped by the test before the start' };
    } });
    await callPath(options);
    assert.equal(reads, 1);
    assert.equal(received, 'low');
  } finally {
    standIn.cleanup();
    ws.cleanup();
  }
});

test('call path: a level outside the five is the refusal of the recipe; nothing starts', async () => {
  const ws = makeWorkspace();
  const standIn = makeStandIn();
  try {
    const counters = startCounters();
    const result = await standInCallPath()({ requestText: JSON.stringify(validRequest()), root: ws.root, timeoutMs: 20000, maxTurns: 5, thinking: 'quatsch', env: standIn.env({ output: '{}' }) });
    assert.deepEqual(counters.delta(), { guest: 0, version: 0 });
    assert.equal(result.state, 'error');
    assert.equal(result.started, false);
    assert.equal(result.reason, LEVEL_REFUSED);
  } finally {
    standIn.cleanup();
    ws.cleanup();
  }
});

test('call path: the stand-in receives --effort <level> with a level and exactly the list of 0.2.0 without one', async () => {
  const ws = makeWorkspace();
  const standIn = makeStandIn();
  try {
    const env = standIn.env({ output: loadRecording() });
    const plain = await standInCallPath()({ requestText: JSON.stringify(validRequest()), root: ws.root, timeoutMs: 20000, maxTurns: 5, env });
    assert.equal(plain.started, true);
    assert.deepEqual(standIn.readLog().argv, BASE_ARGS);
    const withLevel = await standInCallPath()({ requestText: JSON.stringify(validRequest()), root: ws.root, timeoutMs: 20000, maxTurns: 5, thinking: 'xhigh', env });
    assert.equal(withLevel.started, true);
    assert.deepEqual(standIn.readLog().argv, [...BASE_ARGS, '--effort', 'xhigh']);
  } finally {
    standIn.cleanup();
    ws.cleanup();
  }
});

// ---------------------------------------------------------------------------------------------
// Environment of the one call

/** The environment of a caller: the stand-in keys, no key naming the effort variable, then `extra`. */
function callerEnv(standIn, extra = {}) {
  const env = standIn.env({ output: loadRecording() });
  for (const key of Object.keys(env)) if (key.toUpperCase() === EFFORT_VARIABLE) delete env[key];
  return { ...env, MQ_STAND_IN_EFFORT_LOG: path.join(standIn.dir, 'effort.json'), ...extra };
}

const effortKeys = (standIn) => JSON.parse(fs.readFileSync(path.join(standIn.dir, 'effort.json'), 'utf8')).effort_keys;

test('environment: with a level the guest gets no CLAUDE_CODE_EFFORT_LEVEL in any letter case; the environment of the caller and process.env stay unchanged', async () => {
  for (const spelling of [EFFORT_VARIABLE, 'claude_code_effort_level', 'Claude_Code_Effort_Level']) {
    const ws = makeWorkspace();
    const standIn = makeStandIn();
    try {
      const before = Object.hasOwn(process.env, spelling) ? process.env[spelling] : null;
      const env = callerEnv(standIn, { [spelling]: 'max' });
      const result = await standInCallPath()({ requestText: JSON.stringify(validRequest()), root: ws.root, timeoutMs: 20000, maxTurns: 5, thinking: 'low', env });
      assert.equal(result.started, true, spelling);
      assert.equal(effortKeys(standIn), 0, `${spelling}: not in the environment of the guest`);
      assert.ok(env[spelling] === 'max', `${spelling}: caller environment changed`);
      assert.ok((Object.hasOwn(process.env, spelling) ? process.env[spelling] : null) === before, `${spelling}: process environment changed`);
    } finally {
      standIn.cleanup();
      ws.cleanup();
    }
  }
});

test('environment: without a level the variable of the caller reaches the guest as before', async () => {
  const ws = makeWorkspace();
  const standIn = makeStandIn();
  try {
    const env = callerEnv(standIn, { [EFFORT_VARIABLE]: 'max' });
    const result = await standInCallPath()({ requestText: JSON.stringify(validRequest()), root: ws.root, timeoutMs: 20000, maxTurns: 5, env });
    assert.equal(result.started, true);
    assert.equal(effortKeys(standIn), 1);
  } finally {
    standIn.cleanup();
    ws.cleanup();
  }
});

test('environment: a resumed plan discussion (no --effort in the list) keeps the variable of the caller', async () => {
  const ws = makeWorkspace();
  const standIn = makeStandIn();
  try {
    const env = callerEnv(standIn, { [EFFORT_VARIABLE]: 'max' });
    const result = await standInCallPath()({ requestText: JSON.stringify(validRequest({ type: 'plan_discussion' })), root: ws.root, timeoutMs: 20000, maxTurns: 5, sessionId: 'session-from-round-one', thinking: 'high', env });
    assert.equal(result.started, true);
    assert.ok(!standIn.readLog().argv.includes('--effort'));
    assert.equal(effortKeys(standIn), 1);
  } finally {
    standIn.cleanup();
    ws.cleanup();
  }
});
