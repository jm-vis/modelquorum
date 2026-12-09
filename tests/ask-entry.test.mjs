// The command `modelquorum ask` : option forms, request intake, the tool table, output, run
// log and the secret probe, with the shared call paths of the three blocks bound to local stand-in
// programs, and a start counter: the start counters of the blocks (guest and version starts) plus a
// counting wrapper around each call path. No model tool is ever started.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { MAX_QUESTION_LENGTH, MAX_REQUEST_BYTES, RESULT_STATES, REVIEW_RUBRIC } from '../protocol/contract.mjs';
import { checkAnswer, readVerdictLine } from '../protocol/validate.mjs';
import * as askModule from '../scripts/ask.mjs';
import { appendLogLine, DEFAULT_MAX_TURNS, DEFAULT_TIMEOUT_MS, NO_VERDICT_REASONS, NUMBER_LIMITS, proofComplete, runAsk } from '../scripts/ask.mjs';
import { MAX_TIME_LIMIT_MS } from '../tools/shared/process.mjs';
import { observationsOf as claudeObservations } from '../tools/claude/proof.mjs';
import { observationsOf as codexObservations } from '../tools/codex/proof.mjs';
import { observationsOf as vibeObservations } from '../tools/vibe/proof.mjs';
import { LINK_TEXT } from '../tools/shared/request-links.mjs';
import { guestStartCounter as claudeGuests, versionStartCounter as claudeVersions } from '../tools/claude/run.mjs';
import { guestStartCounter as codexGuests } from '../tools/codex/run.mjs';
import { guestStartCounter as vibeGuests } from '../tools/vibe/run.mjs';
import { createCallPath as createVibeCallPath } from '../tools/vibe/call-path.mjs';
import { buildCall as buildVibeCall } from '../tools/vibe/recipe.mjs';
import { resolveVibe } from '../tools/vibe/resolve.mjs';
import { derive, loadRecording, makeStandIn as makeClaudeStandIn, STAND_IN_PATH as CLAUDE_STAND_IN, standInCallPath as claudeStandInPath } from './claude-helpers.mjs';
import { deriveEvents as deriveCodexEvents, loadEvents as loadCodexEvents, loadRollout as loadCodexRollout, makeRig as makeCodexRig, standInCallPath as codexStandInPath, toLines } from './codex-helpers.mjs';
import { readSessionLines } from '../tools/codex/session.mjs';
import { deriveExport, makeStandIn as makeVibeStandIn, RECORDING_SESSION_ID, standInCallPath as vibeStandInPath, TEST_MODEL, valueAfter } from './vibe-helpers.mjs';
import { assertSameList, assertSameValue, listDifference, makeWorkspace, tryLink, UNKNOWN_ORIGIN, UNKNOWN_ORIGIN_LINE, validRequest } from './helpers.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ENTRY = path.join(here, 'ask-stand-in-entry.mjs');
const SECRET_STAND_IN = path.join(here, 'stand-in-secret.mjs');

/** The rubric id of this state of the repository (SHA-256 over the UTF-8 bytes of `REVIEW_RUBRIC`), written out. */
const RUBRIC_TEXT_ID = 'sha256:65797bab661f587913c1a5618d4644ce98044fb39d633eafb9192b09b5e1517b';
/**
 * The rubric id of the recording of format 2, made before the remedy sentence of the form section:
 * history, it stays as recorded.
 */
const RECORDED_RUBRIC_ID = 'sha256:b5776c6b0e4d7f867a3995b6dd27c7b5191f74cbc33f4e6dc54e44c5b316a454';
/** The line `run:` of format 2 as recorded, directly after the line `request:`. */
const RUN_LINE_2 = `run: started - format 2, rubric ${RECORDED_RUBRIC_ID}`;

/**
 * The clock and the random source `ask` gets in this file unless a test binds its own: a fixed time
 * (every reading gives it) and four fixed bytes, so the run id is known.
 */
const FIXED_NOW_TEXT = '2026-11-27T22:15:03.123Z';
const FIXED_NOW = Date.parse(FIXED_NOW_TEXT);
const FIXED_BYTES = Object.freeze([0x9f, 0x2c, 0x41, 0xab]);
const fixedRandom = () => Buffer.from(FIXED_BYTES);
/** The run id of a call with the fixed clock and the fixed bytes. */
const RUN_ID = 'mq-20261127T221503123Z-9f2c41ab';
/** The line `run:` of format 3 with the fixed run id, directly after the line `request:`: history. */
const RUN_LINE_3 = `run: started - id ${RUN_ID}, format 3, rubric ${RUBRIC_TEXT_ID}`;
/** The line `run:` of format 4 with the fixed run id: history, the line of format 3 with the number 4. */
const RUN_LINE_4 = `run: started - id ${RUN_ID}, format 4, rubric ${RUBRIC_TEXT_ID}`;
/** The line `run:` of format 5: history, the line of format 4 with the number 5. */
const RUN_LINE_5 = `run: started - id ${RUN_ID}, format 5, rubric ${RUBRIC_TEXT_ID}`;
/** The line `run:` of format 6: history, the line of format 5 with the number 6. */
const RUN_LINE_6 = `run: started - id ${RUN_ID}, format 6, rubric ${RUBRIC_TEXT_ID}`;
/** The line `run:` of format 7, the current one: the line of format 6 with the new number. */
const RUN_LINE = `run: started - id ${RUN_ID}, format 7, rubric ${RUBRIC_TEXT_ID}`;

/**
 * The fourteen lines of the block `run` for the given values, written out key by key in their
 * fixed order: each entry `[key, state, value]`, `none` for a value of null.
 */
const runLines = (entries) => entries.map(([key, state, value]) => `run ${key}: ${state} - ${value === null ? 'none' : value}`);

/** The block `run` of the example output of Claude Code (`claude-review-approved.json`) with a proven record, fixed clock. */
const CLAUDE_RUN_LINES = Object.freeze(runLines([
  ['started_at', 'observed', FIXED_NOW_TEXT],
  ['ended_at', 'observed', FIXED_NOW_TEXT],
  ['call_duration_ms', 'observed', 0],
  ['guest_duration_ms', 'observed', 5210],
  ['model_requested', 'not_requested', null],
  ['model_reported', 'observed', 'claude-sonnet-5-5'],
  ['route_provider', 'observed', 'firstParty'],
  ['model_provider', 'not_supported', null],
  ['thinking_requested', 'not_requested', null],
  ['thinking_effective', 'not_supported', null],
  ['input_tokens', 'observed', 9],
  ['output_tokens', 'observed', 87],
  ['cached_input_tokens', 'observed', 5432],
  ['cache_creation_input_tokens', 'observed', 812],
]));

/** The block `run` of the Vibe recording with a proven record, `--model <TEST_MODEL>`, `--thinking` as given or not, fixed clock. */
const vibeRunLines = (thinking) => runLines([
  ['started_at', 'observed', FIXED_NOW_TEXT],
  ['ended_at', 'observed', FIXED_NOW_TEXT],
  ['call_duration_ms', 'observed', 0],
  ['guest_duration_ms', 'observed', 7621.486],
  ['model_requested', 'observed', TEST_MODEL],
  ['model_reported', 'observed', 'zai-glm-5-3-flash-vibe-free'],
  ['route_provider', 'not_observed', null],
  ['model_provider', 'not_supported', null],
  thinking === undefined ? ['thinking_requested', 'not_requested', null] : ['thinking_requested', 'observed', thinking],
  ['thinking_effective', 'not_supported', null],
  ['input_tokens', 'observed', 9814],
  ['output_tokens', 'observed', 96],
  ['cached_input_tokens', 'observed', 2304],
  ['cache_creation_input_tokens', 'not_supported', null],
]);

/** The block `run` of a skipped Vibe call with `--model <TEST_MODEL>` and `--thinking <level>`, at the time `at`. */
const vibeSkippedRunLines = (level, at) => runLines([
  ['started_at', 'observed', at],
  ['ended_at', 'observed', at],
  ['call_duration_ms', 'observed', 0],
  ['guest_duration_ms', 'not_observed', null],
  ['model_requested', 'observed', TEST_MODEL],
  ['model_reported', 'not_observed', null],
  ['route_provider', 'not_observed', null],
  ['model_provider', 'not_supported', null],
  ['thinking_requested', 'observed', level],
  ['thinking_effective', 'not_supported', null],
  ['input_tokens', 'not_observed', null],
  ['output_tokens', 'not_observed', null],
  ['cached_input_tokens', 'not_observed', null],
  ['cache_creation_input_tokens', 'not_supported', null],
]);

/** The lines without the fourteen lines of the block `run` (each starts with `run ` and a key). */
const withoutRunValues = (lines) => lines.filter((line) => !line.startsWith('run ') || line.startsWith('run: '));

/** Every process start of the three blocks so far: guest starts and the version starts of Claude. */
const allStarts = () => claudeGuests.count + claudeVersions.count + codexGuests.count + vibeGuests.count;

/** The call paths, each wrapped so that a call of it is counted, and a snapshot of the block counters. */
function counted(paths) {
  const calls = { claude: 0, codex: 0, vibe: 0 };
  /** The options of the last call of each tool, as they reached the call path. */
  const seen = {};
  const wrapped = {};
  for (const tool of Object.keys(calls)) {
    wrapped[tool] = async (options) => {
      calls[tool] += 1;
      seen[tool] = options;
      const callPath = paths[tool];
      if (typeof callPath !== 'function') throw new Error(`no call path for ${tool} in this test`);
      return callPath(options);
    };
  }
  const before = allStarts();
  return { callPaths: wrapped, calls, seen, starts: () => allStarts() - before, total: () => calls.claude + calls.codex + calls.vibe };
}

/** A temp folder for request files and run logs, outside every workspace. */
function makeFiles() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-files-'));
  let n = 0;
  return {
    dir,
    /** Write a request file (an object as JSON, or a text, or bytes); returns its path. */
    request(content) {
      n += 1;
      const file = path.join(dir, `request-${n}.json`);
      fs.writeFileSync(file, typeof content === 'string' || Buffer.isBuffer(content) ? content : JSON.stringify(content));
      return file;
    },
    file: (name) => path.join(dir, name),
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

/**
 * Run `ask` in this process; returns the exit code, the printed lines (stdout) and the lines of the
 * error output (`errors`, stderr). `logWrite`, `logClose` and `logRead` replace the write, the close
 * and the read function of the run log; `cwd` the folder relative options are resolved against;
 * `now` the wall clock of `ask` (default: the fixed clock `FIXED_NOW`); `randomBytes` the random source
 * of the run id (default: the fixed bytes `FIXED_BYTES`); `real: true` binds neither, so `ask` uses its
 * own defaults.
 */
async function ask(args, { callPaths, env, logWrite, logClose, logRead, cwd, now, randomBytes, real = false }) {
  const lines = [];
  const errors = [];
  const clock = real ? {} : { now: now ?? (() => FIXED_NOW), randomBytes: randomBytes ?? fixedRandom };
  const exit = await runAsk({ args, callPaths, env, print: (line) => lines.push(line), printError: (line) => errors.push(line), ...(logWrite ? { logWrite } : {}), ...(logClose ? { logClose } : {}), ...(logRead ? { logRead } : {}), ...(cwd ? { cwd } : {}), ...clock });
  return { exit, lines, errors, last: lines[lines.length - 1] };
}

/** A Claude Code rig: workspace, stand-in with the recording (or `output`), call path. */
async function withClaude(fn, { output = loadRecording(), version } = {}) {
  const ws = makeWorkspace();
  const standIn = makeClaudeStandIn();
  const files = makeFiles();
  try {
    const env = standIn.env({ output, ...(version ? { version } : {}) });
    await fn({ ws, standIn, files, env, paths: { claude: claudeStandInPath() } });
  } finally {
    files.cleanup();
    standIn.cleanup();
    ws.cleanup();
  }
}

async function withCodex(fn) {
  const rig = makeCodexRig();
  const files = makeFiles();
  try {
    rig.writeSession();
    await fn({ rig, ws: rig.ws, files, env: rig.env(), paths: { codex: codexStandInPath() } });
  } finally {
    files.cleanup();
    rig.cleanup();
  }
}

async function withVibe(fn, { ws: given } = {}) {
  const ws = given ?? makeWorkspace();
  const standIn = makeVibeStandIn();
  const files = makeFiles();
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-base-'));
  try {
    await fn({ ws, standIn, files, env: standIn.env(), paths: { vibe: vibeStandInPath({ tmpDir: () => base }) } });
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
    files.cleanup();
    standIn.cleanup();
    if (given === undefined) ws.cleanup();
  }
}

const claudeRequest = (over = {}) => validRequest({ tool: 'claude', ...over });
const codexRequest = (over = {}) => validRequest({ tool: 'codex', ...over });
const vibeRequest = (over = {}) => validRequest({ tool: 'vibe', ...over });

/** The two lines of a usage error, with the option and the reason. */
function assertUsage(result, option, reason) {
  assert.equal(result.exit, 2, result.lines.join('\n'));
  assert.equal(result.last, `usage error: ${option}: ${reason}`, result.lines.join('\n'));
}

// ---------------------------------------------------------------------------------------------
// Per tool the shortest valid call

test('ask claude: the shortest valid call starts the guest once and gives a result with a proof record', () =>
  withClaude(async ({ ws, standIn, files, env, paths }) => {
    const c = counted(paths);
    const guests = claudeGuests.count;
    const versions = claudeVersions.count;
    const r = await ask(['--request', files.request(claudeRequest()), '--root', ws.root], { callPaths: c.callPaths, env });
    assert.equal(r.exit, RESULT_STATES.approved, r.lines.join('\n'));
    assert.deepEqual(c.calls, { claude: 1, codex: 0, vibe: 0 });
    // one guest start and one version start of the same program, each counted on its own
    assert.equal(claudeGuests.count - guests, 1, 'guest starts');
    assert.equal(claudeVersions.count - versions, 1, 'version starts');
    assert.equal(c.starts(), 2, 'no start of another block');
    assert.ok(r.lines.includes('proof: seen - model claude-sonnet-5-5, version 2.1.319, 5210 ms, 9 tokens in, 87 out, session 00000000-0000-4000-8000-000000000001'), r.lines.join('\n'));
    assert.ok(r.last.startsWith('result: approved (0) - '), r.last);
    // the defaults of the entry reach the call: turn limit 20, the model of the recipe
    const { argv } = standIn.readLog();
    assert.equal(argv[argv.indexOf('--max-turns') + 1], String(DEFAULT_MAX_TURNS));
    assert.equal(argv[argv.indexOf('--model') + 1], 'claude-opus-5-5');
  }));

test('ask codex: the shortest valid call starts the guest once and gives a result with a proof record', () =>
  withCodex(async ({ ws, rig, files, env, paths }) => {
    const c = counted(paths);
    const r = await ask(['--request', files.request(codexRequest()), '--root', ws.root], { callPaths: c.callPaths, env });
    assert.equal(r.exit, RESULT_STATES.approved, r.lines.join('\n'));
    assert.deepEqual(c.calls, { claude: 0, codex: 1, vibe: 0 });
    assert.equal(c.starts(), 1);
    assert.ok(r.lines.some((line) => line.startsWith('proof: seen - model gpt-6.2-astra, version 0.167.0-alpha.3.2, ')), r.lines.join('\n'));
    assert.ok(r.last.startsWith('result: approved (0) - '), r.last);
    const [entry] = rig.standIn.readLog();
    assert.ok(!entry.argv.includes('--max-turns'));
    assert.equal(entry.argv[entry.argv.indexOf('--model') + 1], 'gpt-6.2-astra', 'the model of the recipe');
  }));

test('ask vibe: the shortest valid call (with --model) starts the guest once and gives a result with a proof record', () =>
  withVibe(async ({ ws, standIn, files, env, paths }) => {
    const c = counted(paths);
    const r = await ask(['--request', files.request(vibeRequest()), '--root', ws.root, '--model', TEST_MODEL], { callPaths: c.callPaths, env });
    assert.equal(r.exit, RESULT_STATES.approved, r.lines.join('\n'));
    assert.deepEqual(c.calls, { claude: 0, codex: 0, vibe: 1 });
    assert.equal(c.starts(), 1);
    assert.ok(r.lines.some((line) => line.startsWith('proof: seen - model ')), r.lines.join('\n'));
    assert.ok(r.last.startsWith('result: approved (0) - '), r.last);
    assert.equal(valueAfter(standIn.readLog().argv, '--max-turns'), String(DEFAULT_MAX_TURNS));
  }));

test('ask: the defaults are the named constants and reach the call; codex gets no turn limit', () =>
  withClaude(async ({ ws, files, env }) => {
    const seen = {};
    const callPaths = Object.fromEntries(['claude', 'codex', 'vibe'].map((tool) => [tool, async (options) => {
      seen[tool] = options;
      return { state: 'skipped', exit: 13, reason: 'stand-in skipped' };
    }]));
    assert.equal(DEFAULT_TIMEOUT_MS, 600000);
    assert.equal(DEFAULT_MAX_TURNS, 20);
    for (const tool of ['claude', 'codex', 'vibe']) {
      const r = await ask(['--request', files.request(validRequest({ tool })), '--root', ws.root], { callPaths, env });
      assert.equal(r.exit, RESULT_STATES.skipped);
      assert.equal(r.last, 'result: skipped (13) - stand-in skipped');
      assert.ok(r.lines.includes('resolve: skipped - stand-in skipped'));
    }
    assert.equal(seen.claude.timeoutMs, DEFAULT_TIMEOUT_MS);
    assert.equal(seen.claude.maxTurns, DEFAULT_MAX_TURNS);
    assert.equal(Object.hasOwn(seen.claude, 'model'), false, 'the model of the recipe');
    assert.equal(seen.codex.timeoutMs, DEFAULT_TIMEOUT_MS);
    assert.equal(Object.hasOwn(seen.codex, 'maxTurns'), false);
    assert.equal(seen.vibe.maxTurns, DEFAULT_MAX_TURNS);
    assert.equal(Object.hasOwn(seen.vibe, 'model'), false, 'the model of the recipe');
    // the root is handed on as an absolute path in normal form, the request as the decoded text
    assert.equal(seen.claude.root, path.resolve(ws.root));
    assert.equal(seen.claude.requestText, JSON.stringify(validRequest({ tool: 'claude' })));
  }));

// ---------------------------------------------------------------------------------------------
// Invalid combinations of the table

test('ask codex: --max-turns is refused with exit 2, nothing starts', () =>
  withCodex(async ({ ws, files, env, paths }) => {
    const c = counted(paths);
    const r = await ask(['--request', files.request(codexRequest()), '--root', ws.root, '--max-turns', '5'], { callPaths: c.callPaths, env });
    assertUsage(r, '--max-turns', 'not an option for codex (its building block has no turn limit)');
    assert.equal(c.total(), 0);
    assert.equal(c.starts(), 0);
  }));

test('ask vibe: a call without --model starts the guest once with the default model zai-glm-5-3-flash as an explicit --model in the effective argument list', () =>
  withVibe(async ({ ws, standIn, files, env, paths }) => {
    const c = counted(paths);
    const r = await ask(['--request', files.request(vibeRequest()), '--root', ws.root], { callPaths: c.callPaths, env });
    assert.equal(r.exit, RESULT_STATES.approved, r.lines.join('\n'));
    assert.deepEqual(c.calls, { claude: 0, codex: 0, vibe: 1 });
    assert.equal(c.starts(), 1);
    const { argv } = standIn.readLog();
    assert.equal(valueAfter(argv, '--model'), 'zai-glm-5-3-flash');
    assert.equal(argv.filter((arg) => arg === '--model').length, 1);
  }));

test('ask: --session with a review request is refused with exit 2, nothing starts (each tool)', () =>
  withClaude(async ({ ws, files, env, paths }) => {
    for (const tool of ['claude', 'codex', 'vibe']) {
      const c = counted(paths);
      const extra = tool === 'vibe' ? ['--model', TEST_MODEL] : [];
      const r = await ask(['--request', files.request(validRequest({ tool })), '--root', ws.root, '--session', 'abc', ...extra], { callPaths: c.callPaths, env });
      assertUsage(r, '--session', 'only with a plan_discussion request');
      assert.equal(c.total(), 0, tool);
      assert.equal(c.starts(), 0, tool);
    }
  }));

test('ask: --session with a plan_discussion request reaches the call (claude: --resume)', () =>
  withClaude(async ({ ws, standIn, files, env, paths }) => {
    const c = counted(paths);
    const r = await ask(['--request', files.request(claudeRequest({ type: 'plan_discussion' })), '--root', ws.root, '--session', 'session-1'], { callPaths: c.callPaths, env });
    assert.notEqual(r.exit, 2, r.lines.join('\n'));
    assert.equal(valueAfter(standIn.readLog().argv, '--resume'), 'session-1');
  }));

test('ask: a model or session form the building block refuses is exit 2 with the option name, nothing starts', () =>
  withClaude(async ({ ws, files, env, paths }) => {
    const cases = [
      ['claude', ['--model', '-x'], '--model', 'must be a plain name (no white space, no leading -)'],
      ['claude', ['--model', 'two words'], '--model', 'must be a plain name (no white space, no leading -)'],
      ['codex', ['--session', 'a/b'], '--session', 'must be a plain identifier (letters, digits, -)'],
      ['vibe', ['--model', TEST_MODEL, '--session', '-s'], '--session', 'must be a plain token (no white space, no leading -)'],
    ];
    for (const [tool, extra, option, reason] of cases) {
      const c = counted(paths);
      const r = await ask(['--request', files.request(validRequest({ tool, type: 'plan_discussion' })), '--root', ws.root, ...extra], { callPaths: c.callPaths, env });
      assertUsage(r, option, reason);
      assert.equal(c.total() + c.starts(), 0, `${tool} ${extra.join(' ')}`);
    }
  }));

// ---------------------------------------------------------------------------------------------
// Every option form, and the limits

test('ask: every refused option form is exit 2 with option and reason, nothing starts', () =>
  withClaude(async ({ ws, files, env, paths }) => {
    const req = files.request(claudeRequest());
    const base = ['--request', req, '--root', ws.root];
    const cases = [
      // number option that is not a positive whole number
      [[...base, '--timeout-ms', '0'], '--timeout-ms', 'must be a positive whole number'],
      [[...base, '--timeout-ms', '-5'], '--timeout-ms', 'must be a positive whole number'],
      [[...base, '--max-turns', '1.5'], '--max-turns', 'must be a positive whole number'],
      [[...base, '--max-turns', 'ten'], '--max-turns', 'must be a positive whole number'],
      [[...base, '--max-turns', '+3'], '--max-turns', 'must be a positive whole number'],
      [[...base, '--max-turns', '07'], '--max-turns', 'must be a positive whole number'],
      // non-finite or very large number
      [[...base, '--timeout-ms', '1e999'], '--timeout-ms', 'must be a positive whole number'],
      [[...base, '--timeout-ms', 'Infinity'], '--timeout-ms', 'must be a positive whole number'],
      [[...base, '--timeout-ms', '9'.repeat(400)], '--timeout-ms', `above the limit the building block accepts (${MAX_TIME_LIMIT_MS})`],
      [[...base, '--max-turns', '99999999999999999999'], '--max-turns', `above the limit the building block accepts (${Number.MAX_SAFE_INTEGER})`],
      // empty value or white space only
      [[...base, '--model', ''], '--model', 'value is empty'],
      [['--request', req, '--root', '   '], '--root', 'value is empty'],
      // an option given twice (value option and flag)
      [[...base, '--root', ws.root], '--root', 'given more than once'],
      [[...base, '--json', '--json'], '--json', 'given more than once'],
      // NUL, soft hyphen, other invisible characters
      [[...base, '--model', 'son\u0000net'], '--model', 'value contains NUL, control or invisible characters'],
      [[...base, '--model', 'son\u00ADnet'], '--model', 'value contains NUL, control or invisible characters'],
      [[...base, '--model', 'son\u200Bnet'], '--model', 'value contains NUL, control or invisible characters'],
      [[...base, '--log', 'log\uFE0F.jsonl'], '--log', 'value contains NUL, control or invisible characters'],
      // unknown option
      // (never echoed: the fixed label `argument`; a known name before `=` is named)
      [[...base, '--program', 'x'], 'argument', 'unknown option'],
      [[...base, '--timeout-ms=5'], '--timeout-ms', 'value must be given as a separate argument'],
      // missing value: at the end, or followed by the next option
      [[...base, '--model'], '--model', 'value missing'],
      [['--request', req, '--root', '--json'], '--root', 'value missing'],
      // the two required options
      [['--root', ws.root], '--request', 'missing required option'],
      [['--request', req], '--root', 'missing required option'],
    ];
    for (const [args, option, reason] of cases) {
      const c = counted(paths);
      const r = await ask(args, { callPaths: c.callPaths, env });
      assertUsage(r, option, reason);
      assert.equal(c.total(), 0, `no call: ${args.join(' ')}`);
      assert.equal(c.starts(), 0, `no start: ${args.join(' ')}`);
    }
  }));

test('ask limit: --timeout-ms exactly on the limit of the shared run is accepted, one above is refused', () =>
  // The limit is MAX_TIME_LIMIT_MS of tools/shared/process.mjs: 2^31 - 1 = 2147483647; one above is
  // 2147483648. Both are recomputed here from the constant.
  withClaude(async ({ ws, files, env, paths }) => {
    assert.equal(MAX_TIME_LIMIT_MS, 2 ** 31 - 1);
    assert.equal(NUMBER_LIMITS['--timeout-ms'], MAX_TIME_LIMIT_MS);
    const req = files.request(claudeRequest());
    const on = counted(paths);
    const accepted = await ask(['--request', req, '--root', ws.root, '--timeout-ms', String(MAX_TIME_LIMIT_MS)], { callPaths: on.callPaths, env });
    assert.equal(accepted.exit, RESULT_STATES.approved, accepted.lines.join('\n'));
    assert.equal(on.calls.claude, 1);
    // the value on the limit reaches the call unchanged: 2147483647
    assert.equal(on.seen.claude.timeoutMs, 2147483647);
    const above = counted(paths);
    const refused = await ask(['--request', req, '--root', ws.root, '--timeout-ms', String(MAX_TIME_LIMIT_MS + 1)], { callPaths: above.callPaths, env });
    assertUsage(refused, '--timeout-ms', 'above the limit the building block accepts (2147483647)');
    assert.equal(above.total() + above.starts(), 0);
  }));

test('ask limit: --max-turns exactly on the limit of the recipes is accepted, one above is refused', () =>
  // The limit is what tools/claude/recipe.mjs and tools/vibe/recipe.mjs accept: Number.isSafeInteger,
  // so 2^53 - 1 = 9007199254740991; one above is 9007199254740992 (= 2^53, not a safe integer).
  withClaude(async ({ ws, standIn, files, env, paths }) => {
    assert.equal(Number.MAX_SAFE_INTEGER, 2 ** 53 - 1);
    const req = files.request(claudeRequest());
    const on = counted(paths);
    const accepted = await ask(['--request', req, '--root', ws.root, '--max-turns', '9007199254740991'], { callPaths: on.callPaths, env });
    assert.equal(accepted.exit, RESULT_STATES.approved, accepted.lines.join('\n'));
    assert.equal(valueAfter(standIn.readLog().argv, '--max-turns'), '9007199254740991');
    const above = counted(paths);
    const refused = await ask(['--request', req, '--root', ws.root, '--max-turns', '9007199254740992'], { callPaths: above.callPaths, env });
    assertUsage(refused, '--max-turns', 'above the limit the building block accepts (9007199254740991)');
    assert.equal(above.total() + above.starts(), 0);
  }));

test('ask: a value with characters of a shell meaning reaches the stand-in unchanged in the argument list', () =>
  withClaude(async ({ ws, standIn, files, env, paths }) => {
    const model = 'a$b&c;d|e`f\'g"h(i)<j>%k%';
    const r = await ask(['--request', files.request(claudeRequest()), '--root', ws.root, '--model', model], { callPaths: counted(paths).callPaths, env });
    assert.notEqual(r.exit, 2, r.lines.join('\n'));
    assert.equal(valueAfter(standIn.readLog().argv, '--model'), model);
  }));

// ---------------------------------------------------------------------------------------------
// Request intake

test('ask: the entry refuses invalid UTF-8, a byte order mark and a duplicate tool with field and reason, nothing starts', () =>
  withClaude(async ({ ws, files, env, paths }) => {
    const valid = JSON.stringify(claudeRequest());
    const cases = [
      [Buffer.concat([Buffer.from('{"type":"review","tool":"claude","question":"'), Buffer.from([0xff, 0xfe]), Buffer.from('","paths":["a.txt"]}')]), 'request', 'not valid UTF-8'],
      [Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(valid)]), 'request', 'byte order mark is not allowed'],
      ['{"type":"review","tool":"claude","tool":"codex","question":"q","paths":["a.txt"]}', 'tool', 'duplicate key'],
      ['{"type":"review","question":"q","paths":["a.txt"]}', 'tool', 'missing required field'],
      ['{"type":"review","tool":"other","question":"q","paths":["a.txt"]}', 'tool', 'unknown tool (allowed: claude, codex, vibe)'],
      ['[1,2]', 'request', 'must be a JSON object'],
    ];
    for (const [content, field, reason] of cases) {
      const c = counted(paths);
      const r = await ask(['--request', files.request(content), '--root', ws.root], { callPaths: c.callPaths, env });
      assert.equal(r.exit, 2, r.lines.join('\n'));
      const [, line] = r.lines;
      assert.ok(line.startsWith(`usage error: ${field}: `), line);
      if (reason instanceof RegExp) assert.match(line.slice(`usage error: ${field}: `.length), reason);
      else assert.equal(line, `usage error: ${field}: ${reason}`);
      assert.equal(c.total(), 0);
      assert.equal(c.starts(), 0, 'no guest start and no version start');
    }
  }));

test('ask: a request file that cannot be read or is above the size limit is exit 2, nothing starts', () =>
  withClaude(async ({ ws, files, env, paths }) => {
    // A file of MAX_REQUEST_BYTES + 1 bytes is one above the limit of the protocol. The frame
    // around the question is 45 + 13 = 58 bytes, so the question has MAX_REQUEST_BYTES + 1 - 58 bytes.
    const big = files.request(`{"type":"review","tool":"claude","question":"${'x'.repeat(MAX_REQUEST_BYTES + 1 - 58)}","paths":[]}`);
    assert.equal(fs.statSync(big).size, MAX_REQUEST_BYTES + 1);
    for (const [file, reason] of [[files.file('missing.json'), 'request file cannot be read'], [files.dir, 'request file cannot be read'], [big, `request file exceeds the limit of ${MAX_REQUEST_BYTES} bytes`]]) {
      const c = counted(paths);
      const r = await ask(['--request', file, '--root', ws.root], { callPaths: c.callPaths, env });
      assertUsage(r, '--request', reason);
      assert.equal(c.total() + c.starts(), 0);
    }
    // Exactly on the limit (MAX_REQUEST_BYTES) the entry hands the text on; the building block then refuses
    // the question above its own limit (MAX_QUESTION_LENGTH) as a result, not a usage error.
    assert.ok(MAX_REQUEST_BYTES - 58 > MAX_QUESTION_LENGTH, 'the question on the byte limit is above the question limit');
    const onLimit = files.request(`{"type":"review","tool":"claude","question":"${'x'.repeat(MAX_REQUEST_BYTES - 58)}","paths":[]}`);
    assert.equal(fs.statSync(onLimit).size, MAX_REQUEST_BYTES);
    const c = counted(paths);
    const r = await ask(['--request', onLimit, '--root', ws.root], { callPaths: c.callPaths, env });
    assert.equal(r.last, `result: error (12) - request refused: question: exceeds limit of ${MAX_QUESTION_LENGTH} characters`);
    assert.equal(c.calls.claude, 1);
    assert.equal(c.starts(), 0);
  }));

test('ask: an extra field route and a link path are refused by the building block with field and reason, no guest and no version start', (t) =>
  withClaude(async ({ ws, files, env, paths }) => {
    const route = counted(paths);
    const r1 = await ask(['--request', files.request({ ...claudeRequest(), route: 'x' }), '--root', ws.root], { callPaths: route.callPaths, env });
    assert.equal(r1.exit, RESULT_STATES.error, r1.lines.join('\n'));
    assert.equal(r1.last, 'result: error (12) - request refused: route: unknown field');
    assert.equal(route.calls.claude, 1, 'the request reached the building block');
    assert.equal(route.starts(), 0, 'no guest start and no version start');

    if (!tryLink(t, ws.outside, path.join(ws.root, 'out-link'), 'junction')) return;
    const link = counted(paths);
    const r2 = await ask(['--request', files.request(claudeRequest({ paths: ['out-link/secret.txt'] })), '--root', ws.root], { callPaths: link.callPaths, env });
    assert.equal(r2.exit, RESULT_STATES.error, r2.lines.join('\n'));
    assert.equal(r2.last, `result: error (12) - request refused: paths[0]: ${LINK_TEXT}`);
    assert.equal(link.starts(), 0, 'no guest start and no version start');
  }));

test('ask: CRLF, a duplicate path (counted once) and path characters with a shell meaning are accepted', () =>
  withClaude(async ({ ws, standIn, files, env, paths }) => {
    const shellName = "x$y&z;'q(1)%v%.txt";
    fs.writeFileSync(path.join(ws.root, shellName), 'content');
    const text = JSON.stringify(claudeRequest({ paths: ['a.txt', 'a.txt', shellName] }), null, 2).replaceAll('\n', '\r\n');
    assert.ok(text.includes('\r\n'));
    const c = counted(paths);
    const r = await ask(['--request', files.request(text), '--root', ws.root], { callPaths: c.callPaths, env });
    assert.equal(r.exit, RESULT_STATES.approved, r.lines.join('\n'));
    const { stdin } = standIn.readLog();
    assert.equal(stdin.split('- a.txt\n').length - 1, 1, 'the duplicate path is listed once');
    assert.ok(stdin.includes(`- ${shellName}\n`), stdin);
  }));

test('ask: a root with characters of a shell meaning reaches the stand-in unchanged in the argument list (vibe --workdir)', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-shell-'));
  const root = path.join(base, "ws$a&b;c'd(e)%f%");
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'a.txt'), 'a');
  try {
    await withVibe(async ({ standIn, files, env, paths }) => {
      const r = await ask(['--request', files.request(vibeRequest()), '--root', root, '--model', TEST_MODEL], { callPaths: counted(paths).callPaths, env });
      assert.notEqual(r.exit, 2, r.lines.join('\n'));
      assert.equal(valueAfter(standIn.readLog().argv, '--workdir'), fs.realpathSync.native(root));
    }, { ws: { root } });
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------------------------
// Output

const REVISE_ANSWER = 'FINDING: F1 | MUST | a.txt | line:1 | wrong value\nFINDING: F2 | MAY | a.txt | section:intro | style\nVERDICT: REVISE';

test('ask output: --json prints one object with exactly the specified fields', () =>
  withClaude(async ({ ws, files, env, paths }) => {
    const r = await ask(['--request', files.request(claudeRequest()), '--root', ws.root, '--json'], { callPaths: counted(paths).callPaths, env });
    assert.equal(r.exit, RESULT_STATES.revise);
    assert.equal(r.lines.length, 1);
    const value = JSON.parse(r.lines[0]);
    assert.deepEqual(Object.keys(value), ['state', 'exit_code', 'verdict', 'reason', 'proof', 'findings', 'session_id', 'origin', 'tool', 'request_type', 'abort_reason', 'format_version', 'rubric_id', 'run']);
    assert.deepEqual(value.origin, UNKNOWN_ORIGIN);
    assert.equal(value.state, 'revise');
    assert.equal(value.exit_code, 10);
    assert.equal(value.verdict, 'REVISE');
    assert.equal(value.session_id, '00000000-0000-4000-8000-000000000001');
    assert.equal(value.proof.model, 'claude-sonnet-5-5');
    assert.deepEqual(value.findings.items.map((item) => [item.id, item.level]), [['F1', 'MUST'], ['F2', 'MAY']]);
    assert.ok(Array.isArray(value.findings.notes));
  }, { output: derive((o) => { o.result = REVISE_ANSWER; }) }));

test('ask output: the text lines name the findings and end with the result line', () =>
  withClaude(async ({ ws, files, env, paths }) => {
    const r = await ask(['--request', files.request(claudeRequest()), '--root', ws.root], { callPaths: counted(paths).callPaths, env });
    assert.equal(r.exit, RESULT_STATES.revise);
    assert.deepEqual(r.lines.filter((line) => line.startsWith('finding')), [
      'findings: 2 - MUST 1, SHOULD 0, MAY 1',
      'finding: F1 | MUST | a.txt | line:1 | wrong value',
      'finding: F2 | MAY | a.txt | section:intro | style',
    ]);
    assert.equal(r.lines[0], 'request: read - tool claude');
    assert.ok(r.last.startsWith('result: revise (10) - '), r.last);
  }, { output: derive((o) => { o.result = REVISE_ANSWER; }) }));

// ---------------------------------------------------------------------------------------------
// Run log

test('ask log: a run with a complete proof record appends one line with exactly the fields, and no request text, path or answer', () =>
  withClaude(async ({ ws, files, env, paths }) => {
    const log = files.file('runs.jsonl');
    const req = files.request(claudeRequest({ question: 'UNIQUE-QUESTION-7C1E' }));
    const r = await ask(['--request', req, '--root', ws.root, '--log', log], { callPaths: counted(paths).callPaths, env });
    assert.equal(r.exit, RESULT_STATES.revise);
    assert.ok(r.lines.includes('log: written - one entry'));
    const text = fs.readFileSync(log, 'utf8');
    const lines = text.split('\n');
    assert.equal(lines.length, 2, 'one line and its line ending');
    assert.equal(lines[1], '');
    const entry = JSON.parse(lines[0]);
    assert.deepEqual(Object.keys(entry), ['time', 'tool', 'version', 'model', 'duration_ms', 'tokens', 'state', 'findings', 'format_version', 'rubric_id', 'run_id', 'run', 'request_type', 'session_id', 'origin', 'reason', 'abort_reason']);
    assert.equal(entry.format_version, 7);
    assert.deepEqual(entry.origin, UNKNOWN_ORIGIN);
    assert.equal(entry.run_id, RUN_ID);
    assert.equal(entry.rubric_id, RUBRIC_TEXT_ID);
    assert.equal(entry.tool, 'claude');
    assert.equal(entry.version, '2.1.319');
    assert.equal(entry.model, 'claude-sonnet-5-5');
    assert.equal(entry.duration_ms, 5210);
    assert.deepEqual(entry.tokens, { input_tokens: 9, output_tokens: 87 });
    assert.equal(entry.state, 'revise');
    assert.deepEqual(entry.findings, { MUST: 1, SHOULD: 0, MAY: 1 });
    assert.ok(!Number.isNaN(Date.parse(entry.time)));
    for (const forbidden of ['UNIQUE-QUESTION-7C1E', 'wrong value', ws.root, fs.realpathSync.native(ws.root), req, path.basename(ws.base), files.dir]) {
      assert.ok(!text.includes(forbidden), `log contains ${forbidden}`);
    }
    for (const value of Object.values(env)) {
      if (typeof value === 'string' && value.length > 12) assert.ok(!text.includes(value), 'no environment value in the log');
    }
  }, { output: derive((o) => { o.result = REVISE_ANSWER; }) }));

test('ask log: a run without a complete proof record carries null for every value it does not prove', () =>
  // The version start fails: the proof record has no version, the protocol check gives no_answer.
  withClaude(async ({ ws, files, env, paths }) => {
    const log = files.file('runs.jsonl');
    const r = await ask(['--request', files.request(claudeRequest()), '--root', ws.root, '--log', log], { callPaths: counted(paths).callPaths, env });
    assert.equal(r.exit, RESULT_STATES.no_answer, r.lines.join('\n'));
    const entry = JSON.parse(fs.readFileSync(log, 'utf8').split('\n')[0]);
    assert.equal(entry.state, 'no_answer');
    assert.equal(entry.tool, 'claude');
    for (const field of ['version', 'model', 'duration_ms', 'tokens', 'findings']) assert.equal(entry[field], null, field);
  }, { version: { mode: 'fail' } }));

test('ask log: after a half line the next entry starts on a line of its own and is readable on its own', () =>
  withClaude(async ({ ws, files, env, paths }) => {
    const log = files.file('runs.jsonl');
    const half = '{"time":"2026-11-25T10:00:00.000Z","tool":"cla';
    fs.writeFileSync(log, half);
    const r = await ask(['--request', files.request(claudeRequest()), '--root', ws.root, '--log', log], { callPaths: counted(paths).callPaths, env });
    assert.equal(r.exit, RESULT_STATES.approved);
    const lines = fs.readFileSync(log, 'utf8').split('\n');
    assert.equal(lines.length, 3, 'half line, entry, end');
    assert.equal(lines[0], half);
    assert.throws(() => JSON.parse(lines[0]), SyntaxError, 'the half line is not a valid entry');
    assert.equal(JSON.parse(lines[1]).state, 'approved');
    assert.equal(lines[2], '');
    // a second run after a complete line adds no empty line
    await ask(['--request', files.request(claudeRequest()), '--root', ws.root, '--log', log], { callPaths: counted(paths).callPaths, env });
    const again = fs.readFileSync(log, 'utf8').split('\n');
    assert.equal(again.length, 4);
    assert.equal(JSON.parse(again[2]).state, 'approved');
  }));

test('ask log: a refused call (exit 2) writes no line', () =>
  withClaude(async ({ ws, files, env, paths }) => {
    const fresh = files.file('fresh.jsonl');
    const r = await ask(['--request', files.request(claudeRequest()), '--root', ws.root, '--log', fresh, '--max-turns', '0'], { callPaths: counted(paths).callPaths, env });
    assert.equal(r.exit, 2);
    assert.equal(fs.existsSync(fresh), false);
    const existing = files.file('existing.jsonl');
    fs.writeFileSync(existing, '{"state":"approved"}\n');
    const r2 = await ask(['--request', files.request('{"tool":"claude","tool":"claude"}'), '--root', ws.root, '--log', existing], { callPaths: counted(paths).callPaths, env });
    assert.equal(r2.exit, 2);
    assert.equal(fs.readFileSync(existing, 'utf8'), '{"state":"approved"}\n');
  }));

// ---------------------------------------------------------------------------------------------
// Secret probe, with the entry as a real process

test('ask secret: an access value of the caller reaches the stand-in but never the output, --json, stderr or the run log', () => {
  const secret = `mq-synthetic-access-${process.pid}-7f3c9a1e5b`;
  const ws = makeWorkspace();
  const files = makeFiles();
  try {
    for (const tool of ['claude', 'codex', 'vibe']) {
      for (const json of [false, true]) {
        const marker = files.file(`marker-${tool}-${json}.jsonl`);
        const log = files.file(`log-${tool}-${json}.jsonl`);
        const args = ['ask', '--request', files.request(validRequest({ tool })), '--root', ws.root, '--log', log, ...(tool === 'vibe' ? ['--model', TEST_MODEL] : []), ...(json ? ['--json'] : [])];
        const env = { ...process.env, MQ_ASK_STAND_IN: SECRET_STAND_IN, MQ_SECRET_NAME: 'MQ_TEST_ACCESS_TOKEN', MQ_TEST_ACCESS_TOKEN: secret, MQ_SECRET_MARKER: marker, CODEX_HOME: files.dir };
        const run = spawnSync(process.execPath, [ENTRY, ...args], { env, encoding: 'utf8', timeout: 60000 });
        const label = `${tool}${json ? ' --json' : ''}`;
        // the stand-in received the value and wrote it to its stdout and stderr (a failure case)
        const received = fs.readFileSync(marker, 'utf8').split('\n').filter((line) => line !== '').map((line) => JSON.parse(line));
        assert.ok(received.length >= 1 && received.every((entry) => entry.received === secret), label);
        assert.notEqual(run.status, 2, `${label}: ${run.stdout}`);
        assert.ok([RESULT_STATES.no_answer, RESULT_STATES.error].includes(run.status), `${label}: ${run.status} ${run.stdout}`);
        assert.ok(!run.stdout.includes(secret), `${label} stdout: ${run.stdout}`);
        assert.ok(!run.stderr.includes(secret), `${label} stderr`);
        assert.ok(!fs.readFileSync(log, 'utf8').includes(secret), `${label} run log`);
        if (json) assert.equal(JSON.parse(run.stdout).exit_code, run.status);
        else assert.ok(run.stdout.trimEnd().split('\n').at(-1).startsWith(`result: ${run.status === 11 ? 'no_answer' : 'error'} (${run.status}) - `), run.stdout);
      }
    }
  } finally {
    files.cleanup();
    ws.cleanup();
  }
});

// ---------------------------------------------------------------------------------------------
// The proof record is judged by the proof check of the protocol, not by the verdict

/** The proven values of the example output `claude-review-approved.json` (tests/fixtures/claude). */
const RECORDED = Object.freeze({ model: 'claude-sonnet-5-5', version: '2.1.319', duration_ms: 5210, input_tokens: 9, output_tokens: 87, session_id: '00000000-0000-4000-8000-000000000001' });
const NO_VERDICT_ANSWER = 'The file note.txt holds the sample word "orchard".';

test('a complete proof record without a verdict line is no_answer (11) with proof seen, the session id in --json and the proven values in the run log', () =>
  withClaude(async ({ ws, files, env, paths }) => {
    const log = files.file('runs.jsonl');
    const req = files.request(claudeRequest());
    // text mode
    const text = await ask(['--request', req, '--root', ws.root, '--log', log], { callPaths: counted(paths).callPaths, env });
    assert.equal(text.exit, RESULT_STATES.no_answer, text.lines.join('\n'));
    assert.ok(text.lines.includes(`proof: seen - model ${RECORDED.model}, version ${RECORDED.version}, ${RECORDED.duration_ms} ms, ${RECORDED.input_tokens} tokens in, ${RECORDED.output_tokens} out, session ${RECORDED.session_id}`), text.lines.join('\n'));
    assert.equal(text.last, 'result: no_answer (11) - no verdict line');
    // --json
    const json = await ask(['--request', req, '--root', ws.root, '--json', '--log', log], { callPaths: counted(paths).callPaths, env });
    assert.equal(json.exit, RESULT_STATES.no_answer);
    assert.equal(json.lines.length, 1);
    const value = JSON.parse(json.lines[0]);
    assert.equal(value.state, 'no_answer');
    assert.equal(value.exit_code, 11);
    assert.equal(value.verdict, null, 'the verdict stays the one of the block');
    assert.equal(value.session_id, RECORDED.session_id);
    assert.equal(value.proof.session_id, RECORDED.session_id);
    // the run log: two entries, both with the proven values
    const entries = fs.readFileSync(log, 'utf8').split('\n').filter((line) => line !== '').map((line) => JSON.parse(line));
    assert.equal(entries.length, 2);
    for (const entry of entries) {
      assert.equal(entry.state, 'no_answer');
      assert.equal(entry.version, RECORDED.version);
      assert.equal(entry.model, RECORDED.model);
      assert.equal(entry.duration_ms, RECORDED.duration_ms);
      assert.deepEqual(entry.tokens, { input_tokens: RECORDED.input_tokens, output_tokens: RECORDED.output_tokens });
      // the block returns a findings list (read from the answer, no finding line): 0 per level
      assert.deepEqual(entry.findings, { MUST: 0, SHOULD: 0, MAY: 0 });
    }
  }, { output: derive((o) => { o.result = NO_VERDICT_ANSWER; }) }));

test('a proof record without a required field (session_id) stays proof missing, session id null and null values in the run log, also with a verdict line', () =>
  withClaude(async ({ ws, files, env, paths }) => {
    const log = files.file('runs.jsonl');
    const req = files.request(claudeRequest());
    const text = await ask(['--request', req, '--root', ws.root, '--log', log], { callPaths: counted(paths).callPaths, env });
    assert.equal(text.exit, RESULT_STATES.no_answer, text.lines.join('\n'));
    assert.ok(text.lines.includes('proof: missing - no proof record accepted for this call'), text.lines.join('\n'));
    assert.equal(text.last, 'result: no_answer (11) - proof field "session_id" missing');
    const json = await ask(['--request', req, '--root', ws.root, '--json', '--log', log], { callPaths: counted(paths).callPaths, env });
    const value = JSON.parse(json.lines[0]);
    assert.equal(value.state, 'no_answer');
    assert.equal(value.session_id, null);
    const entries = fs.readFileSync(log, 'utf8').split('\n').filter((line) => line !== '').map((line) => JSON.parse(line));
    assert.equal(entries.length, 2);
    for (const entry of entries) {
      for (const field of ['version', 'model', 'duration_ms', 'tokens', 'findings']) assert.equal(entry[field], null, field);
    }
  }, { output: derive((o) => { delete o.session_id; }) }));

// ---------------------------------------------------------------------------------------------
// Diagnostics print known names and fixed texts only

/** True when `value` occurs in no printed line (stdout and stderr). */
const nowhere = (r, value) => ![...r.lines, ...r.errors].some((line) => line.includes(value));

test('--name=value, an unknown --name=value and a plain unknown argument never echo the value, exit 2, nothing starts', () =>
  withClaude(async ({ ws, files, env, paths }) => {
    const req = files.request(claudeRequest());
    const value = '../private-value/notes.json';
    const cases = [
      [[`--request=${req}`, '--root', ws.root], req, '--request', 'value must be given as a separate argument'],
      [['--request', req, '--root', ws.root, `--nonsense=${value}`], value, 'argument', 'unknown option'],
      [['--request', req, '--root', ws.root, value], value, 'argument', 'unknown option'],
      [['--request', req, '--root', ws.root, `--json=${value}`], value, '--json', 'value must be given as a separate argument'],
    ];
    for (const [args, hidden, label, reason] of cases) {
      const c = counted(paths);
      const r = await ask(args, { callPaths: c.callPaths, env });
      assertUsage(r, label, reason);
      assert.ok(nowhere(r, hidden), `${label}: ${r.lines.join('\n')}`);
      assert.ok(nowhere(r, 'nonsense'), r.lines.join('\n'));
      assert.equal(c.total() + c.starts(), 0, `nothing starts: ${label}`);
    }
  }));

test('a duplicate or reserved key of the request file is named only when it is a request field, with the fixed reasons of the entry', () =>
  withClaude(async ({ ws, files, env, paths }) => {
    const key = '../private-key/notes.txt';
    const cases = [
      [`{"type":"review","${key}":1,"${key}":2,"tool":"claude","question":"q","paths":["a.txt"]}`, 'request', 'duplicate key'],
      ['{"type":"review","tool":"claude","tool":"codex","question":"q","paths":["a.txt"]}', 'tool', 'duplicate key'],
      ['{"type":"review","tool":"claude","question":"q","paths":[],"paths":["a.txt"]}', 'paths', 'duplicate key'],
      ['{"type":"review","tool":"claude","constructor":1,"question":"q","paths":["a.txt"]}', 'request', 'reserved key'],
      [`{"type":"review","tool":"claude","question":"q","paths":["a.txt"],"extra":{"${key}":1,"${key}":2}}`, 'request', 'duplicate key'],
      ['{"type":"review","tool":', 'request', 'invalid JSON'],
    ];
    for (const [content, field, reason] of cases) {
      const c = counted(paths);
      const r = await ask(['--request', files.request(content), '--root', ws.root], { callPaths: c.callPaths, env });
      assertUsage(r, field, reason);
      assert.ok(nowhere(r, key), r.lines.join('\n'));
      assert.ok(nowhere(r, 'position'), 'no message text of the reader');
      assert.equal(c.total() + c.starts(), 0);
    }
  }));

test('the reasons of the three blocks for an extra field route and a path outside the workspace reach the result line unchanged', async () => {
  const outsideFile = (ws) => path.join(ws.outside, 'secret.txt');
  const expected = {
    route: 'result: error (12) - request refused: route: unknown field',
    outside: 'result: error (12) - request refused: paths[0]: resolves outside the workspace root',
  };
  const check = async (tool, { ws, files, env, paths }, extra = []) => {
    for (const [name, over] of [['route', { route: 'x' }], ['outside', { paths: [outsideFile(ws)] }]]) {
      const c = counted(paths);
      const r = await ask(['--request', files.request({ ...validRequest({ tool }), ...over }), '--root', ws.root, ...extra], { callPaths: c.callPaths, env });
      assert.equal(r.exit, RESULT_STATES.error, `${tool} ${name}: ${r.lines.join('\n')}`);
      assert.equal(r.last, expected[name], `${tool} ${name}`);
      assert.equal(c.calls[tool], 1, `${tool} ${name}: the request reached the block`);
      assert.equal(c.starts(), 0, `${tool} ${name}: no start`);
    }
  };
  await withClaude((rig) => check('claude', rig));
  await withCodex((rig) => check('codex', rig));
  await withVibe((rig) => check('vibe', rig, ['--model', TEST_MODEL]));
});

// ---------------------------------------------------------------------------------------------
// A failed or incomplete log entry is never silent

const LOG_ERROR = 'log: error - run log could not be written';

test('--json --log at an existing folder: stdout is one JSON object with the state, stderr the fixed line, exit code of the state', () =>
  withClaude(async ({ ws, files, env, paths }) => {
    const folder = files.file('a-folder');
    fs.mkdirSync(folder);
    const req = files.request(claudeRequest());
    const json = await ask(['--request', req, '--root', ws.root, '--json', '--log', folder], { callPaths: counted(paths).callPaths, env });
    assert.equal(json.exit, RESULT_STATES.approved);
    assert.equal(json.lines.length, 1, 'stdout is exactly one JSON object');
    assert.equal(JSON.parse(json.lines[0]).state, 'approved');
    assert.deepEqual(json.errors, [LOG_ERROR]);
    assert.ok(!json.errors[0].includes(folder) && !json.errors[0].includes('a-folder'), 'path-free');
    // text mode: the line stays on stdout, nothing on stderr
    const text = await ask(['--request', req, '--root', ws.root, '--log', folder], { callPaths: counted(paths).callPaths, env });
    assert.equal(text.exit, RESULT_STATES.approved);
    assert.ok(text.lines.includes(LOG_ERROR), text.lines.join('\n'));
    assert.deepEqual(text.errors, []);
    // a written entry in JSON mode prints nothing to stderr
    const ok = await ask(['--request', req, '--root', ws.root, '--json', '--log', files.file('runs.jsonl')], { callPaths: counted(paths).callPaths, env });
    assert.deepEqual(ok.errors, []);
  }));

test('an incomplete write of the log line is a failed write, reported as error in both modes', () =>
  withClaude(async ({ ws, files, env, paths }) => {
    // The write reports one byte less than the buffer it got: the line is not complete.
    let lengths = [];
    const short = (fd, buffer) => {
      lengths.push(buffer.length);
      return fs.writeSync(fd, buffer, 0, buffer.length - 1);
    };
    const direct = files.file('direct.jsonl');
    assert.equal(appendLogLine(direct, { a: 1 }, short), false);
    // the buffer was `{"a":1}\n` = 8 bytes, of which 7 were written
    assert.deepEqual(lengths, [8]);
    assert.equal(fs.readFileSync(direct, 'utf8'), '{"a":1}');
    assert.equal(appendLogLine(files.file('full.jsonl'), { a: 1 }), true, 'the real write function by default');
    lengths = [];
    const req = files.request(claudeRequest());
    const text = await ask(['--request', req, '--root', ws.root, '--log', files.file('text.jsonl')], { callPaths: counted(paths).callPaths, env, logWrite: short });
    assert.equal(text.exit, RESULT_STATES.approved);
    assert.ok(text.lines.includes(LOG_ERROR), text.lines.join('\n'));
    const json = await ask(['--request', req, '--root', ws.root, '--json', '--log', files.file('json.jsonl')], { callPaths: counted(paths).callPaths, env, logWrite: short });
    assert.equal(json.exit, RESULT_STATES.approved);
    assert.equal(json.lines.length, 1);
    assert.equal(JSON.parse(json.lines[0]).state, 'approved');
    assert.deepEqual(json.errors, [LOG_ERROR]);
    assert.equal(lengths.length, 2, 'the seam was used by both runs');
  }));

test('--json --log at an existing folder as a real process: stdout one JSON object, stderr the fixed line, exit code of the state', () =>
  withClaude(async ({ ws, files, env }) => {
    const folder = files.file('a-folder');
    fs.mkdirSync(folder);
    const run = spawnSync(process.execPath, [ENTRY, 'ask', '--request', files.request(claudeRequest()), '--root', ws.root, '--json', '--log', folder], { env: { ...env, MQ_ASK_STAND_IN: CLAUDE_STAND_IN }, encoding: 'utf8', timeout: 60000 });
    assert.equal(run.status, RESULT_STATES.approved, `${run.stdout}\n${run.stderr}`);
    const out = run.stdout.split('\n');
    assert.equal(out.length, 2, 'one line and its line ending');
    assert.equal(out[1], '');
    assert.equal(JSON.parse(out[0]).state, 'approved');
    assert.equal(run.stderr, `${LOG_ERROR}\n`);
  }));

// ---------------------------------------------------------------------------------------------
// A proof record counts for this call only when the block accepted it

const PROOF_MISSING = 'proof: missing - no proof record accepted for this call';
const PROVEN_LOG_FIELDS = ['version', 'model', 'duration_ms', 'tokens', 'findings'];

/** A call path that hands each result of `callPath` to `seen` (the raw result of the block) unchanged. */
const keeping = (callPath, seen) => async (options) => {
  const result = await callPath(options);
  seen.push(result);
  return result;
};

/** The entries of a run log, parsed. */
const logEntries = (file) => fs.readFileSync(file, 'utf8').split('\n').filter((line) => line !== '').map((line) => JSON.parse(line));

/**
 * Run `ask` in text mode and with `--json`, both with `--log`, and check what an unproven record
 * gives: the state, exit code and reason of the block, `proof: missing`, `session_id: null`, the
 * proof record of the block field by field in `--json`, and `null` for every proven field of both
 * log entries. Every raw result of the block carries a formally complete record (the condition of the
 * case, not a substitute): `proofComplete` passes on it.
 */
async function assertNotProven({ args, callPaths, raw, env, files, state, reason }) {
  const log = files.file('runs.jsonl');
  const text = await ask([...args, '--log', log], { callPaths, env });
  assert.equal(text.exit, RESULT_STATES[state], text.lines.join('\n'));
  assert.equal(text.last, `result: ${state} (${RESULT_STATES[state]}) - ${reason}`);
  assert.ok(text.lines.includes(PROOF_MISSING), text.lines.join('\n'));
  assert.ok(!text.lines.some((line) => line.startsWith('proof: seen')), text.lines.join('\n'));
  const json = await ask([...args, '--json', '--log', log], { callPaths, env });
  assert.equal(json.exit, RESULT_STATES[state]);
  assert.equal(json.lines.length, 1);
  const value = JSON.parse(json.lines[0]);
  assert.equal(value.state, state);
  assert.equal(value.exit_code, RESULT_STATES[state]);
  assert.equal(value.reason, reason);
  assert.equal(value.session_id, null, 'no session id of a record the block did not accept');
  assert.equal(raw.length, 2, 'one raw result per run');
  for (const result of raw) {
    assert.equal(result.state, state);
    assert.equal(result.reason, reason);
    assert.equal(proofComplete(result.proof), true, 'the record of the block is formally complete');
  }
  // `proof` in --json stays the record the block returned, field by field
  for (const [field, expected] of Object.entries(raw[1].proof)) {
    if (field === 'usage') assert.deepEqual(value.proof.usage, { input_tokens: expected.input_tokens, output_tokens: expected.output_tokens });
    else assert.equal(value.proof[field], expected, field);
  }
  const entries = logEntries(log);
  assert.equal(entries.length, 2, 'one entry per run');
  for (const entry of entries) {
    assert.equal(entry.state, state);
    for (const field of PROVEN_LOG_FIELDS) assert.equal(entry[field], null, field);
  }
}

/** A fixed wall clock far from the Vibe recordings, read in turn for the two ends of the call window. */
const VIBE_FIXED_WINDOW = Object.freeze({ startedAtMs: Date.parse('2030-01-01T00:00:00Z'), endedAtMs: Date.parse('2030-01-01T00:00:10Z') });
const vibeFixedClock = () => {
  let reads = 0;
  return () => {
    reads += 1;
    return reads % 2 === 1 ? VIBE_FIXED_WINDOW.startedAtMs : VIBE_FIXED_WINDOW.endedAtMs;
  };
};

test('the Vibe run record outside the time of the call through ask: no_answer (11) with the reason of the block, proof missing, session id null, null values in the run log', () =>
  withVibe(async ({ ws, standIn, files }) => {
    // The case of tests/vibe-call.test.mjs: the same request with the complete old pair of
    // output list and run record of the recording, the call window on a fixed clock in 2030; the
    // recording lies in 2026, outside the window.
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-base-'));
    try {
      const raw = [];
      const env = standIn.env({ record: deriveExport((o) => { o.config.active_model = TEST_MODEL; }) });
      const args = ['--request', files.request(vibeRequest({ type: 'plan_discussion' })), '--root', ws.root, '--model', TEST_MODEL, '--session', RECORDING_SESSION_ID];
      // a fresh call path with a fresh fixed clock per call: each call reads its own start and end
      const callPaths = { vibe: (options) => keeping(vibeStandInPath({ tmpDir: () => base, wallNow: vibeFixedClock() }), raw)(options) };
      await assertNotProven({ args, callPaths, raw, env, files, state: 'no_answer', reason: 'run record lies outside the time of this call' });
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  }));

test('the Codex answer file that is not the final message of this run through ask: no_answer (11) with the reason of the block, proof missing, session id null, null values in the run log', () =>
  withCodex(async ({ ws, rig, files, paths }) => {
    // The case of tests/codex-call.test.mjs: the output of the
    // run carries the recorded final message, the answer file another text with a verdict line.
    const raw = [];
    const env = rig.env({ events: toLines(deriveCodexEvents(() => {})), answer: 'An older answer.\n\nVERDICT: APPROVED' });
    const args = ['--request', files.request(codexRequest()), '--root', ws.root];
    await assertNotProven({ args, callPaths: { codex: keeping(paths.codex, raw) }, raw, env, files, state: 'no_answer', reason: 'answer file is not the final message of this run' });
  }));

test('a no_answer result with a complete record and a reason outside the list is not proven', () =>
  withClaude(async ({ ws, files, env, paths }) => {
    // A counting wrapper around the real Claude call path: the result of the block (approved, with the
    // complete record of the recording) with state no_answer and a reason that is not in the list.
    const raw = [];
    let calls = 0;
    const reason = 'answer does not belong to this run';
    assert.ok(!NO_VERDICT_REASONS.includes(reason));
    const claude = async (options) => {
      calls += 1;
      const result = await paths.claude(options);
      assert.equal(result.state, 'approved', 'the recording gives an accepted record');
      const changed = { ...result, state: 'no_answer', exit: RESULT_STATES.no_answer, verdict: null, reason };
      raw.push(changed);
      return changed;
    };
    await assertNotProven({ args: ['--request', files.request(claudeRequest()), '--root', ws.root], callPaths: { claude }, raw, env, files, state: 'no_answer', reason });
    assert.equal(calls, 2);
  }));

test('a no_answer result whose reason only starts with or contains a listed reason is not proven (exact equality)', () =>
  withClaude(async ({ ws, files, env, paths }) => {
    for (const reason of [`${NO_VERDICT_REASONS[2]} (extra)`, ` ${NO_VERDICT_REASONS[2]}`, NO_VERDICT_REASONS[2].toUpperCase()]) {
      const raw = [];
      const claude = async (options) => {
        const result = await paths.claude(options);
        const changed = { ...result, state: 'no_answer', exit: RESULT_STATES.no_answer, verdict: null, reason };
        raw.push(changed);
        return changed;
      };
      await assertNotProven({ args: ['--request', files.request(claudeRequest()), '--root', ws.root], callPaths: { claude }, raw, env, files, state: 'no_answer', reason });
      fs.rmSync(files.file('runs.jsonl'));
    }
  }));

test('an error result with a complete record is not proven', () =>
  withClaude(async ({ ws, files, env, paths }) => {
    const raw = [];
    // the reason of an error is one of the listed texts: the state alone decides here
    const reason = NO_VERDICT_REASONS[2];
    const claude = async (options) => {
      const result = await paths.claude(options);
      assert.equal(result.state, 'approved', 'the recording gives an accepted record');
      const changed = { ...result, state: 'error', exit: RESULT_STATES.error, verdict: null, reason };
      raw.push(changed);
      return changed;
    };
    await assertNotProven({ args: ['--request', files.request(claudeRequest()), '--root', ws.root], callPaths: { claude }, raw, env, files, state: 'error', reason });
  }));

test('the entry does not take the state alone as proof: an accepted state with a record that fails the formal check is proof missing', () =>
  withClaude(async ({ ws, files, env, paths }) => {
    // A counting wrapper around the real Claude call path returns results the block would never give:
    // an accepted state (approved, or no_answer with a listed reason) with a record that misses a
    // required field, or whose exit_code is not 0.
    const withoutSession = (proof) => { const copy = { ...proof }; delete copy.session_id; return copy; };
    const cases = [
      ['approved', 'APPROVED', 'verdict line found', withoutSession],
      ['no_answer', null, NO_VERDICT_REASONS[2], withoutSession],
      ['approved', 'APPROVED', 'verdict line found', (proof) => ({ ...proof, exit_code: 3 })],
    ];
    for (const [state, verdict, reason, change] of cases) {
      const label = `${state} ${reason}`;
      let calls = 0;
      const claude = async (options) => {
        calls += 1;
        const result = await paths.claude(options);
        assert.equal(result.state, 'approved', 'the recording gives an accepted record');
        const proof = change(result.proof);
        // the condition of the case, checked with the protocol itself (not with the entry's own check)
        assert.notEqual(checkAnswer({ exitCode: 0, proof, answer: 'VERDICT: APPROVED' }).state, 'approved', `${label}: the record fails the formal check`);
        return { ...result, state, exit: RESULT_STATES[state], verdict, reason, proof };
      };
      const log = files.file('runs.jsonl');
      const req = files.request(claudeRequest());
      const text = await ask(['--request', req, '--root', ws.root, '--log', log], { callPaths: { claude }, env });
      assert.equal(text.exit, RESULT_STATES[state], label);
      assert.equal(text.last, `result: ${state} (${RESULT_STATES[state]}) - ${reason}`, label);
      assert.ok(text.lines.includes(PROOF_MISSING), `${label}: ${text.lines.join('\n')}`);
      const json = await ask(['--request', req, '--root', ws.root, '--json', '--log', log], { callPaths: { claude }, env });
      const value = JSON.parse(json.lines[0]);
      assert.equal(json.exit, RESULT_STATES[state], label);
      assert.equal(value.state, state, label);
      assert.equal(value.exit_code, RESULT_STATES[state], label);
      assert.equal(value.verdict, verdict, label);
      assert.equal(value.session_id, null, label);
      const entries = logEntries(log);
      assert.equal(entries.length, 2, label);
      for (const entry of entries) {
        assert.equal(entry.state, state, label);
        for (const field of ['version', 'model', 'duration_ms', 'tokens']) assert.equal(entry[field], null, `${label}: ${field}`);
      }
      assert.equal(calls, 2, label);
      fs.rmSync(log);
    }
  }));

/**
 * One sample answer per branch of `readVerdictLine` for text input, in the order of the function:
 *   1. a fence opened and not closed by the end of the answer: `answer ends inside an open code block`
 *   2. two verdict lines outside code blocks: `more than one verdict line`
 *   3. exactly one verdict line (APPROVED), here with emphasis and text after it: `verdict line found`
 *   4. exactly one verdict line (REVISE): `verdict line found`, verdict REVISE
 *   5. no verdict line outside code blocks: `no verdict line`
 * (The branch `answer is not text` is for input that is not text; the answer check never reaches it
 * with a decoded text.)
 */
const VERDICT_BRANCH_SAMPLES = Object.freeze([
  ['Some text\n```\nVERDICT: APPROVED', null, 'answer ends inside an open code block'],
  ['VERDICT: APPROVED\nVERDICT: APPROVED', null, 'more than one verdict line'],
  ['Fine.\n**VERDICT: APPROVED**\nThanks.', 'APPROVED', 'verdict line found'],
  ['Not fine.\nVERDICT: REVISE', 'REVISE', 'verdict line found'],
  ['The sample word is "orchard".', null, 'no verdict line'],
]);

test('the list of reasons is bound to readVerdictLine: the texts it returns without a verdict for text input are exactly the constant', () => {
  assert.ok(Object.isFrozen(NO_VERDICT_REASONS));
  for (const [answer, verdict, reason] of VERDICT_BRANCH_SAMPLES) {
    assert.deepEqual(readVerdictLine(answer), { verdict, reason }, JSON.stringify(answer));
  }
  // the three fixed samples without a verdict give exactly the three texts, in the order of the constant
  const withoutVerdict = VERDICT_BRANCH_SAMPLES.filter(([, verdict]) => verdict === null).map(([answer]) => readVerdictLine(answer).reason);
  assert.deepEqual(withoutVerdict, [...NO_VERDICT_REASONS]);
  // the set of texts with verdict null, derived from one sample per branch, equals the constant
  assert.deepEqual([...new Set(withoutVerdict)].sort(), [...NO_VERDICT_REASONS].sort());
  assert.equal(new Set(NO_VERDICT_REASONS).size, 3);
});

test('a complete record with each of the three no-verdict reasons of the protocol is proof seen, with the session id and the proven values (claude recording)', async () => {
  // Each answer of VERDICT_BRANCH_SAMPLES without a verdict, as the answer of the Claude recording:
  // the block gives no_answer with exactly that reason, and the record counts for this call.
  const samples = VERDICT_BRANCH_SAMPLES.filter(([, verdict]) => verdict === null);
  assert.equal(samples.length, 3);
  for (const [answer, , reason] of samples) {
    await withClaude(async ({ ws, files, env, paths }) => {
      const log = files.file('runs.jsonl');
      const req = files.request(claudeRequest());
      const text = await ask(['--request', req, '--root', ws.root, '--log', log], { callPaths: counted(paths).callPaths, env });
      assert.equal(text.last, `result: no_answer (11) - ${reason}`, text.lines.join('\n'));
      assert.ok(text.lines.includes(`proof: seen - model ${RECORDED.model}, version ${RECORDED.version}, ${RECORDED.duration_ms} ms, ${RECORDED.input_tokens} tokens in, ${RECORDED.output_tokens} out, session ${RECORDED.session_id}`), `${reason}: ${text.lines.join('\n')}`);
      const json = await ask(['--request', req, '--root', ws.root, '--json'], { callPaths: counted(paths).callPaths, env });
      assert.equal(JSON.parse(json.lines[0]).session_id, RECORDED.session_id, reason);
      const [entry] = logEntries(log);
      assert.equal(entry.version, RECORDED.version, reason);
      assert.equal(entry.model, RECORDED.model, reason);
      assert.equal(entry.duration_ms, RECORDED.duration_ms, reason);
      assert.deepEqual(entry.tokens, { input_tokens: RECORDED.input_tokens, output_tokens: RECORDED.output_tokens }, reason);
    }, { output: derive((o) => { o.result = answer; }) });
  }
});

// ---------------------------------------------------------------------------------------------
// An error on closing the run log is a failed entry

test('a close that throws after a complete write is log: error in text mode and the fixed stderr line with --json, exit code unchanged', () =>
  withClaude(async ({ ws, files, env, paths }) => {
    // The close closes the file for real and then throws, so nothing stays open; the write before it
    // is the real, complete one.
    let closes = 0;
    const failingClose = (fd) => {
      closes += 1;
      fs.closeSync(fd);
      throw new Error('close failed');
    };
    const direct = files.file('direct.jsonl');
    assert.equal(appendLogLine(direct, { a: 1 }, fs.writeSync, failingClose), false);
    // the line `{"a":1}\n` is 7 + 1 = 8 bytes, all of them written
    assert.equal(fs.readFileSync(direct, 'utf8'), '{"a":1}\n', 'the write was complete');
    assert.equal(fs.statSync(direct).size, 8);
    assert.equal(closes, 1, 'closed once');
    assert.equal(appendLogLine(files.file('full.jsonl'), { a: 1 }), true, 'the real close by default');
    const req = files.request(claudeRequest());
    const textLog = files.file('text.jsonl');
    const text = await ask(['--request', req, '--root', ws.root, '--log', textLog], { callPaths: counted(paths).callPaths, env, logClose: failingClose });
    assert.equal(text.exit, RESULT_STATES.approved, 'exit code of the state');
    assert.ok(text.lines.includes(LOG_ERROR), text.lines.join('\n'));
    assert.ok(!text.lines.includes('log: written - one entry'));
    assert.deepEqual(text.errors, []);
    assert.equal(logEntries(textLog).length, 1, 'the line itself was written completely');
    const jsonLog = files.file('json.jsonl');
    const json = await ask(['--request', req, '--root', ws.root, '--json', '--log', jsonLog], { callPaths: counted(paths).callPaths, env, logClose: failingClose });
    assert.equal(json.exit, RESULT_STATES.approved, 'exit code of the state');
    assert.equal(json.lines.length, 1, 'stdout stays the one JSON object');
    assert.equal(JSON.parse(json.lines[0]).state, 'approved');
    assert.deepEqual(json.errors, [LOG_ERROR]);
    assert.equal(logEntries(jsonLog).length, 1);
    assert.equal(closes, 3, 'the seam was used by both runs, once each');
  }));

// ---------------------------------------------------------------------------------------------
// The run log lies outside the workspace root

const LOG_INSIDE = ['--log', 'must lie outside the workspace root'];

/**
 * Seams of the run log that count every use; a refused `--log` must use none of them (the entry never
 * reaches `appendLogLine`).
 */
function countingLogSeams() {
  const used = { write: 0, close: 0, read: 0 };
  return {
    used,
    logWrite: (...a) => { used.write += 1; return fs.writeSync(...a); },
    logClose: (...a) => { used.close += 1; return fs.closeSync(...a); },
    logRead: (...a) => { used.read += 1; return fs.readSync(...a); },
  };
}

/** A refusal of `--log`: exit 2, option and fixed reason, nothing started, no seam used, no value echoed. */
function assertLogRefused(r, c, seams, values, refusal = LOG_INSIDE) {
  assertUsage(r, ...refusal);
  assert.equal(c.total(), 0, 'no call of a building block');
  assert.equal(c.starts(), 0, 'no guest start and no version start');
  assert.deepEqual(seams.used, { write: 0, close: 0, read: 0 }, 'the run log was not touched');
  assert.deepEqual(r.errors, []);
  for (const value of values) {
    for (const line of r.lines) assert.ok(!line.includes(value), `the diagnostic echoes a value: ${line}`);
  }
}

test('--log equal to the root, directly below it and deeper below it is exit 2 with the option and the fixed reason, nothing starts, nothing is created', () =>
  withClaude(async ({ ws, files, env, paths }) => {
    const rootEntries = () => fs.readdirSync(ws.root).sort();
    const before = rootEntries();
    const cases = [
      ['equal to the root', ws.root],
      ['directly below the root', path.join(ws.root, 'runs.jsonl')],
      ['deeper below the root', path.join(ws.root, 'src', 'logs', 'runs.jsonl')],
      ['below the root, written with a trailing separator on the root', path.join(ws.root, 'trailing.jsonl')],
    ];
    for (const [label, log] of cases) {
      for (const json of [false, true]) {
        const c = counted(paths);
        const seams = countingLogSeams();
        const root = label.includes('trailing') ? `${ws.root}${path.sep}` : ws.root;
        const r = await ask(['--request', files.request(claudeRequest()), '--root', root, '--log', log, ...(json ? ['--json'] : [])], { callPaths: c.callPaths, env, ...seams });
        // the full value, and its file name where it is a name of its own (the root's name
        // `workspace` is also a word of the fixed reason)
        assertLogRefused(r, c, seams, log === ws.root ? [log] : [log, path.basename(log)]);
        if (log !== ws.root) assert.equal(fs.existsSync(log), false, `${label}: the path does not exist afterwards`);
      }
    }
    assert.equal(fs.existsSync(path.join(ws.root, 'src', 'logs')), false, 'no folder was created');
    assert.deepEqual(rootEntries(), before, 'the root is unchanged');
  }));

test('a relative --log that resolves into the root (against the current folder) is refused, also with a relative root', () =>
  withClaude(async ({ ws, files, env, paths }) => {
    // cwd = the root: `--root .` and `--log runs.jsonl` resolve to <root> and <root>/runs.jsonl
    for (const root of ['.', ws.root]) {
      const c = counted(paths);
      const seams = countingLogSeams();
      const r = await ask(['--request', files.request(claudeRequest()), '--root', root, '--log', 'runs.jsonl'], { callPaths: c.callPaths, env, cwd: ws.root, ...seams });
      assertLogRefused(r, c, seams, ['runs.jsonl']);
      assert.equal(fs.existsSync(path.join(ws.root, 'runs.jsonl')), false);
    }
    // cwd = the parent: `--log workspace/x/../runs.jsonl` is <root>/runs.jsonl after resolving
    const c = counted(paths);
    const seams = countingLogSeams();
    const r = await ask(['--request', files.request(claudeRequest()), '--root', 'workspace', '--log', path.join('workspace', 'x', '..', 'runs.jsonl')], { callPaths: c.callPaths, env, cwd: ws.base, ...seams });
    assertLogRefused(r, c, seams, ['runs.jsonl']);
  }));

test('a link inside the root that points to a file outside is refused as --log; the target file is byte for byte unchanged', (t) =>
  withClaude(async ({ ws, files, env, paths }) => {
    const target = files.file('outside-target.txt');
    const content = Buffer.from('first line of a file of the user\nno line ending at the end', 'utf8');
    fs.writeFileSync(target, content);
    const link = path.join(ws.root, 'runs.jsonl');
    if (!tryLink(t, target, link, 'file')) return;
    for (const json of [false, true]) {
      const c = counted(paths);
      const seams = countingLogSeams();
      const r = await ask(['--request', files.request(claudeRequest()), '--root', ws.root, '--log', link, ...(json ? ['--json'] : [])], { callPaths: c.callPaths, env, ...seams });
      assertLogRefused(r, c, seams, [link, target]);
      assert.deepEqual(fs.readFileSync(target), content, 'the target file is unchanged');
    }
  }));

test('--log in a sibling folder of the root and in a folder whose name only starts with the name of the root is accepted, one line written', () =>
  withClaude(async ({ ws, files, env, paths }) => {
    const sibling = path.join(ws.base, 'logs');
    const prefixed = `${ws.root}-logs`;
    fs.mkdirSync(sibling);
    fs.mkdirSync(prefixed);
    // `<root>-logs/runs.jsonl` and `<root>x.jsonl` start with the text of the root, but not with the
    // root and a separator: a plain prefix comparison would refuse them, the segment rule does not.
    for (const log of [path.join(sibling, 'runs.jsonl'), path.join(prefixed, 'runs.jsonl'), `${ws.root}x.jsonl`]) {
      const c = counted(paths);
      const r = await ask(['--request', files.request(claudeRequest()), '--root', ws.root, '--log', log], { callPaths: c.callPaths, env });
      assert.equal(r.exit, RESULT_STATES.approved, r.lines.join('\n'));
      assert.equal(c.calls.claude, 1, 'the call reached the building block');
      assert.ok(r.lines.includes('log: written - one entry'), r.lines.join('\n'));
      assert.equal(logEntries(log).length, 1, 'one line written');
    }
  }));

test('the file-system root as the workspace root refuses every --log, nothing starts', () =>
  withClaude(async ({ ws, files, env, paths }) => {
    const fsRoot = path.parse(path.resolve(ws.root)).root;
    assert.equal(path.resolve(fsRoot), fsRoot, 'the root of the file system in normal form');
    const log = files.file('runs.jsonl');
    for (const json of [false, true]) {
      const c = counted(paths);
      const seams = countingLogSeams();
      const r = await ask(['--request', files.request(claudeRequest()), '--root', fsRoot, '--log', log, ...(json ? ['--json'] : [])], { callPaths: c.callPaths, env, ...seams });
      assertLogRefused(r, c, seams, [log, 'runs.jsonl']);
      assert.equal(fs.existsSync(log), false);
    }
  }));

test('(Windows): --log or --root in the extended spelling (the prefixes of a drive path) is compared in its plain form: --log at or below the root is refused, nothing starts', { skip: process.platform !== 'win32' && 'the extended spelling is a form of Windows paths' }, () =>
  withClaude(async ({ ws, files, env, paths }) => {
    const log = path.join(ws.root, 'runs.jsonl');
    const cases = [
      [ws.root, `\\\\?\\${log}`],
      [ws.root, `\\\\.\\${log}`],
      [ws.root, `\\\\?\\${ws.root}`],
      [`\\\\?\\${ws.root}`, log],
      [`\\\\.\\${ws.root}`, log],
    ];
    for (const [root, logArg] of cases) {
      const c = counted(paths);
      const seams = countingLogSeams();
      const r = await ask(['--request', files.request(claudeRequest()), '--root', root, '--log', logArg], { callPaths: c.callPaths, env, ...seams });
      assertLogRefused(r, c, seams, [logArg, 'runs.jsonl']);
    }
    assert.equal(fs.existsSync(log), false);
  }));

// A device path other than the drive and the UNC form cannot be placed

const LOG_NOT_PLACED = ['--log', 'cannot be placed against the workspace root (a device path that is neither a drive nor a UNC path)'];

test('(Windows): --log in another device spelling (a volume, GLOBALROOT) cannot be placed against the root: exit 2 naming the option and the rule, nothing starts, the run log is not touched', { skip: process.platform !== 'win32' && 'the device prefixes are a form of Windows paths' }, () =>
  withClaude(async ({ ws, files, env, paths }) => {
    const cases = [
      [ws.root, '\\\\?\\Volume{00000000-0000-0000-0000-000000000000}\\x\\runs.jsonl'],
      [ws.root, '\\\\?\\GLOBALROOT\\Device\\x\\runs.jsonl'],
      // the workspace root in such a form: no --log can be placed against it
      ['\\\\?\\Volume{00000000-0000-0000-0000-000000000000}\\x', files.file('runs.jsonl')],
    ];
    for (const [root, log] of cases) {
      const c = counted(paths);
      const seams = countingLogSeams();
      const r = await ask(['--request', files.request(claudeRequest()), '--root', root, '--log', log], { callPaths: c.callPaths, env, ...seams });
      assertLogRefused(r, c, seams, ['Volume{', 'GLOBALROOT', 'runs.jsonl'], LOG_NOT_PLACED);
    }
    // the `\\.\UNC\` form is the UNC path itself (text only: no share is reached)
    const refusal = askModule.logPathRefusal('\\\\server\\share\\ws', '\\\\.\\UNC\\server\\share\\ws\\runs.jsonl');
    assert.deepEqual([refusal?.option, refusal?.reason], LOG_INSIDE);
    assert.equal(askModule.logPathRefusal('\\\\server\\share\\ws', '\\\\.\\UNC\\server\\share\\logs\\runs.jsonl'), null, 'control: beside the root');
  }));

// A --log without a complete root of its own cannot be placed, whatever the
// working folder is; the working folder is injected (a share, as in the finding), never the one of the
// test process

const UNC_CWD = '\\\\host\\work\\project';
const UNC_CWD_ROOT = 'C:\\Temp';

test('(Windows): with the working folder on a share, a --log without a complete root of its own (the four UNC texts without a share) is exit 2 with the reason of a path that cannot be placed, nothing opened or read, nothing started, in text and --json; a --log with a complete root is accepted by the rule', { skip: process.platform !== 'win32' && 'the device prefixes are a form of Windows paths' }, async (t) => {
  const files = makeFiles();
  const request = files.request(claudeRequest());
  const missing = files.file('missing-request.json');
  const opened = { count: 0 };
  // counting stand-ins of the file functions; a path on a share, in a device spelling or on the drive of
  // a control is never touched (no network, no file of the machine)
  const untouched = (file) => file.startsWith('\\\\') || file.toLowerCase().startsWith('d:');
  for (const name of ['openSync', 'readFileSync', 'readSync', 'fstatSync', 'lstatSync', 'statSync', 'mkdirSync']) {
    const original = fs[name];
    t.mock.method(fs, name, (...args) => {
      opened.count += 1;
      if (typeof args[0] === 'string' && untouched(args[0])) throw Object.assign(new Error('not touched by the test'), { code: 'ENOENT' });
      return original(...args);
    });
  }
  const seen = {};
  const expected = {};
  try {
    for (const log of ['\\\\?\\UNC\\server', '\\\\.\\UNC\\server\\', '\\\\server', '\\\\?\\UNC\\']) {
      for (const json of [false, true]) {
        const c = counted({});
        const seams = countingLogSeams();
        opened.count = 0;
        const r = await ask(['--request', request, '--root', UNC_CWD_ROOT, '--log', log, ...(json ? ['--json'] : [])], { callPaths: c.callPaths, env: {}, cwd: UNC_CWD, ...seams });
        const key = `${log}${json ? ' --json' : ''}`;
        seen[key] = { exit: r.exit, last: r.last, errors: r.errors, opened: opened.count, calls: c.total(), starts: c.starts(), log: seams.used };
        expected[key] = { exit: 2, last: `usage error: ${LOG_NOT_PLACED.join(': ')}`, errors: [], opened: 0, calls: 0, starts: 0, log: { write: 0, close: 0, read: 0 } };
      }
    }
    // controls: the rule accepts each --log, so the next step runs (a request file that does not exist
    // ends there with its own reason, before anything is started or the run log is opened)
    for (const log of ['\\\\?\\UNC\\server\\share\\state.json', '\\\\host\\work\\state.json', 'D:\\state.json']) {
      const c = counted({});
      const seams = countingLogSeams();
      const r = await ask(['--request', missing, '--root', UNC_CWD_ROOT, '--log', log], { callPaths: c.callPaths, env: {}, cwd: UNC_CWD, ...seams });
      seen[`control ${log}`] = { exit: r.exit, last: r.last, calls: c.total(), starts: c.starts(), log: seams.used, refusal: askModule.logPathRefusal(UNC_CWD_ROOT, log, (text) => path.resolve(UNC_CWD, text)) };
      expected[`control ${log}`] = { exit: 2, last: 'usage error: --request: request file cannot be read', calls: 0, starts: 0, log: { write: 0, close: 0, read: 0 }, refusal: null };
    }
  } finally {
    t.mock.restoreAll();
    files.cleanup();
  }
  assert.deepEqual(seen, expected);
});

// Accepted limit: a share path is written with one
// separator between the server and the share; a --log with more than one separator between them cannot be
// placed and is refused to the safe side.

const DOUBLED_CWD = 'C:\\project';
const DOUBLED_ROOT = 'C:\\project';

test('accepted limit (Windows): a --log with more than one separator between the server and the share is exit 2 with the reason of a path that cannot be placed, nothing opened or read, nothing started, in text and --json; the same --log with one separator is accepted by the rule', { skip: process.platform !== 'win32' && 'the share spelling is a form of Windows paths' }, async (t) => {
  const files = makeFiles();
  const request = files.request(claudeRequest());
  const missing = files.file('missing-request.json');
  const opened = { count: 0 };
  // counting stand-ins of the file functions; a path on a share is never touched (no network)
  const untouched = (file) => file.startsWith('\\\\');
  for (const name of ['openSync', 'readFileSync', 'readSync', 'fstatSync', 'lstatSync', 'statSync', 'mkdirSync']) {
    const original = fs[name];
    t.mock.method(fs, name, (...args) => {
      opened.count += 1;
      if (typeof args[0] === 'string' && untouched(args[0])) throw Object.assign(new Error('not touched by the test'), { code: 'ENOENT' });
      return original(...args);
    });
  }
  const doubled = '\\\\host\\\\work\\runs.jsonl';
  const single = '\\\\host\\work\\runs.jsonl';
  const seen = {};
  const expected = {};
  try {
    for (const json of [false, true]) {
      const c = counted({});
      const seams = countingLogSeams();
      opened.count = 0;
      const r = await ask(['--request', request, '--root', DOUBLED_ROOT, '--log', doubled, ...(json ? ['--json'] : [])], { callPaths: c.callPaths, env: {}, cwd: DOUBLED_CWD, ...seams });
      const key = `doubled${json ? ' --json' : ''}`;
      seen[key] = { exit: r.exit, last: r.last, errors: r.errors, opened: opened.count, calls: c.total(), starts: c.starts(), log: seams.used };
      expected[key] = { exit: 2, last: `usage error: ${LOG_NOT_PLACED.join(': ')}`, errors: [], opened: 0, calls: 0, starts: 0, log: { write: 0, close: 0, read: 0 } };
    }
    seen.refusal = askModule.logPathRefusal(DOUBLED_ROOT, doubled, (text) => path.resolve(DOUBLED_CWD, text))?.reason ?? null;
    expected.refusal = LOG_NOT_PLACED[1];
    // control: the rule accepts the --log with one separator, so the next step runs (a request file that
    // does not exist ends there with its own reason, before anything is started or the run log is opened)
    const c = counted({});
    const seams = countingLogSeams();
    const r = await ask(['--request', missing, '--root', DOUBLED_ROOT, '--log', single], { callPaths: c.callPaths, env: {}, cwd: DOUBLED_CWD, ...seams });
    seen.control = { exit: r.exit, last: r.last, calls: c.total(), starts: c.starts(), log: seams.used, refusal: askModule.logPathRefusal(DOUBLED_ROOT, single, (text) => path.resolve(DOUBLED_CWD, text)) };
    expected.control = { exit: 2, last: 'usage error: --request: request file cannot be read', calls: 0, starts: 0, log: { write: 0, close: 0, read: 0 }, refusal: null };
  } finally {
    t.mock.restoreAll();
    files.cleanup();
  }
  assert.deepEqual(seen, expected);
});

// The same accepted limit for a --root with more than one
// separator between the server and the share. The entry decides the root only together with --log (the
// rule of the run log); the reason is the fixed literal of that rule.

test('(Windows): ask with --log and a --root on a share with more than one separator between the server and the share is exit 2 with the fixed reason of --log in text and --json, with no call of the seven counted file functions, no use of the run log and no call or start of a tool; the same root with one separator passes the rule of --log and ends at the missing request file', { skip: process.platform !== 'win32' && 'the share spelling is a form of Windows paths' }, async (t) => {
  const files = makeFiles();
  const request = files.request(claudeRequest());
  const missing = files.file('missing-request.json');
  const opened = { count: 0 };
  // counting stand-ins of the file functions; a path on a share is never touched (no network)
  const untouched = (file) => file.startsWith('\\\\');
  for (const name of ['openSync', 'readFileSync', 'readSync', 'fstatSync', 'lstatSync', 'statSync', 'mkdirSync']) {
    const original = fs[name];
    t.mock.method(fs, name, (...args) => {
      opened.count += 1;
      if (typeof args[0] === 'string' && untouched(args[0])) throw Object.assign(new Error('not touched by the test'), { code: 'ENOENT' });
      return original(...args);
    });
  }
  const cwd = 'C:\\project';
  const log = 'C:\\projekt\\runs.jsonl';
  const doubled = '\\\\host\\\\work';
  const single = '\\\\host\\work';
  const seen = {};
  const expected = {};
  try {
    for (const json of [false, true]) {
      const c = counted({});
      const seams = countingLogSeams();
      opened.count = 0;
      const r = await ask(['--request', request, '--root', doubled, '--log', log, ...(json ? ['--json'] : [])], { callPaths: c.callPaths, env: {}, cwd, ...seams });
      const key = `doubled${json ? ' --json' : ''}`;
      seen[key] = { exit: r.exit, last: r.last, errors: r.errors, opened: opened.count, calls: c.total(), starts: c.starts(), log: seams.used, echoed: r.lines.some((line) => line.includes('host')) };
      expected[key] = { exit: 2, last: 'usage error: --log: cannot be placed against the workspace root (a device path that is neither a drive nor a UNC path)', errors: [], opened: 0, calls: 0, starts: 0, log: { write: 0, close: 0, read: 0 }, echoed: false };
    }
    // control: the rule accepts the root with one separator, so the next step runs (a request file that
    // does not exist ends there with its own reason, before anything is started or the run log is opened)
    const c = counted({});
    const seams = countingLogSeams();
    const r = await ask(['--request', missing, '--root', single, '--log', log], { callPaths: c.callPaths, env: {}, cwd, ...seams });
    seen.control = { exit: r.exit, last: r.last, calls: c.total(), starts: c.starts(), log: seams.used, refusal: askModule.logPathRefusal(single, log, (text) => path.resolve(cwd, text)) };
    expected.control = { exit: 2, last: 'usage error: --request: request file cannot be read', calls: 0, starts: 0, log: { write: 0, close: 0, read: 0 }, refusal: null };
  } finally {
    t.mock.restoreAll();
    files.cleanup();
  }
  assert.deepEqual(seen, expected);
});

test('a literal argument with a `..` segment is compared after resolving: into the root refused, out of it accepted', () =>
  withClaude(async ({ ws, files, env, paths }) => {
    const sep = path.sep;
    // literal texts, not built with path.join (which would remove the `..` before the entry sees it)
    const intoRoot = `${ws.root}${sep}src${sep}..${sep}runs.jsonl`;
    assert.ok(intoRoot.includes(`${sep}..${sep}`), 'the argument holds the `..` segment');
    const rootWithDots = `${ws.root}${sep}src${sep}..`;
    for (const [root, log] of [[ws.root, intoRoot], [rootWithDots, path.join(ws.root, 'x.jsonl')], [rootWithDots, intoRoot]]) {
      const c = counted(paths);
      const seams = countingLogSeams();
      const r = await ask(['--request', files.request(claudeRequest()), '--root', root, '--log', log], { callPaths: c.callPaths, env, ...seams });
      assertLogRefused(r, c, seams, [log, 'runs.jsonl', 'x.jsonl']);
    }
    assert.equal(fs.existsSync(path.join(ws.root, 'runs.jsonl')), false);
    // control: a literal `..` that leads out of the root is a sibling of it, accepted
    const outOfRoot = `${ws.root}${sep}..${sep}runs.jsonl`;
    const c = counted(paths);
    const r = await ask(['--request', files.request(claudeRequest()), '--root', ws.root, '--log', outOfRoot], { callPaths: c.callPaths, env });
    assert.equal(r.exit, RESULT_STATES.approved, r.lines.join('\n'));
    assert.equal(logEntries(path.join(ws.base, 'runs.jsonl')).length, 1);
  }));

test('Windows: the root written with another letter case and with / instead of \\ still refuses a --log below it', (t) =>
  withClaude(async ({ ws, files, env, paths }) => {
    if (process.platform !== 'win32') {
      t.skip('the case and separator rule of Windows paths applies only on Windows');
      return;
    }
    const swapCase = (text) => text.replace(/[A-Za-z]/g, (letter) => (letter === letter.toUpperCase() ? letter.toLowerCase() : letter.toUpperCase()));
    const otherRoot = swapCase(ws.root).replaceAll('\\', '/');
    assert.notEqual(otherRoot.toLowerCase(), ws.root, 'the root text differs');
    const log = path.join(ws.root, 'runs.jsonl');
    const cases = [
      [otherRoot, log],
      [ws.root, swapCase(log).replaceAll('\\', '/')],
      [otherRoot.toUpperCase(), log.toLowerCase()],
    ];
    for (const [root, given] of cases) {
      const c = counted(paths);
      const seams = countingLogSeams();
      const r = await ask(['--request', files.request(claudeRequest()), '--root', root, '--log', given], { callPaths: c.callPaths, env, ...seams });
      assertLogRefused(r, c, seams, [given, 'runs.jsonl']);
      assert.equal(fs.existsSync(log), false);
    }
  }));

// ---------------------------------------------------------------------------------------------
// A short read of the last byte is a failed entry

test('a read of the last byte that reports zero bytes is a failed entry (false after the one close), log: error in both modes', () =>
  withClaude(async ({ ws, files, env, paths }) => {
    // The existing log `{"a":1}\n` has 7 + 1 = 8 bytes, so the size is above zero and the entry reads
    // its last byte (one read per call); the injected read reports 0 instead of 1.
    const existing = '{"a":1}\n';
    let reads = 0;
    let closes = 0;
    const shortRead = () => { reads += 1; return 0; };
    const countingClose = (fd) => { closes += 1; fs.closeSync(fd); };
    const direct = files.file('direct.jsonl');
    fs.writeFileSync(direct, existing);
    assert.equal(fs.statSync(direct).size, 8);
    assert.equal(appendLogLine(direct, { b: 2 }, fs.writeSync, countingClose, shortRead), false);
    assert.equal(reads, 1, 'one read of the last byte');
    assert.equal(closes, 1, 'closed once');
    assert.equal(fs.readFileSync(direct, 'utf8'), existing, 'nothing was written');
    const real = files.file('real.jsonl');
    fs.writeFileSync(real, existing);
    assert.equal(appendLogLine(real, { b: 2 }), true, 'the real read by default');
    assert.equal(logEntries(real).length, 2);

    reads = 0;
    const req = files.request(claudeRequest());
    const textLog = files.file('text.jsonl');
    fs.writeFileSync(textLog, existing);
    const text = await ask(['--request', req, '--root', ws.root, '--log', textLog], { callPaths: counted(paths).callPaths, env, logRead: shortRead });
    assert.equal(text.exit, RESULT_STATES.approved, 'exit code of the state');
    assert.ok(text.lines.includes(LOG_ERROR), text.lines.join('\n'));
    assert.ok(!text.lines.includes('log: written - one entry'));
    assert.deepEqual(text.errors, []);
    assert.equal(fs.readFileSync(textLog, 'utf8'), existing);
    const jsonLog = files.file('json.jsonl');
    fs.writeFileSync(jsonLog, existing);
    const json = await ask(['--request', req, '--root', ws.root, '--json', '--log', jsonLog], { callPaths: counted(paths).callPaths, env, logRead: shortRead });
    assert.equal(json.exit, RESULT_STATES.approved, 'exit code of the state');
    assert.equal(json.lines.length, 1, 'stdout stays the one JSON object');
    assert.equal(JSON.parse(json.lines[0]).state, 'approved');
    assert.deepEqual(json.errors, [LOG_ERROR]);
    assert.equal(fs.readFileSync(jsonLog, 'utf8'), existing);
    assert.equal(reads, 2, 'the seam was used by both runs, once each');
  }));

// ---------------------------------------------------------------------------------------------
// `--thinking <level>` for the Vibe guest. The argument lists below are compared from
// `--model` on. Lines, lists and values of a run are compared in code (`assertSameList`,
// `assertSameValue`); the assertion gets a boolean and a fixed message, never a value of the run.

/** The six levels the help text of mistral-vibe 3.1.5 documents, two further words of valid form, and a word on the length limit (32). */
const LEVELS = ['off', 'low', 'medium', 'high', 'xhigh', 'max', 'minimal', 'ultra-2', `L.${'x'.repeat(29)}_`];
const CHARACTERS_REASON = 'only the characters a-z, A-Z, 0-9, -, _ and . are allowed';

/**
 * The output of `ask` for the shortest Vibe call at the stand-in (`--model`, no `--thinking`), as
 * recorded before the option existed (text mode and `--json`).
 */
const TODAY_TEXT = Object.freeze([
  'request: read - tool vibe',
  'call: ok - guest process ended',
  'proof: seen - model zai-glm-5-3-flash-vibe-free, version 3.1.3, 7621.486 ms, 9814 tokens in, 96 out, session 00000000-0000-4000-8000-000000000001',
  'findings: 0 - MUST 0, SHOULD 0, MAY 0',
  'findings notes: 1 - findings_not_evaluable',
  'result: approved (0) - verdict line found',
]);
const TODAY_JSON = '{"state":"approved","exit_code":0,"verdict":"APPROVED","reason":"verdict line found","proof":{"tool":"vibe","version":"3.1.3","model":"zai-glm-5-3-flash-vibe-free","duration_ms":7621.486,"is_error":false,"exit_code":0,"session_id":"00000000-0000-4000-8000-000000000001","abort_reason":null,"usage":{"input_tokens":9814,"output_tokens":96}},"findings":{"status":"not_evaluable","items":[],"discarded":[],"notes":["findings_not_evaluable"]},"session_id":"00000000-0000-4000-8000-000000000001"}';

/**
 * The same output in format 2: the text lines of `TODAY_TEXT` unchanged with the line `run:`
 * directly after `request:`; the JSON object of `TODAY_JSON` byte for byte up to the end of
 * `findings.notes`, then `open_items` in `findings`, and `format_version` and `rubric_id` after the
 * fields of today.
 */
const FORMAT2_TEXT = Object.freeze([TODAY_TEXT[0], RUN_LINE_2, ...TODAY_TEXT.slice(1)]);
const FORMAT2_JSON = '{"state":"approved","exit_code":0,"verdict":"APPROVED","reason":"verdict line found","proof":{"tool":"vibe","version":"3.1.3","model":"zai-glm-5-3-flash-vibe-free","duration_ms":7621.486,"is_error":false,"exit_code":0,"session_id":"00000000-0000-4000-8000-000000000001","abort_reason":null,"usage":{"input_tokens":9814,"output_tokens":96}},"findings":{"status":"not_evaluable","items":[],"discarded":[],"notes":["findings_not_evaluable"],"open_items":[]},"session_id":"00000000-0000-4000-8000-000000000001","format_version":2,"rubric_id":"sha256:b5776c6b0e4d7f867a3995b6dd27c7b5191f74cbc33f4e6dc54e44c5b316a454"}';

test('format 2: the recorded output of format 2 is the output of today with the two insertions, and nothing else changed', () => {
  const notesEnd = '"notes":["findings_not_evaluable"]}';
  assert.equal(TODAY_JSON.split(notesEnd).length, 2, 'the end of findings.notes occurs once in the output of today');
  const expected = `${TODAY_JSON.replace(notesEnd, `"notes":["findings_not_evaluable"],"open_items":[]}`).slice(0, -1)},"format_version":2,"rubric_id":"${RECORDED_RUBRIC_ID}"}`;
  assert.equal(FORMAT2_JSON, expected);
  assert.notEqual(RECORDED_RUBRIC_ID, RUBRIC_TEXT_ID, 'the recording keeps the rubric id of its time');
  assertSameList(FORMAT2_TEXT.filter((line) => line !== RUN_LINE_2), TODAY_TEXT, 'the text lines of today, in their order');
  assert.equal(askModule.RUBRIC_ID, RUBRIC_TEXT_ID);
});

/**
 * The same output in format 3, with the fixed clock and the fixed bytes: the line `run:` with the
 * run id, and the fourteen lines of the block `run` directly after the proof line; the JSON object of
 * format 2 with `format_version` 3, `rubric_id` the current rubric id and the block `run` after
 * `rubric_id`. It is the current output (the tests below compare `ask` with it), so it carries the
 * current rubric id.
 */
const FORMAT3_TEXT = Object.freeze([TODAY_TEXT[0], RUN_LINE_3, ...TODAY_TEXT.slice(1, 3), ...vibeRunLines(undefined), ...TODAY_TEXT.slice(3)]);
const FORMAT3_RUN_JSON = `{"id":"${RUN_ID}","started_at":{"state":"observed","value":"2026-11-27T22:15:03.123Z"},"ended_at":{"state":"observed","value":"2026-11-27T22:15:03.123Z"},"call_duration_ms":{"state":"observed","value":0},"guest_duration_ms":{"state":"observed","value":7621.486},"model_requested":{"state":"observed","value":"model-under-test"},"model_reported":{"state":"observed","value":"zai-glm-5-3-flash-vibe-free"},"route_provider":{"state":"not_observed","value":null},"model_provider":{"state":"not_supported","value":null},"thinking_requested":{"state":"not_requested","value":null},"thinking_effective":{"state":"not_supported","value":null},"input_tokens":{"state":"observed","value":9814},"output_tokens":{"state":"observed","value":96},"cached_input_tokens":{"state":"observed","value":2304},"cache_creation_input_tokens":{"state":"not_supported","value":null}}`;
const FORMAT3_JSON = `{"state":"approved","exit_code":0,"verdict":"APPROVED","reason":"verdict line found","proof":{"tool":"vibe","version":"3.1.3","model":"zai-glm-5-3-flash-vibe-free","duration_ms":7621.486,"is_error":false,"exit_code":0,"session_id":"00000000-0000-4000-8000-000000000001","abort_reason":null,"usage":{"input_tokens":9814,"output_tokens":96}},"findings":{"status":"not_evaluable","items":[],"discarded":[],"notes":["findings_not_evaluable"],"open_items":[]},"session_id":"00000000-0000-4000-8000-000000000001","format_version":3,"rubric_id":"sha256:65797bab661f587913c1a5618d4644ce98044fb39d633eafb9192b09b5e1517b","run":${FORMAT3_RUN_JSON}}`;

test('format 3: the output of format 3 is the output of format 2 with the run id in the line run:, the fourteen run lines after the proof line, format_version 3, the current rubric id and the block run; the lines of format 2 unchanged byte for byte', () => {
  const versionPart = '"format_version":2,';
  const rubricPart = `"rubric_id":"${RECORDED_RUBRIC_ID}"`;
  assert.equal(FORMAT2_JSON.split(versionPart).length, 2, 'format_version occurs once in format 2');
  assert.equal(FORMAT2_JSON.split(rubricPart).length, 2, 'the recorded rubric id occurs once in format 2');
  const derived = FORMAT2_JSON.replace(versionPart, '"format_version":3,').replace(rubricPart, `"rubric_id":"${RUBRIC_TEXT_ID}"`);
  assert.equal(FORMAT3_JSON, `${derived.slice(0, -1)},"run":${FORMAT3_RUN_JSON}}`);
  const back = withoutRunValues(FORMAT3_TEXT).map((line) => (line === RUN_LINE_3 ? RUN_LINE_2 : line));
  assertSameList(back, FORMAT2_TEXT, 'the lines of format 2, in their order');
  assert.equal(FORMAT3_TEXT.length, FORMAT2_TEXT.length + 14);
});

/**
 * The output of format 4 of a call without a route: the output of format 3 byte for byte,
 * apart from the number of the format in the line `run:` and in `format_version`. The line `route:` and the field `route` exist only for a call through a route.
 */
const FORMAT4_TEXT = Object.freeze(FORMAT3_TEXT.map((line) => (line === RUN_LINE_3 ? RUN_LINE_4 : line)));
const FORMAT4_JSON = FORMAT3_JSON.replace('"format_version":3,', '"format_version":4,');

test('format 4: without a route the output of format 4 is the output of format 3 with the number 4 in the line run: and in format_version, nothing else', () => {
  assert.equal(FORMAT3_JSON.split('"format_version":3,').length, 2, 'format_version occurs once in format 3');
  assert.notEqual(FORMAT4_JSON, FORMAT3_JSON);
  assert.equal(FORMAT4_TEXT.length, FORMAT3_TEXT.length);
  assert.equal(FORMAT4_TEXT.filter((line, i) => line !== FORMAT3_TEXT[i]).length, 1, 'exactly one line differs: run:');
});

/**
 * The output of format 5 of the same call: the text lines of format 4 with the number 5 in the line
 * `run:` and nothing else; the JSON object of format 4 byte for byte with the three fields `tool`,
 * `request_type` and `abort_reason` directly before `format_version`, and the number 5.
 */
const FORMAT5_FIELDS = '"tool":"vibe","request_type":"review","abort_reason":{"state":"observed","value":null},';
const FORMAT5_TEXT = Object.freeze(FORMAT4_TEXT.map((line) => (line === RUN_LINE_4 ? RUN_LINE_5 : line)));
const FORMAT5_JSON = FORMAT4_JSON.replace('"format_version":4,', `${FORMAT5_FIELDS}"format_version":5,`);

test('format 5: without a route the text lines of format 5 are those of format 4 with the number 5 in the line run:, the JSON object is that of format 4 with the three fields before format_version and the number 5, nothing else', () => {
  assert.equal(FORMAT4_JSON.split('"format_version":4,').length, 2, 'format_version occurs once in format 4');
  assert.equal(FORMAT5_JSON.replace(FORMAT5_FIELDS, '').replace('"format_version":5,', '"format_version":4,'), FORMAT4_JSON);
  assert.equal(FORMAT5_TEXT.length, FORMAT4_TEXT.length);
  assert.equal(FORMAT5_TEXT.filter((line, i) => line !== FORMAT4_TEXT[i]).length, 1, 'exactly one line differs: run:');
});

/**
 * The output of format 6 of the same call (a review request): the output of format 5 byte for byte,
 * apart from the number of the format in the line `run:` and in `format_version`.
 */
const FORMAT6_TEXT = Object.freeze(FORMAT5_TEXT.map((line) => (line === RUN_LINE_5 ? RUN_LINE_6 : line)));
const FORMAT6_JSON = FORMAT5_JSON.replace('"format_version":5,', '"format_version":6,');

test('format 6: for a review request the output of format 6 is the output of format 5 with the number 6 in the line run: and in format_version, nothing else', () => {
  assert.equal(FORMAT5_JSON.split('"format_version":5,').length, 2, 'format_version occurs once in format 5');
  assert.notEqual(FORMAT6_JSON, FORMAT5_JSON);
  assert.equal(FORMAT6_TEXT.length, FORMAT5_TEXT.length);
  assert.equal(FORMAT6_TEXT.filter((line, i) => line !== FORMAT5_TEXT[i]).length, 1, 'exactly one line differs: run:');
});

/**
 * The output of format 7 of the same call without an origin in the environment: the text lines of
 * format 6 with the number 7 in the line `run:` and the line `origin:` directly after it; the JSON
 * object of format 6 byte for byte with the field `origin` directly after `session_id` and the number 7.
 */
const FORMAT7_ORIGIN = `"origin":${JSON.stringify(UNKNOWN_ORIGIN)},`;
const FORMAT7_TEXT = Object.freeze(FORMAT6_TEXT.flatMap((line) => (line === RUN_LINE_6 ? [RUN_LINE, UNKNOWN_ORIGIN_LINE] : [line])));
const FORMAT7_JSON = FORMAT6_JSON
  .replace('"session_id":"00000000-0000-4000-8000-000000000001","tool"', `"session_id":"00000000-0000-4000-8000-000000000001",${FORMAT7_ORIGIN}"tool"`)
  .replace('"format_version":6,', '"format_version":7,');

test('format 7: without an origin in the environment the output of format 7 is the output of format 6 with the number 7, the line origin: after the line run: and the field origin after session_id, nothing else', () => {
  assert.equal(FORMAT6_JSON.split('"format_version":6,').length, 2, 'format_version occurs once in format 6');
  assert.equal(FORMAT7_JSON.split(FORMAT7_ORIGIN).length, 2, 'the field origin occurs once in format 7');
  assert.equal(FORMAT7_JSON.replace(FORMAT7_ORIGIN, '').replace('"format_version":7,', '"format_version":6,'), FORMAT6_JSON);
  assert.equal(FORMAT7_TEXT.length, FORMAT6_TEXT.length + 1);
  assertSameList(FORMAT7_TEXT.filter((line) => line !== UNKNOWN_ORIGIN_LINE).map((line) => (line === RUN_LINE ? RUN_LINE_6 : line)), FORMAT6_TEXT, 'the lines of format 6, in their order');
  assert.equal(askModule.FORMAT_VERSION, 7);
});

test('ask thinking: without --thinking the lines, the --json object and the arguments of the call are those recorded before the option', () =>
  withVibe(async ({ ws, standIn, files, env, paths }) => {
    const req = files.request(vibeRequest());
    const c = counted(paths);
    const text = await ask(['--request', req, '--root', ws.root, '--model', TEST_MODEL], { callPaths: c.callPaths, env });
    assert.equal(text.exit, RESULT_STATES.approved);
    assertSameList(text.lines, FORMAT7_TEXT, 'text lines without --thinking');
    assert.equal(Object.hasOwn(c.seen.vibe, 'thinking'), false, 'the call gets no thinking option');
    const argv = standIn.readLog().argv;
    assertSameList(argv.slice(argv.indexOf('--model')), ['--model', TEST_MODEL, '--max-turns', String(DEFAULT_MAX_TURNS)], 'arguments from --model on, without --thinking');
    const json = await ask(['--request', req, '--root', ws.root, '--model', TEST_MODEL, '--json'], { callPaths: counted(paths).callPaths, env });
    assert.equal(json.exit, RESULT_STATES.approved);
    assertSameList(json.lines, [FORMAT7_JSON], 'json lines without --thinking');
  }));

test('ask thinking: each documented level, two further words and a word of 32 characters reach the Vibe stand-in as written directly after --model, and the line `thinking: requested - <level>` follows the proof line', () =>
  withVibe(async ({ ws, standIn, files, env, paths }) => {
    const req = files.request(vibeRequest());
    assert.equal(LEVELS.at(-1).length, 32);
    for (const level of LEVELS) {
      const c = counted(paths);
      const r = await ask(['--request', req, '--root', ws.root, '--model', TEST_MODEL, '--thinking', level], { callPaths: c.callPaths, env });
      assert.equal(r.exit, RESULT_STATES.approved, level);
      assert.equal(c.calls.vibe, 1, level);
      assert.equal(c.starts(), 1, level);
      assert.ok(c.seen.vibe.thinking === level, `option thinking of the call, level ${level}`);
      const argv = standIn.readLog().argv;
      assertSameList(argv.slice(argv.indexOf('--model')), ['--model', TEST_MODEL, '--thinking', level, '--max-turns', String(DEFAULT_MAX_TURNS)], `arguments from --model on, level ${level}`);
      // the lines of format 3 with the one line directly after the proof line, before the run lines
      // (whose line thinking_requested names the level)
      assertSameList(r.lines, [...FORMAT7_TEXT.slice(0, 5), `thinking: requested - ${level}`, ...vibeRunLines(level), ...FORMAT7_TEXT.slice(19)], `text lines, level ${level}`);
    }
  }));

test('ask thinking: --json carries the field thinking_requested with the level after the fields of today, the proof record has no level', () =>
  withVibe(async ({ ws, files, env, paths }) => {
    const r = await ask(['--request', files.request(vibeRequest()), '--root', ws.root, '--model', TEST_MODEL, '--thinking', 'medium', '--json'], { callPaths: counted(paths).callPaths, env });
    assert.equal(r.exit, RESULT_STATES.approved);
    assert.equal(r.lines.length, 1);
    const value = JSON.parse(r.lines[0]);
    assertSameList(Object.keys(value), ['state', 'exit_code', 'verdict', 'reason', 'proof', 'findings', 'session_id', 'origin', 'thinking_requested', 'tool', 'request_type', 'abort_reason', 'format_version', 'rubric_id', 'run'], 'json fields');
    assert.ok(value.thinking_requested === 'medium', 'json field thinking_requested');
    assertSameValue(value.run.thinking_requested, { state: 'observed', value: 'medium' }, 'run.thinking_requested');
    const { thinking_requested: _level, ...rest } = value;
    const expected = JSON.parse(FORMAT7_JSON);
    expected.run.thinking_requested = { state: 'observed', value: 'medium' };
    assertSameValue(rest, expected, 'the other fields are those of format 3 without the option');
    assert.ok(!JSON.stringify(value.proof).includes('medium'), 'the level is not in the proof record');
  }));

test('ask thinking: the line after a proof record that is missing, and the run log without a level', () =>
  withVibe(async ({ ws, files, env, paths }) => {
    const now = () => Date.UTC(2026, 0, 2, 3, 4, 5);
    const time = '2026-01-02T03:04:05.000Z';
    const req = files.request(vibeRequest());
    // a skipped call: exactly one entry, every value fixed
    const skippedLog = files.file('skipped.jsonl');
    const callPaths = { vibe: async () => ({ state: 'skipped', exit: 13, reason: 'stand-in skipped' }) };
    const r = await ask(['--request', req, '--root', ws.root, '--model', TEST_MODEL, '--thinking', 'off', '--log', skippedLog], { callPaths, env, now });
    assert.equal(r.exit, RESULT_STATES.skipped);
    const runId = 'mq-20260102T030405000Z-9f2c41ab';
    assertSameList(r.lines, ['request: read - tool vibe', `run: started - id ${runId}, format 7, rubric ${RUBRIC_TEXT_ID}`, UNKNOWN_ORIGIN_LINE, 'resolve: skipped - stand-in skipped', PROOF_MISSING, 'thinking: requested - off', ...vibeSkippedRunLines('off', time), 'log: written - one entry', 'result: skipped (13) - stand-in skipped'], 'text lines of the skipped call');
    const observed = (value) => ({ state: 'observed', value });
    const none = (state) => ({ state, value: null });
    const run = {
      started_at: observed(time), ended_at: observed(time), call_duration_ms: observed(0), guest_duration_ms: none('not_observed'),
      model_requested: observed(TEST_MODEL), model_reported: none('not_observed'), route_provider: none('not_observed'), model_provider: none('not_supported'),
      thinking_requested: observed('off'), thinking_effective: none('not_supported'), input_tokens: none('not_observed'), output_tokens: none('not_observed'),
      cached_input_tokens: none('not_observed'), cache_creation_input_tokens: none('not_supported'),
    };
    assertSameValue(logEntries(skippedLog), [{ time, tool: 'vibe', version: null, model: null, duration_ms: null, tokens: null, state: 'skipped', findings: null, format_version: 7, rubric_id: RUBRIC_TEXT_ID, run_id: runId, run, request_type: 'review', session_id: null, origin: UNKNOWN_ORIGIN, reason: 'stand-in skipped', abort_reason: none('not_observed') }], 'run log of the skipped call');
    // a proven call at the stand-in: exactly one entry, equal to the entry of the same call without --thinking
    const withLevel = files.file('with-level.jsonl');
    const without = files.file('without-level.jsonl');
    const a = await ask(['--request', req, '--root', ws.root, '--model', TEST_MODEL, '--thinking', 'off', '--log', withLevel], { callPaths: counted(paths).callPaths, env, now });
    const b = await ask(['--request', req, '--root', ws.root, '--model', TEST_MODEL, '--log', without], { callPaths: counted(paths).callPaths, env, now });
    assert.equal(a.exit, RESULT_STATES.approved);
    assert.equal(b.exit, RESULT_STATES.approved);
    const expected = logEntries(without);
    assert.equal(expected.length, 1);
    assert.ok(expected[0].model === 'zai-glm-5-3-flash-vibe-free', 'the entry of the proven call holds the proven values');
    // Since format 3 the level is in the run log once, as run.thinking_requested; every other field is equal.
    assertSameValue(expected[0].run.thinking_requested, { state: 'not_requested', value: null }, 'run.thinking_requested without the option');
    expected[0].run.thinking_requested = { state: 'observed', value: 'off' };
    assertSameValue(logEntries(withLevel), expected, 'run log with --thinking equals the run log without it, apart from run.thinking_requested');
  }));

test('ask thinking: with Vibe not found (skipped) the line and the field still name the requested level; no argument list is built and no guest starts (text and --json)', () =>
  withVibe(async ({ ws, files }) => {
    // The real program resolution with a search path that holds no program (the folder of the
    // request files): the call path ends before the recipe builds an argument list.
    let built = 0;
    const vibe = createVibeCallPath({ resolve: resolveVibe, build: (input) => { built += 1; return buildVibeCall(input); } });
    const env = { PATH: files.dir };
    const args = ['--request', files.request(vibeRequest()), '--root', ws.root, '--model', TEST_MODEL, '--thinking', 'low'];
    const c = counted({ vibe });
    const text = await ask(args, { callPaths: c.callPaths, env });
    assert.equal(text.exit, RESULT_STATES.skipped);
    assertSameList(text.lines, ['request: read - tool vibe', RUN_LINE, UNKNOWN_ORIGIN_LINE, 'resolve: skipped - vibe not found on the search path', PROOF_MISSING, 'thinking: requested - low', ...vibeSkippedRunLines('low', FIXED_NOW_TEXT), 'result: skipped (13) - vibe not found on the search path'], 'text lines, Vibe not found');
    assertSameList(text.errors, [], 'stderr in text mode, Vibe not found');
    const json = await ask([...args, '--json'], { callPaths: c.callPaths, env });
    assert.equal(json.exit, RESULT_STATES.skipped);
    assert.equal(json.lines.length, 1);
    const value = JSON.parse(json.lines[0]);
    assert.ok(value.state === 'skipped', 'json field state');
    assert.ok(value.reason === 'vibe not found on the search path', 'json field reason');
    assertSameList(Object.keys(value), ['state', 'exit_code', 'verdict', 'reason', 'proof', 'findings', 'session_id', 'origin', 'thinking_requested', 'tool', 'request_type', 'abort_reason', 'format_version', 'rubric_id', 'run'], 'json fields, Vibe not found');
    assert.ok(value.thinking_requested === 'low', 'json field thinking_requested');
    assertSameValue(value.run.thinking_requested, { state: 'observed', value: 'low' }, 'run.thinking_requested, Vibe not found');
    assertSameList(json.errors, [], 'stderr with --json, Vibe not found');
    assert.equal(c.calls.vibe, 2, 'the call path was called in both formats');
    assert.equal(built, 0, 'no argument list was built');
    assert.equal(c.starts(), 0, 'no guest started');
  }));

test('ask thinking: every refused form of --thinking is exit 2 with the usage line and a fixed reason, the value in no line, nothing starts', () =>
  withVibe(async ({ ws, files, env, paths }) => {
    const base = ['--request', files.request(vibeRequest()), '--root', ws.root, '--model', TEST_MODEL];
    const over = `LVLX${'q'.repeat(29)}`;
    assert.equal(over.length, 33);
    // Each case: the arguments, the values of the caller searched in every line of stdout and stderr
    // (none where the value is empty, white space only or a known option name), and the reason.
    const cases = [
      // longer than 32 characters
      [[...base, '--thinking', over], [over], 'at most 32 characters'],
      // a leading - (one dash; a value with two is the next option)
      [[...base, '--thinking', '-LVLXlead'], ['LVLXlead'], 'must not start with -'],
      // a character outside a-z, A-Z, 0-9, -, _, . (white space inside or around, a slash, an =, a letter beyond ASCII)
      [[...base, '--thinking', 'LVLX two'], ['LVLX two'], CHARACTERS_REASON],
      [[...base, '--thinking', ' LVLXlowpad'], ['LVLXlowpad'], CHARACTERS_REASON],
      [[...base, '--thinking', 'LVLX/slash'], ['LVLX/slash'], CHARACTERS_REASON],
      [[...base, '--thinking', 'LVLX=eq'], ['LVLX=eq'], CHARACTERS_REASON],
      [[...base, '--thinking', 'LVLX\u00e9'], ['LVLX'], CHARACTERS_REASON],
      // control and invisible characters (the form check of every value option)
      [[...base, '--thinking', 'LVLX\u0000nul'], ['LVLX'], 'value contains NUL, control or invisible characters'],
      [[...base, '--thinking', 'LVLX\u001b[2Jesc'], ['LVLX'], 'value contains NUL, control or invisible characters'],
      [[...base, '--thinking', 'LVLX\u200bzw'], ['LVLX'], 'value contains NUL, control or invisible characters'],
      [[...base, '--thinking', 'LVLX\u2028sep'], ['LVLX'], 'value contains NUL, control or invisible characters'],
      // an empty value, white space only
      [[...base, '--thinking', ''], [], 'value is empty'],
      [[...base, '--thinking', '   '], [], 'value is empty'],
      // given twice: both values searched
      [[...base, '--thinking', 'LVLXonce', '--thinking', 'LVLXtwice'], ['LVLXonce', 'LVLXtwice'], 'given more than once'],
      // the equals form
      [[...base, '--thinking=LVLXeqform'], ['LVLXeqform'], 'value must be given as a separate argument'],
      // a missing value: at the end, or followed by the next option (a value that looks like an option)
      [[...base, '--thinking'], [], 'value missing'],
      [[...base, '--thinking', '--json'], [], 'value missing'],
      [[...base, '--thinking', '--LVLXopt'], ['LVLXopt'], 'value missing'],
    ];
    for (const [index, [args, hidden, reason]] of cases.entries()) {
      const c = counted(paths);
      const r = await ask(args, { callPaths: c.callPaths, env });
      assert.equal(r.exit, 2, `case ${index} (${reason})`);
      // stdout exactly the two fixed lines, stderr empty
      assertSameList(r.lines, [askModule.ASK_USAGE, `usage error: --thinking: ${reason}`], `stdout, case ${index} (${reason})`);
      assertSameList(r.errors, [], `nothing on stderr, case ${index} (${reason})`);
      for (const value of hidden) assert.ok(nowhere(r, value), `the test value in no line, case ${index} (${reason})`);
      assert.equal(c.total() + c.starts(), 0, `nothing starts, case ${index} (${reason})`);
    }
    assert.ok(askModule.ASK_USAGE.includes('[--model <name>] [--thinking <level>] [--session <id>]'));
  }));

test('helpers: listDifference checks that both are lists, the lengths before any entry, every index as an own index of both and each entry by Object.is; the text names the kind, never an entry', () => {
  const sparse = ['a', 'b', 'c'];
  delete sparse[1];
  const cases = [
    [[undefined], [], 'lengths 1 and 0'],
    [[], [undefined], 'lengths 0 and 1'],
    [sparse, ['a', undefined, 'c'], 'first difference at position 1'],
    [['a', undefined, 'c'], sparse, 'first difference at position 1'],
    [new Array(1), [undefined], 'first difference at position 0'],
    ['a', ['a'], 'not a list'],
    [['a'], 'a', 'not a list'],
    [undefined, [], 'not a list'],
    [['a', 'b'], ['a', 'b'], null],
    [[], [], null],
    [['a', 'x', 'c'], ['a', 'b', 'c'], 'first difference at position 1'],
    [['a', 'b'], ['a', 'b', 'c'], 'lengths 2 and 3'],
    [['1'], [1], 'first difference at position 0'],
  ];
  for (const [index, [actual, expected, difference]] of cases.entries()) {
    assert.ok(listDifference(actual, expected) === difference, `case ${index}`);
  }
  assert.throws(() => assertSameList([undefined], [], 'stderr'), (error) => error.message === 'stderr: lengths 1 and 0');
});

test('ask thinking: claude takes --thinking high (with and without --json): one call with the option thinking, one guest start, no error output (the argument list: tests/ask-answer.test.mjs)', () =>
  withClaude(async ({ ws, files, env, paths }) => {
    for (const json of [false, true]) {
      const c = counted(paths);
      const r = await ask(['--request', files.request(validRequest({ tool: 'claude' })), '--root', ws.root, '--thinking', 'high', ...(json ? ['--json'] : [])], { callPaths: c.callPaths, env });
      assert.equal(r.exit, RESULT_STATES.approved, `json ${json}`);
      assertSameList(r.errors, [], `stderr, json ${json}`);
      assert.equal(c.calls.claude, 1, `one call, json ${json}`);
      assert.equal(c.seen.claude.thinking, 'high', `the option thinking reaches the call, json ${json}`);
    }
  }));

test('ask thinking: --thinking with --session (a resumed plan discussion) is exit 2 `--thinking: only for a new session`, nothing starts, in both orders and with --json; the same call without --thinking resumes', () =>
  withVibe(async ({ ws, standIn, files, paths }) => {
    const env = standIn.env({ record: deriveExport((o) => { o.config.active_model = TEST_MODEL; }) });
    const base = ['--request', files.request(vibeRequest({ type: 'plan_discussion' })), '--root', ws.root, '--model', TEST_MODEL];
    for (const [index, args] of [
      [...base, '--thinking', 'high', '--session', RECORDING_SESSION_ID],
      [...base, '--session', RECORDING_SESSION_ID, '--thinking', 'high'],
      [...base, '--thinking', 'high', '--session', RECORDING_SESSION_ID, '--json'],
    ].entries()) {
      const c = counted(paths);
      const r = await ask(args, { callPaths: c.callPaths, env });
      assert.equal(r.exit, 2, `case ${index}`);
      assertSameList(r.lines, [askModule.ASK_USAGE, 'usage error: --thinking: only for a new session'], `stdout, case ${index}`);
      assertSameList(r.errors, [], `stderr, case ${index}`);
      assert.equal(c.total() + c.starts(), 0, `nothing starts, case ${index}`);
    }
    const c = counted(paths);
    const resumed = await ask([...base, '--session', RECORDING_SESSION_ID], { callPaths: c.callPaths, env });
    assert.equal(resumed.exit, RESULT_STATES.approved, 'the same call without --thinking resumes');
    assert.ok(valueAfter(standIn.readLog().argv, '--resume') === RECORDING_SESSION_ID, '--resume with the session of the recordings');
    assert.ok(!resumed.lines.some((line) => line.startsWith('thinking:')));
  }));

// ---------------------------------------------------------------------------------------------
// The review rubric reaches the guest; the lines OPEN and CLASS in the output;
// format 2. The text for the guest is read from the log of each stand-in, compared in code.

/** The number of times `part` occurs in `text`. */
const occurrencesIn = (text, part) => (typeof text === 'string' ? text.split(part).length - 1 : -1);

/** The text the guest received in the last call of each tool: stdin (Claude, Codex) or the request file (Vibe). */
const guestText = {
  claude: (rig) => rig.standIn.readLog().stdin,
  codex: (rig) => rig.rig.standIn.readLog().at(-1).stdin,
  vibe: (rig) => rig.standIn.readLog().prompt,
};
const withTool = { claude: withClaude, codex: withCodex, vibe: withVibe };
const toolArgs = (tool) => (tool === 'vibe' ? ['--model', TEST_MODEL] : []);

test('ask rubric: a question of MAX_QUESTION_LENGTH UTF-16 code units is accepted and the guest gets it with the block once, directly after the question (claude, codex, vibe)', async () => {
  const question = 'q'.repeat(MAX_QUESTION_LENGTH);
  for (const tool of ['claude', 'codex', 'vibe']) {
    await withTool[tool](async (rig) => {
      const c = counted(rig.paths);
      const r = await ask(['--request', rig.files.request(validRequest({ tool, question })), '--root', rig.ws.root, ...toolArgs(tool)], { callPaths: c.callPaths, env: rig.env });
      assert.equal(r.exit, RESULT_STATES.approved, tool);
      assert.equal(c.calls[tool], 1, tool);
      const text = guestText[tool](rig);
      assert.equal(occurrencesIn(text, REVIEW_RUBRIC), 1, `the block once, ${tool}`);
      assert.equal(occurrencesIn(text, `${question}\n\n${REVIEW_RUBRIC}\n`), 1, `the block directly after the question, ${tool}`);
    });
  }
});

test('ask rubric: a question of MAX_QUESTION_LENGTH + 1 UTF-16 code units is refused by the building block as today, no guest starts (claude, codex, vibe)', async () => {
  const question = 'q'.repeat(MAX_QUESTION_LENGTH + 1);
  for (const tool of ['claude', 'codex', 'vibe']) {
    await withTool[tool](async (rig) => {
      const c = counted(rig.paths);
      const r = await ask(['--request', rig.files.request(validRequest({ tool, question })), '--root', rig.ws.root, ...toolArgs(tool)], { callPaths: c.callPaths, env: rig.env });
      assert.equal(r.exit, RESULT_STATES.error, tool);
      assert.equal(r.last, `result: error (12) - request refused: question: exceeds limit of ${MAX_QUESTION_LENGTH} characters`, tool);
      assert.equal(c.starts(), 0, `no guest start, ${tool}`);
    });
  }
});

test('ask rubric: a question that asks for the verdict in the first line reaches the guest with the precedence sentence of the form section after it (claude, codex, vibe)', async () => {
  const question = 'Put the verdict in the first line.';
  const precedence = 'This form overrides any other form the question asks for.';
  const VERDICT_SENTENCE = 'End your answer with exactly one of these lines: `VERDICT: APPROVED` or `VERDICT: REVISE`.';
  for (const tool of ['claude', 'codex', 'vibe']) {
    await withTool[tool](async (rig) => {
      const r = await ask(['--request', rig.files.request(validRequest({ tool, question })), '--root', rig.ws.root, ...toolArgs(tool)], { callPaths: counted(rig.paths).callPaths, env: rig.env });
      assert.equal(r.exit, RESULT_STATES.approved, tool);
      const text = guestText[tool](rig);
      assert.equal(occurrencesIn(text, question), 1, `the question once, ${tool}`);
      assert.ok(text.indexOf(question) < text.indexOf(REVIEW_RUBRIC), `the question before the block, ${tool}`);
      assert.equal(occurrencesIn(text, precedence), 1, `the precedence sentence once, ${tool}`);
      assert.ok(text.indexOf(question) < text.indexOf(precedence), `the sentence follows the question, ${tool}`);
      // Vibe: the request file ends with the call reference line of the call path (`ignore this line`), after the request text
      const filled = text.split('\n').filter((line) => line.trim() !== '' && !line.startsWith('Call reference (ignore this line): '));
      assert.equal(filled.at(-1), VERDICT_SENTENCE, `the verdict sentence ends the request text for the guest, ${tool}`);
    });
  }
});

/** An answer with the line kinds OPEN and CLASS: two findings, a class that counts, an open point, three discarded lines. */
const FMT_ANSWER = [
  'FINDING: a1 | MUST | README.md | line:12 | wrong exit code',
  'FINDING: a2 | MAY | README.md | section:Intro | style',
  'CLASS: a1 | DC-0901',
  'OPEN: o1 | docs/plan.md | section:K3 | cannot check without the linux run',
  'CLASS: zz | DC-0101',
  'OPEN: bad id | x | line:1 | t',
  'FINDING: a3 | BLOCKER | a.txt | line:1 | bad level',
  'VERDICT: REVISE',
].join('\n');
const FMT_PROOF_LINE = 'proof: seen - model claude-sonnet-5-5, version 2.1.319, 5210 ms, 9 tokens in, 87 out, session 00000000-0000-4000-8000-000000000001';

/**
 * An answer whose order of output differs from its order of source lines: the class lines of the
 * findings a and b in the order b, a; two open points o2, o1; a discarded class line before two other
 * discarded lines in the list of the reader; a third finding c without a class.
 */
const FMT_ORDER_ANSWER = [
  'FINDING: a | MUST | README.md | line:12 | wrong exit code', //  1
  'FINDING: b | MAY | README.md | section:Intro | style', //  2
  'CLASS: b | DC-0202', //  3
  'CLASS: a | DC-0101', //  4
  'OPEN: o2 | docs/plan.md | section:K3 | cannot check without the linux run', //  5
  'OPEN: o1 | a.txt | line:3-4 | no access', //  6
  'CLASS: zz | DC-0909', //  7 no finding with this id
  'OPEN: bad id | x | line:1 | t', //  8
  'FINDING: a3 | BLOCKER | a.txt | line:1 | bad level', //  9
  'FINDING: c | SHOULD | a.txt | line:2 | no test', // 10 no class
  'VERDICT: REVISE', // 11
].join('\n');

test('ask output: with OPEN and CLASS lines the text lines are in their fixed order, the finding lines unchanged, the state that of the verdict', () =>
  withClaude(async ({ ws, files, env, paths }) => {
    const r = await ask(['--request', files.request(claudeRequest()), '--root', ws.root], { callPaths: counted(paths).callPaths, env });
    assert.equal(r.exit, RESULT_STATES.revise);
    assertSameList(r.lines, [
      'request: read - tool claude',
      RUN_LINE,
      UNKNOWN_ORIGIN_LINE,
      'call: ok - guest process ended',
      FMT_PROOF_LINE,
      ...CLAUDE_RUN_LINES,
      'findings: 3 - MUST 1, SHOULD 1, MAY 1',
      'finding: a | MUST | README.md | line:12 | wrong exit code',
      'finding: b | MAY | README.md | section:Intro | style',
      'finding: c | SHOULD | a.txt | line:2 | no test',
      'class: a | DC-0101',
      'class: b | DC-0202',
      'open: o2 | docs/plan.md | section:K3 | cannot check without the linux run',
      'open: o1 | a.txt | line:3-4 | no access',
      'discarded: line 7 - no finding with this id',
      'discarded: line 8 - invalid id',
      'discarded: line 9 - unknown level (allowed: MUST, SHOULD, MAY)',
      'findings notes: 3 - open_discarded, finding_discarded, class_discarded',
      'result: revise (10) - verdict line found',
    ], 'text lines with OPEN and CLASS');
  }, { output: derive((o) => { o.result = FMT_ORDER_ANSWER; }) }));

test('ask output: with OPEN and CLASS lines --json carries class on every item, the open points and the discarded lines; format_version and rubric_id at the top level', () =>
  withClaude(async ({ ws, files, env, paths }) => {
    const r = await ask(['--request', files.request(claudeRequest()), '--root', ws.root, '--json'], { callPaths: counted(paths).callPaths, env });
    assert.equal(r.exit, RESULT_STATES.revise);
    assert.equal(r.lines.length, 1);
    const value = JSON.parse(r.lines[0]);
    assertSameList(Object.keys(value), ['state', 'exit_code', 'verdict', 'reason', 'proof', 'findings', 'session_id', 'origin', 'tool', 'request_type', 'abort_reason', 'format_version', 'rubric_id', 'run'], 'json fields');
    assert.ok(value.format_version === 7 && value.rubric_id === RUBRIC_TEXT_ID, 'format version and rubric id');
    assertSameValue(value.findings, {
      status: 'ok',
      items: [
        { id: 'a1', level: 'MUST', file: 'README.md', section: null, text: 'wrong exit code', line: { from: 12, to: 12 }, class: 'DC-0901', finding_id: `${RUN_ID}-f001` },
        { id: 'a2', level: 'MAY', file: 'README.md', section: 'Intro', text: 'style', line: null, class: null, finding_id: `${RUN_ID}-f002` },
      ],
      discarded: [{ line: 5, reason: 'no finding with this id' }, { line: 6, reason: 'invalid id' }, { line: 7, reason: 'unknown level (allowed: MUST, SHOULD, MAY)' }],
      notes: ['open_discarded', 'finding_discarded', 'class_discarded'],
      open_items: [{ id: 'o1', file: 'docs/plan.md', section: 'K3', text: 'cannot check without the linux run', line: null }],
    }, 'findings with OPEN and CLASS');
    assertSameList(Object.keys(value.findings.items[0]), ['id', 'level', 'file', 'section', 'text', 'line', 'class', 'finding_id'], 'the fields of an item: those of today, then class and finding_id');
    assertSameList(Object.keys(value.findings.open_items[0]), ['id', 'file', 'section', 'text', 'line'], 'the fields of an open point');
  }, { output: derive((o) => { o.result = FMT_ANSWER; }) }));

test('ask output: without OPEN and CLASS lines the finding lines are those of today and no class, open or discarded line appears; in --json class is null and open_items empty', () =>
  withClaude(async ({ ws, files, env, paths }) => {
    const text = await ask(['--request', files.request(claudeRequest()), '--root', ws.root], { callPaths: counted(paths).callPaths, env });
    assertSameList(text.lines, [
      'request: read - tool claude',
      RUN_LINE,
      UNKNOWN_ORIGIN_LINE,
      'call: ok - guest process ended',
      FMT_PROOF_LINE,
      ...CLAUDE_RUN_LINES,
      'findings: 2 - MUST 1, SHOULD 0, MAY 1',
      'finding: F1 | MUST | a.txt | line:1 | wrong value',
      'finding: F2 | MAY | a.txt | section:intro | style',
      'result: revise (10) - verdict line found',
    ], 'text lines without OPEN and CLASS');
    const json = JSON.parse((await ask(['--request', files.request(claudeRequest()), '--root', ws.root, '--json'], { callPaths: counted(paths).callPaths, env })).lines[0]);
    assertSameValue(json.findings.items.map((item) => item.class), [null, null], 'class of each item');
    assertSameValue(json.findings.open_items, [], 'no open points');
    assertSameValue(json.findings.discarded, [], 'no discarded lines');
  }, { output: derive((o) => { o.result = REVISE_ANSWER; }) }));

test('ask output: APPROVED with a MUST finding stays approved (0) and carries the note approved_with_must', () =>
  withClaude(async ({ ws, files, env, paths }) => {
    const r = await ask(['--request', files.request(claudeRequest()), '--root', ws.root], { callPaths: counted(paths).callPaths, env });
    assert.equal(r.exit, RESULT_STATES.approved);
    assertSameList(r.lines.slice(5, 5 + CLAUDE_RUN_LINES.length), CLAUDE_RUN_LINES, 'the run lines after the proof line');
    assertSameList(r.lines.slice(5 + CLAUDE_RUN_LINES.length), [
      'findings: 1 - MUST 1, SHOULD 0, MAY 0',
      'finding: a1 | MUST | README.md | line:12 | wrong exit code',
      'findings notes: 1 - approved_with_must',
      'result: approved (0) - verdict line found',
    ], 'the findings part and the result line');
  }, { output: derive((o) => { o.result = 'FINDING: a1 | MUST | README.md | line:12 | wrong exit code\nVERDICT: APPROVED'; }) }));

test('ask output: without a verdict (no_answer) a discarded line is printed as discarded: at the place of the findings part, with no findings, finding, class or open line', () =>
  withClaude(async ({ ws, files, env, paths }) => {
    const r = await ask(['--request', files.request(claudeRequest()), '--root', ws.root], { callPaths: counted(paths).callPaths, env });
    assert.equal(r.exit, RESULT_STATES.no_answer);
    assertSameList(r.lines, [
      'request: read - tool claude',
      RUN_LINE,
      UNKNOWN_ORIGIN_LINE,
      'call: ok - guest process ended',
      FMT_PROOF_LINE,
      ...CLAUDE_RUN_LINES,
      'discarded: line 1 - expected four fields separated by " | "',
      'result: no_answer (11) - no verdict line',
    ], 'text lines of the answer OPEN: bad');
    const json = JSON.parse((await ask(['--request', files.request(claudeRequest()), '--root', ws.root, '--json'], { callPaths: counted(paths).callPaths, env })).lines[0]);
    assert.equal(json.state, 'no_answer');
    assertSameValue(json.findings.discarded, [{ line: 1, reason: 'expected four fields separated by " | "' }], 'the discarded line in --json');
  }, { output: derive((o) => { o.result = 'OPEN: bad'; }) }));

test('ask log: the run log entry carries format_version and rubric_id after the fields of today (followed by run_id and run), in text mode and with --json', () =>
  withClaude(async ({ ws, files, env, paths }) => {
    for (const json of [false, true]) {
      const log = files.file(`log-${json}.jsonl`);
      const r = await ask(['--request', files.request(claudeRequest()), '--root', ws.root, '--log', log, ...(json ? ['--json'] : [])], { callPaths: counted(paths).callPaths, env });
      assert.equal(r.exit, RESULT_STATES.approved, `json ${json}`);
      const entries = logEntries(log);
      assert.equal(entries.length, 1);
      assertSameList(Object.keys(entries[0]), ['time', 'tool', 'version', 'model', 'duration_ms', 'tokens', 'state', 'findings', 'format_version', 'rubric_id', 'run_id', 'run', 'request_type', 'session_id', 'origin', 'reason', 'abort_reason'], `log fields, json ${json}`);
      assert.ok(entries[0].format_version === 7 &&entries[0].rubric_id === RUBRIC_TEXT_ID, `format version and rubric id, json ${json}`);
    }
  }));

// ---------------------------------------------------------------------------------------------
// The run id, the finding id, format 3 and the block `run` with the field
// `observations` of the building blocks. The clock and the random source of `ask` are injected;
// lines and values are compared in code.

/** The form of a run id. */
const RUN_ID_FORM = /^mq-[0-9]{8}T[0-9]{9}Z-[0-9a-f]{8}$/;
/** The characters a finding id may have (protocol, `FINDING_ID`). */
const FINDING_ID_CHARACTERS = /^[A-Za-z0-9._-]+$/;

/** A clock that counts its readings and gives `times[i]` at reading i (the last one after that). */
function countingClock(times) {
  const clock = { reads: 0 };
  clock.now = () => {
    const value = times[Math.min(clock.reads, times.length - 1)];
    clock.reads += 1;
    return value;
  };
  return clock;
}

/** A random source that counts its calls and the sizes asked for. */
function countingRandom(bytes = FIXED_BYTES) {
  const source = { sizes: [] };
  source.randomBytes = (size) => {
    source.sizes.push(size);
    return Buffer.from(bytes);
  };
  return source;
}

const observedValue = (value) => ({ state: 'observed', value });
const noValue = (state) => ({ state, value: null });

/** The block `run` of the Claude recording with a proven record, fixed clock, without --model. */
const CLAUDE_RUN = Object.freeze({
  id: RUN_ID,
  started_at: observedValue(FIXED_NOW_TEXT),
  ended_at: observedValue(FIXED_NOW_TEXT),
  call_duration_ms: observedValue(0),
  guest_duration_ms: observedValue(5210),
  model_requested: noValue('not_requested'),
  model_reported: observedValue('claude-sonnet-5-5'),
  route_provider: observedValue('firstParty'),
  model_provider: noValue('not_supported'),
  thinking_requested: noValue('not_requested'),
  thinking_effective: noValue('not_supported'),
  input_tokens: observedValue(9),
  output_tokens: observedValue(87),
  cached_input_tokens: observedValue(5432),
  cache_creation_input_tokens: observedValue(812),
});

/** The block `run` of a Claude call without a proven record, fixed clock, without --model. */
const CLAUDE_UNPROVEN_RUN = Object.freeze({
  ...CLAUDE_RUN,
  guest_duration_ms: noValue('not_observed'),
  model_reported: noValue('not_observed'),
  route_provider: noValue('not_observed'),
  input_tokens: noValue('not_observed'),
  output_tokens: noValue('not_observed'),
  cached_input_tokens: noValue('not_observed'),
  cache_creation_input_tokens: noValue('not_observed'),
});

test('run id: with an injected clock and random source the id is mq-, the UTC time of the first reading as YYYYMMDDTHHMMSSmmmZ and the four bytes in hex; the same id in run.id, the line run: and run_id of the log; one call of the source for four bytes; session_id unchanged', () =>
  withClaude(async ({ ws, files, env, paths }) => {
    const id = 'mq-20260102T030405007Z-0001feff';
    const bytes = [0x00, 0x01, 0xfe, 0xff];
    const clock = countingClock([Date.UTC(2026, 0, 2, 3, 4, 5, 7), Date.UTC(2026, 0, 2, 3, 4, 6, 0), Date.UTC(2030, 0, 1)]);
    const random = countingRandom(bytes);
    const log = files.file('runs.jsonl');
    const req = files.request(claudeRequest());
    const text = await ask(['--request', req, '--root', ws.root, '--log', log], { callPaths: counted(paths).callPaths, env, now: clock.now, randomBytes: random.randomBytes });
    assert.equal(text.exit, RESULT_STATES.approved);
    assertSameList(text.lines.slice(0, 2), ['request: read - tool claude', `run: started - id ${id}, format 7, rubric ${RUBRIC_TEXT_ID}`], 'the line run: directly after request:');
    assertSameList(random.sizes, [4], 'one call of the random source, for four bytes');
    assert.equal(clock.reads, 3, 'two readings around the call, one for the time of the log');
    const [entry] = logEntries(log);
    assert.ok(entry.run_id === id, 'run_id of the log');
    assert.ok(entry.time === '2030-01-01T00:00:00.000Z', 'the time of the log from its own reading');
    assert.ok(!Object.hasOwn(entry.run, 'id'), 'run of the log without id');
    const json = await ask(['--request', req, '--root', ws.root, '--json'], { callPaths: counted(paths).callPaths, env, now: countingClock([Date.UTC(2026, 0, 2, 3, 4, 5, 7)]).now, randomBytes: countingRandom(bytes).randomBytes });
    const value = JSON.parse(json.lines[0]);
    assert.ok(value.run.id === id, 'run.id');
    assert.ok(value.session_id === RECORDED.session_id, 'session_id unchanged');
    assert.ok(RUN_ID_FORM.test(id) && FINDING_ID_CHARACTERS.test(id), 'the form, and only characters a finding id may have');
    assert.equal(askModule.runIdOf(Date.UTC(2026, 10, 27, 22, 15, 3, 123), Buffer.from([0x9f, 0x2c, 0x41, 0xab])), 'mq-20261127T221503123Z-9f2c41ab', 'the example');
  }));

test('run id: with the default clock and random source each id has the form, its time part is started_at of the same run, and two calls give two ids', () =>
  withClaude(async ({ ws, files, env, paths }) => {
    const req = files.request(claudeRequest());
    const before = Date.now();
    const runs = [];
    for (let i = 0; i < 2; i += 1) runs.push(JSON.parse((await ask(['--request', req, '--root', ws.root, '--json'], { callPaths: counted(paths).callPaths, env, real: true })).lines[0]).run);
    const after = Date.now();
    for (const run of runs) {
      assert.ok(RUN_ID_FORM.test(run.id), 'the form of the run id');
      const started = Date.parse(run.started_at.value);
      assert.ok(started >= before && started <= after, 'started_at lies within the test');
      assert.ok(run.id.slice(3, 22) === run.started_at.value.replaceAll('-', '').replaceAll(':', '').replaceAll('.', ''), 'the time part is started_at');
    }
    assert.ok(runs[0].id !== runs[1].id, 'two ids');
  }));

test('run id: a usage error of the option forms, of --log, of the request file and of the options of the call reads neither the clock nor the random source and prints no run line, in text and --json', () =>
  withClaude(async ({ ws, files, env, paths }) => {
    const req = files.request(claudeRequest());
    // the first line of a usage error, written out here and not taken from scripts/ask.mjs
    const USAGE_LINE = 'usage: modelquorum ask --request <file> --root <folder> [--model <name>] [--thinking <level>] [--session <id>] [--timeout-ms <n>] [--max-turns <n>] [--json] [--log <file>] [--answer <file>] [--handoff] [--route <id> | --fallback <name>] [--routes <file>] [--state <file>] [--origin <tool>:<id>]';
    const cases = [
      ['option form', ['--request', req, '--root', ws.root, '--max-turns', '0'], 'usage error: --max-turns: must be a positive whole number'],
      ['--log inside the root', ['--request', req, '--root', ws.root, '--log', path.join(ws.root, 'runs.jsonl')], 'usage error: --log: must lie outside the workspace root'],
      ['request file', ['--request', files.file('missing.json'), '--root', ws.root], 'usage error: --request: request file cannot be read'],
      ['options of the call', ['--request', files.request(codexRequest()), '--root', ws.root, '--max-turns', '5'], 'usage error: --max-turns: not an option for codex (its building block has no turn limit)'],
    ];
    for (const [label, args, refusalLine] of cases) {
      for (const json of [false, true]) {
        const clock = countingClock([FIXED_NOW]);
        const random = countingRandom();
        const c = counted(paths);
        const r = await ask([...args, ...(json ? ['--json'] : [])], { callPaths: c.callPaths, env, now: clock.now, randomBytes: random.randomBytes });
        assert.equal(r.exit, 2, label);
        assertSameList(r.lines, [USAGE_LINE, refusalLine], `${label}: the two lines of a usage error`);
        assertSameList(r.errors, [], `${label}: no error line`);
        assert.equal(clock.reads, 0, `${label}: the clock is not read`);
        assert.equal(random.sizes.length, 0, `${label}: the random source is not called`);
        assert.equal(c.total(), 0, `${label}: no call`);
      }
    }
  }));

test('run times: started_at is the reading directly before the call, ended_at the one directly after it, call_duration_ms their difference; on success, on an exception, without a call function and for skipped, in text and --json', () =>
  withClaude(async ({ ws, files, env, paths }) => {
    const t0 = Date.UTC(2026, 10, 28, 9, 0, 0, 0);
    const req = files.request(claudeRequest());
    // One shared event log: the random source, the clock, the lookup of the call function, the call
    // and each read of a field of its result (the promise machinery's `then` is not a field).
    let events;
    let clock;
    const now = () => {
      events.push('clock');
      return clock.now();
    };
    const randomBytes = (size) => {
      events.push(`random ${size}`);
      return Buffer.from(FIXED_BYTES);
    };
    const watched = (result) => new Proxy(result, {
      get(target, key, receiver) {
        if (key !== 'then') events.push(`read ${String(key)}`);
        return Reflect.get(target, key, receiver);
      },
    });
    const lookedUp = (call) => ({
      get claude() {
        events.push('lookup');
        return call;
      },
    });
    const entered = (inner) => async (options) => {
      events.push('call');
      return watched(await inner(options));
    };
    const cases = [
      ['success', lookedUp(entered(paths.claude)), 'approved', ['random 4', 'clock', 'lookup', 'call', 'clock', 'read state']],
      ['exception', lookedUp(async () => { events.push('call'); throw new Error('stand-in failure'); }), 'error', ['random 4', 'clock', 'lookup', 'call', 'clock']],
      ['no call function', lookedUp(undefined), 'error', ['random 4', 'clock', 'lookup', 'clock']],
      ['no field for the tool', {}, 'error', ['random 4', 'clock', 'clock']],
      ['skipped', lookedUp(entered(async () => ({ state: 'skipped', exit: 13, reason: 'stand-in skipped' }))), 'skipped', ['random 4', 'clock', 'lookup', 'call', 'clock', 'read state']],
    ];
    const expectedLines = ['run started_at: observed - 2026-11-28T09:00:00.000Z', 'run ended_at: observed - 2026-11-28T09:00:00.250Z', 'run call_duration_ms: observed - 250'];
    for (const [label, callPaths, state, expectedEvents] of cases) {
      for (const json of [false, true]) {
        clock = countingClock([t0, t0 + 250, t0 + 999]);
        events = [];
        const r = await ask(['--request', req, '--root', ws.root, ...(json ? ['--json'] : [])], { callPaths, env, now, randomBytes });
        assert.equal(r.exit, RESULT_STATES[state], `${label}, json ${json}`);
        const firstRead = events.findIndex((event) => event.startsWith('read '));
        assertSameList(firstRead === -1 ? events : events.slice(0, firstRead + 1), expectedEvents, `${label}: the events up to the first read of the result`);
        assert.equal(clock.reads, 2, `${label}: two readings without --log`);
        if (json) {
          const { run } = JSON.parse(r.lines[0]);
          assertSameValue([run.started_at, run.ended_at, run.call_duration_ms], [observedValue('2026-11-28T09:00:00.000Z'), observedValue('2026-11-28T09:00:00.250Z'), observedValue(250)], `${label}: --json`);
          assert.ok(run.id === 'mq-20261128T090000000Z-9f2c41ab', `${label}: the time part of the id from the first reading`);
        } else {
          const at = r.lines.findIndex((line) => line.startsWith('run started_at:'));
          assertSameList(r.lines.slice(at, at + 3), expectedLines, `${label}: text`);
        }
      }
    }
  }));

/** An answer of 1000 findings with a discarded line and an open point after the first finding. */
function thousandFindings() {
  const lines = ['FINDING: x1 | MUST | a.txt | line:1 | first', 'FINDING: bad | BLOCKER | a.txt | line:1 | discarded', 'OPEN: o1 | a.txt | line:2 | open point'];
  for (let n = 2; n <= 1000; n += 1) lines.push(`FINDING: x${n} | MAY | a.txt | line:${n} | item ${n}`);
  lines.push('VERDICT: REVISE');
  return lines.join('\n');
}

test('finding id: each item of findings.items has <run id>-f and its position from 1 in at least three digits (f001, f002, f012, f999, f1000); a discarded line and an open point get none and shift no number; the finding: lines carry no finding id', () =>
  withClaude(async ({ ws, files, env, paths }) => {
    const req = files.request(claudeRequest());
    const value = JSON.parse((await ask(['--request', req, '--root', ws.root, '--json'], { callPaths: counted(paths).callPaths, env })).lines[0]);
    assert.equal(value.state, 'revise');
    const { items } = value.findings;
    assert.equal(items.length, 1000);
    const samples = [[0, 'x1', 'f001'], [1, 'x2', 'f002'], [11, 'x12', 'f012'], [998, 'x999', 'f999'], [999, 'x1000', 'f1000']];
    for (const [at, id, suffix] of samples) assert.ok(items[at].id === id && items[at].finding_id === `${RUN_ID}-${suffix}`, `item ${at + 1}`);
    assert.ok(items.every((item, at) => item.finding_id === `${RUN_ID}-f${String(at + 1).padStart(3, '0')}`), 'every item by its position');
    assertSameList(Object.keys(value.findings.open_items[0]), ['id', 'file', 'section', 'text', 'line'], 'an open point has no finding_id');
    assertSameList(Object.keys(value.findings.discarded[0]), ['line', 'reason'], 'a discarded line has no finding_id');
    const text = await ask(['--request', req, '--root', ws.root], { callPaths: counted(paths).callPaths, env });
    const findingLines = text.lines.filter((line) => line.startsWith('finding: '));
    assert.equal(findingLines.length, 1000);
    assert.ok(findingLines[0] === 'finding: x1 | MUST | a.txt | line:1 | first' && findingLines[999] === 'finding: x1000 | MAY | a.txt | line:1000 | item 1000', 'the finding: lines of format 2');
    assert.ok(!text.lines.some((line) => line.includes(`${RUN_ID}-f`)), 'no line with a finding id');
  }, { output: derive((o) => { o.result = thousandFindings(); }) }));

test('finding id: a finding line after the verdict line gets no finding id (no_answer with two verdict lines, --json)', () =>
  withClaude(async ({ ws, files, env, paths }) => {
    const value = JSON.parse((await ask(['--request', files.request(claudeRequest()), '--root', ws.root, '--json'], { callPaths: counted(paths).callPaths, env })).lines[0]);
    assert.equal(value.state, 'no_answer');
    assertSameValue(value.findings.items.map((item) => [item.id, item.finding_id]), [['a', `${RUN_ID}-f001`]], 'only the finding before the verdict');
    assert.ok(value.findings.notes.includes('finding_after_verdict'), 'the note of the protocol');
  }, { output: derive((o) => { o.result = 'FINDING: a | MUST | a.txt | line:1 | t\nVERDICT: REVISE\nFINDING: late | MUST | a.txt | line:2 | t\nVERDICT: REVISE'; }) }));

test('finding id: three read findings with the same id all stay, each with its own finding id, and findings.notes gets duplicate_finding_id exactly once (text and --json); without a duplicate no such note', () =>
  withClaude(async ({ ws, files, env, paths }) => {
    const req = files.request(claudeRequest());
    const value = JSON.parse((await ask(['--request', req, '--root', ws.root, '--json'], { callPaths: counted(paths).callPaths, env })).lines[0]);
    assertSameValue(value.findings.items.map((item) => [item.id, item.finding_id]), [['d', `${RUN_ID}-f001`], ['d', `${RUN_ID}-f002`], ['d', `${RUN_ID}-f003`], ['e', `${RUN_ID}-f004`]], 'all four items');
    assertSameList(value.findings.notes, ['duplicate_finding_id'], 'the note once');
    const text = await ask(['--request', req, '--root', ws.root], { callPaths: counted(paths).callPaths, env });
    assert.ok(text.lines.includes('findings notes: 1 - duplicate_finding_id'), 'the note line');
    assert.equal(text.lines.filter((line) => line.startsWith('finding: d | ')).length, 3);
  }, { output: derive((o) => { o.result = 'FINDING: d | MUST | a.txt | line:1 | one\nFINDING: d | MAY | a.txt | line:2 | two\nFINDING: d | SHOULD | a.txt | line:3 | three\nFINDING: e | MAY | a.txt | line:4 | four\nVERDICT: REVISE'; }) }));

test('finding id: two findings with different ids give no note duplicate_finding_id', () =>
  withClaude(async ({ ws, files, env, paths }) => {
    const value = JSON.parse((await ask(['--request', files.request(claudeRequest()), '--root', ws.root, '--json'], { callPaths: counted(paths).callPaths, env })).lines[0]);
    assert.equal(value.findings.items.length, 2);
    assert.ok(!value.findings.notes.includes('duplicate_finding_id'), 'no note');
  }, { output: derive((o) => { o.result = REVISE_ANSWER; }) }));

test('run block: Claude with a proven record: every key in their fixed order, each value {state, value}, the values of the recording (route_provider, both cache fields) not_supported for model_provider and thinking_effective, not_requested for thinking_requested; the fourteen run lines in text', () =>
  withClaude(async ({ ws, files, env, paths }) => {
    const req = files.request(claudeRequest());
    const value = JSON.parse((await ask(['--request', req, '--root', ws.root, '--json'], { callPaths: counted(paths).callPaths, env })).lines[0]);
    assertSameList(Object.keys(value.run), ['id', ...askModule.RUN_KEYS], 'the keys of run');
    assertSameList(askModule.RUN_KEYS, ['started_at', 'ended_at', 'call_duration_ms', 'guest_duration_ms', 'model_requested', 'model_reported', 'route_provider', 'model_provider', 'thinking_requested', 'thinking_effective', 'input_tokens', 'output_tokens', 'cached_input_tokens', 'cache_creation_input_tokens'], 'the fixed order');
    for (const key of askModule.RUN_KEYS) assertSameList(Object.keys(value.run[key]), ['state', 'value'], `the fields of ${key}`);
    assertSameValue(value.run, CLAUDE_RUN, 'run of the proven Claude call');
    const text = await ask(['--request', req, '--root', ws.root], { callPaths: counted(paths).callPaths, env });
    const at = text.lines.indexOf(FMT_PROOF_LINE);
    assertSameList(text.lines.slice(at + 1, at + 15), CLAUDE_RUN_LINES, 'the run lines directly after the proof line');
  }));

test('run block: Claude without a proven record (the version read fails) gives not_observed for every value from the guest; the values of ask stay observed, not_requested or not_supported (text and --json)', () =>
  withClaude(async ({ ws, files, env, paths }) => {
    const req = files.request(claudeRequest());
    const value = JSON.parse((await ask(['--request', req, '--root', ws.root, '--json'], { callPaths: counted(paths).callPaths, env })).lines[0]);
    assert.equal(value.state, 'no_answer');
    assertSameValue(value.run, CLAUDE_UNPROVEN_RUN, 'run without a proven record');
    const text = await ask(['--request', req, '--root', ws.root], { callPaths: counted(paths).callPaths, env });
    assert.ok(text.lines.includes('run route_provider: not_observed - none') && text.lines.includes('run cached_input_tokens: not_observed - none'), 'text lines');
  }, { version: { mode: 'fail' } }));

test('run block: a formally complete record the block refused (state error) with observations from the guest gives not_observed for them; not_supported stays', () =>
  withClaude(async ({ ws, files, env, paths }) => {
    const seen = [];
    const claude = async (options) => {
      const result = await paths.claude(options);
      seen.push(result);
      return { ...result, state: 'error', exit: RESULT_STATES.error, verdict: null, reason: 'stand-in refusal' };
    };
    const value = JSON.parse((await ask(['--request', files.request(claudeRequest()), '--root', ws.root, '--json'], { callPaths: { claude }, env })).lines[0]);
    assert.ok(proofComplete(seen[0].proof) && seen[0].observations.route_provider === 'firstParty', 'the condition of the case: a complete record and a route provider of the block');
    assertSameValue(value.run, CLAUDE_UNPROVEN_RUN, 'run of a refused record');
  }));

test('run block: Codex with a proven record: route_provider and cached_input_tokens from the recording, the proof values of the record, not_supported for cache_creation_input_tokens and model_provider; thinking_requested not_requested and thinking_effective not_observed (the recording names no effort)', () =>
  withCodex(async ({ ws, files, env, paths }) => {
    const value = JSON.parse((await ask(['--request', files.request(codexRequest()), '--root', ws.root, '--json'], { callPaths: counted(paths).callPaths, env })).lines[0]);
    assert.equal(value.state, 'approved');
    const { run, proof } = value;
    assertSameValue(run, {
      ...CLAUDE_RUN,
      guest_duration_ms: observedValue(proof.duration_ms),
      model_reported: observedValue('gpt-6.2-astra'),
      route_provider: observedValue('openai'),
      thinking_requested: noValue('not_requested'),
      thinking_effective: noValue('not_observed'),
      input_tokens: observedValue(proof.usage.input_tokens),
      output_tokens: observedValue(proof.usage.output_tokens),
      cached_input_tokens: observedValue(20480),
      cache_creation_input_tokens: noValue('not_supported'),
    }, 'run of the proven Codex call');
    assert.ok(proof.usage.input_tokens === 41236 && proof.usage.output_tokens === 64, 'the token counts of the recording');
  }));

/** The Vibe run record of the recording with `config.models` as given. */
const vibeRecordWithModels = (models) => deriveExport((o) => { o.config.models = models; });

test('run block: Vibe route_provider is config.models[config.active_model].provider of the same run record: the entry present gives observed, the entry missing or provider missing gives not_observed (derived run records, text and --json)', () =>
  withVibe(async ({ ws, standIn, files, paths }) => {
    const active = 'zai-glm-5-3-flash-vibe-free';
    const cases = [
      ['entry present', { [active]: { provider: 'mistral' }, other: { provider: 'llamacpp' } }, observedValue('mistral'), 'run route_provider: observed - mistral'],
      ['entry missing', { other: { provider: 'llamacpp' } }, noValue('not_observed'), 'run route_provider: not_observed - none'],
      ['provider missing', { [active]: { thinking: 'high' }, other: { provider: 'llamacpp' } }, noValue('not_observed'), 'run route_provider: not_observed - none'],
    ];
    const req = files.request(vibeRequest());
    for (const [label, models, expected, line] of cases) {
      const env = standIn.env({ record: vibeRecordWithModels(models) });
      const value = JSON.parse((await ask(['--request', req, '--root', ws.root, '--model', TEST_MODEL, '--json'], { callPaths: counted(paths).callPaths, env })).lines[0]);
      assert.equal(value.state, 'approved', label);
      assertSameValue(value.run.route_provider, expected, label);
      assertSameValue(value.run.cached_input_tokens, observedValue(2304), `${label}: cached_input_tokens`);
      const text = await ask(['--request', req, '--root', ws.root, '--model', TEST_MODEL], { callPaths: counted(paths).callPaths, env });
      assert.ok(text.lines.includes(line), `${label}: text`);
    }
  }));

test('run block: model_requested is the option --model for each tool and each state (proven, skipped, an exception), without it not_requested; thinking_requested is not_requested for Claude, Codex and Vibe', () =>
  withClaude(async ({ ws, files, env, paths }) => {
    const skipped = async () => ({ state: 'skipped', exit: 13, reason: 'stand-in skipped' });
    const failing = async () => { throw new Error('stand-in failure'); };
    for (const tool of ['claude', 'codex', 'vibe']) {
      for (const [label, call] of [['skipped', skipped], ['exception', failing]]) {
        const req = files.request(validRequest({ tool }));
        const withModel = JSON.parse((await ask(['--request', req, '--root', ws.root, '--model', 'stand-in-model', '--json'], { callPaths: { [tool]: call }, env })).lines[0]).run;
        assertSameValue(withModel.model_requested, observedValue('stand-in-model'), `${tool} ${label} with --model`);
        const without = JSON.parse((await ask(['--request', req, '--root', ws.root, '--json'], { callPaths: { [tool]: call }, env })).lines[0]).run;
        assertSameValue(without.model_requested, noValue('not_requested'), `${tool} ${label} without --model`);
        assertSameValue(without.thinking_requested, noValue('not_requested'), `${tool} ${label} thinking_requested`);
      }
    }
    const proven = JSON.parse((await ask(['--request', files.request(claudeRequest()), '--root', ws.root, '--model', 'stand-in-model', '--json'], { callPaths: counted(paths).callPaths, env })).lines[0]);
    assert.equal(proven.state, 'approved');
    assertSameValue([proven.run.model_requested, proven.run.model_reported], [observedValue('stand-in-model'), observedValue('claude-sonnet-5-5')], 'requested and reported, proven');
  }));

test('run rules: the text rule (a string of at most 200 UTF-16 code units, not empty after trim, no hidden character; the original text) and the number rule (Number.isSafeInteger and >= 0), each key on its own; without a proven record not_observed; a key without a source stays not_supported', () => {
  const block = (observations, { proven = true, tool = 'claude' } = {}) => askModule.runBlock({ startedAt: FIXED_NOW, endedAt: FIXED_NOW, tool, proven, proof: null, observations });
  const route = (value) => block({ route_provider: value }).route_provider;
  const textCases = [
    ['valid', 'firstParty', observedValue('firstParty')],
    ['white space around, kept as given', ' firstParty ', observedValue(' firstParty ')],
    ['200 code units', 'p'.repeat(200), observedValue('p'.repeat(200))],
    ['201 code units', 'p'.repeat(201), noValue('not_observed')],
    // U+1F600 is two UTF-16 code units: the limit counts code units, not code points
    ['200 code units, 100 code points outside the BMP', '\u{1F600}'.repeat(100), observedValue('\u{1F600}'.repeat(100))],
    ['201 code units, 101 code points', `${'\u{1F600}'.repeat(100)}x`, noValue('not_observed')],
    ['empty', '', noValue('not_observed')],
    ['white space only', '   ', noValue('not_observed')],
    ['zero width space', 'first\u200bParty', noValue('not_observed')],
    ['NUL', 'first\u0000Party', noValue('not_observed')],
    ['line feed', 'first\nParty', noValue('not_observed')],
    ['soft hyphen', 'first\u00adParty', noValue('not_observed')],
    ['a number', 5, noValue('not_observed')],
    ['an object', { name: 'x' }, noValue('not_observed')],
    ['null', null, noValue('not_observed')],
    ['absent', undefined, noValue('not_observed')],
  ];
  for (const [label, value, expected] of textCases) assertSameValue(route(value), expected, `text rule: ${label}`);
  const cached = (value) => block({ cached_input_tokens: value }).cached_input_tokens;
  const numberCases = [
    ['zero', 0, observedValue(0)],
    ['a count', 5432, observedValue(5432)],
    ['the largest safe integer', Number.MAX_SAFE_INTEGER, observedValue(Number.MAX_SAFE_INTEGER)],
    ['negative', -1, noValue('not_observed')],
    ['not whole', 1.5, noValue('not_observed')],
    ['above the safe range', 2 ** 53, noValue('not_observed')],
    ['NaN', Number.NaN, noValue('not_observed')],
    ['Infinity', Number.POSITIVE_INFINITY, noValue('not_observed')],
    ['a text', '5', noValue('not_observed')],
    ['a boolean', true, noValue('not_observed')],
    ['null', null, noValue('not_observed')],
  ];
  for (const [label, value, expected] of numberCases) assertSameValue(cached(value), expected, `number rule: ${label}`);
  // each key on its own: one invalid value leaves the others
  const mixed = block({ route_provider: '', cached_input_tokens: 7, cache_creation_input_tokens: -3 });
  assertSameValue([mixed.route_provider, mixed.cached_input_tokens, mixed.cache_creation_input_tokens], [noValue('not_observed'), observedValue(7), noValue('not_observed')], 'each key on its own');
  // without a proven record: not_observed for valid values
  const unproven = block({ route_provider: 'firstParty', cached_input_tokens: 7 }, { proven: false });
  assertSameValue([unproven.route_provider, unproven.cached_input_tokens], [noValue('not_observed'), noValue('not_observed')], 'without a proven record');
  // a key without a source in this state: not_supported whatever the value
  for (const tool of ['claude', 'codex', 'vibe']) {
    const values = block({ thinking_effective: 'high', cache_creation_input_tokens: 5 }, { tool });
    // Codex has a source for thinking_effective (the turn context of the session file)
    assertSameValue(values.thinking_effective, tool === 'codex' ? observedValue('high') : noValue('not_supported'), `${tool}: thinking_effective`);
    assertSameValue(values.model_provider, noValue('not_supported'), `${tool}: model_provider`);
    if (tool !== 'claude') assertSameValue(values.cache_creation_input_tokens, noValue('not_supported'), `${tool}: cache_creation_input_tokens`);
  }
});

test('run rules through ask: a Claude output with an empty provider and a negative cache read count gives not_observed for both, the cache creation count of the recording stays observed', () =>
  withClaude(async ({ ws, files, env, paths }) => {
    const value = JSON.parse((await ask(['--request', files.request(claudeRequest()), '--root', ws.root, '--json'], { callPaths: counted(paths).callPaths, env })).lines[0]);
    assert.equal(value.state, 'approved');
    assertSameValue([value.run.route_provider, value.run.cached_input_tokens, value.run.cache_creation_input_tokens], [noValue('not_observed'), noValue('not_observed'), observedValue(812)], 'the three values');
  }, { output: derive((o) => { o.modelUsage['claude-sonnet-5-5'].provider = ''; o.usage.cache_read_input_tokens = -1; }) }));

test('observations: the raw object never reaches the text lines, the JSON object or the run log: an unknown key, a value above the text limit and a value of a key without a source are in none of them, and no field observations is printed', () =>
  withClaude(async ({ ws, files, env, paths }) => {
    const markers = ['MQ-OUT-RAW-7d41', `MQ-OUT-LONG-${'x'.repeat(200)}`, 'MQ-OUT-THINK-55'];
    const claude = async (options) => {
      const result = await paths.claude(options);
      return { ...result, observations: { ...result.observations, extra_key: markers[0], route_provider: markers[1], thinking_effective: markers[2] } };
    };
    for (const json of [false, true]) {
      const log = files.file(`raw-${json}.jsonl`);
      const r = await ask(['--request', files.request(claudeRequest()), '--root', ws.root, '--log', log, ...(json ? ['--json'] : [])], { callPaths: { claude }, env });
      assert.equal(r.exit, RESULT_STATES.approved);
      const logText = fs.readFileSync(log, 'utf8');
      for (const [index, marker] of markers.entries()) {
        assert.ok(![...r.lines, ...r.errors].some((line) => line.includes(marker)), `marker ${index} in no printed line, json ${json}`);
        assert.ok(!logText.includes(marker), `marker ${index} not in the run log, json ${json}`);
      }
      assert.ok(!logText.includes('observations') && !r.lines.some((line) => line.includes('observations')), `no field observations, json ${json}`);
      if (json) {
        const value = JSON.parse(r.lines[0]);
        assertSameValue([value.run.route_provider, value.run.thinking_effective], [noValue('not_observed'), noValue('not_supported')], 'the two values');
      }
    }
  }));

test('order: after proof: first the line thinking: (Vibe with --thinking), then the fourteen run lines in their fixed order, then the findings part; without --thinking the run lines follow proof: directly; result: stays last', () =>
  withVibe(async ({ ws, files, env, paths }) => {
    const req = files.request(vibeRequest());
    const keysOf = (lines) => lines.filter((line) => line.startsWith('run ') && !line.startsWith('run: ')).map((line) => line.slice(4, line.indexOf(':')));
    for (const thinking of [undefined, 'high']) {
      const r = await ask(['--request', req, '--root', ws.root, '--model', TEST_MODEL, ...(thinking === undefined ? [] : ['--thinking', thinking])], { callPaths: counted(paths).callPaths, env });
      const proofAt = r.lines.findIndex((line) => line.startsWith('proof: '));
      const first = proofAt + (thinking === undefined ? 1 : 2);
      if (thinking !== undefined) assert.ok(r.lines[proofAt + 1] === 'thinking: requested - high', 'the thinking line directly after proof:');
      assertSameList(keysOf(r.lines.slice(first, first + 14)), [...askModule.RUN_KEYS], `the run lines in their fixed order, thinking ${thinking}`);
      assert.ok(r.lines[first + 14].startsWith('findings: '), `the findings part after the run lines, thinking ${thinking}`);
      assert.ok(r.last.startsWith('result: ') && r.lines.filter((line) => line.startsWith('result: ')).length === 1, 'result: last');
    }
  }));

test('format 3: the finding: and proof: lines of a Claude review are those of format 2 byte for byte; only the line run: and the run lines differ', () =>
  withClaude(async ({ ws, files, env, paths }) => {
    const r = await ask(['--request', files.request(claudeRequest()), '--root', ws.root], { callPaths: counted(paths).callPaths, env });
    // the line origin: is new in format 7 and not part of format 2
    const back = withoutRunValues(r.lines).filter((line) => line !== UNKNOWN_ORIGIN_LINE).map((line) => (line === RUN_LINE ? RUN_LINE_2 : line));
    assertSameList(back, [
      'request: read - tool claude',
      RUN_LINE_2,
      'call: ok - guest process ended',
      FMT_PROOF_LINE,
      'findings: 2 - MUST 1, SHOULD 0, MAY 1',
      'finding: F1 | MUST | a.txt | line:1 | wrong value',
      'finding: F2 | MAY | a.txt | section:intro | style',
      'result: revise (10) - verdict line found',
    ], 'the lines of format 2');
  }, { output: derive((o) => { o.result = REVISE_ANSWER; }) }));

test('observations of the blocks: each value is shown in its recording before it is read (Claude: modelUsage.<model>.provider, usage.cache_read_input_tokens, usage.cache_creation_input_tokens; Codex: session_meta.payload.model_provider, turn.completed.usage.cached_input_tokens; Vibe: usage.cached_input_tokens); a key without a value is absent', () => {
  // Claude: the recording carries the three fields
  const claude = loadRecording();
  assert.ok(claude.modelUsage['claude-sonnet-5-5'].provider === 'firstParty' && claude.usage.cache_read_input_tokens === 5432 && claude.usage.cache_creation_input_tokens === 812, 'the fields in the Claude recording');
  assertSameValue(claudeObservations(claude, 'claude-sonnet-5-5'), { route_provider: 'firstParty', cached_input_tokens: 5432, cache_creation_input_tokens: 812 }, 'Claude');
  assertSameValue(claudeObservations(claude, 'another-model'), { cached_input_tokens: 5432, cache_creation_input_tokens: 812 }, 'Claude, a model that is not a key of modelUsage');
  assertSameValue(claudeObservations({ result: 'x' }, 'claude-sonnet-5-5'), {}, 'Claude, an output without the fields');
  // Codex: the recording of the output and of the session file carry the two fields
  const events = loadCodexEvents();
  const rollout = loadCodexRollout();
  const completed = events.filter((event) => event.type === 'turn.completed');
  const meta = rollout.filter((line) => line.type === 'session_meta');
  assert.ok(completed.length === 1 && completed[0].usage.cached_input_tokens === 20480, 'cached_input_tokens in the Codex recording');
  assert.ok(meta.length === 1 && meta[0].payload.model_provider === 'openai', 'model_provider in the Codex session file');
  const session = readSessionLines(toLines(rollout));
  assertSameValue(codexObservations(events, session), { route_provider: 'openai', cached_input_tokens: 20480 }, 'Codex');
  assertSameValue(codexObservations(events, undefined), { cached_input_tokens: 20480 }, 'Codex without the session file');
  const otherThread = readSessionLines(toLines(rollout.map((line) => (line.type === 'session_meta' ? { ...line, payload: { ...line.payload, id: 'another-thread' } } : line))));
  assertSameValue(codexObservations(events, otherThread), { cached_input_tokens: 20480 }, 'Codex, a session meta line of another thread');
  const twoProviders = readSessionLines(toLines([...rollout, { ...meta[0], payload: { ...meta[0].payload, model_provider: 'other' } }]));
  assertSameValue(codexObservations(events, twoProviders), { cached_input_tokens: 20480 }, 'Codex, two session meta lines of the thread with different providers');
  // Vibe: the recording carries usage.cached_input_tokens, not config.models (reduced)
  const vibe = deriveExport(() => {});
  assert.ok(vibe.usage.cached_input_tokens === 2304 && !Object.hasOwn(vibe.config, 'models'), 'the fields of the Vibe recording');
  assertSameValue(vibeObservations(vibe), { cached_input_tokens: 2304 }, 'Vibe, the recording');
  const withEntry = deriveExport((o) => { o.config.models = { [o.config.active_model]: { provider: 'mistral' } }; });
  assertSameValue(vibeObservations(withEntry), { route_provider: 'mistral', cached_input_tokens: 2304 }, 'Vibe, the entry of the active model');
  const otherEntry = deriveExport((o) => { o.config.models = { other: { provider: 'llamacpp' } }; });
  assertSameValue(vibeObservations(otherEntry), { cached_input_tokens: 2304 }, 'Vibe, only another model');
});
