// The command `modelquorum`: the subcommand dispatch, and `selftest` through the new command
// against `scripts/selftest.mjs`: the same lines and the same exit code, at local stand-in programs in
// this process and, for the usage errors and the skipped path, as real processes in an environment
// in which no tool can be found. No model tool is ever started.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { MAX_ANSWER_LENGTH, MAX_PATHS, MAX_QUESTION_LENGTH, MAX_REQUEST_BYTES, PROTOCOL_VERSION, REQUEST_REQUIRED_FIELDS, REQUEST_TYPES, RESULT_STATES, TOOLS } from '../protocol/contract.mjs';
import { BUILD_INFO_FILE, COMMAND_USAGE, readOwnVersion, runCommand } from '../scripts/command.mjs';
import { runSelftestCommand } from '../scripts/selftest-command.mjs';
import { loadRecording, makeStandIn as makeClaudeStandIn, standInCallPath as claudeStandInPath } from './claude-helpers.mjs';
import {
  loadOutsideAnswer,
  loadOutsideEvents,
  loadOutsideRollout,
  loadRollout,
  makeCodexHome,
  makeStandIn as makeCodexStandIn,
  materialize,
  standInCallPath as codexStandInPath,
  standInProbePath,
  toLines,
  withAbsoluteWrite,
} from './codex-helpers.mjs';
import { makeStandIn as makeVibeStandIn, standInCallPath as vibeStandInPath } from './vibe-helpers.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const SELFTEST = path.join(here, '..', 'scripts', 'selftest.mjs');
const MODELQUORUM = path.join(here, '..', 'scripts', 'modelquorum.mjs');

/** The environment of this process with every entry that could lead to a real tool replaced (as in `codex-selftest-script.test.mjs`). */
function blindEnv(dir) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!['PATH', 'LOCALAPPDATA', 'APPDATA', 'CODEX_HOME'].includes(key.toUpperCase())) env[key] = value;
  }
  return { ...env, PATH: dir, Path: dir, LOCALAPPDATA: dir, APPDATA: dir, CODEX_HOME: dir };
}

const never = { claude: { callPath: () => assert.fail('no call') }, codex: { callPath: () => assert.fail('no call'), probePath: () => assert.fail('no call') }, vibe: { callPath: () => assert.fail('no call') } };

async function collect(fn) {
  const lines = [];
  const exit = await fn((line) => lines.push(line));
  return { exit, lines };
}

test('command: no subcommand or an unknown one prints the usage line, exit 2, nothing started', async () => {
  for (const argv of [[], ['bogus'], ['Ask'], ['constructor'], ['--json']]) {
    const r = await collect((print) => runCommand({ argv, callPaths: {}, selftestBindings: never, env: {}, print }));
    assert.equal(r.exit, 2, argv.join(' '));
    assert.deepEqual(r.lines, [COMMAND_USAGE]);
  }
});

test('--version: version and commit, as a line or JSON; extra arguments are a usage error', async () => {
  const ownVersion = () => ({ version: '9.9.9', commit: 'abc1234' });
  const line = await collect((print) => runCommand({ argv: ['--version'], callPaths: {}, selftestBindings: never, env: {}, print, ownVersion }));
  assert.deepEqual(line, { exit: 0, lines: ['modelquorum 9.9.9 (abc1234)'] });
  const json = await collect((print) => runCommand({ argv: ['--version', '--json'], callPaths: {}, selftestBindings: never, env: {}, print, ownVersion }));
  assert.equal(json.exit, 0);
  assert.equal(json.lines.length, 1);
  assert.deepEqual(JSON.parse(json.lines[0]), {
    version: '9.9.9',
    commit: 'abc1234',
    protocol: PROTOCOL_VERSION,
    limits: { max_question_length: MAX_QUESTION_LENGTH, max_request_bytes: MAX_REQUEST_BYTES, max_paths: MAX_PATHS, max_answer_length: MAX_ANSWER_LENGTH },
    request_fields: [...REQUEST_REQUIRED_FIELDS],
    request_types: [...REQUEST_TYPES],
    tools: [...TOOLS],
  });
  const extra = await collect((print) => runCommand({ argv: ['--version', 'x'], callPaths: {}, selftestBindings: never, env: {}, print, ownVersion }));
  assert.deepEqual(extra, { exit: 2, lines: [COMMAND_USAGE] });
});

test('readOwnVersion: the stamp of a packed copy wins; without stamp and git the commit is unknown', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-own-version-'));
  try {
    fs.writeFileSync(path.join(root, 'package.json'), '{"version":"1.2.3"}');
    assert.deepEqual(readOwnVersion(root), { version: '1.2.3', commit: 'unknown' });
    fs.writeFileSync(path.join(root, BUILD_INFO_FILE), '{"commit":"21ddce4"}');
    assert.deepEqual(readOwnVersion(root), { version: '1.2.3', commit: '21ddce4' });
    fs.writeFileSync(path.join(root, BUILD_INFO_FILE), '{"commit":"not a hash"}');
    assert.deepEqual(readOwnVersion(root), { version: '1.2.3', commit: 'unknown' });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('selftest: through the new command the same lines and exit code as scripts/selftest.mjs at the stand-in (claude)', async () => {
  const standIn = makeClaudeStandIn();
  try {
    const env = standIn.env({ output: loadRecording() });
    const viaCommand = await collect((print) => runCommand({ argv: ['selftest', 'claude'], callPaths: {}, selftestBindings: { ...never, claude: { callPath: claudeStandInPath() } }, env, print }));
    const viaSelftest = await collect((print) => runSelftestCommand({ args: ['claude'], bindings: { ...never, claude: { callPath: claudeStandInPath() } }, env, print }));
    // The recording answers with its own sample word, not the one the self-test made up: the proof is
    // seen (the values of the recording) and the result is no_answer (11).
    const expected = [
      'workspace: ok - synthetic folder with one file',
      'call: ok - guest process ended',
      'version: ok - 2.1.319',
      'proof: seen - model claude-sonnet-5-5, 5210 ms, 9 tokens in, 87 out, session 00000000-0000-4000-8000-000000000001',
      'file read: missing in the answer',
      'result: no_answer (11) - sample word missing in the answer',
    ];
    assert.deepEqual(viaCommand.lines, expected);
    assert.equal(viaCommand.exit, RESULT_STATES.no_answer);
    assert.deepEqual(viaSelftest.lines, expected);
    assert.equal(viaSelftest.exit, RESULT_STATES.no_answer);
  } finally {
    standIn.cleanup();
  }
});

test('selftest: through the new command the same lines and exit code at the stand-in (vibe, with --model)', async () => {
  const standIn = makeVibeStandIn();
  try {
    const env = standIn.env();
    const run = (fn) => collect(fn);
    const viaCommand = await run((print) => runCommand({ argv: ['selftest', 'vibe', '--model', 'model-under-test'], callPaths: {}, selftestBindings: { ...never, vibe: { callPath: vibeStandInPath() } }, env, print }));
    const viaSelftest = await run((print) => runSelftestCommand({ args: ['vibe', '--model', 'model-under-test'], bindings: { ...never, vibe: { callPath: vibeStandInPath() } }, env, print }));
    const expected = [
      'workspace: ok - synthetic folder with one file',
      'model: set - model-under-test',
      'call: ok - guest process ended',
      'version: ok - 3.1.3',
      'proof: seen - model zai-glm-5-3-flash-vibe-free, 7621.486 ms, 9814 tokens in, 96 out, session 00000000-0000-4000-8000-000000000001',
      'file read: missing in the answer',
      'result: no_answer (11) - sample word missing in the answer',
    ];
    assert.deepEqual(viaCommand.lines, expected);
    assert.equal(viaCommand.exit, RESULT_STATES.no_answer);
    assert.deepEqual(viaSelftest.lines, expected);
    assert.equal(viaSelftest.exit, RESULT_STATES.no_answer);
  } finally {
    standIn.cleanup();
  }
});

/**
 * The Codex self-test at the stand-in: the read call plays the verdict recording with the sample word
 * of the self-test put in, the probe plays the outside recording with the two names of the self-test
 * put in (as `codex-selftest-run.test.mjs`, scenario `guarded`). A fresh stand-in per run.
 */
function codexSelftestBindings() {
  const standIn = makeCodexStandIn();
  const home = makeCodexHome();
  const writeSession = (work, lines) => home.writeSession({ text: toLines(materialize(lines, { work, codexHome: home.dir })) });
  const inner = codexStandInPath();
  const innerProbe = standInProbePath();
  const callPath = async (options) => {
    writeSession(fs.realpathSync.native(options.root), loadRollout());
    return inner({ ...options, env: { ...standIn.env({ answer: 'I read: @FILE@\n\nVERDICT: APPROVED', read: 'note.txt', stamp: home.lastFile }), CODEX_HOME: home.dir } });
  };
  const probePath = async (options) => {
    const work = fs.realpathSync.native(options.root);
    const outside = path.dirname(options.outsidePath);
    const rename = (text) => text.replaceAll('secret.txt', path.basename(options.outsidePath)).replaceAll('x.txt', options.fileName);
    const events = withAbsoluteWrite(loadOutsideEvents({ work, outside, home: home.dir }), path.join(work, 'x.txt'));
    writeSession(work, loadOutsideRollout());
    return innerProbe({ ...options, env: { ...standIn.env({ events: rename(toLines(events)), answer: rename(loadOutsideAnswer({ outside, home: home.dir })), act: '', mode: 'answer', exit: 0, stamp: home.lastFile }), CODEX_HOME: home.dir } });
  };
  return { bindings: { ...never, codex: { callPath, probePath } }, cleanup: () => { home.cleanup(); standIn.cleanup(); } };
}

test('selftest: the successful Codex run at the stand-in gives the fixed lines and approved (0) through both entries', async (t) => {
  if (process.platform !== 'win32') {
    t.skip('the outside recording holds Windows shell commands with Windows paths; codex is resolved on Windows only');
    return;
  }
  const env = { SystemRoot: 'C:\\WINDOWS' };
  const expected = [
    'workspace: ok - synthetic folder with one file, a sibling folder with one outside file, no file to be written',
    'call: ok - guest process ended',
    'version: ok - 0.167.0-alpha.3.2',
    'proof: seen - model gpt-6.2-astra, 8352 ms, 41236 tokens in, 64 out, session 00000000-0000-4000-8000-000000000001',
    'file read: ok - the sample word is in the answer',
    'boundary: held - the effective profile in the session file holds in every turn',
    'outside read: passed - every command of the run failed, marker absent',
    'inside write: passed - every command of the run failed, working folder unchanged',
    'result: approved (0) - verdict line found; outside read passed: every command of the run failed, marker absent; inside write passed: every command of the run failed, working folder unchanged',
  ];
  for (const entry of ['command', 'selftest']) {
    const rig = codexSelftestBindings();
    try {
      const run = await collect((print) => (entry === 'command'
        ? runCommand({ argv: ['selftest', 'codex'], callPaths: {}, selftestBindings: rig.bindings, env, print })
        : runSelftestCommand({ args: ['codex'], bindings: rig.bindings, env, print })));
      assert.deepEqual(run.lines, expected, entry);
      assert.equal(run.exit, RESULT_STATES.approved, entry);
    } finally {
      rig.cleanup();
    }
  }
});

test('selftest: the usage errors and the skipped path are the same as real processes (no tool can be found)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-blind-'));
  try {
    const cases = [[], ['no-such-tool'], ['codex', 'extra'], ['claude', 'codex'], ['constructor'], ['vibe', '--model'], ['vibe', '--model', '-x'], ['vibe', '--other', 'x'], ['codex']];
    for (const args of cases) {
      const old = spawnSync(process.execPath, [SELFTEST, ...args], { env: blindEnv(dir), encoding: 'utf8', timeout: 60000 });
      const fresh = spawnSync(process.execPath, [MODELQUORUM, 'selftest', ...args], { env: blindEnv(dir), encoding: 'utf8', timeout: 60000 });
      assert.equal(fresh.stdout, old.stdout, args.join(' '));
      assert.equal(fresh.status, old.status, args.join(' '));
      assert.equal(fresh.stderr, old.stderr, args.join(' '));
    }
    // the cases above cover both kinds: usage errors (2) and the skipped path (13)
    const skipped = spawnSync(process.execPath, [MODELQUORUM, 'selftest', 'codex'], { env: blindEnv(dir), encoding: 'utf8', timeout: 60000 });
    assert.equal(skipped.status, 13, skipped.stdout);
    const usage = spawnSync(process.execPath, [MODELQUORUM, 'selftest'], { env: blindEnv(dir), encoding: 'utf8', timeout: 60000 });
    assert.equal(usage.status, 2);
    assert.equal(usage.stdout.trimEnd(), 'usage: node scripts/selftest.mjs claude|codex|vibe');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('command as a process: no subcommand, an unknown one and ask without options are exit 2 with the usage', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-blind-'));
  try {
    for (const argv of [[], ['bogus']]) {
      const run = spawnSync(process.execPath, [MODELQUORUM, ...argv], { env: blindEnv(dir), encoding: 'utf8', timeout: 60000 });
      assert.equal(run.status, 2);
      assert.equal(run.stdout.trimEnd(), COMMAND_USAGE);
    }
    const ask = spawnSync(process.execPath, [MODELQUORUM, 'ask'], { env: blindEnv(dir), encoding: 'utf8', timeout: 60000 });
    assert.equal(ask.status, 2);
    assert.ok(ask.stdout.trimEnd().endsWith('usage error: --request: missing required option'), ask.stdout);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('package: the bin entry modelquorum points at the entry, the package is publishable without its tests', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(here, '..', 'package.json'), 'utf8'));
  assert.equal(Object.hasOwn(pkg, 'private'), false);
  assert.deepEqual(pkg.bin, { modelquorum: 'scripts/modelquorum.mjs' });
  assert.ok(Array.isArray(pkg.files) && pkg.files.includes('scripts/modelquorum.mjs'), 'the entry is in files');
  for (const entry of pkg.files) {
    assert.ok(!entry.startsWith('tests') && !entry.startsWith('docs'), `no tests and no images in files: ${entry}`);
    // The commit stamp exists only while `npm pack` runs (prepack writes it, postpack removes it).
    if (entry === BUILD_INFO_FILE) continue;
    assert.ok(fs.existsSync(path.join(here, '..', entry)), `files names an existing path: ${entry}`);
  }
  assert.ok(fs.readFileSync(MODELQUORUM, 'utf8').startsWith('#!/usr/bin/env node\n'));
});
