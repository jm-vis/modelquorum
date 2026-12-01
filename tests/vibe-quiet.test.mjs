// The telemetry switch of the Vibe block: the guest start gets `VIBE_ENABLE_TELEMETRY=false` in its
// environment copy, whatever the caller set; a key of other letter case is replaced, never doubled;
// other keys arrive unchanged; `process.env` is never touched. Checked at the stand-in program, one
// key at a time. No model tool is ever started.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as run from '../tools/vibe/run.mjs';
import { makeStandIn, standInCallPath, standInProgram, TEST_MODEL, vibeRequestText } from './vibe-helpers.mjs';
import { makeWorkspace } from './helpers.mjs';

const SWITCH = 'VIBE_ENABLE_TELEMETRY';
const FOREIGN = 'MQ_STAND_IN_FOREIGN';
const FOREIGN_VALUE = 'kept as given 42';
const DRIVE_ROOT = path.parse(process.cwd()).root;
const ARGS = [
  '--workdir', path.join(DRIVE_ROOT, 'mq-test', 'work'),
  '--prompt-file', path.join(DRIVE_ROOT, 'mq-test', 'scratch', 'request.txt'),
  '--output', 'json',
  '--output-dir', path.join(DRIVE_ROOT, 'mq-test', 'scratch', 'out'),
  '--enabled-tools', 'read_file',
  '--model', TEST_MODEL,
  '--max-turns', '5',
];

/**
 * The environment of a caller: the stand-in keys, no spelling of the switch from the test process,
 * the switch set against the rule (`true`, under the spelling `callerKey`) and a key of its own.
 */
function callerEnv(standIn, callerKey, over = {}) {
  const merged = standIn.env(over);
  for (const key of Object.keys(merged)) {
    if (key.toUpperCase() === SWITCH) delete merged[key];
  }
  return {
    ...merged,
    MQ_VIBE_SWITCH_LOG: path.join(standIn.dir, 'switches.json'),
    [callerKey]: 'true',
    [FOREIGN]: FOREIGN_VALUE,
  };
}

const readSwitches = (standIn) => JSON.parse(fs.readFileSync(path.join(standIn.dir, 'switches.json'), 'utf8'));

/** The value of the switch spellings and the foreign key in `process.env`, one key at a time. */
function processValues() {
  const values = {};
  for (const key of [SWITCH, 'vibe_enable_telemetry', FOREIGN]) values[key] = Object.hasOwn(process.env, key) ? process.env[key] : null;
  return values;
}

function assertSwitch(seen, start) {
  assert.equal(seen[SWITCH], 'false', `${start}: switch ${SWITCH}`);
  assert.equal(seen[FOREIGN], FOREIGN_VALUE, `${start}: foreign key ${FOREIGN} arrives unchanged`);
}

test('the one switch, exactly, with the value false', () => {
  assert.equal(typeof run.QUIET_SWITCHES, 'object', 'QUIET_SWITCHES is exported');
  assert.deepEqual(Object.keys(run.QUIET_SWITCHES), [SWITCH]);
  assert.equal(run.QUIET_SWITCHES[SWITCH], 'false');
  assert.equal(Object.isFrozen(run.QUIET_SWITCHES), true);
});

test('quiet environment: replaces caller values and other letter cases without a second key, keeps other keys, copies', () => {
  assert.equal(typeof run.withQuietSwitches, 'function', 'withQuietSwitches is exported');
  for (const spelling of [SWITCH, 'vibe_enable_telemetry', 'Vibe_Enable_Telemetry']) {
    const input = { [spelling]: 'true', [FOREIGN]: FOREIGN_VALUE, Path: 'p' };
    const out = run.withQuietSwitches(input);
    assert.notEqual(out, input, 'a new object');
    const spellings = Object.keys(out).filter((name) => name.toUpperCase() === SWITCH);
    assert.deepEqual(spellings, [SWITCH], `one key for ${spelling}`);
    assert.equal(out[SWITCH], 'false', spelling);
    assert.equal(out[FOREIGN], FOREIGN_VALUE);
    assert.equal(out.Path, 'p');
    assert.equal(Object.keys(out).length, 3, 'no other key added or lost');
    // The input is left as it was.
    assert.equal(input[spelling], 'true');
  }
  const missing = run.withQuietSwitches({ [FOREIGN]: FOREIGN_VALUE });
  assert.equal(missing[SWITCH], 'false', 'a missing switch is added');
});

test('quiet environment: a key that only upper-cases to the switch name outside ASCII (dotless i) is kept', () => {
  const key = 'VıBE_ENABLE_TELEMETRY';
  assert.equal(key.toUpperCase(), SWITCH, 'the key with U+0131 upper-cases to the switch name');
  const out = run.withQuietSwitches({ [key]: 'artificial value 7' });
  assert.equal(Object.hasOwn(out, key), true, 'the key with U+0131 stays');
  assert.equal(out[key], 'artificial value 7');
  assert.equal(out[SWITCH], 'false');
});

test('quiet environment: an own key __proto__ arrives as an own key with its value', () => {
  const input = JSON.parse('{"__proto__":"keep"}');
  assert.equal(Object.hasOwn(input, '__proto__'), true, 'the input holds __proto__ as an own key');
  const out = run.withQuietSwitches(run.copyEnvironment(input));
  assert.equal(Object.hasOwn(out, '__proto__'), true, '__proto__ is an own key of the output');
  assert.equal(Object.getOwnPropertyDescriptor(out, '__proto__').value, 'keep');
  assert.equal(out[SWITCH], 'false');
});

test('guest run: the stand-in sees the switch as false, the foreign key unchanged; process.env unchanged', async () => {
  for (const callerKey of [SWITCH, 'vibe_enable_telemetry']) {
    const standIn = makeStandIn();
    try {
      const before = processValues();
      const result = await run.runGuest({ ...standInProgram(), args: ARGS, cwd: standIn.dir, env: callerEnv(standIn, callerKey, { record: null }), timeoutMs: 20000 });
      assert.equal(result.ended, 'exit', callerKey);
      assert.equal(result.exitCode, 0, callerKey);
      assertSwitch(readSwitches(standIn), `guest run, caller key ${callerKey}`);
      assert.deepEqual(processValues(), before, 'process.env is unchanged for the switch and foreign keys');
    } finally {
      standIn.cleanup();
    }
  }
});

test('one call through the call path: the guest sees the switch as false; process.env unchanged', async () => {
  const standIn = makeStandIn();
  const ws = makeWorkspace();
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-base-'));
  try {
    const before = processValues();
    const env = callerEnv(standIn, 'vibe_enable_telemetry');
    const result = await standInCallPath({ tmpDir: () => base })({ requestText: vibeRequestText(), root: ws.root, model: TEST_MODEL, timeoutMs: 30000, maxTurns: 5, env });
    assert.equal(result.started, true);
    assert.equal(result.state, 'approved');
    assertSwitch(readSwitches(standIn), 'call path guest run');
    assert.deepEqual(processValues(), before, 'process.env is unchanged for the switch and foreign keys');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
    ws.cleanup();
    standIn.cleanup();
  }
});
