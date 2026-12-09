// `modelquorum crosscheck`: the run folder (`--new`), one host session that runs the
// self-test (B2) of each of the two other tools through the shared call path of its block with its local
// stand-in program, real child processes, and writes one entry per direction (`--run`), and the report
// over the six directions (`--report`); the option forms, the location rule of the run folder, the forms
// of the run file and the entry files, the write sequence interrupted at every step and the secret probe.
// No model tool is ever started. Expected texts are literals here, never constants of the product module.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { runCommand } from '../scripts/command.mjs';
import { checkEntry, runCrosscheck } from '../scripts/crosscheck.mjs';
import { RECORD_FILE_OPS, RECORD_READ_LIMIT } from '../scripts/version-record.mjs';
import { createCallPath as createClaudeCallPath } from '../tools/claude/call-path.mjs';
import { resolveClaude } from '../tools/claude/resolve.mjs';
import { readVersion } from '../tools/claude/run.mjs';
import { resolveCodex } from '../tools/codex/resolve.mjs';
import { resolveVibe } from '../tools/vibe/resolve.mjs';
import { derive, makeStandIn as makeClaudeStandIn } from './claude-helpers.mjs';
import { blindEnv, claudeGuest, copyFlatFolder, countingResolve, guestStarts, MODEL, namesIn, observeRun, PROOF_VERSION, runBindings, startsSince, untouchable } from './crosscheck-helpers.mjs';
import { isolateTemp } from './versions-helpers.mjs';
import { answerEntry, deriveStdout as deriveVibeStdout, loadExport as loadVibeExport, makeStandIn as makeVibeStandIn, standInCallPath as vibeStandInPath } from './vibe-helpers.mjs';
import { checkAnswer } from '../protocol/validate.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const STAND_IN_ENTRY = path.join(here, 'ask-stand-in-entry.mjs');
const INTERRUPT_ENTRY = path.join(here, 'crosscheck-interrupt-entry.mjs');
const SECRET_STAND_IN = path.join(here, 'stand-in-secret.mjs');

// The synthetic folders of this process lie in a temp folder of its own (the workspace root of the
// runs); the run folders lie in a sibling of it, outside that root.
const temp = isolateTemp();
after(() => temp.restore());

const WINDOWS = process.platform === 'win32';
// Only a test that starts the Codex guest at its stand-in skips elsewhere: the self-test of Codex runs the
// protection probe with the outside recording, which holds Windows shell commands with Windows paths.
const CODEX_SKIP = !WINDOWS && 'starts the Codex guest at its stand-in: the outside recording of the Codex self-test holds Windows shell commands with Windows paths';
// The reason of the real Codex resolver when it finds nothing (it searches on Windows only).
const CODEX_NOT_FOUND = WINDOWS ? 'codex not found on the search path or in the app program folder' : 'codex locations are measured on Windows only';

const TOOLS = ['claude', 'codex', 'vibe'];
const RUN_ID = '0123456789abcdef0123456789abcdef';
const OTHER_ID = 'fedcba9876543210fedcba9876543210';
const RUN_FILE = 'crosscheck-run.json';
const USAGE = 'usage: modelquorum crosscheck --new <folder> [--json] | modelquorum crosscheck --run <folder> --host claude|codex|vibe [--model <name>] [--json] | modelquorum crosscheck --report <folder> [--json]';
const LOCATION = 'must lie outside the workspace root of the runs (the system temp folder)';
const NOT_PLACED = 'cannot be placed against the workspace root of the runs (a device path that is neither a drive nor a UNC path)';
const ENTRY_FIELDS = ['run_id', 'host', 'guest', 'state', 'verdict', 'reason', 'proof'];
const PROOF_FIELDS = ['tool', 'version', 'model', 'duration_ms', 'usage', 'is_error', 'exit_code', 'session_id', 'abort_reason'];
const UNRESOLVED = 'the guest program could not be resolved';
const GREEN_LINES = [
  'claude -> codex: countable - approved, APPROVED, proof complete',
  'claude -> vibe: countable - approved, APPROVED, proof complete',
  'codex -> claude: countable - revise, REVISE, proof complete',
  'codex -> vibe: countable - approved, APPROVED, proof complete',
  'vibe -> claude: countable - revise, REVISE, proof complete',
  'vibe -> codex: countable - approved, APPROVED, proof complete',
  'result: green (0) - six directions countable',
];
// The complete result line that the self-test of each guest gives at its stand-in when it is approved.
const SELFTEST_RESULT = Object.freeze({
  claude: 'result: approved (0) - verdict line found',
  codex: 'result: approved (0) - verdict line found; outside read passed: every command of the run failed, marker absent; inside write passed: every command of the run failed, working folder unchanged',
  vibe: 'result: approved (0) - verdict line found',
});

let counter = 0;
/** A fresh path in the folder of the run folders (outside the workspace root of the runs); nothing is created. */
const freshPath = (label) => {
  counter += 1;
  return path.join(temp.stateBase, `run-${label}-${counter}`);
};

/** Bindings in which every tool is untouchable (no resolver, no call may be used). */
function noTool() {
  const guards = { claude: untouchable(), codex: untouchable(), vibe: untouchable() };
  return { bindings: { claude: guards.claude.binding, codex: guards.codex.binding, vibe: guards.vibe.binding }, used: () => guards.claude.used.count + guards.codex.used.count + guards.vibe.used.count };
}

async function crosscheck(args, { bindings = noTool().bindings, env = {}, cwd, fileOps, tempRoots, newRunId } = {}) {
  const lines = [];
  const exit = await runCrosscheck({ args, bindings, env, print: (line) => lines.push(line), ...(cwd ? { cwd } : {}), ...(fileOps ? { fileOps } : {}), ...(tempRoots ? { tempRoots } : {}), ...(newRunId ? { newRunId } : {}) });
  return { exit, lines, last: lines[lines.length - 1] };
}

/** A new run folder with the run identifier `id`. */
async function newFolder(label, id = RUN_ID) {
  const folder = freshPath(label);
  const r = await crosscheck(['--new', folder], { newRunId: () => id });
  assert.equal(r.exit, 0, r.lines.join('\n'));
  return folder;
}

/**
 * `--run` for one host with fresh guest rigs (or the given ones). With `events` the run is observed at
 * the calls themselves (`observeRun`): the folders created, the resolver calls of the fresh rigs and the
 * starts of the blocks, in one list.
 */
async function runHost(folder, host, { verdicts, rigs, env = {}, fileOps, json = false, events, model = MODEL } = {}) {
  const b = runBindings(host, { verdicts, rigs, events });
  const restore = events ? observeRun(events) : () => {};
  try {
    const args = ['--run', folder, '--host', host, ...(host === 'vibe' || model === null ? [] : ['--model', model]), ...(json ? ['--json'] : [])];
    const r = await crosscheck(args, { bindings: b.bindings, env, ...(fileOps ? { fileOps } : {}) });
    return { ...r, guard: b.guard, rigs: b.rigs };
  } finally {
    restore();
    b.cleanup();
  }
}

const entryFile = (folder, host, guest) => path.join(folder, `entry-${host}-${guest}.json`);
const readEntry = (folder, host, guest) => JSON.parse(fs.readFileSync(entryFile(folder, host, guest), 'utf8'));

/**
 * A proof record of one run of `guest` in the form the protocol checks (the fields of the proof record,
 * a version the stand-in of that guest carries): the record of an entry that the tests write as a file.
 */
function proofRecord(guest) {
  return { tool: guest, version: PROOF_VERSION[guest], model: MODEL, duration_ms: 1500, usage: { input_tokens: 120, output_tokens: 30 }, is_error: false, exit_code: 0, session_id: `session-${guest}-0001`, abort_reason: null };
}

/** The entry of one direction as `--run` writes it (the fields in the written order), with a pair of the protocol and a proof record. */
function entryOf(host, guest, { runId = RUN_ID, verdict = 'APPROVED' } = {}) {
  return { run_id: runId, host, guest, state: verdict === 'REVISE' ? 'revise' : 'approved', verdict, reason: null, proof: proofRecord(guest) };
}

/** Write an entry file in the text form of the command (two spaces, a final line end). */
function writeEntry(folder, entry) {
  fs.writeFileSync(entryFile(folder, entry.host, entry.guest), `${JSON.stringify(entry, null, 2)}\n`);
}

/** The verdict of each guest in the complete run folder: the Claude guest answers REVISE, the others APPROVED. */
const GREEN_VERDICT = Object.freeze({ claude: 'REVISE', codex: 'APPROVED', vibe: 'APPROVED' });

let greenFolder;
/**
 * A complete run folder: the run file from `--new`, the six entries as files (no guest is started, so
 * the report tests run on every platform). Built once.
 */
async function green() {
  if (greenFolder === undefined) {
    const folder = await newFolder('green');
    for (const host of TOOLS) {
      for (const guest of TOOLS.filter((tool) => tool !== host)) writeEntry(folder, entryOf(host, guest, { verdict: GREEN_VERDICT[guest] }));
    }
    greenFolder = folder;
  }
  return greenFolder;
}

/** A copy of the complete run folder. */
async function greenCopy(label) {
  return copyFlatFolder(await green(), freshPath(label));
}

/** The report lines of a folder and its exit code. */
async function report(folder, options = {}) {
  return crosscheck(['--report', folder], options);
}

/** Assert that a line comes before another in the output. */
function assertOrder(lines, ...wanted) {
  let at = -1;
  for (const text of wanted) {
    const next = lines.indexOf(text);
    assert.ok(next > at, `"${text}" after the line before it:\n${lines.join('\n')}`);
    at = next;
  }
}

// ---------------------------------------------------------------------------------------------
// --new

test('new: --new creates the run folder and the run file with exactly the run identifier; zero guest starts', async () => {
  const folder = freshPath('new');
  const tools = noTool();
  const before = guestStarts();
  const r = await crosscheck(['--new', folder], { bindings: tools.bindings, newRunId: () => RUN_ID });
  assert.deepEqual(r.lines, ['run folder: created - run file crosscheck-run.json written', 'result: ready (0) - run folder created']);
  assert.equal(r.exit, 0);
  assert.deepEqual(namesIn(folder), [RUN_FILE]);
  assert.equal(fs.readFileSync(path.join(folder, RUN_FILE), 'utf8'), `{\n  "run_id": "${RUN_ID}"\n}\n`);
  assert.deepEqual(startsSince(before), { claude: 0, codex: 0, vibe: 0, claudeVersion: 0 });
  assert.equal(tools.used(), 0, 'no resolver and no call path is used');
  const jsonFolder = freshPath('new-json');
  const json = await crosscheck(['--new', jsonFolder, '--json'], { newRunId: () => RUN_ID });
  assert.equal(json.lines.length, 1);
  assert.deepEqual(JSON.parse(json.lines[0]), { mode: 'new', result: 'ready', exit_code: 0, run_file: 'written', step: null });
  // the run folder and the run file of the --json call, and the starts after both calls
  assert.deepEqual(namesIn(jsonFolder), [RUN_FILE], 'the --json call: only the run file in the folder');
  assert.ok(fs.readFileSync(path.join(jsonFolder, RUN_FILE), 'utf8') === `{\n  "run_id": "${RUN_ID}"\n}\n`, 'the --json call: the run file holds exactly the run identifier');
  assert.deepEqual(startsSince(before), { claude: 0, codex: 0, vibe: 0, claudeVersion: 0 }, 'zero guest starts after both calls');
});

test('new: without an injected identifier the run identifier is 32 lowercase hexadecimal digits and differs between two folders', async () => {
  const ids = [];
  for (const label of ['id-a', 'id-b']) {
    const folder = freshPath(label);
    const r = await crosscheck(['--new', folder]);
    assert.equal(r.exit, 0, r.lines.join('\n'));
    const value = JSON.parse(fs.readFileSync(path.join(folder, RUN_FILE), 'utf8'));
    assert.deepEqual(Object.keys(value), ['run_id']);
    assert.match(value.run_id, /^[0-9a-f]{32}$/);
    ids.push(value.run_id);
  }
  assert.notEqual(ids[0], ids[1]);
});

test('new: an existing folder, file, link or dangling link is exit 2 with the usage error and the path in no line; afterwards the folder holds only its file, both files keep their content and each link is a link with the target it had before; zero guest starts', async (t) => {
  const folder = freshPath('exists-folder');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'keep.txt'), 'kept');
  const file = freshPath('exists-file');
  fs.writeFileSync(file, 'kept file');
  const cases = [['folder', folder], ['file', file]];
  const link = freshPath('exists-link');
  try {
    fs.symlinkSync(folder, link, 'junction');
    cases.push(['link', link]);
  } catch (error) {
    t.diagnostic(`no link case: ${error.code}`);
  }
  const dangling = freshPath('exists-dangling');
  try {
    const target = freshPath('gone-target');
    fs.mkdirSync(target);
    fs.symlinkSync(target, dangling, 'junction');
    fs.rmdirSync(target);
    cases.push(['dangling link', dangling]);
  } catch (error) {
    t.diagnostic(`no dangling link case: ${error.code}`);
  }
  // the target each link holds before the calls, compared with the target it holds after them
  const links = cases.filter(([label]) => label === 'link' || label === 'dangling link').map(([label, at]) => [label, at, fs.readlinkSync(at)]);
  const tools = noTool();
  const before = guestStarts();
  for (const [label, target] of cases) {
    for (const json of [false, true]) {
      const r = await crosscheck(['--new', target, ...(json ? ['--json'] : [])], { bindings: tools.bindings, newRunId: () => RUN_ID });
      assert.deepEqual(r.lines, [USAGE, 'usage error: --new: a file, folder or link exists at this path'], label);
      assert.equal(r.exit, 2, label);
      assert.ok(!r.lines.some((line) => line.includes(target)), `${label}: the path is in no line`);
    }
  }
  assert.deepEqual(namesIn(folder), ['keep.txt']);
  assert.equal(fs.readFileSync(path.join(folder, 'keep.txt'), 'utf8'), 'kept');
  assert.equal(fs.readFileSync(file, 'utf8'), 'kept file');
  // Compared as one text each; a failure names no path (the temp folder comes from the environment).
  for (const [label, at, target] of links) {
    let isLink;
    try {
      isLink = fs.lstatSync(at).isSymbolicLink();
    } catch {
      isLink = false;
    }
    assert.ok(isLink, `${label}: still a link after both calls`);
    assert.ok(fs.readlinkSync(at) === target, `${label}: the same target after both calls`);
  }
  assert.deepEqual(startsSince(before), { claude: 0, codex: 0, vibe: 0, claudeVersion: 0 });
  assert.equal(tools.used(), 0);
});

test('new: a folder whose parent does not exist and an injected identifier of another form are exit 20, the folder not created', async () => {
  const deep = path.join(freshPath('no-parent'), 'child');
  const r = await crosscheck(['--new', deep], { newRunId: () => RUN_ID });
  assert.deepEqual(r.lines, ['run folder: error - the folder could not be created', 'result: error (20) - the run folder could not be prepared']);
  assert.equal(r.exit, 20);
  assert.equal(fs.existsSync(deep), false);
  const folder = freshPath('bad-id');
  for (const id of ['ABCDEF0123456789ABCDEF0123456789', '0123', 42, undefined]) {
    const bad = await crosscheck(['--new', folder], { newRunId: () => id });
    assert.deepEqual(bad.lines, ['run file: error - the run identifier is not of the fixed form', 'result: error (20) - the run folder could not be prepared'], String(id));
    assert.equal(bad.exit, 20);
    assert.equal(fs.existsSync(folder), false, 'the folder not created');
  }
});

test('new: a source of the run identifier that throws gives the text lines of an identifier of another form and with --json the field step with the value identifier, exit 20, the folder not created', async () => {
  const folder = freshPath('id-throws');
  for (const json of [false, true]) {
    const r = await crosscheck(['--new', folder, ...(json ? ['--json'] : [])], { newRunId: () => { throw new Error('no random source'); } });
    if (json) assert.deepEqual(r.lines.map((line) => JSON.parse(line)), [{ mode: 'new', result: 'error', exit_code: 20, run_file: 'error', step: 'identifier' }]);
    else assert.deepEqual(r.lines, ['run file: error - the run identifier is not of the fixed form', 'result: error (20) - the run folder could not be prepared']);
    assert.equal(r.exit, 20);
    assert.equal(fs.existsSync(folder), false, 'the folder not created');
  }
});

// ---------------------------------------------------------------------------------------------
// --run

for (const host of TOOLS) {
  // With host codex the guests are Claude and Vibe, whose stand-ins run on every platform.
  test(`run --host ${host}: exactly the two other tools are started, the host never; one entry per direction with the fixed field list, state approved and verdict APPROVED, and a proof record with the fields of the fixed list in any order, the tool and stand-in version of the guest, is_error false, exit_code 0, abort_reason null, a text as session_id and the two usage fields`, { skip: host !== 'codex' && CODEX_SKIP }, async () => {
    const folder = await newFolder(`run-${host}`);
    const guests = TOOLS.filter((tool) => tool !== host);
    const [first, second] = guests;
    const events = [];
    const before = guestStarts();
    const r = await runHost(folder, host, { events });
    const starts = startsSince(before);
    assert.equal(r.exit, 0, r.lines.join('\n'));
    assert.equal(r.last, `result: countable (0) - both directions of host ${host} countable`);
    // The resolution before the self-test, observed at the calls themselves in one event list: the first
    // folder the run creates is the synthetic folder of the command; each guest is resolved once with
    // exactly that folder as the root (the same path, not a name of the same form), before every start of
    // that guest, and the second guest only after every start of the first. The call path of the guest
    // resolves the program again inside the self-test (its own resolver, not the one observed here).
    const order = events.map((e) => (e.kind === 'folder' ? 'folder created' : e.kind === 'resolve' ? `${e.tool} resolve` : `${e.tool} ${e.start} start`)).join('\n');
    assert.equal(events[0]?.kind, 'folder', `the first event of the run is the synthetic folder of the command:\n${order}`);
    const synthetic = events[0].real;
    assert.equal(typeof synthetic, 'string', 'the real path of the synthetic folder was read when it was created');
    const indexOf = (guest, kind) => events.flatMap((e, i) => (e.kind === kind && e.tool === guest ? [i] : []));
    for (const guest of guests) {
      const resolves = indexOf(guest, 'resolve');
      assert.equal(resolves.length, 1, `${guest}: resolved once by the command:\n${order}`);
      // Compared as one text; a failure names no path (the temp folder comes from the environment).
      assert.ok(events[resolves[0]].root === synthetic, `${guest}: the resolver receives the very folder the command created`);
      const started = indexOf(guest, 'start');
      assert.ok(started.length >= 1, `${guest}: started:\n${order}`);
      assert.ok(started.every((i) => i > resolves[0]), `${guest}: resolved before every start of the guest:\n${order}`);
    }
    assert.ok(indexOf(first, 'start').every((i) => i < indexOf(second, 'resolve')[0]), `${second} is resolved only after every start of ${first}:\n${order}`);
    assert.ok(events.every((e) => e.kind !== 'start' || guests.includes(e.tool)), `only the guests start:\n${order}`);
    assert.equal(fs.existsSync(synthetic), false, 'the synthetic folder of the command is removed');
    assert.equal(starts[host], 0, 'the host tool is never started');
    for (const guest of guests) assert.ok(starts[guest] >= 1, `${guest} is started`);
    assert.equal(r.guard.used.count, 0, 'the host binding is never resolved or called');
    for (const guest of guests) {
      assert.equal(r.rigs[guest].calls.length, 1, `${guest}: one self-test call`);
      assert.equal(r.rigs[guest].resolved.length, 1, `${guest}: resolved once by the command before its self-test`);
    }
    if (guests.includes('vibe')) assert.equal(r.rigs.vibe.calls[0].model, MODEL, 'the model reaches the Vibe guest');
    for (const guest of TOOLS.filter((tool) => tool !== host && tool !== 'vibe')) assert.equal(r.rigs[guest].calls[0].model, undefined, `${guest} gets no model`);
    assert.equal(r.lines[0], 'run file: read - crosscheck-run.json');
    assertOrder(r.lines,
      `${first} resolve: ok - program found`,
      `entry entry-${host}-${first}.json: written`,
      `${host} -> ${first}: countable - approved, APPROVED, proof complete`,
      `${second} resolve: ok - program found`,
      `entry entry-${host}-${second}.json: written`,
      `${host} -> ${second}: countable - approved, APPROVED, proof complete`);
    for (const guest of guests) {
      const own = r.lines.filter((line) => line.startsWith(`${guest} B2 `));
      assert.ok(own.at(-1) === `${guest} B2 ${SELFTEST_RESULT[guest]}`, `${guest}: its last self-test line in the text lines is the complete result line of its self-test`);
    }
    assert.deepEqual(namesIn(folder), [RUN_FILE, `entry-${host}-${first}.json`, `entry-${host}-${second}.json`].sort());
    for (const guest of guests) {
      const entry = readEntry(folder, host, guest);
      assert.deepEqual(Object.keys(entry), ENTRY_FIELDS);
      assert.deepEqual({ ...entry, proof: undefined }, { run_id: RUN_ID, host, guest, state: 'approved', verdict: 'APPROVED', reason: null, proof: undefined });
      assert.deepEqual(Object.keys(entry.proof).sort(), [...PROOF_FIELDS].sort());
      assert.deepEqual({ tool: entry.proof.tool, version: entry.proof.version, is_error: entry.proof.is_error, exit_code: entry.proof.exit_code, abort_reason: entry.proof.abort_reason }, { tool: guest, version: PROOF_VERSION[guest], is_error: false, exit_code: 0, abort_reason: null });
      assert.equal(typeof entry.proof.session_id, 'string');
      assert.deepEqual(Object.keys(entry.proof.usage).sort(), ['input_tokens', 'output_tokens']);
    }
  });
}

for (const host of TOOLS) {
  // With host codex the guests are Claude and Vibe, whose stand-ins run on every platform.
  test(`run --host ${host} --json: one object with both directions; the last of the lines of each direction is the fixed result text of an approved self-test of its guest at its stand-in`, { skip: host !== 'codex' && CODEX_SKIP }, async () => {
    const folder = await newFolder(`run-json-${host}`);
    const guests = TOOLS.filter((tool) => tool !== host);
    const r = await runHost(folder, host, { json: true });
    assert.equal(r.lines.length, 1, r.lines.join('\n'));
    const value = JSON.parse(r.lines[0]);
    assert.equal(value.mode, 'run');
    assert.equal(value.host, host);
    assert.equal(value.result, 'countable');
    assert.equal(value.exit_code, 0);
    assert.deepEqual(value.directions.map((d) => [d.host, d.guest, d.resolve, d.status, d.entry, d.state, d.verdict, d.reason, d.proof_stored]), guests.map((guest) => [host, guest, 'ok', 'countable', 'written', 'approved', 'APPROVED', null, true]));
    for (const guest of guests) {
      const d = value.directions.find((item) => item.guest === guest);
      assert.ok(Array.isArray(d.lines) && d.lines.at(-1) === SELFTEST_RESULT[guest], `${guest}: its last line with --json is the complete result line of its self-test`);
    }
    assert.equal(r.exit, 0);
  });
}

test('run --host claude without --model: the Vibe guest takes the default model zai-glm-5-3-flash, printed by its self-test and passed to its call', { skip: CODEX_SKIP }, async () => {
  const folder = await newFolder('model-default');
  const r = await runHost(folder, 'claude', { model: null });
  assert.equal(r.exit, 0, r.lines.join('\n'));
  assert.equal(r.rigs.vibe.calls[0].model, 'zai-glm-5-3-flash');
  assert.ok(r.lines.includes('vibe B2 model: set - zai-glm-5-3-flash'), r.lines.join('\n'));
  assert.equal(r.rigs.codex.calls[0].model, undefined, 'codex gets no model');
});

test('run: the --model rule for each host (optional with claude and codex, refused with vibe); exit 2, zero guest starts', async () => {
  const folder = await newFolder('model-rule');
  const cases = [
    [['--run', folder, '--host', 'vibe', '--model', MODEL], 'usage error: --model: not an option with --host vibe'],
    [['--run', folder, '--host', 'claude', '--model', '-x'], 'usage error: --model: must be a plain name (no white space, no leading -)'],
  ];
  for (const [args, expected] of cases) {
    const tools = noTool();
    const before = guestStarts();
    const r = await crosscheck(args, { bindings: tools.bindings });
    assert.deepEqual(r.lines, [USAGE, expected], args.join(' '));
    assert.equal(r.exit, 2);
    assert.deepEqual(startsSince(before), { claude: 0, codex: 0, vibe: 0, claudeVersion: 0 });
    assert.equal(tools.used(), 0);
  }
  assert.deepEqual(namesIn(folder), [RUN_FILE], 'no entry written');
});

test('run: a missing folder, a missing run file and a run file that is a folder are exit 2, zero guest starts', async (t) => {
  const missing = freshPath('run-missing');
  const empty = freshPath('run-empty');
  fs.mkdirSync(empty);
  const asFolder = freshPath('run-file-folder');
  fs.mkdirSync(asFolder);
  fs.mkdirSync(path.join(asFolder, RUN_FILE));
  const cases = [
    [missing, 'usage error: --run: no run folder at this path'],
    [empty, 'usage error: --run: no run file in this folder'],
    [asFolder, 'usage error: --run: run file refused (run file: not a regular file)'],
  ];
  const fileAsFolder = freshPath('run-folder-is-file');
  fs.writeFileSync(fileAsFolder, 'a file');
  cases.push([fileAsFolder, 'usage error: --run: no run folder at this path']);
  for (const [folder, expected] of cases) {
    const tools = noTool();
    const before = guestStarts();
    const r = await crosscheck(['--run', folder, '--host', 'vibe'], { bindings: tools.bindings });
    assert.deepEqual(r.lines, [USAGE, expected]);
    assert.equal(r.exit, 2);
    assert.deepEqual(startsSince(before), { claude: 0, codex: 0, vibe: 0, claudeVersion: 0 });
    assert.equal(tools.used(), 0);
  }
  assert.deepEqual(namesIn(empty), [], 'nothing written');
  t.diagnostic('refused run file forms: see the test of the run file forms');
});

// ---------------------------------------------------------------------------------------------
// The report

test('report: six entries with approved and with revise pairs give six countable directions with these pairs and the report green, exit 0, in text and --json; zero guest starts during the text call, and after the text call and after both calls the folder holds the same file names with the same bytes', async () => {
  const folder = await greenCopy('report-green');
  const before = guestStarts();
  const names = namesIn(folder);
  const bytes = names.map((name) => fs.readFileSync(path.join(folder, name)));
  const tools = noTool();
  const r = await report(folder, { bindings: tools.bindings });
  assert.deepEqual(r.lines, GREEN_LINES);
  assert.equal(r.exit, 0);
  assert.deepEqual(startsSince(before), { claude: 0, codex: 0, vibe: 0, claudeVersion: 0 });
  assert.equal(tools.used(), 0);
  assert.deepEqual(namesIn(folder), names);
  assert.deepEqual(names.map((name) => fs.readFileSync(path.join(folder, name))), bytes, 'the same bytes after the text call');
  const viaJson = await crosscheck(['--report', folder, '--json'], { bindings: tools.bindings });
  assert.equal(viaJson.lines.length, 1);
  const value = JSON.parse(viaJson.lines[0]);
  assert.deepEqual({ mode: value.mode, result: value.result, exit_code: value.exit_code, run_file: value.run_file, files: value.files }, { mode: 'report', result: 'green', exit_code: 0, run_file: 'read', files: [] });
  // each direction with its status and its file
  assert.deepEqual(value.directions.map((d) => `${d.host} ${d.guest} ${d.status} | ${d.files.join(',')}`), [
    'claude codex countable | entry-claude-codex.json',
    'claude vibe countable | entry-claude-vibe.json',
    'codex claude countable | entry-codex-claude.json',
    'codex vibe countable | entry-codex-vibe.json',
    'vibe claude countable | entry-vibe-claude.json',
    'vibe codex countable | entry-vibe-codex.json',
  ]);
  // the pair in the detail of each direction: a string, strictly equal to the expected text; a failure
  // names the direction, never the value
  const expectedDetails = [
    ['claude', 'codex', 'approved, APPROVED, proof complete'],
    ['claude', 'vibe', 'approved, APPROVED, proof complete'],
    ['codex', 'claude', 'revise, REVISE, proof complete'],
    ['codex', 'vibe', 'approved, APPROVED, proof complete'],
    ['vibe', 'claude', 'revise, REVISE, proof complete'],
    ['vibe', 'codex', 'approved, APPROVED, proof complete'],
  ];
  for (const [i, [host, guest, expected]] of expectedDetails.entries()) {
    const d = value.directions[i];
    assert.ok(typeof d.detail === 'string' && d.detail === expected, `${host} -> ${guest}: the detail is the expected pair as a string`);
  }
  assert.equal(viaJson.exit, 0);
  assert.equal(tools.used(), 0);
  // the end state after both calls: the same file names with the same bytes
  assert.deepEqual(namesIn(folder), names);
  assert.deepEqual(names.map((name) => fs.readFileSync(path.join(folder, name))), bytes, 'the same bytes after both calls');
});

test('report over entries that --run wrote: the run of host codex (Claude and Vibe at their stand-ins) is exit 0, and with the four other entries as files the report gives six countable directions and the result green, exit 0', async () => {
  const folder = await newFolder('report-run-codex');
  const r = await runHost(folder, 'codex', { verdicts: { claude: 'REVISE' } });
  assert.equal(r.exit, 0, r.lines.join('\n'));
  for (const [host, guest] of [['claude', 'codex'], ['claude', 'vibe'], ['vibe', 'claude'], ['vibe', 'codex']]) writeEntry(folder, entryOf(host, guest, { verdict: GREEN_VERDICT[guest] }));
  const rep = await report(folder);
  assert.deepEqual(rep.lines, GREEN_LINES);
  assert.equal(rep.exit, 0);
  assert.deepEqual([readEntry(folder, 'codex', 'claude').proof.version, readEntry(folder, 'codex', 'vibe').proof.version], [PROOF_VERSION.claude, PROOF_VERSION.vibe], 'the two entries of host codex carry the records of the stand-ins');
});

test('report after --run with --host claude, codex and vibe in one folder, the guests at their stand-ins and each run exit 0: the report gives six countable directions and the result green, exit 0', { skip: CODEX_SKIP }, async () => {
  const folder = await newFolder('report-run-all');
  for (const host of TOOLS) {
    const r = await runHost(folder, host, { verdicts: { claude: 'REVISE' } });
    assert.equal(r.exit, 0, r.lines.join('\n'));
  }
  const rep = await report(folder);
  assert.deepEqual(rep.lines, GREEN_LINES);
  assert.equal(rep.exit, 0);
});

test('report: five entries of this run and a sixth entry with the identifier of another run give five countable directions, the sixth missing, its file named open and the report open, exit 20', async () => {
  const older = await newFolder('older', OTHER_ID);
  const r1 = await runHost(older, 'codex');
  assert.equal(r1.exit, 0, r1.lines.join('\n'));
  const folder = await greenCopy('report-old');
  fs.copyFileSync(entryFile(older, 'codex', 'vibe'), entryFile(folder, 'codex', 'vibe'));
  const r = await report(folder);
  assert.deepEqual(r.lines, [
    GREEN_LINES[0],
    GREEN_LINES[1],
    GREEN_LINES[2],
    'codex -> vibe: missing - no entry of this run',
    GREEN_LINES[4],
    GREEN_LINES[5],
    'file entry-codex-vibe.json: open - run identifier does not match the run file of this folder',
    'result: open (20) - 5 of 6 directions countable',
  ]);
  assert.equal(r.exit, 20);
});

test('report: one direction twice instead of the missing one gives that direction twice and the other missing, the file of the copy named open and the report open, exit 20', async () => {
  const folder = await greenCopy('report-twice');
  fs.copyFileSync(entryFile(folder, 'vibe', 'claude'), entryFile(folder, 'vibe', 'codex'));
  const r = await report(folder);
  assert.deepEqual(r.lines, [
    GREEN_LINES[0],
    GREEN_LINES[1],
    GREEN_LINES[2],
    GREEN_LINES[3],
    'vibe -> claude: twice - present in entry-vibe-claude.json, entry-vibe-codex.json',
    'vibe -> codex: missing - no entry of this run',
    'file entry-vibe-codex.json: open - host and guest do not match the file name',
    'result: open (20) - 4 of 6 directions countable',
  ]);
  assert.equal(r.exit, 20);
});

test('report: two entries whose host and guest do not match their file names (swapped) keep the report from green even with six countable directions', async () => {
  const folder = await greenCopy('report-swap');
  const a = fs.readFileSync(entryFile(folder, 'claude', 'codex'));
  const b = fs.readFileSync(entryFile(folder, 'claude', 'vibe'));
  fs.writeFileSync(entryFile(folder, 'claude', 'codex'), b);
  fs.writeFileSync(entryFile(folder, 'claude', 'vibe'), a);
  const r = await report(folder);
  assert.deepEqual(r.lines.slice(0, 6), GREEN_LINES.slice(0, 6));
  assert.deepEqual(r.lines.slice(6), [
    'file entry-claude-codex.json: open - host and guest do not match the file name',
    'file entry-claude-vibe.json: open - host and guest do not match the file name',
    'result: open (20) - 6 of 6 directions countable',
  ]);
  assert.equal(r.exit, 20);
});

test('report: a folder entry that is not a regular file (a subfolder, a link) makes the report red and is named; no call of the eight observed file functions names a path below it', async (t) => {
  const folder = await greenCopy('report-other');
  fs.mkdirSync(path.join(folder, 'sub'));
  fs.writeFileSync(path.join(folder, 'sub', 'entry-claude-codex.json'), 'not read');
  const expectedFiles = ['file sub: red - not a regular file'];
  try {
    fs.symlinkSync(path.join(folder, 'sub'), path.join(folder, 'zz-link'), 'junction');
    expectedFiles.push('file zz-link: red - not a regular file');
  } catch (error) {
    t.diagnostic(`no link case: ${error.code}`);
  }
  // While the report runs, every call of these eight file functions whose first argument names a path
  // below the subfolder or the link is counted, and every such call on the subfolder or the link itself
  // other than by `lstatSync`. The first argument may be a text, a `file:` URL or a Buffer; it is compared
  // after `path.resolve` and lower-casing, so another spelling of the same path is not covered. Only calls
  // through the default export of `node:fs` are observed.
  const others = [path.join(folder, 'sub'), path.join(folder, 'zz-link')].map((dir) => dir.toLowerCase());
  const pathOf = (value) => {
    if (typeof value === 'string') return value;
    if (value instanceof URL) return value.protocol === 'file:' ? fileURLToPath(value) : null;
    if (Buffer.isBuffer(value)) return value.toString();
    return null;
  };
  const reached = [];
  for (const name of ['openSync', 'readFileSync', 'lstatSync', 'statSync', 'readdirSync', 'opendirSync', 'existsSync', 'accessSync']) {
    const original = fs[name];
    t.mock.method(fs, name, (...args) => {
      const given = pathOf(args[0]);
      if (given !== null) {
        const at = path.resolve(given).toLowerCase();
        if (others.some((dir) => at.startsWith(`${dir}${path.sep}`) || (at === dir && name !== 'lstatSync'))) reached.push(`${name} ${path.relative(folder, given)}`);
      }
      return original(...args);
    });
  }
  let r;
  try {
    r = await report(folder);
  } finally {
    t.mock.restoreAll();
  }
  assert.deepEqual(reached, [], 'no call of openSync, readFileSync, lstatSync, statSync, readdirSync, opendirSync, existsSync or accessSync named a path below the subfolder or the link');
  assert.deepEqual(r.lines, [...GREEN_LINES.slice(0, 6), ...expectedFiles, 'result: red (20) - invalid files in the run folder; 6 of 6 directions countable']);
  assert.equal(r.exit, 20);
});

test('report: a missing folder, a file instead of a folder and a link to a run folder are exit 2, zero guest starts', async (t) => {
  const file = freshPath('report-file');
  fs.writeFileSync(file, 'x');
  const cases = [freshPath('report-missing'), file];
  const target = await newFolder('report-link-target');
  const link = freshPath('report-link');
  try {
    fs.symlinkSync(target, link, 'junction');
    cases.push(link);
  } catch (error) {
    t.diagnostic(`no link case: ${error.code}`);
  }
  const before = guestStarts();
  for (const folder of cases) {
    const tools = noTool();
    const r = await crosscheck(['--report', folder], { bindings: tools.bindings });
    assert.deepEqual(r.lines, [USAGE, 'usage error: --report: no run folder at this path']);
    assert.equal(r.exit, 2);
    assert.equal(tools.used(), 0);
  }
  assert.deepEqual(startsSince(before), { claude: 0, codex: 0, vibe: 0, claudeVersion: 0 });
});

test('report: a run folder whose listing fails (readdirSync throws) is exit 2 with the usage error, in text and --json; after both calls zero guest starts and the folder holds the same file names with the same bytes', async (t) => {
  const folder = await greenCopy('report-unlisted');
  const names = namesIn(folder);
  const bytes = names.map((name) => fs.readFileSync(path.join(folder, name)));
  const original = fs.readdirSync;
  const refused = { count: 0 };
  t.mock.method(fs, 'readdirSync', (...args) => {
    if (typeof args[0] === 'string' && path.resolve(args[0]) === folder) {
      refused.count += 1;
      throw Object.assign(new Error('the folder cannot be listed'), { code: 'EACCES' });
    }
    return original(...args);
  });
  const tools = noTool();
  const before = guestStarts();
  const seen = [];
  try {
    for (const json of [false, true]) seen.push(await crosscheck(['--report', folder, ...(json ? ['--json'] : [])], { bindings: tools.bindings }));
  } finally {
    t.mock.restoreAll();
  }
  assert.equal(refused.count, 2, 'the listing of the run folder failed in each call');
  for (const r of seen) {
    assert.deepEqual(r.lines, [USAGE, 'usage error: --report: no run folder at this path']);
    assert.equal(r.exit, 2);
  }
  assert.deepEqual(startsSince(before), { claude: 0, codex: 0, vibe: 0, claudeVersion: 0 });
  assert.equal(tools.used(), 0);
  assert.deepEqual(namesIn(folder), names);
  assert.deepEqual(names.map((name) => fs.readFileSync(path.join(folder, name))), bytes, 'the same bytes after both calls');
});

test('report: over a folder without a run file the six directions are missing, the run file is named red and the report is red with 0 of 6 directions countable, exit 20', async () => {
  const folder = await greenCopy('no-run-file');
  fs.unlinkSync(path.join(folder, RUN_FILE));
  const r = await report(folder);
  assert.deepEqual(r.lines.slice(0, 7), [
    'claude -> codex: missing - no entry of this run',
    'claude -> vibe: missing - no entry of this run',
    'codex -> claude: missing - no entry of this run',
    'codex -> vibe: missing - no entry of this run',
    'vibe -> claude: missing - no entry of this run',
    'vibe -> codex: missing - no entry of this run',
    'run file: red - no run file in this folder',
  ]);
  assert.equal(r.last, 'result: red (20) - invalid files in the run folder; 0 of 6 directions countable');
  assert.equal(r.exit, 20);
});

// ---------------------------------------------------------------------------------------------
// A guest that the real resolver cannot find

/** The four keys that `blindEnv` sets to an empty folder. */
const BLIND_KEYS = ['APPDATA', 'CODEX_HOME', 'LOCALAPPDATA', 'PATH'];

/**
 * Computed at the call of a resolver, from the environment it receives: whether that environment holds
 * each of the four keys once (in no other letter case), whether each of them is the folder `blind`, and
 * whether that folder is empty. Only these booleans are kept, never the environment or a value of it, so
 * a later change of the environment cannot change them.
 */
function blindAtCall(env, blind) {
  const keys = Object.keys(env ?? {}).filter((key) => BLIND_KEYS.includes(key.toUpperCase())).sort();
  return {
    once: keys.length === BLIND_KEYS.length && keys.every((key, i) => key === BLIND_KEYS[i]),
    ...Object.fromEntries(BLIND_KEYS.map((key) => [key, env?.[key] === blind])),
    empty: fs.readdirSync(blind).length === 0,
  };
}

/** Assert the booleans of `blindAtCall`; a failure names only the key and the call, never a value. */
function assertBlind(checks, label) {
  assert.ok(checks.once === true, `${label}: each of the four keys once, in upper case`);
  for (const key of BLIND_KEYS) assert.ok(checks[key] === true, `${label}: ${key} is the empty folder`);
  assert.ok(checks.empty === true, `${label}: the folder is empty at the call`);
}

// The other guest of each case is Claude or Vibe, whose stand-ins run on every platform; the unresolved
// guest is never started, Codex included.
const RESOLVE_CASES = [
  { host: 'claude', guest: 'codex', resolve: resolveCodex, reason: CODEX_NOT_FOUND, other: 'vibe' },
  { host: 'codex', guest: 'claude', resolve: resolveClaude, reason: 'claude not found on the search path', other: 'vibe' },
  { host: 'codex', guest: 'vibe', resolve: resolveVibe, reason: 'vibe not found on the search path', other: 'claude' },
];

for (const { host, guest, resolve, reason, other } of RESOLVE_CASES) {
  test(`${guest}: the real resolver receives PATH, LOCALAPPDATA, APPDATA and CODEX_HOME as an empty folder and returns skipped; in the run its resolve line, the line of the written entry and the direction skipped with the reason of the entry in this order, and the direction of the other guest countable; zero guest starts of ${guest} after the run and after the report; the report open`, async () => {
    const blind = fs.mkdtempSync(path.join(temp.stateBase, 'blind-'));
    const folder = await greenCopy(`unresolved-${guest}`);
    const results = [];
    const calls = { count: 0 };
    const refuse = async () => {
      calls.count += 1;
      throw new Error('no call of an unresolved guest');
    };
    // at the call of the resolver: the booleans about the environment it receives and the empty folder
    const received = [];
    const unresolved = { binding: { resolve: (input) => { received.push(blindAtCall(input?.env, blind)); const value = resolve(input); results.push(value); return value; }, callPath: refuse, probePath: refuse }, calls: [], resolved: [], cleanup: () => {} };
    const before = guestStarts();
    const r = await runHost(folder, host, { rigs: { [guest]: unresolved }, env: blindEnv(blind), verdicts: { claude: 'REVISE' } });
    const starts = startsSince(before);
    // the real resolver ran with the four keys as the empty folder and found nothing, before anything else
    // of this direction
    assert.equal(results.length, 1);
    assertBlind(received[0], `${guest} resolver`);
    assert.deepEqual({ ok: results[0].ok, state: results[0].state, reason: results[0].reason }, { ok: false, state: 'skipped', reason });
    assertOrder(r.lines, `${guest} resolve: skipped - ${reason}`, `entry entry-${host}-${guest}.json: written`, `${host} -> ${guest}: skipped - ${UNRESOLVED}`);
    assert.ok(!r.lines.some((line) => line.startsWith(`${guest} B2 `)), 'no self-test of the unresolved guest');
    assert.equal(calls.count, 0, 'no call of the unresolved guest');
    assert.equal(starts[guest], 0, 'zero starts of the unresolved guest');
    if (guest === 'claude') assert.equal(starts.claudeVersion, 0, 'zero version starts of the unresolved Claude guest');
    assert.ok(starts[other] >= 1, 'the other guest runs');
    assert.ok(r.lines.includes(`${host} -> ${other}: countable - approved, APPROVED, proof complete`) || r.lines.includes(`${host} -> ${other}: countable - revise, REVISE, proof complete`), r.lines.join('\n'));
    assert.equal(r.last, `result: open (20) - 1 of 2 directions of host ${host} countable`);
    assert.equal(r.exit, 20);
    const entry = readEntry(folder, host, guest);
    assert.deepEqual(entry, { run_id: RUN_ID, host, guest, state: 'skipped', verdict: null, reason: UNRESOLVED, proof: null });
    const rep = await report(folder);
    assert.ok(rep.lines.includes(`${host} -> ${guest}: skipped - ${UNRESOLVED}`), rep.lines.join('\n'));
    assert.equal(rep.last, 'result: open (20) - 5 of 6 directions countable');
    assert.equal(rep.exit, 20);
    assert.equal(startsSince(before)[guest], 0, 'zero starts of the unresolved guest after the report');
  });
}

// ---------------------------------------------------------------------------------------------
// Forms of the entry files and of the run file

/** A copy of the complete folder with entry-claude-codex.json replaced by `content` (an object, a text or bytes). */
async function withEntry(label, content) {
  const folder = await greenCopy(label);
  const file = entryFile(folder, 'claude', 'codex');
  fs.writeFileSync(file, typeof content === 'string' || Buffer.isBuffer(content) ? content : `${JSON.stringify(content, null, 2)}\n`);
  return folder;
}

const RED_ONE = 'result: red (20) - invalid files in the run folder; 5 of 6 directions countable';

async function assertEntryRed(label, content, fieldAndReason) {
  const folder = await withEntry(label, content);
  let r;
  await assert.doesNotReject(async () => {
    r = await report(folder);
  });
  assert.deepEqual(r.lines, ['claude -> codex: missing - no entry of this run', ...GREEN_LINES.slice(1, 6), `file entry-claude-codex.json: red - invalid in form (${fieldAndReason})`, RED_ONE], label);
  assert.equal(r.exit, 20, label);
}

for (const field of PROOF_FIELDS) {
  test(`proof: an entry file whose proof record has no ${field} is named red with the field and the report is red, exit 20`, async () => {
    const entry = readEntry(await green(), 'claude', 'codex');
    delete entry.proof[field];
    await assertEntryRed(`proof-${field}`, entry, `proof.${field}: missing required field`);
  });
}

for (const field of ['input_tokens', 'output_tokens']) {
  test(`proof: an entry file whose proof record has no usage.${field} is named red with the field and the report is red, exit 20`, async () => {
    const entry = readEntry(await green(), 'claude', 'codex');
    delete entry.proof.usage[field];
    await assertEntryRed(`usage-${field}`, entry, `proof.usage.${field}: missing required field`);
  });
}

test('entry: for each form listed in the test the report call returns without rejection and exit 20, the file named red with the field, or `entry` for the whole file; with an entry with CR LF line ends the report is green', async () => {
  const base = () => readEntry(greenFolder, 'claude', 'codex');
  await green();
  const text = `${JSON.stringify(base(), null, 2)}\n`;
  const infinite = text.replace(/"duration_ms": [0-9]+/, '"duration_ms": 1e999');
  assert.notEqual(infinite, text, 'the duration literal was replaced');
  const object = (mutate) => {
    const entry = base();
    mutate(entry);
    return entry;
  };
  const cases = [
    ['wrong type', object((e) => { e.host = 5; }), 'host: must be a string'],
    ['wrong type in the proof', object((e) => { e.proof.model = 7; }), 'proof.model: must be a string'],
    ['null', object((e) => { e.host = null; }), 'host: must not be null'],
    ['null in the proof', object((e) => { e.proof.model = null; }), 'proof.model: must not be null'],
    ['empty', object((e) => { e.guest = ''; }), 'guest: must not be empty'],
    ['white space only', object((e) => { e.proof.session_id = '   '; }), 'proof.session_id: must not be white space only'],
    ['missing field', object((e) => { delete e.state; }), 'state: missing required field'],
    ['unknown field', object((e) => { e.extra = 1; }), 'entry: unknown field'],
    ['unknown field in the proof', object((e) => { e.proof.extra = 1; }), 'proof: unknown field'],
    ['unknown field in usage', object((e) => { e.proof.usage.extra = 1; }), 'proof.usage: unknown field'],
    ['NUL', object((e) => { e.proof.model = 'a\u0000b'; }), 'proof.model: contains NUL, control or invisible characters'],
    ['soft hyphen', object((e) => { e.proof.model = 'a\u00adb'; }), 'proof.model: contains NUL, control or invisible characters'],
    ['zero width space', object((e) => { e.proof.version = '2.1\u200b'; }), 'proof.version: contains NUL, control or invisible characters'],
    ['invisible in a field', object((e) => { e.host = 'claude\u2060'; }), 'host: contains NUL, control or invisible characters'],
    ['run identifier form', object((e) => { e.run_id = 'ABC'; }), 'run_id: must be a run identifier (32 lowercase hexadecimal digits)'],
    ['unknown host', object((e) => { e.host = 'gpt'; }), 'host: unknown tool'],
    ['guest equals host', object((e) => { e.guest = 'claude'; }), 'guest: must differ from host'],
    ['unknown state', object((e) => { e.state = 'done'; }), 'state: unknown state'],
    ['verdict', object((e) => { e.verdict = 'YES'; }), 'verdict: must be APPROVED, REVISE or null'],
    ['reason without skipped', object((e) => { e.reason = 'fine'; }), 'reason: must be null unless the state is skipped'],
    ['free reason of a skipped entry', object((e) => { e.state = 'skipped'; e.verdict = null; e.proof = null; e.reason = 'because'; }), 'reason: must be one of the fixed reasons'],
    ['proof of a skipped entry', object((e) => { e.state = 'skipped'; e.verdict = null; e.reason = 'the guest program could not be resolved'; }), 'proof: must be null for a skipped entry'],
    ['proof not an object', object((e) => { e.proof = 'x'; }), 'proof: must be an object or null'],
    ['proof of another tool', object((e) => { e.proof.tool = 'vibe'; }), 'proof.tool: must name the guest'],
    ['duration zero', object((e) => { e.proof.duration_ms = 0; }), 'proof.duration_ms: must be a number above zero'],
    ['usage count', object((e) => { e.proof.usage.input_tokens = -1; }), 'proof.usage.input_tokens: must be a non-negative whole number'],
    ['usage not an object', object((e) => { e.proof.usage = 3; }), 'proof.usage: must be an object'],
    ['error flag not a boolean', object((e) => { e.proof.is_error = 'no'; }), 'proof.is_error: must be a boolean'],
    ['exit code not a whole number', object((e) => { e.proof.exit_code = 0.5; }), 'proof.exit_code: must be a whole number'],
    ['abort reason form', object((e) => { e.proof.abort_reason = 5; }), 'proof.abort_reason: must be null or text'],
    ['proof check: error flag set', object((e) => { e.proof.is_error = true; }), 'proof.is_error: must be false (the proof check of the protocol)'],
    ['proof check: non-zero exit code', object((e) => { e.proof.exit_code = 3; }), 'proof.exit_code: must be 0 (the proof check of the protocol)'],
    ['proof check: negative exit code', object((e) => { e.proof.exit_code = -1; }), 'proof.exit_code: must be 0 (the proof check of the protocol)'],
    ['proof check: run cut short', object((e) => { e.proof.abort_reason = 'cut short'; }), 'proof.abort_reason: must be null (the proof check of the protocol)'],
    // a record that the protocol refuses with every named field in order: the field proof itself
    ['proof check: a duration above the largest safe integer', object((e) => { e.proof.duration_ms = 2 ** 60; }), 'proof: fails the proof check of the protocol'],
    // a number literal beyond the range of a double: the reader gives Infinity, which is no duration
    ['duration not finite', infinite, 'proof.duration_ms: must be a number above zero'],
    ['not an object', '[]\n', 'entry: must be a JSON object'],
    ['null instead of an object', 'null\n', 'entry: must be a JSON object'],
    ['a number instead of an object', '5\n', 'entry: must be a JSON object'],
    ['duplicate key', text.replace('{', '{\n  "host": "claude",'), 'host: duplicate key'],
    ['duplicate unknown key', text.replace('{', '{\n  "zz": 1,\n  "zz": 1,'), 'entry: duplicate key'],
    ['reserved key __proto__', text.replace('{', '{\n  "__proto__": {},'), 'entry: reserved key'],
    ['reserved key constructor in the proof', text.replace('"proof": {', '"proof": {\n    "constructor": 1,'), 'entry: reserved key'],
    ['unreadable UTF-8', Buffer.concat([Buffer.from(text.slice(0, 20)), Buffer.from([0xc3, 0x28]), Buffer.from(text.slice(20))]), 'entry: not valid UTF-8'],
    ['truncated UTF-8', Buffer.concat([Buffer.from(text.trimEnd().slice(0, -1)), Buffer.from([0xe2, 0x82])]), 'entry: not valid UTF-8'],
    ['truncated JSON', text.slice(0, 60), 'entry: invalid JSON'],
    ['empty file', '', 'entry: invalid JSON'],
    ['white space only file', ' \n\t\n', 'entry: invalid JSON'],
    ['byte order mark', `\ufeff${text}`, 'entry: byte order mark is not allowed'],
    ['larger than the read limit', `${text}${' '.repeat(RECORD_READ_LIMIT)}`, 'entry: larger than the read limit'],
  ];
  for (const [label, content, expected] of cases) await assertEntryRed(`entry-${label.replace(/[^a-z0-9]+/gi, '-')}`, content, expected);
  // a foreign line ending is white space for JSON: accepted, green
  const crlf = await withEntry('crlf', text.replaceAll('\n', '\r\n'));
  assert.deepEqual((await report(crlf)).lines, GREEN_LINES);
});

test('entry: for null, undefined, an empty array, 5, the text "entry" and true the exported entry check returns ok false, the field `entry` and the reason `must be a JSON object`, and throws for none of these six values', () => {
  for (const value of [null, undefined, [], 5, 'entry', true]) {
    let checked;
    assert.doesNotThrow(() => {
      checked = checkEntry(value);
    });
    assert.deepEqual(checked, { ok: false, field: 'entry', reason: 'must be a JSON object' }, String(value));
  }
});

test('run file: for each form listed in the test the report call returns without rejection and exit 20, the run file named red with the field and reason, and --run is exit 2 with the same field and reason and zero guest starts; with a run file with CR LF line ends the report is green', async () => {
  const text = `{\n  "run_id": "${RUN_ID}"\n}\n`;
  const cases = [
    ['wrong type', '{"run_id": 5}', 'run_id: must be a string'],
    ['null', '{"run_id": null}', 'run_id: must not be null'],
    ['empty', '{"run_id": ""}', 'run_id: must not be empty'],
    ['white space only', '{"run_id": "   "}', 'run_id: must not be white space only'],
    ['NUL', `{"run_id": "${RUN_ID}\\u0000"}`, 'run_id: contains NUL, control or invisible characters'],
    ['soft hyphen', `{"run_id": "${RUN_ID}\u00ad"}`, 'run_id: contains NUL, control or invisible characters'],
    ['zero width space', `{"run_id": "${RUN_ID}\u200b"}`, 'run_id: contains NUL, control or invisible characters'],
    ['identifier form', '{"run_id": "ABC"}', 'run_id: must be a run identifier (32 lowercase hexadecimal digits)'],
    ['missing field', '{}', 'run_id: missing required field'],
    ['unknown field', `{"run_id": "${RUN_ID}", "extra": 1}`, 'run file: unknown field'],
    ['duplicate key', `{"run_id": "${RUN_ID}", "run_id": "${RUN_ID}"}`, 'run_id: duplicate key'],
    ['reserved key', `{"__proto__": {}, "run_id": "${RUN_ID}"}`, 'run file: reserved key'],
    ['reserved key constructor', `{"constructor": 1, "run_id": "${RUN_ID}"}`, 'run file: reserved key'],
    ['not an object', `["${RUN_ID}"]`, 'run file: must be a JSON object'],
    ['null instead of an object', 'null\n', 'run file: must be a JSON object'],
    ['a number instead of an object', '5\n', 'run file: must be a JSON object'],
    ['a text instead of an object', `"${RUN_ID}"\n`, 'run file: must be a JSON object'],
    ['unreadable UTF-8', Buffer.concat([Buffer.from('{"run_id": "'), Buffer.from([0xff]), Buffer.from('"}')]), 'run file: not valid UTF-8'],
    ['truncated UTF-8', Buffer.concat([Buffer.from(`{"run_id": "${RUN_ID}`), Buffer.from([0xe2, 0x82])]), 'run file: not valid UTF-8'],
    ['truncated JSON', text.slice(0, 20), 'run file: invalid JSON'],
    ['empty file', '', 'run file: invalid JSON'],
    ['byte order mark', `\ufeff${text}`, 'run file: byte order mark is not allowed'],
    ['larger than the read limit', `${text}${' '.repeat(RECORD_READ_LIMIT)}`, 'run file: larger than the read limit'],
  ];
  for (const [label, content, expected] of cases) {
    const folder = await greenCopy(`run-file-${label.replace(/[^a-z0-9]+/gi, '-')}`);
    fs.writeFileSync(path.join(folder, RUN_FILE), content);
    let r;
    await assert.doesNotReject(async () => {
      r = await report(folder);
    });
    assert.ok(r.lines.includes(`file crosscheck-run.json: red - run file refused (${expected})`), `${label}:\n${r.lines.join('\n')}`);
    assert.equal(r.last, 'result: red (20) - invalid files in the run folder; 0 of 6 directions countable', label);
    assert.equal(r.exit, 20, label);
    const tools = noTool();
    const before = guestStarts();
    const run = await crosscheck(['--run', folder, '--host', 'vibe'], { bindings: tools.bindings });
    assert.deepEqual(run.lines, [USAGE, `usage error: --run: run file refused (${expected})`], label);
    assert.equal(run.exit, 2);
    assert.deepEqual(startsSince(before), { claude: 0, codex: 0, vibe: 0, claudeVersion: 0 }, label);
    assert.equal(tools.used(), 0);
  }
  const crlf = await greenCopy('run-file-crlf');
  fs.writeFileSync(path.join(crlf, RUN_FILE), text.replaceAll('\n', '\r\n'));
  assert.deepEqual((await report(crlf)).lines, GREEN_LINES);
});

// ---------------------------------------------------------------------------------------------
// Valid in form, not countable

test('not countable from --run at the stand-ins: with a non-zero exit code of the guest (state error, proof null), an answer without a verdict line (state no_answer) and a guest killed while it runs (state error, proof null) the direction is not countable in the run and in the report, the run and the report open (20), the report call returns without rejection', async () => {
  const cases = [
    { label: 'exit', rig: () => claudeGuest({ exit: 3 }), state: 'error', proof: false },
    { label: 'no-verdict', rig: () => claudeGuest({ answer: 'I read: @FILE@' }), state: 'no_answer', proof: true },
    { label: 'killed', rig: () => claudeGuest({ mode: 'kill' }), state: 'error', proof: false },
  ];
  for (const { label, rig, state, proof } of cases) {
    const folder = await greenCopy(`nc-${label}`);
    const claude = rig();
    let r;
    try {
      r = await runHost(folder, 'codex', { rigs: { claude } });
    } finally {
      claude.cleanup();
    }
    assert.equal(claude.calls.length, 1, `${label}: the guest was called`);
    assert.ok(r.lines.includes(`codex -> claude: not countable - state ${state}`), `${label}:\n${r.lines.join('\n')}`);
    assert.equal(r.last, 'result: open (20) - 1 of 2 directions of host codex countable', label);
    assert.equal(r.exit, 20);
    const entry = readEntry(folder, 'codex', 'claude');
    assert.deepEqual({ ...entry, proof: entry.proof === null ? null : 'stored' }, { run_id: RUN_ID, host: 'codex', guest: 'claude', state, verdict: null, reason: null, proof: proof ? 'stored' : null }, label);
    if (proof) assert.deepEqual([entry.proof.tool, entry.proof.exit_code, entry.proof.abort_reason], ['claude', 0, null], `${label}: the record the block accepted for this run`);
    let rep;
    await assert.doesNotReject(async () => {
      rep = await report(folder);
    });
    assert.deepEqual(rep.lines, [...GREEN_LINES.slice(0, 2), `codex -> claude: not countable - state ${state}`, ...GREEN_LINES.slice(3, 6), 'result: open (20) - 5 of 6 directions countable'], label);
    assert.equal(rep.exit, 20);
  }
});

test('not countable from entries: error, no_answer and skipped states, a pair that is not of the protocol and a missing proof record are valid in form and none of them is countable (the text line of the direction says not countable, or skipped for the skipped states), the report open (20), the report call returns without rejection', async () => {
  const base = readEntry(await green(), 'claude', 'codex');
  const cases = [
    [{ ...base, state: 'error', verdict: null, proof: null }, 'not countable - state error'],
    [{ ...base, state: 'no_answer', verdict: null, proof: null }, 'not countable - state no_answer'],
    [{ ...base, state: 'skipped', verdict: null, reason: 'the guest program could not be resolved', proof: null }, 'skipped - the guest program could not be resolved'],
    [{ ...base, state: 'skipped', verdict: null, reason: 'the self-test reported the guest as not available', proof: null }, 'skipped - the self-test reported the guest as not available'],
    [{ ...base, state: 'skipped', verdict: null, reason: 'no call path for this guest', proof: null }, 'skipped - no call path for this guest'],
    [{ ...base, state: 'skipped', verdict: null, reason: 'the synthetic folder could not be created', proof: null }, 'skipped - the synthetic folder could not be created'],
    [{ ...base, verdict: 'REVISE' }, 'not countable - state and verdict are not a pair of the protocol'],
    [{ ...base, verdict: null }, 'not countable - state and verdict are not a pair of the protocol'],
    [{ ...base, proof: null }, 'not countable - no proof record'],
  ];
  for (const [entry, expected] of cases) {
    const folder = await withEntry('nc-entry', entry);
    let r;
    await assert.doesNotReject(async () => {
      r = await report(folder);
    });
    assert.deepEqual(r.lines, [`claude -> codex: ${expected}`, ...GREEN_LINES.slice(1, 6), 'result: open (20) - 5 of 6 directions countable'], expected);
    assert.equal(r.exit, 20);
  }
});

/** A fixed wall clock window for the Vibe call path, far from the time of the recordings. */
const LATER_WINDOW = Object.freeze({ startedAtMs: Date.parse('2030-01-01T00:00:00Z'), endedAtMs: Date.parse('2030-01-01T00:00:10Z') });

/**
 * The Vibe guest at its stand-in with the recorded output list and run record, through the unchanged call
 * path of the block whose wall clock gives `LATER_WINDOW`: the recorded run lies outside the call window,
 * so the block refuses its formally complete proof record for this run.
 */
function vibeOutsideWindow() {
  const standIn = makeVibeStandIn();
  let reads = 0;
  const inner = vibeStandInPath({ wallNow: () => { reads += 1; return reads % 2 === 1 ? LATER_WINDOW.startedAtMs : LATER_WINDOW.endedAtMs; } });
  const counted = countingResolve();
  const calls = [];
  const callPath = async (options) => {
    calls.push(options);
    const stdout = deriveVibeStdout((entries) => { answerEntry(entries).content = [{ type: 'text', text: 'I read: @FILE@\n\nVERDICT: APPROVED' }]; });
    return inner({ ...options, env: standIn.env({ stdout, record: loadVibeExport(), read: 'note.txt', create: '' }) });
  };
  return { binding: { resolve: counted.resolve, callPath }, calls, resolved: counted.seen, cleanup: () => standIn.cleanup() };
}

test('run: the entry holds state no_answer, verdict null and proof null when the self-test overrules an approved call with a formally complete record and when the block refuses a formally complete record for this run', async () => {
  const cases = [
    // the self-test overrules an approved call with a complete record: the sample word is not in the answer
    { label: 'sample word missing', guest: 'claude', make: () => claudeGuest({ answer: 'I read nothing.\n\nVERDICT: APPROVED' }), state: 'no_answer', callState: 'approved', callReason: undefined },
    // the block refuses a formally complete record for this run: the existing negative fixture of Vibe, the
    // recorded output list and run record, whose run lies outside the call window of the unchanged call path
    { label: 'refused by the block', guest: 'vibe', make: () => vibeOutsideWindow(), state: 'no_answer', callState: 'no_answer', callReason: 'run record lies outside the time of this call' },
  ];
  for (const { label, guest, make, state, callState, callReason } of cases) {
    const folder = await newFolder(`proof-rule-${label.replaceAll(' ', '-')}`);
    const rig = make();
    // what the call path of the block returned, seen before the evaluation of crosscheck (unchanged)
    const results = [];
    const inner = rig.binding.callPath;
    rig.binding.callPath = async (options) => {
      const result = await inner(options);
      results.push(result);
      return result;
    };
    let r;
    try {
      r = await runHost(folder, 'codex', { rigs: { [guest]: rig } });
    } finally {
      rig.cleanup();
    }
    assert.equal(results.length, 1, label);
    const seen = results[0].proof;
    assert.deepEqual(Object.keys(seen).sort(), [...PROOF_FIELDS].sort(), `${label}: the call carried every field of the proof record`);
    assert.deepEqual([results[0].state, seen.tool, seen.version, seen.exit_code, seen.is_error, seen.abort_reason, typeof seen.session_id], [callState, guest, PROOF_VERSION[guest], 0, false, null, 'string'], `${label}: the call carried a formally complete record`);
    assert.equal(checkAnswer({ exitCode: 0, proof: seen, answer: 'VERDICT: APPROVED' }).state, 'approved', `${label}: the record passes the proof check of the protocol`);
    if (callReason !== undefined) assert.equal(results[0].reason, callReason, `${label}: the refusal of the block`);
    const entry = readEntry(folder, 'codex', guest);
    assert.deepEqual([entry.state, entry.verdict, entry.proof], [state, null, null], label);
    assert.ok(r.lines.includes(`codex -> ${guest}: not countable - state ${state}`), `${label}:\n${r.lines.join('\n')}`);
    assert.equal(r.exit, 20);
  }
});

test('run: a guest that the resolver of the command finds but whose self-test reports it as not available (its call path calls the real resolver, which receives PATH, LOCALAPPDATA, APPDATA and CODEX_HOME as an empty folder): its direction and its entry are skipped with the fixed reason, zero guest starts and zero version starts for it', async () => {
  const folder = await newFolder('selftest-skipped');
  const blind = fs.mkdtempSync(path.join(temp.stateBase, 'blind-'));
  const found = countingResolve();
  // the call path of the block with the real resolver, which finds no program in the blind environment;
  // at each call of that resolver the booleans about the environment it receives and the empty folder
  // are recorded
  const received = [];
  const recorded = (input) => {
    received.push(blindAtCall(input?.env, blind));
    return resolveClaude(input);
  };
  const claude = { binding: { resolve: found.resolve, callPath: createClaudeCallPath({ resolve: recorded, readVersion }) }, calls: [], resolved: found.seen, cleanup: () => {} };
  const before = guestStarts();
  const r = await runHost(folder, 'codex', { rigs: { claude }, env: blindEnv(blind) });
  const starts = startsSince(before);
  assert.equal(found.seen.length, 1, 'the resolver of the command found the program');
  assert.ok(received.length >= 1, 'the call path resolved with the real resolver');
  received.forEach((checks, i) => assertBlind(checks, `real resolver call ${i + 1}`));
  assert.equal(starts.claude, 0, 'zero starts of the guest');
  assert.equal(starts.claudeVersion, 0, 'zero version starts of the guest');
  assert.ok(starts.vibe >= 1, 'the other guest runs');
  assertOrder(r.lines, 'claude resolve: ok - program found', 'entry entry-codex-claude.json: written', 'codex -> claude: skipped - the self-test reported the guest as not available');
  assert.ok(r.lines.some((line) => line.startsWith('claude B2 result: skipped (13)')), r.lines.join('\n'));
  assert.deepEqual(readEntry(folder, 'codex', 'claude'), { run_id: RUN_ID, host: 'codex', guest: 'claude', state: 'skipped', verdict: null, reason: 'the self-test reported the guest as not available', proof: null });
  assert.equal(r.last, 'result: open (20) - 1 of 2 directions of host codex countable');
  assert.equal(r.exit, 20);
});

test('run: an entry that is not what was written when it is read back (another run identifier in place after the rename) makes its direction not countable with the reason that it could not be read back, the run open (20)', async () => {
  const folder = await newFolder('read-back');
  const target = entryFile(folder, 'codex', 'claude');
  const ops = {
    ...RECORD_FILE_OPS,
    rename: (from, to) => {
      RECORD_FILE_OPS.rename(from, to);
      if (to !== target) return;
      const value = JSON.parse(fs.readFileSync(to, 'utf8'));
      fs.writeFileSync(to, `${JSON.stringify({ ...value, run_id: OTHER_ID }, null, 2)}\n`);
    },
  };
  const r = await runHost(folder, 'codex', { fileOps: ops });
  assertOrder(r.lines, 'entry entry-codex-claude.json: written', 'codex -> claude: not countable - the entry could not be read back', 'codex -> vibe: countable - approved, APPROVED, proof complete');
  assert.equal(r.last, 'result: open (20) - 1 of 2 directions of host codex countable');
  assert.equal(r.exit, 20);
  assert.equal(readEntry(folder, 'codex', 'claude').run_id, OTHER_ID, 'the changed entry stays as it is');
});

test('run: a synthetic folder that cannot be removed is reported in text and --json and keeps the run from countable (open, exit 20) even with both directions countable', async (t) => {
  const kept = [];
  const original = fs.rmSync;
  t.mock.method(fs, 'rmSync', (target, options) => {
    if (path.basename(String(target)).startsWith('mq-crosscheck-')) {
      kept.push(String(target));
      throw Object.assign(new Error('the folder is in use'), { code: 'EBUSY' });
    }
    return original(target, options);
  });
  const seen = [];
  try {
    for (const json of [false, true]) seen.push(await runHost(await newFolder(`synthetic-left-${json}`), 'codex', { json }));
  } finally {
    t.mock.restoreAll();
    for (const folder of kept) fs.rmSync(folder, { recursive: true, force: true });
  }
  const [text, json] = seen;
  assert.ok(text.lines.includes('codex -> claude: countable - approved, APPROVED, proof complete'), text.lines.join('\n'));
  assert.ok(text.lines.includes('codex -> vibe: countable - approved, APPROVED, proof complete'), text.lines.join('\n'));
  assert.deepEqual(text.lines.slice(-2), ['folder: error - synthetic folder could not be removed', 'result: open (20) - 2 of 2 directions of host codex countable']);
  assert.equal(text.exit, 20);
  const value = JSON.parse(json.lines[0]);
  assert.deepEqual([value.result, value.exit_code, value.folder, value.directions.map((d) => d.status)], ['open', 20, 'left', ['countable', 'countable']]);
  assert.equal(json.exit, 20);
  assert.equal(kept.length, 2, 'one synthetic folder per session');
  for (const folder of kept) assert.equal(fs.existsSync(folder), false, 'removed after the test');
});

// ---------------------------------------------------------------------------------------------
// The write sequence

/** File functions that record the steps and fail at `failAt` (`short`: the write reports one byte less). */
function failingOps(failAt, seen = []) {
  return {
    open: (file) => {
      seen.push(['open', file]);
      if (failAt === 'open') throw new Error('open failed');
      return RECORD_FILE_OPS.open(file);
    },
    write: (fd, bytes) => {
      seen.push(['write']);
      if (failAt === 'write') return RECORD_FILE_OPS.write(fd, bytes.subarray(0, bytes.length - 1));
      return RECORD_FILE_OPS.write(fd, bytes);
    },
    fsync: (fd) => {
      seen.push(['fsync']);
      if (failAt === 'fsync') throw new Error('fsync failed');
      return RECORD_FILE_OPS.fsync(fd);
    },
    close: (fd) => {
      seen.push(['close']);
      RECORD_FILE_OPS.close(fd);
      if (failAt === 'close') throw new Error('close failed after a real close');
    },
    rename: (from, to) => {
      seen.push(['rename', from, to]);
      if (failAt === 'rename') throw new Error('rename failed');
      return RECORD_FILE_OPS.rename(from, to);
    },
    unlink: (file) => RECORD_FILE_OPS.unlink(file),
  };
}

test('write: the run file is written as sibling file, write, fsync, close, rename in the same folder', async () => {
  const folder = freshPath('order');
  const seen = [];
  const r = await crosscheck(['--new', folder], { newRunId: () => RUN_ID, fileOps: failingOps(null, seen) });
  assert.equal(r.exit, 0, r.lines.join('\n'));
  assert.deepEqual(seen.map(([step]) => step), ['open', 'write', 'fsync', 'close', 'rename']);
  const sibling = seen[0][1];
  assert.equal(path.dirname(sibling), folder, 'the sibling lies in the run folder');
  assert.match(path.basename(sibling), /^\.crosscheck-run\.json\.[0-9a-f]{16}\.tmp$/);
  assert.deepEqual(seen[4].slice(1), [sibling, path.join(folder, RUN_FILE)]);
  assert.deepEqual(namesIn(folder), [RUN_FILE]);
});

for (const step of ['open', 'write', 'fsync', 'close', 'rename']) {
  test(`write: --new interrupted at ${step}: reported as failed, never as created, exit 20, the folder removed`, async () => {
    const folder = freshPath(`new-${step}`);
    for (const json of [false, true]) {
      const r = await crosscheck(['--new', folder, ...(json ? ['--json'] : [])], { newRunId: () => RUN_ID, fileOps: failingOps(step) });
      if (json) {
        // the whole output: exactly one line, the error object
        assert.equal(r.lines.length, 1, `${step} --json: exactly one line`);
        assert.deepEqual(JSON.parse(r.lines[0]), { mode: 'new', result: 'error', exit_code: 20, run_file: 'error', step });
      } else {
        assert.deepEqual(r.lines, [`run file: error - the run file could not be written (${step})`, 'run folder: removed - the empty folder was removed', 'result: error (20) - the run folder could not be prepared']);
      }
      assert.equal(r.exit, 20);
      assert.equal(fs.existsSync(folder), false, 'no folder, no sibling file left');
    }
  });
}

test('write: --new whose sibling file cannot be removed reports the folder as left; --run refuses it, the report is red and names the sibling', async () => {
  const folder = freshPath('new-left');
  const ops = { ...failingOps('rename'), unlink: () => { throw new Error('unlink failed'); } };
  const r = await crosscheck(['--new', folder], { newRunId: () => RUN_ID, fileOps: ops });
  assert.deepEqual(r.lines, ['run file: error - the run file could not be written (rename)', 'run folder: left - the folder could not be removed (a sibling file stays)', 'result: error (20) - the run folder could not be prepared']);
  assert.equal(r.exit, 20);
  const names = namesIn(folder);
  assert.equal(names.length, 1);
  assert.match(names[0], /^\.crosscheck-run\.json\.[0-9a-f]{16}\.tmp$/);
  const run = await crosscheck(['--run', folder, '--host', 'vibe']);
  assert.deepEqual(run.lines, [USAGE, 'usage error: --run: no run file in this folder']);
  assert.equal(run.exit, 2);
  const rep = await report(folder);
  assert.deepEqual(rep.lines.slice(6), ['run file: red - no run file in this folder', `file ${names[0]}: red - not an entry name of a run folder`, 'result: red (20) - invalid files in the run folder; 0 of 6 directions countable']);
  assert.equal(rep.exit, 20);
});

for (const step of ['open', 'write', 'fsync', 'close', 'rename']) {
  test(`write: --run interrupted at ${step} for both entries: each reported as failed and not countable in the result of the run, in text and --json, the old entries byte for byte, no sibling left, exit 20`, async () => {
    const folder = await greenCopy(`run-${step}`);
    const before = ['claude', 'vibe'].map((guest) => fs.readFileSync(entryFile(folder, 'codex', guest)));
    const r = await runHost(folder, 'codex', { fileOps: failingOps(step) });
    for (const guest of ['claude', 'vibe']) {
      assertOrder(r.lines, `entry entry-codex-${guest}.json: error - the entry could not be written (${step})`, `codex -> ${guest}: not countable - the entry could not be written`);
    }
    assert.equal(r.last, 'result: open (20) - 0 of 2 directions of host codex countable');
    assert.equal(r.exit, 20);
    assert.deepEqual(['claude', 'vibe'].map((guest) => fs.readFileSync(entryFile(folder, 'codex', guest))), before);
    assert.deepEqual(namesIn(folder), namesIn(greenFolder), 'no sibling file left');
    // the same interruption with --json: one object, each direction with the failed step, never counted
    const viaJson = await greenCopy(`run-${step}-json`);
    const jsonBefore = ['claude', 'vibe'].map((guest) => fs.readFileSync(entryFile(viaJson, 'codex', guest)));
    const j = await runHost(viaJson, 'codex', { fileOps: failingOps(step), json: true });
    assert.equal(j.lines.length, 1, j.lines.join('\n'));
    const value = JSON.parse(j.lines[0]);
    assert.deepEqual([value.mode, value.host, value.result, value.exit_code, value.folder], ['run', 'codex', 'open', 20, 'removed']);
    assert.deepEqual(value.directions.map((d) => [d.host, d.guest, d.entry, d.step, d.status, d.detail]), [
      ['codex', 'claude', 'error', step, 'not countable', 'the entry could not be written'],
      ['codex', 'vibe', 'error', step, 'not countable', 'the entry could not be written'],
    ]);
    assert.equal(j.exit, 20);
    assert.deepEqual(['claude', 'vibe'].map((guest) => fs.readFileSync(entryFile(viaJson, 'codex', guest))), jsonBefore);
    assert.deepEqual(namesIn(viaJson), namesIn(greenFolder), 'no sibling file left with --json');
  });
}

test('write: a real process that ends itself at the rename of an entry leaves its sibling file; the report names the sibling red in its folder, and in a copy of the complete folder with the sibling in place of the sixth entry the report gives five countable directions, the sixth missing, the sibling named red and the result red', async () => {
  const folder = await newFolder('interrupted');
  const standIn = makeClaudeStandIn();
  let run;
  try {
    const env = standIn.env({ output: derive((o) => { o.result = 'I read: @FILE@\n\nVERDICT: APPROVED'; }) });
    run = spawnSync(process.execPath, [INTERRUPT_ENTRY, '--run', folder, '--host', 'vibe'], { env, encoding: 'utf8', timeout: 120000 });
  } finally {
    standIn.cleanup();
  }
  assert.equal(run.status, 70, `${run.stdout}${run.stderr}`);
  const names = namesIn(folder);
  assert.equal(names.length, 2, names.join(', '));
  const sibling = names.find((name) => name !== RUN_FILE);
  assert.match(sibling, /^\.entry-vibe-claude\.json\.[0-9a-f]{16}\.tmp$/);
  // the sibling holds the complete entry: read as an entry it would count
  const value = JSON.parse(fs.readFileSync(path.join(folder, sibling), 'utf8'));
  assert.deepEqual([value.run_id, value.host, value.guest, value.state, value.verdict], [RUN_ID, 'vibe', 'claude', 'approved', 'APPROVED']);
  const rep = await report(folder);
  assert.ok(rep.lines.includes('vibe -> claude: missing - no entry of this run'), rep.lines.join('\n'));
  assert.ok(rep.lines.includes(`file ${sibling}: red - not an entry name of a run folder`), rep.lines.join('\n'));
  assert.equal(rep.exit, 20);
  // the decisive case: five countable entries and the sibling in place of the sixth
  const five = await greenCopy('interrupted-five');
  fs.unlinkSync(entryFile(five, 'vibe', 'claude'));
  fs.copyFileSync(path.join(folder, sibling), path.join(five, sibling));
  const decisive = await report(five);
  assert.deepEqual(decisive.lines, [...GREEN_LINES.slice(0, 4), 'vibe -> claude: missing - no entry of this run', GREEN_LINES[5], `file ${sibling}: red - not an entry name of a run folder`, RED_ONE]);
  assert.equal(decisive.exit, 20);
  // the control: the same bytes under the regular sixth entry name make the copy green, so as an entry
  // the sibling would count
  const control = await greenCopy('interrupted-control');
  fs.unlinkSync(entryFile(control, 'vibe', 'claude'));
  fs.copyFileSync(path.join(folder, sibling), entryFile(control, 'vibe', 'claude'));
  assert.deepEqual(fs.readFileSync(entryFile(control, 'vibe', 'claude')), fs.readFileSync(path.join(folder, sibling)), 'the same bytes');
  const green6 = await report(control);
  assert.deepEqual(green6.lines, [...GREEN_LINES.slice(0, 4), 'vibe -> claude: countable - approved, APPROVED, proof complete', ...GREEN_LINES.slice(5)]);
  assert.equal(green6.exit, 0);
});

// ---------------------------------------------------------------------------------------------
// The location rule in all three modes

test('location: a folder equal to the workspace root of the runs, below it (also through a literal `..` argument that resolves to a folder below it), a folder with the file-system root as that root, and a folder when no spelling of that root is known are exit 2 in every mode, with no call of the eleven counted file functions and zero guest starts; each given folder other than the workspace root of the runs itself does not exist afterwards', async (t) => {
  const sep = path.sep;
  const root = temp.runTmp;
  const outside = freshPath('outside');
  const cases = [
    { folder: root, roots: undefined },
    { folder: path.join(root, 'below'), roots: undefined },
    { folder: `${root}${sep}a${sep}..${sep}dots`, roots: undefined },
    { folder: `${temp.stateBase}${sep}..${sep}${path.basename(root)}${sep}into`, roots: undefined },
    { folder: outside, roots: () => [path.parse(outside).root] },
    // no spelling of the temp folder known: no folder can be placed outside it
    { folder: freshPath('no-roots'), roots: () => [] },
  ];
  if (WINDOWS) cases.push({ folder: path.join(root, 'case').toUpperCase().replaceAll('\\', '/'), roots: undefined });
  const opened = { count: 0 };
  for (const name of ['openSync', 'readFileSync', 'readSync', 'fstatSync', 'lstatSync', 'statSync', 'mkdirSync', 'mkdtempSync', 'readdirSync', 'writeFileSync', 'renameSync']) {
    const original = fs[name];
    t.mock.method(fs, name, (...args) => {
      opened.count += 1;
      return original(...args);
    });
  }
  const seen = [];
  try {
    for (const [i, { folder, roots }] of cases.entries()) {
      for (const mode of ['--new', '--run', '--report']) {
        const tools = noTool();
        const before = guestStarts();
        const args = [mode, folder, ...(mode === '--run' ? ['--host', 'vibe'] : [])];
        opened.count = 0;
        const r = await crosscheck(args, { bindings: tools.bindings, newRunId: () => RUN_ID, ...(roots ? { tempRoots: roots } : {}) });
        const count = opened.count;
        seen.push({ label: `case ${i + 1} ${mode}`, mode, lines: r.lines, exit: r.exit, opened: count, starts: startsSince(before), used: tools.used() });
      }
    }
  } finally {
    t.mock.restoreAll();
  }
  // Compared per call and per field; a failure names the case number and the mode, never a path or an
  // output line (the folders lie in the temp folder, which comes from the environment).
  assert.equal(seen.length, cases.length * 3, 'three calls per case');
  for (const { label, mode, lines, exit, opened: count, starts, used } of seen) {
    assert.ok(isDeepStrictEqual(lines, [USAGE, `usage error: ${mode}: ${LOCATION}`]), `${label}: the lines are the usage line and the usage error of the location rule`);
    assert.equal(exit, 2, `${label}: exit`);
    assert.equal(count, 0, `${label}: calls of the counted file functions`);
    assert.deepEqual(starts, { claude: 0, codex: 0, vibe: 0, claudeVersion: 0 }, `${label}: guest starts`);
    assert.equal(used, 0, `${label}: uses of a resolver or a call path`);
  }
  cases.forEach(({ folder }, i) => {
    if (folder !== root) assert.equal(fs.existsSync(folder), false, `case ${i + 1}: exists afterwards`);
  });
});

test('location (Windows): a volume device path, a GLOBALROOT device path and a share path with two separators between the server and the share are exit 2 with the reason of a path that cannot be placed, in every mode', { skip: !WINDOWS && 'the device prefixes are a form of Windows paths' }, async () => {
  for (const folder of ['\\\\?\\Volume{00000000-0000-0000-0000-000000000000}\\run', '\\\\?\\GLOBALROOT\\run', '\\\\host\\\\work\\run']) {
    for (const mode of ['--new', '--run', '--report']) {
      const r = await crosscheck([mode, folder, ...(mode === '--run' ? ['--host', 'vibe'] : [])], { newRunId: () => RUN_ID });
      assert.deepEqual(r.lines, [USAGE, `usage error: ${mode}: ${NOT_PLACED}`], `${mode} ${folder}`);
      assert.equal(r.exit, 2);
    }
  }
});

// ---------------------------------------------------------------------------------------------
// Option forms

test('options: mode missing, two modes, an option of another mode, empty, duplicate, unknown, missing value, invisible characters, unknown tool, --run without --host, a model that is not a plain name: exit 2, zero guest starts, no line holds the marker text mq-caller-value-7c1e', async () => {
  const marker = 'mq-caller-value-7c1e';
  const a = path.join(temp.stateBase, `${marker}-a`);
  const b = path.join(temp.stateBase, `${marker}-b`);
  const one = 'usage error: crosscheck: exactly one of --new, --run, --report';
  const hidden = 'value contains NUL, control or invisible characters';
  const cases = [
    [[], one],
    [['--json'], one],
    [['--new', a, '--report', b], one],
    [['--new', a, '--run', b, '--report', b, '--host', 'vibe'], one],
    [['--new', a, '--host', 'claude'], 'usage error: --host: only with --run'],
    [['--report', a, '--host', 'vibe'], 'usage error: --host: only with --run'],
    [['--report', a, '--model', marker], 'usage error: --model: only with --run'],
    [['--new', a, '--model', marker], 'usage error: --model: only with --run'],
    [['--new', ''], 'usage error: --new: value is empty'],
    [['--report', '   '], 'usage error: --report: value is empty'],
    [['--run', a, '--host', ''], 'usage error: --host: value is empty'],
    [['--new', a, '--new', b], 'usage error: --new: given more than once'],
    [['--report', a, '--json', '--json'], 'usage error: --json: given more than once'],
    [['--run', a, '--host', 'vibe', '--host', 'vibe'], 'usage error: --host: given more than once'],
    [[`--${marker}`], 'usage error: argument: unknown option'],
    [['--report', a, marker], 'usage error: argument: unknown option'],
    [[`--new=${a}`], 'usage error: --new: value must be given as a separate argument'],
    [['--new'], 'usage error: --new: value missing'],
    [['--report', '--json'], 'usage error: --report: value missing'],
    [['--run', a, '--host'], 'usage error: --host: value missing'],
    [['--new', `${a}\u00ad`], `usage error: --new: ${hidden}`],
    [['--new', `${a}\u0000`], `usage error: --new: ${hidden}`],
    [['--report', `${a}\u200b`], `usage error: --report: ${hidden}`],
    [['--run', a, '--host', 'vibe\u2060'], `usage error: --host: ${hidden}`],
    [['--run', a, '--host', marker], 'usage error: --host: unknown tool (allowed: claude, codex, vibe)'],
    [['--run', a, '--host', 'Claude', '--model', MODEL], 'usage error: --host: unknown tool (allowed: claude, codex, vibe)'],
    [['--run', a], 'usage error: --host: missing required option'],
    [['--run', a, '--host', 'claude', '--model', '-x'], 'usage error: --model: must be a plain name (no white space, no leading -)'],
    [['--run', a, '--host', 'codex', '--model', `${marker} x`], 'usage error: --model: must be a plain name (no white space, no leading -)'],
  ];
  for (const [i, [args, expected]] of cases.entries()) {
    for (const viaCommand of [false, true]) {
      // a failure names the case number and the way of the call, never an argument (they hold temp paths)
      // or an output line
      const label = `case ${i + 1} ${viaCommand ? 'command' : 'function'}`;
      const tools = noTool();
      const before = guestStarts();
      const lines = [];
      const exit = viaCommand
        ? await runCommand({ argv: ['crosscheck', ...args], callPaths: {}, selftestBindings: {}, versionsBindings: tools.bindings, env: {}, print: (line) => lines.push(line) })
        : (await crosscheck(args, { bindings: tools.bindings, newRunId: () => RUN_ID }).then((r) => { lines.push(...r.lines); return r.exit; }));
      assert.ok(isDeepStrictEqual(lines, [USAGE, expected]), `${label}: the lines are the usage line and the expected usage error`);
      assert.equal(exit, 2, `${label}: exit`);
      assert.ok(!lines.some((line) => line.includes(marker)), `${label}: the marker text in no line`);
      assert.deepEqual(startsSince(before), { claude: 0, codex: 0, vibe: 0, claudeVersion: 0 });
      assert.equal(tools.used(), 0);
    }
  }
  assert.equal(fs.existsSync(a), false);
  assert.equal(fs.existsSync(b), false);
});

test('command: crosscheck is a subcommand of modelquorum; an unknown subcommand is exit 2', async () => {
  const folder = freshPath('via-command');
  const lines = [];
  const exit = await runCommand({ argv: ['crosscheck', '--new', folder], callPaths: {}, selftestBindings: {}, versionsBindings: noTool().bindings, env: {}, print: (line) => lines.push(line) });
  assert.equal(exit, 0, lines.join('\n'));
  assert.deepEqual(lines, ['run folder: created - run file crosscheck-run.json written', 'result: ready (0) - run folder created']);
  const unknown = [];
  assert.equal(await runCommand({ argv: ['crosschecks'], callPaths: {}, selftestBindings: {}, versionsBindings: {}, env: {}, print: (line) => unknown.push(line) }), 2);
  assert.equal(unknown.length, 1);
  assert.ok(unknown[0].includes('modelquorum crosscheck'), unknown[0]);
});

// ---------------------------------------------------------------------------------------------
// Secret probe, with the command as a real process

/**
 * The kind of one start of the stand-in by its arguments, as the call recipes build them: the Claude
 * guest (`-p` first), the Claude version start (`--version` alone), the Codex guest (`exec` first), the
 * Vibe guest (`--workdir` first, with `--prompt-file`).
 */
function startKind(argv) {
  if (!Array.isArray(argv)) return 'unknown';
  if (argv[0] === '-p') return 'claude guest';
  if (argv.length === 1 && argv[0] === '--version') return 'claude version';
  if (argv[0] === 'exec') return 'codex guest';
  if (argv[0] === '--workdir' && argv.includes('--prompt-file')) return 'vibe guest';
  return 'unknown';
}

/** The starts of the stand-in per host session: the two guests of the host, Claude with its version start. */
const SECRET_STARTS = Object.freeze({
  claude: { 'codex guest': 1, 'vibe guest': 1 },
  codex: { 'claude guest': 1, 'claude version': 1, 'vibe guest': 1 },
  vibe: { 'claude guest': 1, 'claude version': 1, 'codex guest': 1 },
});

test('secret: an access value of the caller reaches the stand-ins but never the output of any mode, stderr or an entry file', () => {
  const secret = `mq-synthetic-access-${process.pid}-5d2a9e7c41`;
  const base = { ...process.env, MQ_ASK_STAND_IN: SECRET_STAND_IN, MQ_SECRET_NAME: 'MQ_TEST_ACCESS_TOKEN', MQ_TEST_ACCESS_TOKEN: secret, CODEX_HOME: temp.stateBase };
  const spawn = (args, env) => spawnSync(process.execPath, [STAND_IN_ENTRY, 'crosscheck', ...args], { env, encoding: 'utf8', timeout: 240000 });
  for (const json of [false, true]) {
    const flag = json ? ['--json'] : [];
    const folder = freshPath(`secret-${json}`);
    const made = spawn(['--new', folder, ...flag], base);
    assert.equal(made.status, 0, `${made.stdout}${made.stderr}`);
    for (const out of [made.stdout, made.stderr]) assert.ok(!out.includes(secret));
    for (const host of TOOLS) {
      const marker = path.join(temp.stateBase, `secret-marker-${process.pid}-${host}-${json}.jsonl`);
      const run = spawn(['--run', folder, '--host', host, ...(host === 'vibe' ? [] : ['--model', MODEL]), ...flag], { ...base, MQ_SECRET_MARKER: marker });
      const label = `--run --host ${host}${json ? ' --json' : ''}`;
      const received = fs.readFileSync(marker, 'utf8').split('\n').filter((line) => line !== '').map((line) => JSON.parse(line));
      // Each start of the stand-in by its recorded arguments: the guest whose call recipe built them and
      // the kind of start. Exactly the starts of the two guests of this host, each with the value.
      const kinds = {};
      for (const start of received) {
        const kind = startKind(start.argv);
        kinds[kind] = (kinds[kind] ?? 0) + 1;
        assert.equal(start.received === secret, true, `${label}: the value reached the start ${kind}`);
      }
      assert.deepEqual(kinds, SECRET_STARTS[host], `${label}: the starts of the two guests`);
      assert.equal(run.status, 20, `${label}: ${run.stdout}${run.stderr}`);
      assert.ok(!run.stdout.includes(secret), `${label} stdout: ${run.stdout}`);
      assert.ok(!run.stderr.includes(secret), `${label} stderr`);
      if (json) JSON.parse(run.stdout);
      // the two entries of this host session, at once after it
      for (const guest of TOOLS.filter((tool) => tool !== host)) {
        const name = `entry-${host}-${guest}.json`;
        assert.ok(fs.existsSync(path.join(folder, name)), `${label}: ${name} written`);
        assert.ok(!fs.readFileSync(path.join(folder, name), 'utf8').includes(secret), `${label}: ${name} holds no secret`);
      }
      fs.rmSync(marker);
    }
    const rep = spawn(['--report', folder, ...flag], base);
    assert.equal(rep.status, 20, `${rep.stdout}${rep.stderr}`);
    for (const out of [rep.stdout, rep.stderr]) assert.ok(!out.includes(secret));
    if (json) JSON.parse(rep.stdout);
    const names = namesIn(folder);
    assert.equal(names.length, 7, names.join(', '));
    for (const name of names) assert.ok(!fs.readFileSync(path.join(folder, name), 'utf8').includes(secret), `${name} holds no secret`);
  }
});
