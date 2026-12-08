// Format 5 of the output of `modelquorum ask`: the fields `tool`, `request_type` and `abort_reason` of
// the JSON output, the fields `request_type`, `session_id`, `reason` and `abort_reason` of the run log,
// the two schema files `docs/ask-output.schema.json` and `docs/run-log.schema.json`, and the order of
// the keys; and format 6: the request type `plain_question`, the state `answered` and `rubric_id` null. The building blocks are bound to call functions that return fixed results, and in the
// check against free text to the local stand-in program of Claude Code; no model tool is ever started.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RESULT_STATES } from '../protocol/contract.mjs';
import * as askModule from '../scripts/ask.mjs';
import { runPanel } from '../scripts/panel.mjs';
import { recordText } from '../scripts/version-record.mjs';
import { derive, makeStandIn as makeClaudeStandIn, standInCallPath as claudeStandInPath } from './claude-helpers.mjs';
import { assertSameList, assertSameValue, makeWorkspace, validProof, validRequest } from './helpers.mjs';

const { runAsk } = askModule;
const docs = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'docs');

const NOW = Date.parse('2026-12-01T08:00:00.000Z');
const randomBytes = (size) => Buffer.alloc(size, 7);

// ---------------------------------------------------------------------------------------------
// The values of format 5, written out from the specification (README.md, "Output (format 5)" and
// "Run log")

const TOOL_NAMES = Object.freeze(['claude', 'codex', 'vibe']);
const TYPE_NAMES = Object.freeze(['review', 'plan_discussion', 'second_opinion']);
/** The request types of format 6: the three above and `plain_question`. */
const ALL_TYPE_NAMES = Object.freeze([...TYPE_NAMES, 'plain_question']);
const STATE_NAMES = Object.freeze(['approved', 'revise', 'no_answer', 'error', 'skipped', 'answered']);
/** The reason of the state `answered`. */
const ANSWERED = 'answer read, no verdict requested';
const RUN_STATES = Object.freeze(['observed', 'not_observed', 'not_supported', 'not_requested']);
const ABORT_STATES = Object.freeze(['observed', 'not_observed']);
/** The field origin of format 7: its keys, states, tools and sources. */
const ORIGIN_KEY_NAMES = Object.freeze(['state', 'tool', 'session_id', 'source', 'host', 'host_label']);
const ORIGIN_STATE_NAMES = Object.freeze(['observed', 'given', 'unknown']);
const ORIGIN_TOOL_NAMES = Object.freeze(['claude', 'codex', 'vibe']);
const ORIGIN_SOURCE_NAMES = Object.freeze([null, 'option', 'CLAUDE_CODE_SESSION_ID', 'CODEX_THREAD_ID', 'handoff:option', 'handoff:CLAUDE_CODE_SESSION_ID', 'handoff:CODEX_THREAD_ID']);
const RUN_KEY_NAMES = Object.freeze(['started_at', 'ended_at', 'call_duration_ms', 'guest_duration_ms', 'model_requested', 'model_reported', 'route_provider', 'model_provider', 'thinking_requested', 'thinking_effective', 'input_tokens', 'output_tokens', 'cached_input_tokens', 'cache_creation_input_tokens']);

/** The fixed abort texts the product sets itself (`tools/codex/proof.mjs`, `tools/claude/proof.mjs`, `tools/vibe/proof.mjs`). */
const PRODUCT_TEXTS = Object.freeze([
  'turn did not complete',
  'more than one turn completed',
  'terminal_reason has an unexpected type',
  'stop_reason has an unexpected type',
  'subtype has an unexpected type',
  'outcome has an unexpected type',
]);

/** The keys of the JSON output in their order; the optional ones in brackets of the list below. */
const JSON_REQUIRED = Object.freeze(['state', 'exit_code', 'verdict', 'reason', 'proof', 'findings', 'session_id', 'origin', 'tool', 'request_type', 'abort_reason', 'format_version', 'rubric_id', 'run']);
const JSON_OPTIONAL = Object.freeze(['thinking_requested', 'answer_file', 'route']);
const JSON_RUN = Object.freeze(['id', ...RUN_KEY_NAMES]);
const ROUTE_KEYS = Object.freeze(['id', 'tool', 'model', 'data_class']);

/** The keys of a line of the run log in their order. */
const LOG_REQUIRED = Object.freeze(['time', 'tool', 'version', 'model', 'duration_ms', 'tokens', 'state', 'findings', 'format_version', 'rubric_id', 'run_id', 'run', 'request_type', 'session_id', 'origin', 'reason', 'abort_reason']);
const LOG_OPTIONAL = Object.freeze(['answer_file', 'route', 'panel']);
const PANEL_KEYS = Object.freeze(['id', 'seat', 'round']);

/** The order of the keys of the JSON output and of a log line, with the optional keys a run carries. */
const jsonOrder = ({ thinking = false, answer = false, route = false } = {}) => ['state', 'exit_code', 'verdict', 'reason', 'proof', 'findings', 'session_id', 'origin', ...(thinking ? ['thinking_requested'] : []), ...(answer ? ['answer_file'] : []), ...(route ? ['route'] : []), 'tool', 'request_type', 'abort_reason', 'format_version', 'rubric_id', 'run'];
const logOrder = ({ answer = false, route = false, panel = false } = {}) => ['time', 'tool', 'version', 'model', 'duration_ms', 'tokens', 'state', 'findings', ...(answer ? ['answer_file'] : []), 'format_version', 'rubric_id', 'run_id', 'run', 'request_type', 'session_id', 'origin', 'reason', 'abort_reason', ...(route ? ['route'] : []), ...(panel ? ['panel'] : [])];

const observed = (value) => ({ state: 'observed', value });
const NOT_OBSERVED = Object.freeze({ state: 'not_observed', value: null });

// ---------------------------------------------------------------------------------------------
// Rig: a workspace, a folder for request files and logs outside it, and one call of `ask`

const FINDINGS = () => ({ status: 'ok', items: [], discarded: [], notes: [], open_items: [] });
const verdictOf = (state) => (state === 'approved' ? 'APPROVED' : state === 'revise' ? 'REVISE' : null);

/** A result of a building block with a proof record that passes the protocol check. */
const provenResult = (state, reason, tool = 'claude') => ({ state, exit: RESULT_STATES[state], verdict: verdictOf(state), reason, started: true, proof: validProof({ tool }), findings: FINDINGS() });

/** The reason `checkAnswer` gives for a record whose `abort_reason` is not null. */
const CUT_SHORT = 'proof field "abort_reason": the run was cut short or the field is invalid';

/** A result whose record carries `abort_reason` with `value`: the block refused it, so it is not proven. */
const cutShortResult = (value) => ({ state: 'no_answer', exit: RESULT_STATES.no_answer, verdict: null, reason: CUT_SHORT, started: true, proof: validProof({ abort_reason: value }), findings: FINDINGS() });

function makeRig() {
  const ws = makeWorkspace();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-format5-'));
  let n = 0;
  const next = (name) => {
    n += 1;
    return path.join(dir, `${n}-${name}`);
  };
  return {
    ws,
    dir,
    next,
    request(content) {
      const file = next('request.json');
      fs.writeFileSync(file, JSON.stringify(content));
      return file;
    },
    cleanup() {
      fs.rmSync(dir, { recursive: true, force: true });
      ws.cleanup();
    },
  };
}

const withRig = (fn) => async () => {
  const rig = makeRig();
  try {
    await fn(rig);
  } finally {
    rig.cleanup();
  }
};

/**
 * One call of `ask` with `--json` and `--log`: the JSON text and object of stdout, the one line of the
 * run log as text and object. `call` is the result the call function returns (or a function that
 * returns or throws); `noCall: true` binds no call function for the tool.
 */
async function askOnce(rig, { tool = 'claude', request, call, extra = [], noCall = false, callPaths: given, env = {}, installedVersion, hostSource } = {}) {
  const requestFile = rig.request(request ?? validRequest({ tool }));
  const log = rig.next('runs.jsonl');
  const lines = [];
  const errors = [];
  let calls = 0;
  const callPaths = given ?? (noCall ? {} : { [tool]: async () => { calls += 1; return typeof call === 'function' ? call() : structuredClone(call); } });
  const exit = await runAsk({ args: ['--request', requestFile, '--root', rig.ws.root, '--json', '--log', log, ...extra], callPaths, env, print: (line) => lines.push(line), printError: (line) => errors.push(line), now: () => NOW, randomBytes, ...(installedVersion ? { installedVersion } : {}), ...(hostSource ? { hostSource } : {}) });
  assert.equal(lines.length, 1, 'stdout is one JSON object');
  const logText = fs.readFileSync(log, 'utf8');
  const logLines = logText.split('\n');
  assert.equal(logLines.length, 2, 'one log line and its line ending');
  return { exit, calls, jsonText: lines[0], json: JSON.parse(lines[0]), logText, logLine: logLines[0], entry: JSON.parse(logLines[0]) };
}

// ---------------------------------------------------------------------------------------------
// Test 1: every result state, a call that throws, no call function

const STATE_CASES = [
  ['approved', { call: provenResult('approved', 'verdict line found') }, { state: 'approved', reason: 'verdict line found', session: 'session-under-test', abort: observed(null) }],
  ['revise', { call: provenResult('revise', 'verdict line found') }, { state: 'revise', reason: 'verdict line found', session: 'session-under-test', abort: observed(null) }],
  ['no_answer with the reason of a readable answer without a verdict', { call: provenResult('no_answer', 'no verdict line') }, { state: 'no_answer', reason: 'no verdict line', session: 'session-under-test', abort: observed(null) }],
  ['error with a record that is not proven', { call: { state: 'error', exit: RESULT_STATES.error, verdict: null, reason: 'non-zero exit code 1', started: true, proof: validProof({ exit_code: 1 }) } }, { state: 'error', reason: 'non-zero exit code 1', session: null, abort: NOT_OBSERVED }],
  ['skipped', { call: { state: 'skipped', exit: RESULT_STATES.skipped, verdict: null, reason: 'stand-in skipped', started: false } }, { state: 'skipped', reason: 'stand-in skipped', session: null, abort: NOT_OBSERVED }],
  ['the call throws', { call: () => { throw new Error('stand-in failure'); } }, { state: 'error', reason: 'call gave no result state', session: null, abort: NOT_OBSERVED }],
  ['no call function', { noCall: true }, { state: 'error', reason: 'call gave no result state', session: null, abort: NOT_OBSERVED }],
];

for (const [label, input, expected] of STATE_CASES) {
  test(`format 5, ${label}: the JSON output carries tool, request_type and abort_reason, the log line request_type, session_id, reason and abort_reason`, withRig(async (rig) => {
    const r = await askOnce(rig, input);
    assert.equal(r.exit, RESULT_STATES[expected.state]);
    assert.equal(r.json.state, expected.state);
    assert.equal(r.json.tool, 'claude');
    assert.equal(r.json.request_type, 'review');
    assertSameValue(r.json.abort_reason, expected.abort, 'json abort_reason');
    assert.equal(r.json.reason, expected.reason);
    assert.equal(r.json.session_id, expected.session);
    assert.equal(r.entry.request_type, 'review');
    assert.equal(r.entry.session_id, expected.session);
    assert.equal(r.entry.reason, expected.reason);
    assertSameValue(r.entry.abort_reason, expected.abort, 'log abort_reason');
  }));
}

test('format 5: request_type is the type of the request for each of the three types and each tool, in both outputs', withRig(async (rig) => {
  for (const tool of TOOL_NAMES) {
    for (const type of TYPE_NAMES) {
      const r = await askOnce(rig, { tool, request: validRequest({ tool, type }), call: provenResult('approved', 'verdict line found', tool) });
      assert.equal(r.json.tool, tool, `${tool} ${type}`);
      assert.equal(r.entry.tool, tool, `${tool} ${type}`);
      assert.equal(r.json.request_type, type, `${tool} ${type}`);
      assert.equal(r.entry.request_type, type, `${tool} ${type}`);
    }
  }
}));

test('format 5: a request of an unknown type (or a type that is not text) that reaches the building block gives request_type null', withRig(async (rig) => {
  for (const type of ['unknown_kind', 42]) {
    const r = await askOnce(rig, { request: validRequest({ type }), call: { state: 'error', exit: RESULT_STATES.error, verdict: null, reason: 'request refused: type: unknown request type', started: false } });
    assert.equal(r.calls, 1, 'the request reached the building block');
    assert.equal(r.json.request_type, null);
    assert.equal(r.entry.request_type, null);
    assert.equal(r.json.tool, 'claude');
  }
}));

// ---------------------------------------------------------------------------------------------
// Test 2: abort_reason

test('format 5: the fixed abort texts of the product are one frozen list in scripts/ask.mjs, equal to the list written out here', () => {
  assert.ok(Array.isArray(askModule.ABORT_TEXTS), 'ABORT_TEXTS is exported');
  assert.ok(Object.isFrozen(askModule.ABORT_TEXTS), 'ABORT_TEXTS is frozen');
  assertSameList([...askModule.ABORT_TEXTS], [...PRODUCT_TEXTS], 'the fixed abort texts');
});

const ID_64 = `m${'a'.repeat(62)}9`;
const ID_65 = `m${'a'.repeat(63)}9`;

const ABORT_TAKEN = ['max_turns', ...PRODUCT_TEXTS, ID_64, 'a', 'x_1'];
const ABORT_REFUSED = [
  ['an identifier of 65 characters', ID_65],
  ['a text with a space', 'max turns'],
  ['a text with a capital letter', 'Max_turns'],
  ['an empty text', ''],
  ['a text with a line feed at the end', 'max_turns\n'],
  ['a text with a control character', 'max\u0007turns'],
  ['a text with NUL', 'max\u0000turns'],
  ['a text that starts with a digit', '1max'],
  ['a text that starts with an underscore', '_max'],
  ['a text with a hyphen', 'max-turns'],
  ['a fixed text with a different letter case', 'Turn did not complete'],
  ['a number', 42],
  ['a boolean', true],
  ['an object', { code: 'max_turns' }],
];

test('format 5: a record that is not proven with an abort code in code form gives abort_reason observed with the text, in both outputs', withRig(async (rig) => {
  assert.equal(ID_64.length, 64);
  for (const value of ABORT_TAKEN) {
    const r = await askOnce(rig, { call: cutShortResult(value) });
    assert.equal(r.json.state, 'no_answer');
    assertSameValue(r.json.abort_reason, observed(value), `json, code of length ${value.length}`);
    assertSameValue(r.entry.abort_reason, observed(value), `log, code of length ${value.length}`);
    assert.equal(r.entry.session_id, null, 'a record that is not proven gives no session id');
  }
}));

for (const [label, value] of ABORT_REFUSED) {
  test(`format 5: abort_reason as ${label} gives not_observed in both outputs`, withRig(async (rig) => {
    assert.equal(ID_65.length, 65);
    const r = await askOnce(rig, { call: cutShortResult(value) });
    assertSameValue(r.json.abort_reason, NOT_OBSERVED, 'json');
    assertSameValue(r.entry.abort_reason, NOT_OBSERVED, 'log');
  }));
}

test('format 5: a record that is not proven with abort_reason null, and a record without the field, give not_observed', withRig(async (rig) => {
  const withNull = await askOnce(rig, { call: { state: 'error', exit: RESULT_STATES.error, verdict: null, reason: 'non-zero exit code 1', started: true, proof: validProof({ exit_code: 1, abort_reason: null }) } });
  assertSameValue(withNull.json.abort_reason, NOT_OBSERVED, 'json, null');
  assertSameValue(withNull.entry.abort_reason, NOT_OBSERVED, 'log, null');
  const proof = validProof();
  delete proof.abort_reason;
  const without = await askOnce(rig, { call: { state: 'no_answer', exit: RESULT_STATES.no_answer, verdict: null, reason: 'proof field "abort_reason" missing', started: true, proof } });
  assertSameValue(without.json.abort_reason, NOT_OBSERVED, 'json, missing');
  assertSameValue(without.entry.abort_reason, NOT_OBSERVED, 'log, missing');
}));

/** A short sentence that stands in the answer of the stand-in and in its abort field. */
const MARKER = 'marker answer text';

/** One call of `ask` at the Claude stand-in, with the output `output`. */
async function askClaudeStandIn(rig, output) {
  const standIn = makeClaudeStandIn();
  try {
    return await askOnce(rig, { callPaths: { claude: claudeStandInPath() }, env: standIn.env({ output }) });
  } finally {
    standIn.cleanup();
  }
}

test('format 5: the stand-in of Claude Code reports max_turns as terminal_reason; both outputs carry it as observed', withRig(async (rig) => {
  const r = await askClaudeStandIn(rig, derive((o) => { o.terminal_reason = 'max_turns'; }));
  assert.equal(r.json.state, 'no_answer');
  assertSameValue(r.json.abort_reason, observed('max_turns'), 'json');
  assertSameValue(r.entry.abort_reason, observed('max_turns'), 'log');
}));

test('format 5, check against free text: the stand-in reports the sentence of its answer as abort reason; the sentence is in no line of the run log and not in abort_reason of the JSON output', withRig(async (rig) => {
  const r = await askClaudeStandIn(rig, derive((o) => { o.terminal_reason = MARKER; o.result = `${MARKER}\n\nVERDICT: APPROVED`; }));
  // The stand-in did report it: the proof record of the JSON output shows the field as the block
  // returned it (unchanged by format 5).
  assert.ok(r.json.proof !== null && r.json.proof.abort_reason === MARKER, 'the proof record carries the reported text');
  assertSameValue(r.json.abort_reason, NOT_OBSERVED, 'json abort_reason');
  assert.ok(!JSON.stringify(r.json.abort_reason).includes(MARKER), 'json abort_reason without the sentence');
  assert.ok(!r.logText.includes(MARKER), 'the run log without the sentence');
  assert.ok(!r.logText.includes('marker'), 'the run log without a part of the sentence');
}));

// ---------------------------------------------------------------------------------------------
// Test 3: session_id in the run log

test('format 5: session_id of the log line is the id of a proven record, and null for a record that is not proven but carries an id', withRig(async (rig) => {
  const proven = await askOnce(rig, { call: provenResult('approved', 'verdict line found') });
  assert.equal(proven.entry.session_id, 'session-under-test');
  assert.equal(proven.entry.session_id, proven.json.session_id);
  const notProven = await askOnce(rig, { call: { state: 'error', exit: RESULT_STATES.error, verdict: null, reason: 'non-zero exit code 1', started: true, proof: validProof({ exit_code: 1, session_id: 'session-not-proven' }) } });
  assert.equal(notProven.json.proof.session_id, 'session-not-proven', 'the record carries an id');
  assert.equal(notProven.entry.session_id, null);
  assert.equal(notProven.json.session_id, null);
  const cutShort = await askOnce(rig, { call: cutShortResult('max_turns') });
  assert.equal(cutShort.entry.session_id, null);
}));

// ---------------------------------------------------------------------------------------------
// Runs through a route and seats of `panel`

const PLAIN_ROUTE = Object.freeze({ id: 'plain', tool: 'claude', model: 'plain-model', data_class: 'public' });
const INSTALLED = '0.0.0-test';

/** The arguments of a call through the route `plain`, with its routes file and a fitting record. */
function routeArgs(rig) {
  const routes = rig.next('routes.json');
  fs.writeFileSync(routes, JSON.stringify({ routes: [PLAIN_ROUTE] }));
  const state = rig.next('state.json');
  fs.writeFileSync(state, recordText({}, { plain: { tool: 'claude', address: null, model_requested: PLAIN_ROUTE.model, model_observed: 'model-under-test', version: INSTALLED, checked: '2026-12-01' } }));
  return ['--route', 'plain', '--routes', routes, '--state', state];
}

const installedVersion = async () => ({ ok: true, version: INSTALLED });

async function askThroughRoute(rig) {
  const r = await askOnce(rig, { call: provenResult('approved', 'verdict line found'), extra: routeArgs(rig), installedVersion });
  assert.equal(r.calls, 1, 'the call reached the building block');
  return r;
}

/** One panel with one seat of Claude Code; the seat file `a.ask.json` and the log line of the seat. */
async function panelSeat(rig) {
  const lineup = rig.next('lineup.json');
  fs.writeFileSync(lineup, JSON.stringify({ type: 'review', question: 'Is the change correct?', paths: ['a.txt'], mode: 'parallel', seats: [{ id: 'a', tool: 'claude', role: 'voting', model: 'model-a' }] }));
  const out = rig.next('out');
  const log = rig.next('panel.jsonl');
  const lines = [];
  const exit = await runPanel({ args: ['--request', lineup, '--root', rig.ws.root, '--out', out, '--log', log, '--round', '1', '--json'], callPaths: { claude: async () => provenResult('approved', 'verdict line found') }, env: {}, print: (line) => lines.push(line), printError: () => {}, now: () => NOW, randomBytes });
  assert.equal(exit, 0, 'the panel ran');
  const jsonText = fs.readFileSync(path.join(out, 'a.ask.json'), 'utf8').replace(/\n$/, '');
  const logLine = fs.readFileSync(log, 'utf8').split('\n')[0];
  return { jsonText, json: JSON.parse(jsonText), logLine, entry: JSON.parse(logLine) };
}

/**
 * Every output the tests above produce, and the optional fields: with `--thinking` (Vibe), with
 * `--answer`, through a route, and of a seat of `panel`. `json` and `log` are lists of `[label, text]`.
 */
async function allOutputs(rig) {
  const json = [];
  const log = [];
  const add = (label, r) => {
    json.push([label, r.jsonText]);
    log.push([label, r.logLine]);
  };
  for (const [label, input] of STATE_CASES) add(label, await askOnce(rig, input));
  for (const type of TYPE_NAMES) add(`type ${type}`, await askOnce(rig, { request: validRequest({ type }), call: provenResult('approved', 'verdict line found') }));
  add('unknown type', await askOnce(rig, { request: validRequest({ type: 'unknown_kind' }), call: { state: 'error', exit: RESULT_STATES.error, verdict: null, reason: 'request refused', started: false } }));
  add('abort code', await askOnce(rig, { call: cutShortResult('max_turns') }));
  add('thinking and answer', await askOnce(rig, { tool: 'vibe', call: { ...provenResult('approved', 'verdict line found', 'vibe'), answer: 'VERDICT: APPROVED' }, extra: ['--model', 'model-a', '--thinking', 'high', '--answer', rig.next('answer.md')] }));
  add('route', await askThroughRoute(rig));
  add('panel seat', await panelSeat(rig));
  for (const [label, input] of PLAIN_CASES) add(label, await askOnce(rig, input));
  // format 7: an observed origin with a host and a label, and a given one without a host
  const hostSource = () => '0123456789abcdef0123456789abcdef';
  add('origin observed', await askOnce(rig, { call: provenResult('approved', 'verdict line found'), env: { CLAUDE_CODE_SESSION_ID: 'claude-session-1', MODELQUORUM_HOST_LABEL: 'work laptop' }, hostSource }));
  add('origin given', await askOnce(rig, { call: provenResult('approved', 'verdict line found'), extra: ['--origin', 'vibe:vibe-session-2'] }));
  return { json, log };
}

/** A plain_question request for Claude Code without a path. */
const plainRequest = () => validRequest({ type: 'plain_question', paths: [] });

/** Calls of format 6 with a plain_question request: answered, no_answer with a findings list of the block, and answered with --answer. */
const PLAIN_CASES = [
  ['plain_question answered', { request: plainRequest(), call: { ...provenResult('answered', ANSWERED), findings: null } }],
  ['plain_question no_answer', { request: plainRequest(), call: provenResult('no_answer', 'answer is empty') }],
];

// ---------------------------------------------------------------------------------------------
// Test 5: the schema files against the outputs, without a validation library

const readSchema = (name) => JSON.parse(fs.readFileSync(path.join(docs, name), 'utf8'));

/** The node of a `$ref` within the same schema (`#/$defs/<name>`), or the node itself. */
function resolveNode(schema, node) {
  if (node === undefined || node === null || typeof node !== 'object' || node.$ref === undefined) return node;
  const prefix = '#/$defs/';
  assert.ok(typeof node.$ref === 'string' && node.$ref.startsWith(prefix), 'a reference within the schema');
  return resolveNode(schema, schema.$defs[node.$ref.slice(prefix.length)]);
}

/** True when `a` and `b` are lists of the same values, each once, in any order. */
function sameSet(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  if (new Set(a).size !== a.length || new Set(b).size !== b.length) return false;
  return a.every((value) => b.some((other) => Object.is(other, value)));
}

/**
 * The problems of the form of an object schema `node` against the expected required and optional keys:
 * the required list, the list of allowed keys, and `additionalProperties: false`.
 */
function objectProblems(schema, node, required, optional, where) {
  const problems = [];
  const object = resolveNode(schema, node);
  if (object === undefined || object === null || typeof object !== 'object') return [`${where}: missing`];
  if (!sameSet(object.required, [...required])) problems.push(`${where}: required list`);
  if (object.properties === null || typeof object.properties !== 'object' || !sameSet(Object.keys(object.properties), [...required, ...optional])) problems.push(`${where}: allowed keys`);
  if (object.additionalProperties !== false) problems.push(`${where}: additionalProperties`);
  return problems;
}

/** The problems of the enumeration `node.enum` (after the reference) against the expected values. */
function enumProblems(schema, node, expected, where) {
  const resolved = resolveNode(schema, node);
  return resolved !== undefined && resolved !== null && sameSet(resolved.enum, [...expected]) ? [] : [`${where}: enumeration`];
}

/** The type list of `node` (after the reference) as a sorted list. */
const typeList = (schema, node) => {
  const resolved = resolveNode(schema, node);
  return resolved === undefined || resolved === null ? [] : [].concat(resolved.type).sort();
};

/** The problems of the parts both schemas share: the enumerations, request_type, abort_reason, the block run, format_version. */
function sharedProblems(schema, runKeys) {
  const top = schema.properties ?? {};
  const problems = [];
  problems.push(...enumProblems(schema, top.state, STATE_NAMES, 'state'));
  problems.push(...enumProblems(schema, top.tool, TOOL_NAMES, 'tool'));
  problems.push(...enumProblems(schema, top.request_type, [...ALL_TYPE_NAMES, null], 'request_type'));
  if (!sameSet(typeList(schema, top.rubric_id), ['null', 'string'])) problems.push('rubric_id: type');
  if (!sameSet(typeList(schema, top.request_type), ['null', 'string'])) problems.push('request_type: type');
  problems.push(...objectProblems(schema, top.abort_reason, ['state', 'value'], [], 'abort_reason'));
  const abort = resolveNode(schema, top.abort_reason) ?? {};
  problems.push(...enumProblems(schema, abort.properties?.state, ABORT_STATES, 'abort_reason.state'));
  if (!sameSet(typeList(schema, abort.properties?.value), ['null', 'string'])) problems.push('abort_reason.value: type');
  problems.push(...objectProblems(schema, top.run, runKeys, [], 'run'));
  const run = resolveNode(schema, top.run) ?? {};
  for (const key of RUN_KEY_NAMES) {
    problems.push(...objectProblems(schema, run.properties?.[key], ['state', 'value'], [], `run.${key}`));
    problems.push(...enumProblems(schema, resolveNode(schema, run.properties?.[key])?.properties?.state, RUN_STATES, `run.${key}.state`));
  }
  problems.push(...objectProblems(schema, top.origin, ORIGIN_KEY_NAMES, [], 'origin'));
  const origin = resolveNode(schema, top.origin) ?? {};
  problems.push(...enumProblems(schema, origin.properties?.state, ORIGIN_STATE_NAMES, 'origin.state'));
  problems.push(...enumProblems(schema, origin.properties?.tool, [...ORIGIN_TOOL_NAMES, null], 'origin.tool'));
  problems.push(...enumProblems(schema, origin.properties?.source, ORIGIN_SOURCE_NAMES, 'origin.source'));
  for (const key of ['session_id', 'host', 'host_label']) {
    if (!sameSet(typeList(schema, origin.properties?.[key]), ['null', 'string'])) problems.push(`origin.${key}: type`);
  }
  if (top.format_version?.const !== askModule.FORMAT_VERSION) problems.push('format_version');
  return problems;
}

/** The problems of the form of `docs/ask-output.schema.json`. */
function outputSchemaProblems(schema) {
  const problems = objectProblems(schema, schema, JSON_REQUIRED, JSON_OPTIONAL, 'top level');
  problems.push(...sharedProblems(schema, JSON_RUN));
  problems.push(...objectProblems(schema, schema.properties?.route, ROUTE_KEYS, [], 'route'));
  return problems;
}

/** The problems of the form of `docs/run-log.schema.json`. */
function logSchemaProblems(schema) {
  const problems = objectProblems(schema, schema, LOG_REQUIRED, LOG_OPTIONAL, 'top level');
  problems.push(...sharedProblems(schema, RUN_KEY_NAMES));
  problems.push(...objectProblems(schema, schema.properties?.panel, PANEL_KEYS, [], 'panel'));
  return problems;
}

const KNOWN_KEYWORDS = new Set(['$schema', '$id', '$defs', 'title', 'description', '$ref', 'type', 'enum', 'const', 'required', 'properties', 'additionalProperties', 'pattern']);

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const TYPE_TESTS = Object.freeze({
  null: (value) => value === null,
  object: isObject,
  array: (value) => Array.isArray(value),
  string: (value) => typeof value === 'string',
  number: (value) => typeof value === 'number' && Number.isFinite(value),
  integer: (value) => Number.isInteger(value),
  boolean: (value) => typeof value === 'boolean',
});

/**
 * A small validator for the keywords the two schemas use: every required key present, no key outside
 * `properties` where `additionalProperties` is false, the type of every value (also null), every value
 * of an enumeration in it, `const` and `pattern`. A keyword it does not know is a problem of its own,
 * so a keyword is never passed over. Returns the problems by place, never a value.
 */
function validate(schema, node, value, where = '$', problems = []) {
  for (const key of Object.keys(node)) if (!KNOWN_KEYWORDS.has(key)) problems.push(`${where}: unknown keyword ${key}`);
  if (node.$ref !== undefined) return validate(schema, resolveNode(schema, node), value, where, problems);
  if (node.type !== undefined) {
    const types = [].concat(node.type);
    if (!types.every((type) => Object.hasOwn(TYPE_TESTS, type))) problems.push(`${where}: unknown type`);
    else if (!types.some((type) => TYPE_TESTS[type](value))) problems.push(`${where}: type`);
  }
  if (node.enum !== undefined && !node.enum.some((entry) => Object.is(entry, value))) problems.push(`${where}: enumeration`);
  if (Object.hasOwn(node, 'const') && !Object.is(node.const, value)) problems.push(`${where}: const`);
  if (node.pattern !== undefined && typeof value === 'string' && !new RegExp(node.pattern, 'u').test(value)) problems.push(`${where}: pattern`);
  if (isObject(value)) {
    for (const key of node.required ?? []) if (!Object.hasOwn(value, key)) problems.push(`${where}.${key}: missing`);
    for (const key of Object.keys(value)) {
      if (isObject(node.properties) && Object.hasOwn(node.properties, key)) validate(schema, node.properties[key], value[key], `${where}.${key}`, problems);
      else if (node.additionalProperties === false) problems.push(`${where}.${key}: not allowed`);
    }
  }
  return problems;
}

test('format 7: docs/ask-output.schema.json names the required and the allowed keys of the JSON output, the enumerations, the four states and the field origin, format_version 7', () => {
  const schema = readSchema('ask-output.schema.json');
  assertSameList(outputSchemaProblems(schema), [], 'problems of the form');
  assert.equal(schema.$id, 'https://modelquorum.invalid/ask-output.schema.json');
  assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema');
  assert.equal(schema.additionalProperties, false);
  assert.equal(schema.properties.run.additionalProperties, false);
  assert.equal(schema.properties.format_version.const, askModule.FORMAT_VERSION);
  assert.equal(askModule.FORMAT_VERSION, 7);
  assert.equal(Object.hasOwn(schema.properties, 'panel'), false, 'no field panel');
});

test('format 7: docs/run-log.schema.json names the required and the allowed keys of a log line, the enumerations, the four states and the field origin, format_version 7', () => {
  const schema = readSchema('run-log.schema.json');
  assertSameList(logSchemaProblems(schema), [], 'problems of the form');
  assert.equal(schema.$id, 'https://modelquorum.invalid/run-log.schema.json');
  assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema');
  assert.equal(schema.additionalProperties, false);
  assert.equal(schema.properties.run.additionalProperties, false);
  assert.equal(schema.properties.format_version.const, askModule.FORMAT_VERSION);
  assert.equal(Object.hasOwn(schema.properties, 'thinking_requested'), false, 'no field thinking_requested at the top level');
});

test('format 5: both schemas say in the description of abort_reason that an abort code is reported, not proven, and that observed with null presupposes a proven record', () => {
  for (const name of ['ask-output.schema.json', 'run-log.schema.json']) {
    const schema = readSchema(name);
    const description = resolveNode(schema, schema.properties.abort_reason).description;
    assert.ok(typeof description === 'string' && description.includes('An abort code is reported, not proven; observed with null presupposes a proven record.'), name);
  }
});

test('format 5: every output of the runs above, with and without each optional field (also through a route and of a seat of panel), passes its schema', withRig(async (rig) => {
  const outputSchema = readSchema('ask-output.schema.json');
  const logSchema = readSchema('run-log.schema.json');
  const { json, log } = await allOutputs(rig);
  const seen = { json: new Set(), log: new Set() };
  for (const [label, text] of json) {
    const value = JSON.parse(text);
    for (const key of Object.keys(value)) seen.json.add(key);
    assertSameList(validate(outputSchema, outputSchema, value), [], `JSON output, ${label}`);
  }
  for (const [label, text] of log) {
    const value = JSON.parse(text);
    for (const key of Object.keys(value)) seen.log.add(key);
    assertSameList(validate(logSchema, logSchema, value), [], `log line, ${label}`);
  }
  // each optional field occurs in at least one output
  for (const key of JSON_OPTIONAL) assert.ok(seen.json.has(key), `JSON output with ${key}`);
  for (const key of LOG_OPTIONAL) assert.ok(seen.log.has(key), `log line with ${key}`);
}));

test('format 5, checks against changed copies of the schemas: an empty required list, another type for request_type or a missing state make the checks fail', withRig(async (rig) => {
  const { json, log } = await allOutputs(rig);
  const sample = { output: JSON.parse(json[0][1]), log: JSON.parse(log[0][1]) };
  for (const [name, problemsOf, value] of [['ask-output.schema.json', outputSchemaProblems, sample.output], ['run-log.schema.json', logSchemaProblems, sample.log]]) {
    const base = readSchema(name);
    assertSameList(problemsOf(base), [], `${name} as it is`);
    assertSameList(validate(base, base, value), [], `${name} takes the output as it is`);

    const emptyRequired = structuredClone(base);
    emptyRequired.required = [];
    assert.ok(problemsOf(emptyRequired).length > 0, `${name} with an empty required list`);

    const otherType = structuredClone(base);
    otherType.properties.request_type.type = 'integer';
    assert.ok(problemsOf(otherType).length > 0, `${name} with type integer for request_type`);
    assert.ok(validate(otherType, otherType, value).length > 0, `${name} with type integer for request_type refuses the output`);

    for (const state of RUN_STATES) {
      const missingState = structuredClone(base);
      const runValue = missingState.$defs.runValue;
      runValue.properties.state.enum = runValue.properties.state.enum.filter((entry) => entry !== state);
      assert.ok(problemsOf(missingState).length > 0, `${name} without the state ${state}`);
    }
    const missingAbortState = structuredClone(base);
    missingAbortState.$defs.abortReason.properties.state.enum = ['observed'];
    assert.ok(problemsOf(missingAbortState).length > 0, `${name} without the state not_observed of abort_reason`);
    const otherVersion = structuredClone(base);
    otherVersion.properties.format_version.const = 4;
    assert.ok(problemsOf(otherVersion).length > 0, `${name} with format_version 4`);
    assert.ok(validate(otherVersion, otherVersion, value).length > 0, `${name} with format_version 4 refuses the output`);
  }
}));

// ---------------------------------------------------------------------------------------------
// Test 5a: the order of the keys in the serialized text

/** The keys of the top level of a serialized JSON object, in the order of the text (JSON.parse keeps it for keys that are not array indexes). */
const keysOf = (text) => Object.keys(JSON.parse(text));

test('format 5: the order of the keys of the JSON output is the order of format 5, without and with the optional fields and through a route', withRig(async (rig) => {
  const plain = await askOnce(rig, { call: provenResult('approved', 'verdict line found') });
  assertSameList(keysOf(plain.jsonText), jsonOrder(), 'JSON output');
  assertSameList(Object.keys(JSON.parse(plain.jsonText).run), [...JSON_RUN], 'the block run');
  assertSameList(Object.keys(JSON.parse(plain.jsonText).abort_reason), ['state', 'value'], 'abort_reason');
  const options = await askOnce(rig, { tool: 'vibe', call: { ...provenResult('approved', 'verdict line found', 'vibe'), answer: 'VERDICT: APPROVED' }, extra: ['--model', 'model-a', '--thinking', 'high', '--answer', rig.next('answer.md')] });
  assertSameList(keysOf(options.jsonText), jsonOrder({ thinking: true, answer: true }), 'JSON output with --thinking and --answer');
  const route = await askThroughRoute(rig);
  assertSameList(keysOf(route.jsonText), jsonOrder({ route: true }), 'JSON output through a route');
  // the three new fields directly before format_version, in the text itself
  assert.ok(plain.jsonText.includes(',"tool":"claude","request_type":"review","abort_reason":{"state":"observed","value":null},"format_version":7,'), 'the text of the three fields');
}));

test('format 5: the order of the keys of a log line is the order of format 5, without and with the optional fields, through a route and for a seat of panel', withRig(async (rig) => {
  const plain = await askOnce(rig, { call: provenResult('approved', 'verdict line found') });
  assertSameList(keysOf(plain.logLine), logOrder(), 'log line');
  assertSameList(Object.keys(JSON.parse(plain.logLine).run), [...RUN_KEY_NAMES], 'the block run');
  const answer = await askOnce(rig, { tool: 'vibe', call: { ...provenResult('approved', 'verdict line found', 'vibe'), answer: 'VERDICT: APPROVED' }, extra: ['--model', 'model-a', '--answer', rig.next('answer.md')] });
  assertSameList(keysOf(answer.logLine), logOrder({ answer: true }), 'log line with --answer');
  const route = await askThroughRoute(rig);
  assertSameList(keysOf(route.logLine), logOrder({ route: true }), 'log line through a route');
  const seat = await panelSeat(rig);
  // a seat of panel always writes its answer file (`--answer` of the seat)
  assertSameList(keysOf(seat.logLine), logOrder({ answer: true, panel: true }), 'log line of a seat of panel');
  assertSameList(keysOf(seat.jsonText), jsonOrder({ answer: true }), 'the seat file a.ask.json');
  // the four fields of format 5 directly after run, with origin of format 7 after session_id, in the text itself
  assert.ok(plain.logLine.endsWith('},"request_type":"review","session_id":"session-under-test","origin":{"state":"unknown","tool":null,"session_id":null,"source":null,"host":null,"host_label":null},"reason":"verdict line found","abort_reason":{"state":"observed","value":null}}'), 'the text of the four fields and origin');
}));

// ---------------------------------------------------------------------------------------------
// Format 6: plain_question

test('format 6, plain_question answered: state answered, exit code 16, verdict, findings and rubric_id null in the JSON output and the log line; the record is proven; both pass their schema', withRig(async (rig) => {
  const r = await askOnce(rig, PLAIN_CASES[0][1]);
  assert.equal(r.exit, 16);
  assert.deepEqual([r.json.state, r.json.exit_code, r.json.verdict, r.json.findings, r.json.rubric_id, r.json.reason], ['answered', 16, null, null, null, ANSWERED]);
  assert.deepEqual([r.json.request_type, r.json.session_id, r.json.format_version], ['plain_question', 'session-under-test', 7]);
  assertSameValue(r.json.abort_reason, observed(null), 'json abort_reason');
  assert.deepEqual([r.entry.state, r.entry.findings, r.entry.rubric_id, r.entry.request_type, r.entry.session_id, r.entry.format_version, r.entry.reason], ['answered', null, null, 'plain_question', 'session-under-test', 7, ANSWERED]);
  assert.equal(r.entry.version, '0.0.0-test', 'a proven record');
  assertSameList(keysOf(r.jsonText), jsonOrder(), 'the order of the JSON output');
  assertSameList(keysOf(r.logLine), logOrder(), 'the order of the log line');
  assertSameList(validate(readSchema('ask-output.schema.json'), readSchema('ask-output.schema.json'), r.json), [], 'JSON output against its schema');
  assertSameList(validate(readSchema('run-log.schema.json'), readSchema('run-log.schema.json'), r.entry), [], 'log line against its schema');
}));

test('format 6, plain_question without answered: findings, verdict and rubric_id are null also when the block returned a findings list', withRig(async (rig) => {
  const r = await askOnce(rig, PLAIN_CASES[1][1]);
  assert.equal(r.exit, RESULT_STATES.no_answer);
  assert.deepEqual([r.json.state, r.json.verdict, r.json.findings, r.json.rubric_id], ['no_answer', null, null, null]);
  assert.deepEqual([r.entry.state, r.entry.findings, r.entry.rubric_id], ['no_answer', null, null]);
}));

test('format 6: the three other request types keep the rubric id and their findings list', withRig(async (rig) => {
  for (const type of TYPE_NAMES) {
    const r = await askOnce(rig, { request: validRequest({ type }), call: provenResult('revise', 'verdict line found') });
    assert.ok(/^sha256:[0-9a-f]{64}$/.test(r.json.rubric_id), type);
    assert.equal(r.entry.rubric_id, r.json.rubric_id, type);
    assert.ok(r.json.findings !== null, type);
    assertSameValue(r.entry.findings, { MUST: 0, SHOULD: 0, MAY: 0 }, type);
  }
}));
