// The option `--answer <file>` of `modelquorum ask` and the thinking level of Codex through
// `ask`, with the shared call paths of the three blocks bound to local stand-in
// programs. No model tool is ever started.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RESULT_STATES } from '../protocol/contract.mjs';
import { answerTextOf, ASK_USAGE, callOptionsFor, runAsk } from '../scripts/ask.mjs';
import { createCallPath as createClaudeCallPath } from '../tools/claude/call-path.mjs';
import { guestStartCounter as claudeGuests, versionStartCounter as claudeVersions } from '../tools/claude/run.mjs';
import { createCallPath as createCodexCallPath } from '../tools/codex/call-path.mjs';
import { guestStartCounter as codexGuests, STDOUT_CAPTURE_LIMIT as CODEX_STDOUT_LIMIT } from '../tools/codex/run.mjs';
import { guestStartCounter as vibeGuests } from '../tools/vibe/run.mjs';
import { derive, loadRecording, makeStandIn as makeClaudeStandIn, RECORDING_VERSION as CLAUDE_VERSION, standInCallPath as claudeStandInPath, standInProgram as claudeProgram } from './claude-helpers.mjs';
import { deriveEvents, FIXTURE_ANSWER, fixedWallClock, loadEvents as loadCodexEvents, makeRig as makeCodexRig, standInCallPath as codexStandInPath, standInProgram as codexProgram, toLines, withFinalMessage } from './codex-helpers.mjs';
import { answerEntry, deriveStdout, loadStdout, makeStandIn as makeVibeStandIn, REQUEST_PLACEHOLDER, requestEntry, standInCallPath as vibeStandInPath, TEST_MODEL } from './vibe-helpers.mjs';
import { assertSameList, assertSameValue, makeWorkspace, validRequest } from './helpers.mjs';

const ANSWER_WRITTEN = 'answer: written - one file';
const ANSWER_NONE = 'answer: none - no readable answer of this run';
const ANSWER_ERROR = 'answer: error - answer file could not be written';

/** Every process start of the three blocks so far. */
const allStarts = () => claudeGuests.count + claudeVersions.count + codexGuests.count + vibeGuests.count;

/** The call paths, each wrapped so that a call of it is counted. */
function counted(paths) {
  const calls = { claude: 0, codex: 0, vibe: 0 };
  const wrapped = {};
  for (const tool of Object.keys(calls)) {
    wrapped[tool] = async (options) => {
      calls[tool] += 1;
      const callPath = paths[tool];
      if (typeof callPath !== 'function') throw new Error(`no call path for ${tool} in this test`);
      return callPath(options);
    };
  }
  const before = allStarts();
  return { callPaths: wrapped, calls, starts: () => allStarts() - before, total: () => calls.claude + calls.codex + calls.vibe };
}

/** A temp folder for request files, run logs and answer files, outside every workspace. */
function makeFiles() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-files-'));
  let n = 0;
  return {
    dir,
    request(content) {
      n += 1;
      const file = path.join(dir, `request-${n}.json`);
      fs.writeFileSync(file, JSON.stringify(content));
      return file;
    },
    file: (name) => path.join(dir, name),
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

async function ask(args, { callPaths, env, answerWrite }) {
  const lines = [];
  const errors = [];
  const exit = await runAsk({ args, callPaths, env, print: (line) => lines.push(line), printError: (line) => errors.push(line), now: () => Date.UTC(2026, 10, 29, 10, 0, 0), randomBytes: () => Buffer.from([1, 2, 3, 4]), ...(answerWrite ? { answerWrite } : {}) });
  return { exit, lines, errors, last: lines[lines.length - 1] };
}

async function withClaude(fn, { output = loadRecording() } = {}) {
  const ws = makeWorkspace();
  const standIn = makeClaudeStandIn();
  const files = makeFiles();
  try {
    await fn({ ws, files, standIn, env: standIn.env({ output }), paths: { claude: claudeStandInPath() } });
  } finally {
    files.cleanup();
    standIn.cleanup();
    ws.cleanup();
  }
}

async function withCodex(fn, { session, envSpec } = {}) {
  const rig = makeCodexRig();
  const files = makeFiles();
  try {
    rig.writeSession(session);
    await fn({ rig, ws: rig.ws, files, env: rig.env(envSpec), paths: { codex: codexStandInPath() } });
  } finally {
    files.cleanup();
    rig.cleanup();
  }
}

async function withVibe(fn, { stdout, exit, remove } = {}) {
  const ws = makeWorkspace();
  const standIn = makeVibeStandIn();
  const files = makeFiles();
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-base-'));
  try {
    const envSpec = { ...(stdout === undefined ? {} : { stdout }), ...(exit === undefined ? {} : { exit }) };
    await fn({ ws, standIn, files, env: standIn.env(envSpec), paths: { vibe: vibeStandInPath({ tmpDir: () => base, ...(remove === undefined ? {} : { remove }) }) } });
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
    files.cleanup();
    standIn.cleanup();
    ws.cleanup();
  }
}

/** The Vibe stdout list of the recording with the text of its answer set to `text`, or without the answer. */
const vibeStdoutWith = (text) => deriveStdout((entries) => {
  const answer = answerEntry(entries);
  if (text === null) entries.splice(entries.indexOf(answer), 1);
  else answer.content = [{ type: 'text', text }];
});

const NO_VERDICT_ANSWER = 'The file looks fine, but I give no verdict line.\nThe end.';
const VIBE_VERDICT_ANSWER = 'I read the file; nothing to change.\n\nVERDICT: APPROVED';

// ---------------------------------------------------------------------------------------------
// Per tool: an answer with a verdict, an answer without a verdict line, no readable answer

/** One case per tool and kind: the rig, the options of the rig, the tool options, the answer expected in the file (null: no file), the exit code. */
const ANSWER_CASES = [
  ['claude', 'with a verdict', { output: loadRecording() }, [], loadRecording().result, RESULT_STATES.approved],
  ['claude', 'without a verdict line', { output: derive((o) => { o.result = NO_VERDICT_ANSWER; }) }, [], NO_VERDICT_ANSWER, RESULT_STATES.no_answer],
  ['claude', 'no readable answer', { output: derive((o) => { delete o.result; }) }, [], null, RESULT_STATES.no_answer],
  ['codex', 'with a verdict', {}, [], FIXTURE_ANSWER, RESULT_STATES.approved],
  ['codex', 'without a verdict line', { envSpec: { answer: NO_VERDICT_ANSWER } }, [], NO_VERDICT_ANSWER, RESULT_STATES.no_answer],
  ['codex', 'no readable answer', { envSpec: { answer: null } }, [], null, RESULT_STATES.no_answer],
  ['vibe', 'with a verdict', { stdout: vibeStdoutWith(VIBE_VERDICT_ANSWER) }, ['--model', TEST_MODEL], VIBE_VERDICT_ANSWER, RESULT_STATES.approved],
  ['vibe', 'without a verdict line', { stdout: vibeStdoutWith(NO_VERDICT_ANSWER) }, ['--model', TEST_MODEL], NO_VERDICT_ANSWER, RESULT_STATES.no_answer],
  ['vibe', 'no readable answer', { stdout: vibeStdoutWith(null) }, ['--model', TEST_MODEL], null, RESULT_STATES.no_answer],
];

const RIGS = { claude: withClaude, codex: withCodex, vibe: withVibe };

for (const [tool, kind, rigOptions, toolArgs, expected, exit] of ANSWER_CASES) {
  test(`${tool} ${kind}: --answer ${expected === null ? 'creates no file' : 'holds the answer text unchanged'}, the exit code is the one without --answer`, () =>
    RIGS[tool](async ({ ws, files, env, paths }) => {
      const req = files.request(validRequest({ tool }));
      const target = files.file(`answer-${tool}.md`);
      const log = files.file(`runs-${tool}.jsonl`);
      const plain = await ask(['--request', req, '--root', ws.root, ...toolArgs], { callPaths: counted(paths).callPaths, env });
      const r = await ask(['--request', req, '--root', ws.root, ...toolArgs, '--answer', target, '--log', log], { callPaths: counted(paths).callPaths, env });
      assert.equal(plain.exit, exit, `${tool} ${kind}: exit without --answer`);
      assert.equal(r.exit, exit, `${tool} ${kind}: exit with --answer`);
      if (expected === null) {
        assert.equal(fs.existsSync(target), false, 'no answer file');
        assert.ok(r.lines.includes(ANSWER_NONE), 'the line of no readable answer');
      } else {
        assert.ok(fs.readFileSync(target).equals(Buffer.from(expected, 'utf8')), 'the bytes of the answer, unchanged');
        assert.ok(r.lines.includes(ANSWER_WRITTEN), 'the line of a written answer file');
      }
      // the answer line sits directly before the log line; the result line stays last
      const at = r.lines.findIndex((line) => line.startsWith('answer: '));
      assert.ok(r.lines[at + 1] === 'log: written - one entry' && r.last.startsWith('result: '), 'answer line before the log line');
      const [entry] = fs.readFileSync(log, 'utf8').split('\n').filter((line) => line !== '').map((line) => JSON.parse(line));
      assert.equal(entry.answer_file, expected === null ? 'none' : 'written', 'the run log names whether an answer file was created');
      // without --answer neither the line nor the field
      assert.ok(!plain.lines.some((line) => line.startsWith('answer: ')), 'no answer line without --answer');
    }, rigOptions));
}

// ---------------------------------------------------------------------------------------------
// The check of the target before the request file is read

test('target check: inside the workspace root, equal to --log, already there, or (Windows) not placeable is exit 2 with a fixed reason; nothing starts, no file, no log entry', (t) =>
  withClaude(async ({ ws, files, env, paths }) => {
    const req = files.request(validRequest());
    const missingRequest = files.file('no-such-request.json');
    const log = files.file('runs.jsonl');
    const existing = files.file('existing.md');
    fs.writeFileSync(existing, 'earlier content');
    const cases = [
      ['inside the root', path.join(ws.root, 'answer.md'), ['--log', log], 'must lie outside the workspace root'],
      ['the root itself', ws.root, ['--log', log], 'must lie outside the workspace root'],
      ['equal to --log', log, ['--log', log], 'must not be the file of --log'],
      ['already there', existing, ['--log', log], 'file already exists'],
    ];
    if (process.platform === 'win32') cases.push(['not placeable', '\\\\?\\GLOBALROOT\\Device\\answer.md', ['--log', log], 'cannot be placed against the workspace root (a device path that is neither a drive nor a UNC path)']);
    else t.diagnostic('the case "not placeable" exists on Windows only: on other platforms every path can be placed');
    for (const [label, target, extra, reason] of cases) {
      for (const json of [false, true]) {
        for (const request of [req, missingRequest]) {
          const c = counted(paths);
          const r = await ask(['--request', request, '--root', ws.root, '--answer', target, ...extra, ...(json ? ['--json'] : [])], { callPaths: c.callPaths, env });
          // the refusal of --answer comes before the request file is read (a missing one gives the same)
          assertSameList(r.lines, [ASK_USAGE, `usage error: --answer: ${reason}`], `${label}: the two lines, json ${json}`);
          assert.equal(r.exit, 2, label);
          assert.equal(c.total() + c.starts(), 0, `${label}: nothing starts`);
          assert.equal(fs.existsSync(log), false, `${label}: no log entry`);
        }
      }
    }
    assert.equal(fs.readFileSync(existing, 'utf8'), 'earlier content', 'an existing file is left as it was');
    assert.equal(fs.existsSync(path.join(ws.root, 'answer.md')), false, 'no file inside the root');
  }));

test('usage line: names --answer <file>', () => {
  assert.ok(ASK_USAGE.includes('[--log <file>] [--answer <file>]'));
});

// ---------------------------------------------------------------------------------------------
// The exclusive creation

test('exclusive: a file that appears at the target between the check and the write is not overwritten; the fixed line, the exit code of the result (text and --json)', () =>
  withClaude(async ({ ws, files, env, paths }) => {
    for (const json of [false, true]) {
      const target = files.file(`late-${json}.md`);
      const log = files.file(`late-${json}.jsonl`);
      const claude = async (options) => {
        const result = await paths.claude(options);
        fs.writeFileSync(target, 'written by someone else');
        return result;
      };
      const r = await ask(['--request', files.request(validRequest()), '--root', ws.root, '--answer', target, '--log', log, ...(json ? ['--json'] : [])], { callPaths: { claude }, env });
      assert.equal(r.exit, RESULT_STATES.approved, `the exit code of the result, json ${json}`);
      assert.equal(fs.readFileSync(target, 'utf8'), 'written by someone else', `not overwritten, json ${json}`);
      if (json) {
        assert.equal(r.lines.length, 1, 'stdout stays one object');
        assert.equal(JSON.parse(r.lines[0]).answer_file, 'error');
        assertSameList(r.errors, [ANSWER_ERROR], 'the fixed line on stderr');
      } else {
        assert.ok(r.lines.includes(ANSWER_ERROR), 'the fixed line');
        assertSameList(r.errors, [], 'nothing on stderr in text mode');
      }
      const [entry] = fs.readFileSync(log, 'utf8').split('\n').filter((line) => line !== '').map((line) => JSON.parse(line));
      assert.equal(entry.answer_file, 'error', 'the run log');
    }
  }));

test('exclusive: a write that reports fewer bytes than the answer has is an error; the partial file is no answer evidence', () =>
  withClaude(async ({ ws, files, env, paths }) => {
    const target = files.file('short.md');
    const short = (fd, buffer) => fs.writeSync(fd, buffer, 0, 3);
    const r = await ask(['--request', files.request(validRequest()), '--root', ws.root, '--answer', target, '--json'], { callPaths: counted(paths).callPaths, env, answerWrite: short });
    assert.equal(r.exit, RESULT_STATES.approved);
    assert.equal(JSON.parse(r.lines[0]).answer_file, 'error');
    assertSameList(r.errors, [ANSWER_ERROR], 'the fixed line on stderr');
  }));

// ---------------------------------------------------------------------------------------------
// The answer text never on stdout or in the run log

test('confidentiality: the answer text is in the answer file only, never on stdout (text and --json) nor in the run log; --json names answer_file written', () => {
  const marker = 'MQ-ANSWER-MARKER-5e7c';
  const answer = `A sentence with the marker ${marker} in it.\nVERDICT: APPROVED`;
  return withClaude(async ({ ws, files, env, paths }) => {
    for (const json of [false, true]) {
      const target = files.file(`marker-${json}.md`);
      const log = files.file(`marker-${json}.jsonl`);
      const r = await ask(['--request', files.request(validRequest()), '--root', ws.root, '--answer', target, '--log', log, ...(json ? ['--json'] : [])], { callPaths: counted(paths).callPaths, env });
      assert.equal(r.exit, RESULT_STATES.approved);
      assert.ok(fs.readFileSync(target, 'utf8') === answer, 'the answer file holds the answer');
      assert.ok(![...r.lines, ...r.errors].some((line) => line.includes(marker)), `marker in no printed line, json ${json}`);
      assert.ok(!fs.readFileSync(log, 'utf8').includes(marker), `marker not in the run log, json ${json}`);
      if (json) {
        const value = JSON.parse(r.lines[0]);
        assert.equal(value.answer_file, 'written');
        assertSameList(Object.keys(value), ['state', 'exit_code', 'verdict', 'reason', 'proof', 'findings', 'session_id', 'origin', 'answer_file', 'tool', 'request_type', 'abort_reason', 'format_version', 'rubric_id', 'run'], 'json fields with --answer');
      }
    }
  }, { output: derive((o) => { o.result = answer; }) });
});

test('without --answer: the JSON object has no field answer_file and the run log no key answer_file (behavior kept)', () =>
  withClaude(async ({ ws, files, env, paths }) => {
    const log = files.file('kept.jsonl');
    const r = await ask(['--request', files.request(validRequest()), '--root', ws.root, '--json', '--log', log], { callPaths: counted(paths).callPaths, env });
    assert.equal(Object.hasOwn(JSON.parse(r.lines[0]), 'answer_file'), false);
    assert.equal(Object.hasOwn(JSON.parse(fs.readFileSync(log, 'utf8')), 'answer_file'), false);
  }));

// ---------------------------------------------------------------------------------------------
// The thinking level of Codex through ask

test('codex without --thinking: the effective argument list carries exactly one -c model_reasoning_effort="medium" directly before the last -; --thinking medium gives the same list, --thinking high replaces the level, and nothing else changes', () =>
  withCodex(async ({ rig, ws, files, env, paths }) => {
    const req = files.request(validRequest({ tool: 'codex' }));
    const plain = await ask(['--request', req, '--root', ws.root], { callPaths: counted(paths).callPaths, env });
    assert.equal(plain.exit, RESULT_STATES.approved);
    assert.ok(!plain.lines.some((line) => line.startsWith('thinking: ')), 'no line of a requested level without the option');
    const base = rig.standIn.readLog().at(-1).argv;
    assert.deepEqual(base.slice(-3), ['-c', 'model_reasoning_effort="medium"', '-'], 'the default level of a fresh thread');
    assert.equal(base.filter((arg) => arg.startsWith('model_reasoning_effort')).length, 1);
    for (const level of ['medium', 'high']) {
      const r = await ask(['--request', req, '--root', ws.root, '--thinking', level], { callPaths: counted(paths).callPaths, env });
      assert.equal(r.exit, RESULT_STATES.approved, level);
      const { argv } = rig.standIn.readLog().at(-1);
      const expected = [...base.slice(0, -3), '-c', `model_reasoning_effort="${level}"`, '-'];
      // the answer file of each call has its own fresh folder: compare without its value
      const at = argv.indexOf('-o');
      assertSameList([...argv.slice(0, at + 1), ...argv.slice(at + 2)], [...expected.slice(0, at + 1), ...expected.slice(at + 2)], `the argument list, ${level}`);
      assert.ok(r.lines.includes(`thinking: requested - ${level}`), 'the line of the requested level');
    }
  }));

test('codex --thinking: another value, an empty value, a doubled option and --session are exit 2, nothing starts', () =>
  withCodex(async ({ ws, files, env, paths }) => {
    const review = files.request(validRequest({ tool: 'codex' }));
    const plan = files.request(validRequest({ tool: 'codex', type: 'plan_discussion' }));
    const base = ['--root', ws.root];
    const cases = [
      [['--request', review, ...base, '--thinking', 'low'], '--thinking: for codex only medium or high'],
      [['--request', review, ...base, '--thinking', 'xhigh'], '--thinking: for codex only medium or high'],
      [['--request', review, ...base, '--thinking', 'Medium'], '--thinking: for codex only medium or high'],
      [['--request', review, ...base, '--thinking', ''], '--thinking: value is empty'],
      [['--request', review, ...base, '--thinking', 'medium', '--thinking', 'high'], '--thinking: given more than once'],
      [['--request', review, ...base, '--thinking', 'high', '--thinking', 'high'], '--thinking: given more than once'],
      [['--request', plan, ...base, '--thinking', 'high', '--session', '00000000-0000-4000-8000-000000000001'], '--thinking: only for a new session'],
    ];
    for (const [index, [args, reason]] of cases.entries()) {
      const c = counted(paths);
      const r = await ask(args, { callPaths: c.callPaths, env });
      assert.equal(r.exit, 2, `case ${index}`);
      assertSameList(r.lines, [ASK_USAGE, `usage error: ${reason}`], `case ${index}`);
      assert.equal(c.total() + c.starts(), 0, `case ${index}: nothing starts`);
    }
  }));

// ---------------------------------------------------------------------------------------------
// The thinking level of Claude Code through ask

const CLAUDE_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];
const CLAUDE_BASE_ARGS = ['-p', '--restricted', '--strict-mcp-config', '--tools', 'Read', '--model', 'claude-fable-5-2', '--output-format', 'json', '--max-turns', '20'];

test('claude without --thinking: the effective argument list is character for character the list of 0.2.0; each of the five levels adds --effort <level> and the line of the requested level', () =>
  withClaude(async ({ ws, files, env, paths, standIn }) => {
    const req = files.request(validRequest());
    const plain = await ask(['--request', req, '--root', ws.root], { callPaths: counted(paths).callPaths, env });
    assert.equal(plain.exit, RESULT_STATES.approved);
    assertSameList(standIn.readLog().argv, CLAUDE_BASE_ARGS, 'the list without --thinking');
    assert.ok(!plain.lines.some((line) => line.startsWith('thinking: ')), 'no line of a requested level without the option');
    for (const level of CLAUDE_LEVELS) {
      const r = await ask(['--request', req, '--root', ws.root, '--thinking', level], { callPaths: counted(paths).callPaths, env });
      assert.equal(r.exit, RESULT_STATES.approved, level);
      assertSameList(standIn.readLog().argv, [...CLAUDE_BASE_ARGS, '--effort', level], `the list with --thinking ${level}`);
      assert.ok(r.lines.includes(`thinking: requested - ${level}`), `${level}: the line of the requested level`);
    }
  }));

test('claude --thinking: a level outside the five, an empty value and --session are exit 2, nothing starts', () =>
  withClaude(async ({ ws, files, env, paths }) => {
    const review = files.request(validRequest());
    const plan = files.request(validRequest({ type: 'plan_discussion' }));
    const base = ['--root', ws.root];
    const only = '--thinking: for claude only low, medium, high, xhigh or max';
    const cases = [
      [['--request', review, ...base, '--thinking', 'quatsch'], only],
      [['--request', review, ...base, '--thinking', 'off'], only],
      [['--request', review, ...base, '--thinking', 'High'], only],
      [['--request', review, ...base, '--thinking', 'xhigh.'], only],
      [['--request', review, ...base, '--thinking', ''], '--thinking: value is empty'],
      [['--request', plan, ...base, '--thinking', 'high', '--session', 'session-from-round-one'], '--thinking: only for a new session'],
    ];
    for (const [index, [args, reason]] of cases.entries()) {
      for (const json of [false, true]) {
        const c = counted(paths);
        const r = await ask([...args, ...(json ? ['--json'] : [])], { callPaths: c.callPaths, env });
        assert.equal(r.exit, 2, `case ${index}, json ${json}`);
        assertSameList(r.lines, [ASK_USAGE, `usage error: ${reason}`], `case ${index}, json ${json}`);
        assert.equal(c.total() + c.starts(), 0, `case ${index}, json ${json}: nothing starts`);
      }
    }
  }));

test('callOptionsFor: --thinking with --route or --fallback is a usage error for claude only; codex and vibe with a route keep their level', () => {
  const common = { type: 'review', text: '{}', root: '/', env: {} };
  for (const option of ['--route', '--fallback']) {
    assert.deepEqual(callOptionsFor({ ...common, tool: 'claude', options: { [option]: 'x', '--thinking': 'high' } }), { ok: false, option: '--thinking', reason: 'for claude not with --route or --fallback' }, `claude ${option}`);
    const codex = callOptionsFor({ ...common, tool: 'codex', options: { [option]: 'x', '--thinking': 'high' } });
    assert.equal(codex.ok, true, `codex ${option}`);
    assert.equal(codex.call.thinking, 'high', `codex ${option}`);
    const vibe = callOptionsFor({ ...common, tool: 'vibe', options: { [option]: 'x', '--thinking': 'high' } });
    assert.equal(vibe.ok, true, `vibe ${option}`);
    assert.equal(vibe.call.thinking, 'high', `vibe ${option}`);
    assert.equal(callOptionsFor({ ...common, tool: 'claude', options: { [option]: 'x' } }).ok, true, `claude ${option} without --thinking`);
  }
  const plain = callOptionsFor({ ...common, tool: 'claude', options: { '--thinking': 'max' } });
  assert.equal(plain.ok, true);
  assert.equal(plain.call.thinking, 'max');
  assert.equal(Object.hasOwn(callOptionsFor({ ...common, tool: 'claude', options: {} }).call, 'thinking'), false, 'no thinking without the option');
});

// ---------------------------------------------------------------------------------------------
// The two thinking fields of Codex

/** The session file of the recording with `payload.effort` of its turn context set (or left out). */
const withEffort = (effort) => (lines) => {
  const context = lines.find((line) => line.type === 'turn_context');
  if (effort !== undefined) context.payload.effort = effort;
};

for (const [label, effort, args, requested, effective] of [
  ['--thinking high, the rollout names high', 'high', ['--thinking', 'high'], { state: 'observed', value: 'high' }, { state: 'observed', value: 'high' }],
  ['--thinking medium, the rollout names medium', 'medium', ['--thinking', 'medium'], { state: 'observed', value: 'medium' }, { state: 'observed', value: 'medium' }],
  ['--thinking high, the rollout names no effort (an echo of the request is no evidence)', undefined, ['--thinking', 'high'], { state: 'observed', value: 'high' }, { state: 'not_observed', value: null }],
  ['without --thinking, the rollout names high', 'high', [], { state: 'not_requested', value: null }, { state: 'observed', value: 'high' }],
  ['without --thinking, the rollout names no effort', undefined, [], { state: 'not_requested', value: null }, { state: 'not_observed', value: null }],
  ['--thinking high, the rollout names an empty effort', '', ['--thinking', 'high'], { state: 'observed', value: 'high' }, { state: 'not_observed', value: null }],
]) {
  test(`codex ${label}`, () =>
    withCodex(async ({ ws, files, env, paths }) => {
      const r = await ask(['--request', files.request(validRequest({ tool: 'codex' })), '--root', ws.root, ...args, '--json'], { callPaths: counted(paths).callPaths, env });
      const value = JSON.parse(r.lines[0]);
      assert.equal(value.state, 'approved');
      assertSameValue(value.run.thinking_requested, requested, 'thinking_requested');
      assertSameValue(value.run.thinking_effective, effective, 'thinking_effective');
    }, { session: withEffort(effort) }));
}

test('codex: a run whose evidence is not accepted gives no observed thinking_effective, also when the rollout names the level', () =>
  withCodex(async ({ ws, files, env, paths }) => {
    const seen = [];
    const codex = async (options) => {
      const result = await paths.codex(options);
      seen.push(result);
      return { ...result, state: 'error', exit: RESULT_STATES.error, verdict: null, reason: 'stand-in refusal' };
    };
    const value = JSON.parse((await ask(['--request', files.request(validRequest({ tool: 'codex' })), '--root', ws.root, '--thinking', 'high', '--json'], { callPaths: { codex }, env })).lines[0]);
    assert.equal(seen.length, 1, 'one call');
    assert.equal(seen[0].observations.thinking_effective, 'high', 'the condition of the case: the block read the level');
    assertSameValue(value.run.thinking_effective, { state: 'not_observed', value: null }, 'thinking_effective');
  }, { session: withEffort('high') }));

// ---------------------------------------------------------------------------------------------
// Which answer is the answer of this run

/** One call of ask with --answer and --log: the result, the bytes of the answer file (null: none) and the log entry. */
async function askWithAnswer({ ws, files, env, callPaths, tool, toolArgs = [], name }) {
  const target = files.file(`${name}.md`);
  const log = files.file(`${name}.jsonl`);
  const r = await ask(['--request', files.request(validRequest({ tool })), '--root', ws.root, ...toolArgs, '--answer', target, '--log', log], { callPaths, env });
  const [entry] = fs.readFileSync(log, 'utf8').split('\n').filter((line) => line !== '').map((line) => JSON.parse(line));
  return { r, bytes: fs.existsSync(target) ? fs.readFileSync(target) : null, entry };
}

/** Assert that no answer file was created: the line of no readable answer, `none` in the run log. */
function assertNoAnswerFile({ r, bytes, entry }, label) {
  assert.equal(bytes, null, `${label}: no answer file`);
  assert.ok(r.lines.includes(ANSWER_NONE), `${label}: the line of no readable answer`);
  assert.equal(entry.answer_file, 'none', `${label}: the run log`);
}

test('codex: an answer file that is not the final message of this run (also without a verdict line) is never written', () =>
  withCodex(async ({ ws, files, paths, rig }) => {
    // the case of tests/codex-call.test.mjs: the output carries the recorded final message, the
    // answer file an older text; then the same with an older text that has no verdict line
    const recorded = toLines(deriveEvents(() => {}));
    for (const [label, older, reason] of [
      ['older answer with a verdict', 'An older answer.\n\nVERDICT: APPROVED', 'answer file is not the final message of this run'],
      ['older answer without a verdict line', 'An older answer without a verdict line.', null],
    ]) {
      const run = await askWithAnswer({ ws, files, env: rig.env({ events: recorded, answer: older }), callPaths: counted(paths).callPaths, tool: 'codex', name: `older-${label.length}` });
      assert.equal(run.r.exit, RESULT_STATES.no_answer, label);
      if (reason !== null) assert.ok(run.r.lines.some((line) => line.includes(reason)), `${label}: the reason of the block`);
      assertNoAnswerFile(run, label);
    }
    // the answer of this run is still written (control)
    const own = await askWithAnswer({ ws, files, env: rig.env(), callPaths: counted(paths).callPaths, tool: 'codex', name: 'own' });
    assert.ok(own.bytes.equals(Buffer.from(FIXTURE_ANSWER, 'utf8')), 'the answer of this run');
  }));

test('codex: the answer of this run stays the answer of the run when the answer folder cannot be removed afterwards (behavior kept)', () =>
  withCodex(async ({ ws, files, env, rig }) => {
    const codex = createCodexCallPath({ resolve: () => ({ ok: true, ...codexProgram(), via: 'stand-in' }), wallClock: fixedWallClock, remove: () => {} });
    try {
      const run = await askWithAnswer({ ws, files, env, callPaths: { codex }, tool: 'codex', name: 'kept-folder' });
      assert.equal(run.r.exit, RESULT_STATES.error, 'the cleanup error');
      assert.ok(run.bytes !== null && run.bytes.equals(Buffer.from(FIXTURE_ANSWER, 'utf8')), 'the answer of this run is written');
    } finally {
      for (const entry of rig.standIn.readLog()) fs.rmSync(path.dirname(entry.argv[entry.argv.indexOf('-o') + 1]), { recursive: true, force: true });
    }
  }));

/** The Vibe stdout bytes of the recording: its answer text `text`, the request placeholder in the entry of the user, and `@BAD@` replaced by the byte 0xFF. */
function vibeBytesWithBadByte(text) {
  const entries = loadStdout();
  answerEntry(entries).content = [{ type: 'text', text }];
  requestEntry(entries).content = [{ type: 'text', text: REQUEST_PLACEHOLDER }];
  const raw = Buffer.from(JSON.stringify(entries), 'utf8');
  const at = raw.indexOf('@BAD@');
  return Buffer.concat([raw.subarray(0, at), Buffer.from([0xff]), raw.subarray(at + '@BAD@'.length)]);
}

for (const exit of [1, 0]) {
  test(`vibe: an output that is not valid UTF-8 gives no answer file, exit code of the guest ${exit}; the exit code of ask stays`, () =>
    withVibe(async ({ ws, files, env, paths }) => {
      const plain = await ask(['--request', files.request(validRequest({ tool: 'vibe' })), '--root', ws.root, '--model', TEST_MODEL], { callPaths: counted(paths).callPaths, env });
      const run = await askWithAnswer({ ws, files, env, callPaths: counted(paths).callPaths, tool: 'vibe', toolArgs: ['--model', TEST_MODEL], name: `bad-${exit}` });
      assert.equal(run.r.exit, plain.exit, 'the exit code without --answer');
      assert.equal(run.r.exit, exit === 0 ? RESULT_STATES.no_answer : RESULT_STATES.error, 'the exit code of the result');
      assertNoAnswerFile(run, `exit ${exit}`);
    }, { stdout: vibeBytesWithBadByte('A bad byte here: @BAD@.\n\nVERDICT: APPROVED'), exit }));
}

test('claude: a deadline reached directly after the evaluation keeps the evaluated answer of this run for the answer file', () =>
  withClaude(async ({ ws, files, env }) => {
    let versionRead = false;
    const claude = createClaudeCallPath({
      resolve: () => ({ ok: true, ...claudeProgram(), via: 'stand-in' }),
      readVersion: async () => {
        versionRead = true;
        return { ok: true, version: CLAUDE_VERSION };
      },
      // the clock stands still until the version was read, then the whole time limit has passed
      now: () => (versionRead ? Number.MAX_SAFE_INTEGER : 0),
    });
    const run = await askWithAnswer({ ws, files, env, callPaths: { claude }, tool: 'claude', name: 'claude-late' });
    assert.equal(run.r.exit, RESULT_STATES.error, 'the deadline');
    assert.ok(run.r.lines.some((line) => line.includes('time limit reached')), 'the reason');
    assert.ok(run.bytes !== null && run.bytes.equals(Buffer.from(loadRecording().result, 'utf8')), 'the evaluated answer is written');
    assert.equal(run.entry.answer_file, 'written');
  }));

test('vibe: a scratch folder that cannot be removed after the answer was assigned keeps that answer for the answer file', () =>
  withVibe(async ({ ws, files, env, paths }) => {
    const run = await askWithAnswer({ ws, files, env, callPaths: counted(paths).callPaths, tool: 'vibe', toolArgs: ['--model', TEST_MODEL], name: 'vibe-left' });
    assert.equal(run.r.exit, RESULT_STATES.error, 'the cleanup error');
    assert.ok(run.r.lines.some((line) => line.includes('scratch folder could not be removed')), 'the reason');
    assert.ok(run.bytes !== null && run.bytes.equals(Buffer.from(VIBE_VERDICT_ANSWER, 'utf8')), 'the assigned answer is written');
    assert.equal(run.entry.answer_file, 'written');
  }, { stdout: vibeStdoutWith(VIBE_VERDICT_ANSWER), remove: () => { throw new Error('stand-in: not removed'); } }));

test('claude: an answer with a lone surrogate cannot be written without loss and gives no answer file', () =>
  withClaude(async ({ ws, files, env, paths }) => {
    const run = await askWithAnswer({ ws, files, env, callPaths: counted(paths).callPaths, tool: 'claude', name: 'surrogate' });
    assertNoAnswerFile(run, 'lone surrogate');
  }, { output: derive((o) => { o.result = 'A lone surrogate: \uD800.\n\nVERDICT: APPROVED'; }) }));

test('answerTextOf: a text that is not lossless as UTF-8 (a lone high or low surrogate) is no answer; a surrogate pair is one', () => {
  for (const text of ['\uD800', 'a\uDC00b', 'end \uDBFF']) assert.equal(answerTextOf({ answer: text }), undefined, JSON.stringify(text));
  assert.equal(answerTextOf({ answer: 'pair 😀' }), 'pair 😀');
});

// ---------------------------------------------------------------------------------------------
// The binding to this run needs an output that is valid and complete

test('codex: an output cut at the 2 MiB limit, with an older finished message in the kept part and a later one behind it, gives no answer file; the exit code stays', () =>
  withCodex(async ({ ws, files, paths, rig }) => {
    const older = FIXTURE_ANSWER;
    const later = 'A later answer behind the limit.\n\nVERDICT: REVISE';
    // the kept part: the whole recorded turn with the older message as its final message, then one
    // padding line that ends exactly at the capture limit, so the kept part is readable JSON lines
    const kept = toLines(withFinalMessage(loadCodexEvents(), older));
    const pad = (n) => `${JSON.stringify({ type: 'item.completed', item: { id: 'pad', type: 'reasoning', text: 'z'.repeat(n) } })}\n`;
    const padding = pad(CODEX_STDOUT_LIMIT - Buffer.byteLength(kept) - Buffer.byteLength(pad(0)));
    const behind = toLines([{ type: 'item.completed', item: { id: 'late', type: 'agent_message', text: later } }, { type: 'turn.completed', usage: {} }]);
    assert.equal(Buffer.byteLength(kept + padding), CODEX_STDOUT_LIMIT, 'the condition of the case: the kept part ends at the limit with a whole line');
    const env = rig.env({ events: kept + padding + behind, answer: older });
    const plain = await ask(['--request', files.request(validRequest({ tool: 'codex' })), '--root', ws.root], { callPaths: counted(paths).callPaths, env });
    const run = await askWithAnswer({ ws, files, env, callPaths: counted(paths).callPaths, tool: 'codex', name: 'cut' });
    assert.equal(plain.exit, RESULT_STATES.no_answer, 'the exit code without --answer');
    assert.equal(run.r.exit, plain.exit, 'the exit code with --answer is the same');
    assert.ok(run.r.lines.some((line) => line.includes('the output is not complete')), 'the reason of the block');
    assertNoAnswerFile(run, 'cut output');
  }));

test('codex: a byte that is not UTF-8 inside the message on stdout gives no answer file, also when the answer file holds the replacement character; the exit code stays', () =>
  withCodex(async ({ ws, files, paths, rig }) => {
    const marker = '@BAD@';
    const message = `A bad byte here: ${marker}.\n\nVERDICT: APPROVED`;
    const raw = Buffer.from(toLines(withFinalMessage(loadCodexEvents(), message)), 'utf8');
    const at = raw.indexOf(marker);
    assert.ok(at !== -1 && raw.indexOf(marker, at + 1) === -1, 'the condition of the case: the marker once, in the message');
    const events = Buffer.concat([raw.subarray(0, at), Buffer.from([0xff]), raw.subarray(at + marker.length)]);
    // the answer file holds what a lossy decoding of the output shows: the replacement character
    const env = rig.env({ events, answer: message.replace(marker, '�') });
    const plain = await ask(['--request', files.request(validRequest({ tool: 'codex' })), '--root', ws.root], { callPaths: counted(paths).callPaths, env });
    const run = await askWithAnswer({ ws, files, env, callPaths: counted(paths).callPaths, tool: 'codex', name: 'bad-byte' });
    assert.equal(plain.exit, RESULT_STATES.no_answer, 'the exit code without --answer');
    assert.equal(run.r.exit, plain.exit, 'the exit code with --answer is the same');
    assert.ok(run.r.lines.some((line) => line.includes('output is not valid UTF-8')), 'the reason of the block');
    assertNoAnswerFile(run, 'bad byte');
  }));

test('codex: the result skipped (tool not reachable) carries answerOfRound false', async () => {
  const rig = makeCodexRig();
  try {
    const codex = createCodexCallPath({ resolve: () => ({ ok: false, reason: 'stand-in: tool not reachable' }), wallClock: fixedWallClock });
    const result = await codex(rig.options());
    assert.equal(result.state, 'skipped');
    assert.equal(Object.hasOwn(result, 'answerOfRound'), true, 'the field is on the result');
    assert.equal(result.answerOfRound, false);
  } finally {
    rig.cleanup();
  }
});

test('claude: thinking_requested is not_requested without --thinking and observed with it; thinking_effective stays not_supported; format 7', () =>
  withClaude(async ({ ws, files, env, paths }) => {
    const req = files.request(validRequest());
    const without = JSON.parse((await ask(['--request', req, '--root', ws.root, '--json'], { callPaths: counted(paths).callPaths, env })).lines[0]);
    assertSameValue([without.run.thinking_requested, without.run.thinking_effective], [{ state: 'not_requested', value: null }, { state: 'not_supported', value: null }], 'without --thinking');
    assert.equal(Object.hasOwn(without, 'thinking_requested'), false, 'no top-level field without --thinking');
    assert.equal(without.format_version, 7);
    const withLevel = JSON.parse((await ask(['--request', req, '--root', ws.root, '--thinking', 'high', '--json'], { callPaths: counted(paths).callPaths, env })).lines[0]);
    assertSameValue([withLevel.run.thinking_requested, withLevel.run.thinking_effective], [{ state: 'observed', value: 'high' }, { state: 'not_supported', value: null }], 'with --thinking high');
    assert.equal(withLevel.thinking_requested, 'high');
    assert.equal(withLevel.format_version, 7);
    assertSameList(Object.keys(withLevel.run), Object.keys(without.run), 'the same fields of the block run');
  }));
