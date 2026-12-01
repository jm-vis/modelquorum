// The four switches of the Claude block (they disable telemetry, error reporting and update checks
// to prevent extra requests from ending a sandboxed run): every start of the program (the guest run and the version read) gets them in its environment copy, whatever the
// caller set; a key of other letter case is replaced, never doubled; other keys arrive unchanged;
// `process.env` is never touched. Checked at the stand-in program, one key at a time. No model tool
// is ever started.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as run from '../tools/claude/run.mjs';
import { CLAUDE_VERSION_FORM } from '../scripts/versions.mjs';
import { loadRecording, makeStandIn, standInCallPath, standInProgram } from './claude-helpers.mjs';
import { makeWorkspace, validRequest } from './helpers.mjs';

const SWITCHES = ['CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', 'DISABLE_TELEMETRY', 'DISABLE_ERROR_REPORTING', 'DISABLE_AUTOUPDATER'];
const SWITCH_UPPER = new Set(SWITCHES);
const FOREIGN = 'MQ_STAND_IN_FOREIGN';
const FOREIGN_VALUE = 'kept as given 42';
const BASE_ARGS = ['-p', '--restricted', '--strict-mcp-config', '--tools', 'Read', '--model', 'sonnet', '--output-format', 'json', '--max-turns', '5'];

/**
 * The environment of a caller: the stand-in keys, no switch of the test process in any letter case,
 * and the switches set against the rule (`0`, one of them in lower case, one missing).
 */
function callerEnv(standIn, output = '{}') {
  const merged = standIn.env({ output });
  for (const key of Object.keys(merged)) {
    if (SWITCH_UPPER.has(key.toUpperCase())) delete merged[key];
  }
  return {
    ...merged,
    MQ_STAND_IN_SWITCH_LOG: path.join(standIn.dir, 'switches-guest.json'),
    MQ_STAND_IN_VERSION_SWITCH_LOG: path.join(standIn.dir, 'switches-version.json'),
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '0',
    disable_telemetry: '0',
    DISABLE_ERROR_REPORTING: '0',
    [FOREIGN]: FOREIGN_VALUE,
  };
}

const readSwitches = (standIn, which) => JSON.parse(fs.readFileSync(path.join(standIn.dir, `switches-${which}.json`), 'utf8'));

/** The value of each switch and the foreign key in `process.env`, one key at a time. */
function processValues() {
  const values = {};
  for (const key of [...SWITCHES, FOREIGN, 'disable_telemetry']) values[key] = Object.hasOwn(process.env, key) ? process.env[key] : null;
  return values;
}

function assertSwitches(seen, start) {
  for (const key of SWITCHES) assert.equal(seen[key], '1', `${start}: switch ${key}`);
  assert.equal(seen[FOREIGN], FOREIGN_VALUE, `${start}: foreign key ${FOREIGN} arrives unchanged`);
}

test('the four switches, exactly, with the value 1', () => {
  assert.equal(typeof run.QUIET_SWITCHES, 'object', 'QUIET_SWITCHES is exported');
  assert.deepEqual(Object.keys(run.QUIET_SWITCHES), SWITCHES);
  for (const key of SWITCHES) assert.equal(run.QUIET_SWITCHES[key], '1', key);
  assert.equal(Object.isFrozen(run.QUIET_SWITCHES), true);
});

test('quiet environment: replaces caller values and other letter cases without a second key, keeps other keys, copies', () => {
  assert.equal(typeof run.withQuietSwitches, 'function', 'withQuietSwitches is exported');
  const input = { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '0', disable_telemetry: '0', Disable_Error_Reporting: 'yes', [FOREIGN]: FOREIGN_VALUE, Path: 'p' };
  const out = run.withQuietSwitches(input);
  assert.notEqual(out, input, 'a new object');
  for (const key of SWITCHES) {
    const spellings = Object.keys(out).filter((name) => name.toUpperCase() === key);
    assert.deepEqual(spellings, [key], `one key for ${key}`);
    assert.equal(out[key], '1', key);
  }
  assert.equal(out[FOREIGN], FOREIGN_VALUE);
  assert.equal(out.Path, 'p');
  assert.equal(Object.keys(out).length, SWITCHES.length + 2, 'no other key added or lost');
  // The input is left as it was.
  assert.equal(input.disable_telemetry, '0');
  assert.equal(input.Disable_Error_Reporting, 'yes');
  assert.equal(input.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC, '0');
  assert.equal(Object.hasOwn(input, 'DISABLE_AUTOUPDATER'), false);
});

test('quiet environment: a key that only upper-cases to a switch name outside ASCII (long s) is kept', () => {
  const key = 'DIſABLE_TELEMETRY';
  const out = run.withQuietSwitches({ [key]: 'artificial value 7' });
  assert.equal(Object.hasOwn(out, key), true, 'the key with U+017F stays');
  assert.equal(out[key], 'artificial value 7');
  assert.equal(out.DISABLE_TELEMETRY, '1');
});

test('quiet environment: an own key __proto__ arrives as an own key with its value', () => {
  const input = JSON.parse('{"__proto__":"keep"}');
  assert.equal(Object.hasOwn(input, '__proto__'), true, 'the input holds __proto__ as an own key');
  const out = run.withQuietSwitches(run.copyEnvironment(input));
  assert.equal(Object.hasOwn(out, '__proto__'), true, '__proto__ is an own key of the output');
  assert.equal(Object.getOwnPropertyDescriptor(out, '__proto__').value, 'keep');
  for (const key of SWITCHES) assert.equal(out[key], '1', key);
});

test('guest run: the stand-in sees the four switches, the foreign key unchanged; process.env unchanged', async () => {
  const standIn = makeStandIn();
  try {
    const before = processValues();
    const result = await run.runGuest({ ...standInProgram(), args: BASE_ARGS, stdin: '', cwd: standIn.dir, env: callerEnv(standIn), timeoutMs: 20000 });
    assert.equal(result.ended, 'exit');
    assert.equal(result.exitCode, 0);
    assertSwitches(readSwitches(standIn, 'guest'), 'guest run');
    assert.deepEqual(processValues(), before, 'process.env is unchanged for the switch and foreign keys');
  } finally {
    standIn.cleanup();
  }
});

test('version read (readVersion and readVersionAs in the Claude form): the stand-in sees the four switches; process.env unchanged', async () => {
  for (const [name, read] of [
    ['readVersion', (options) => run.readVersion(options)],
    ['readVersionAs', (options) => run.readVersionAs(options, CLAUDE_VERSION_FORM)],
  ]) {
    const standIn = makeStandIn();
    try {
      const before = processValues();
      const version = await read({ ...standInProgram(), cwd: standIn.dir, env: callerEnv(standIn), timeoutMs: 20000 });
      assert.equal(version.ok, true, name);
      assertSwitches(readSwitches(standIn, 'version'), name);
      assert.deepEqual(processValues(), before, `${name}: process.env is unchanged for the switch and foreign keys`);
    } finally {
      standIn.cleanup();
    }
  }
});

test('one call through the call path: both starts (guest and version) see the four switches', async () => {
  const standIn = makeStandIn();
  const ws = makeWorkspace();
  try {
    const before = processValues();
    const env = callerEnv(standIn, loadRecording());
    const result = await standInCallPath()({ requestText: JSON.stringify(validRequest()), root: ws.root, timeoutMs: 20000, maxTurns: 5, env });
    assert.equal(result.started, true);
    assertSwitches(readSwitches(standIn, 'guest'), 'call path guest run');
    assertSwitches(readSwitches(standIn, 'version'), 'call path version read');
    assert.deepEqual(processValues(), before, 'process.env is unchanged for the switch and foreign keys');
  } finally {
    ws.cleanup();
    standIn.cleanup();
  }
});
