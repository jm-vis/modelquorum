// The field `origin` of `ask` (format 7) and `panel` (format 3), the origin record of the Codex hook
// and the Vibe hook `tools/vibe/hooks/pretool-origin.mjs`. Every source of a device id is a function the
// test binds (`hostSource`, or `readFile` and `runFile` of `readMachineId`): no test reads the device id
// of this computer. The building blocks are bound to call functions that return fixed results; no model
// tool is ever started.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ASK_USAGE, FORMAT_VERSION, HANDOFF_FOLDER, runAsk } from '../scripts/ask.mjs';
import {
  checkOriginRecord,
  HOST_DOMAIN,
  hostFromSource,
  hostLabelOf,
  hostOf,
  LINUX_MACHINE_FILES,
  MACOS_IOREG,
  MACOS_IOREG_ARGS,
  NO_HOST_SOURCE,
  ORIGIN_ID,
  ORIGIN_OPTION_REASON,
  ORIGIN_RECORD_REASON,
  ORIGIN_SOURCES,
  originLine,
  originOf,
  parseOriginOption,
  parseOriginRecord,
  readMachineId,
  registryProgram,
  WINDOWS_MACHINE_KEY,
  WINDOWS_MACHINE_VALUE,
} from '../scripts/origin.mjs';
import { PANEL_FORMAT_VERSION, PANEL_USAGE, runPanel } from '../scripts/panel.mjs';
import { askArguments, runHandoffHook } from '../tools/codex/hooks/posttool-vibe-handoff-run.mjs';
import { extendedCommand, ORIGIN_ID as VIBE_ORIGIN_ID, MAX_EVENT_BYTES as VIBE_MAX_EVENT_BYTES, runOriginHook } from '../tools/vibe/hooks/pretool-origin.mjs';
import { RESULT_STATES } from '../protocol/contract.mjs';
import { assertSameList, assertSameValue, makeWorkspace, UNKNOWN_ORIGIN, UNKNOWN_ORIGIN_LINE, validProof, validRequest } from './helpers.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, '..');
const VIBE_HOOK_FILE = path.join(repo, 'tools', 'vibe', 'hooks', 'pretool-origin.mjs');

// ---------------------------------------------------------------------------------------------
// Fixed values. The raw device ids are made up for this file; each host value was computed once with
// the rule of the plan and is written out here, so a change of the rule fails these tests.

const RAW_WINDOWS = '  1234ABCD-5678-90EF-ABCD-1234567890AB \r\n';
const HOST_WINDOWS = 'h1-8675e43227982368e0951bb741e2b60b';
const RAW_LINUX = '0123456789abcdef0123456789abcdef\n';
const HOST_LINUX = 'h1-a6cafc39a2f7d2beb4eb3574b600f1fe';
const RAW_LINUX_FALLBACK = '  Linux-Fallback-ID \n';
const HOST_LINUX_FALLBACK = 'h1-4b8d4ee63a5dc0d733e890c2a1301f26';
const RAW_MACOS = 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE';
const HOST_MACOS = 'h1-4140343eba4506eae5e2f59262bb28df';

/** The two session ids of most runs: the session that starts the call, and the guest (from the proof record). */
const ORIGINATOR = 'originator-session-4711';
const GUEST = 'session-under-test';

/** A host source that counts its calls and returns `raw`. */
function countingSource(raw = RAW_WINDOWS) {
  const source = () => {
    source.calls += 1;
    return raw;
  };
  source.calls = 0;
  return source;
}

const FINDINGS = () => ({ status: 'ok', items: [], discarded: [], notes: [], open_items: [] });

/** A result of a building block with a proof record that passes the protocol check. */
const provenResult = (tool = 'claude', over = {}) => ({ state: 'approved', exit: RESULT_STATES.approved, verdict: 'APPROVED', reason: 'verdict line found', started: true, proof: validProof({ tool }), findings: FINDINGS(), ...over });

/** A folder for request files and logs outside the workspace, and the workspace. */
function makeRig() {
  const ws = makeWorkspace();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-origin-'));
  let n = 0;
  const next = (name) => {
    n += 1;
    return path.join(dir, `${n}-${name}`);
  };
  return {
    ws,
    dir,
    next,
    request(content = validRequest()) {
      const file = next('request.json');
      fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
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

/** One `ask` in this process; `calls` holds the call object each building block got. */
async function ask(rig, { args = [], env = {}, hostSource, result = provenResult(), json = true, log, request } = {}) {
  const lines = [];
  const errors = [];
  const calls = [];
  const callPath = async (call) => {
    calls.push(call);
    return typeof result === 'function' ? result(call) : structuredClone(result);
  };
  const logFile = log ?? rig.next('runs.jsonl');
  const exit = await runAsk({
    args: ['--request', request ?? rig.request(), '--root', rig.ws.root, '--log', logFile, ...(json ? ['--json'] : []), ...args],
    callPaths: { claude: callPath, codex: callPath, vibe: callPath },
    env,
    print: (line) => lines.push(line),
    printError: (line) => errors.push(line),
    ...(hostSource ? { hostSource } : {}),
  });
  const logText = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : '';
  return { exit, lines, errors, calls, logText, json: json && exit !== 2 ? JSON.parse(lines[0]) : null, entries: logText.split('\n').filter((line) => line !== '').map((line) => JSON.parse(line)) };
}

/** One `panel` in this process with the given seats; `call` is the call function of every seat. */
async function panel(rig, { seats, args = [], env = {}, hostSource, call = async () => provenResult(), json = true, mode = 'sequential' } = {}) {
  const lineup = rig.next('lineup.json');
  fs.writeFileSync(lineup, JSON.stringify({ type: 'review', question: 'Is the change correct?', paths: ['a.txt'], mode, seats }));
  const out = rig.next('out');
  const log = rig.next('panel.jsonl');
  const lines = [];
  const errors = [];
  const exit = await runPanel({
    args: ['--request', lineup, '--root', rig.ws.root, '--out', out, '--log', log, '--round', '1', ...(json ? ['--json'] : []), ...args],
    callPaths: { claude: call, codex: call, vibe: call },
    env,
    print: (line) => lines.push(line),
    printError: (line) => errors.push(line),
    ...(hostSource ? { hostSource } : {}),
  });
  const seatJson = (id) => JSON.parse(fs.readFileSync(path.join(out, `${id}.ask.json`), 'utf8'));
  const seatText = (id) => fs.readFileSync(path.join(out, `${id}.ask.txt`), 'utf8');
  const entries = () => fs.readFileSync(log, 'utf8').split('\n').filter((line) => line !== '').map((line) => JSON.parse(line));
  return { exit, lines, errors, out, seatJson, seatText, entries, json: json && exit !== 2 ? JSON.parse(lines[0]) : null };
}

// ---------------------------------------------------------------------------------------------
// A small validator for the keywords the three schemas use (as in ask-run-log.test.mjs, with `items`)

const readSchema = (name) => JSON.parse(fs.readFileSync(path.join(repo, 'docs', name), 'utf8'));
const KNOWN_KEYWORDS = new Set(['$schema', '$id', '$defs', 'title', 'description', '$ref', 'type', 'enum', 'const', 'required', 'properties', 'additionalProperties', 'pattern', 'items']);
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

function resolveNode(schema, node) {
  if (!isObject(node) || node.$ref === undefined) return node;
  const prefix = '#/$defs/';
  assert.ok(typeof node.$ref === 'string' && node.$ref.startsWith(prefix), 'a reference within the schema');
  return resolveNode(schema, schema.$defs[node.$ref.slice(prefix.length)]);
}

/** The problems of `value` against `node`, by place, never a value. */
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
  if (node.items !== undefined && Array.isArray(value)) value.forEach((item, index) => validate(schema, node.items, item, `${where}[${index}]`, problems));
  if (isObject(value)) {
    for (const key of node.required ?? []) if (!Object.hasOwn(value, key)) problems.push(`${where}.${key}: missing`);
    for (const key of Object.keys(value)) {
      if (isObject(node.properties) && Object.hasOwn(node.properties, key)) validate(schema, node.properties[key], value[key], `${where}.${key}`, problems);
      else if (node.additionalProperties === false) problems.push(`${where}.${key}: not allowed`);
    }
  }
  return problems;
}

// ---------------------------------------------------------------------------------------------
// The order: option, variable, unknown

test('origin order: --origin comes before every variable (given, source option); otherwise the first set variable of the fixed list (observed, its name as source); otherwise unknown', () => {
  const both = { CLAUDE_CODE_SESSION_ID: 'claude-1', CODEX_THREAD_ID: 'codex-1' };
  assertSameValue(originOf({ option: 'vibe:vibe-1', env: both }), { state: 'given', tool: 'vibe', session_id: 'vibe-1', source: 'option', host: null, host_label: null }, 'the option wins');
  assertSameValue(originOf({ option: undefined, env: both }), { state: 'observed', tool: 'claude', session_id: 'claude-1', source: 'CLAUDE_CODE_SESSION_ID', host: null, host_label: null }, 'two variables: the first of the list');
  assertSameValue(originOf({ option: undefined, env: { CODEX_THREAD_ID: 'codex-1' } }), { state: 'observed', tool: 'codex', session_id: 'codex-1', source: 'CODEX_THREAD_ID', host: null, host_label: null }, 'only the second variable');
  assertSameValue(originOf({ option: undefined, env: {} }), UNKNOWN_ORIGIN, 'no variable');
  assertSameValue(originOf({ option: undefined, env: { CLAUDE_CODE_SESSION_ID: '', CODEX_THREAD_ID: 'codex-1' } }).source, 'CODEX_THREAD_ID', 'an empty variable counts as not set');
  assertSameList(ORIGIN_SOURCES.map((entry) => `${entry.tool}:${entry.variable}`), ['claude:CLAUDE_CODE_SESSION_ID', 'codex:CODEX_THREAD_ID'], 'the fixed list');
});

test('origin order: a variable whose value breaks the id rule gives unknown, and a later variable is not read then', () => {
  // The environment is read through ownField (Object.hasOwn, then a property read), so a getter on a
  // plain object sees every read of the later variable.
  const guarded = (first) => ({
    ...(first === undefined ? {} : { CLAUDE_CODE_SESSION_ID: first }),
    get CODEX_THREAD_ID() {
      assert.fail('later origin variable was read');
    },
  });
  assert.throws(() => originOf({ option: undefined, env: guarded(undefined) }), /later origin variable was read/, 'control: the getter sees a read');
  for (const value of ['has space', '-leading', 'semi;colon', 'x'.repeat(129), 'umlaut-\u00e4', 'line\nbreak']) {
    assertSameValue(originOf({ option: undefined, env: guarded(value) }), UNKNOWN_ORIGIN, `variable value of length ${value.length}`);
  }
  assert.equal(originOf({ option: undefined, env: { CLAUDE_CODE_SESSION_ID: 'x'.repeat(128) } }).state, 'observed', '128 characters pass');
  assert.equal(originOf({ option: undefined, env: { CLAUDE_CODE_SESSION_ID: '.a_b-C9' } }).state, 'observed', 'the allowed characters');
});

test('origin option: the form <tool>:<id> with a known tool and an id of the rule', () => {
  assertSameValue(parseOriginOption('claude:abc'), { tool: 'claude', session_id: 'abc' }, 'claude');
  assertSameValue(parseOriginOption('codex:a.b_c-1'), { tool: 'codex', session_id: 'a.b_c-1' }, 'codex');
  for (const value of ['abc', 'other:abc', 'claude:', 'claude:-x', 'claude:a b', 'claude:a;b', 'claude:a:b', `vibe:${'x'.repeat(129)}`, ':abc', 'CLAUDE:abc']) {
    assert.equal(parseOriginOption(value), null, `refused: ${value.length} characters`);
  }
});

test('ask: an invalid --origin is a usage error (exit 2, the fixed reason), the host source is not called and nothing is started; the value is in no line', withRig(async (rig) => {
  for (const value of ['claude:bad id', 'nobody:abc', 'claude:-x', 'claude:MARKER;x']) {
    const source = countingSource();
    const r = await ask(rig, { args: ['--origin', value], hostSource: source });
    assert.equal(r.exit, 2);
    assertSameList(r.lines, [ASK_USAGE, `usage error: --origin: ${ORIGIN_OPTION_REASON}`], 'the two lines of the usage error');
    assert.equal(source.calls, 0, 'no host read');
    assert.equal(r.calls.length, 0, 'no call');
    assert.equal(r.logText, '', 'no log line');
  }
  assert.ok(ASK_USAGE.endsWith(' [--origin <tool>:<id>]'), 'the usage line names --origin');
}));

test('panel: an invalid --origin is a usage error before the start; --origin-record is not an option of panel', withRig(async (rig) => {
  const source = countingSource();
  const r = await panel(rig, { seats: [{ id: 'a', tool: 'claude', role: 'voting', model: 'm' }], args: ['--origin', 'claude:bad id'], hostSource: source });
  assert.equal(r.exit, 2);
  assertSameList(r.lines, [PANEL_USAGE, `usage error: --origin: ${ORIGIN_OPTION_REASON}`], 'the two lines of the usage error');
  assert.equal(source.calls, 0);
  assert.equal(fs.existsSync(r.out), false, '--out is not created');
  const record = await panel(rig, { seats: [{ id: 'a', tool: 'claude', role: 'voting', model: 'm' }], args: ['--origin-record', '{}'], hostSource: source });
  assert.equal(record.exit, 2);
  assert.equal(source.calls, 0);
  assert.ok(PANEL_USAGE.endsWith(' [--origin <tool>:<id>]'), 'the usage line names --origin');
}));

// ---------------------------------------------------------------------------------------------
// host

test('host: h1- and the first 32 hex digits of SHA-256 over the fixed domain and the trimmed, lower-case raw value; fixed values for a raw value with outer spaces and capitals', () => {
  const rule = (raw) => `h1-${crypto.createHash('sha256').update(`modelquorum-host-v1\n${raw.trim().toLowerCase()}`, 'utf8').digest('hex').slice(0, 32)}`;
  assert.equal(HOST_DOMAIN, 'modelquorum-host-v1\n');
  for (const [raw, host] of [[RAW_WINDOWS, HOST_WINDOWS], [RAW_LINUX, HOST_LINUX], [RAW_LINUX_FALLBACK, HOST_LINUX_FALLBACK], [RAW_MACOS, HOST_MACOS]]) {
    assert.equal(hostOf(raw), host);
    assert.equal(rule(raw), host);
  }
  assert.equal(hostOf(RAW_WINDOWS), hostOf(RAW_WINDOWS.trim().toLowerCase()), 'outer spaces and capitals do not count');
  for (const raw of [null, undefined, '', '   \r\n', 42]) assert.equal(hostOf(raw), null);
  assert.equal(hostFromSource(() => { throw new Error('unreadable'); }), null, 'a source that throws');
  assert.equal(hostFromSource(NO_HOST_SOURCE), null, 'no source');
});

test('host source Windows: reg.exe by its absolute path below SystemRoot (C:\\Windows otherwise), query of MachineGuid, no other argument; the value of the output gives the fixed host value', () => {
  const runs = [];
  const output = `\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Cryptography\r\n    MachineGuid    REG_SZ    ${RAW_WINDOWS.trim().toUpperCase()}  \r\n\r\n`;
  const runFile = (command, args) => {
    runs.push([command, ...args]);
    return output;
  };
  const raw = readMachineId({ platform: 'win32', systemRoot: 'D:\\Win', runFile, readFile: () => assert.fail('no file read on Windows') });
  assert.equal(hostOf(raw), HOST_WINDOWS);
  assertSameValue(runs, [['D:\\Win\\System32\\reg.exe', 'query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid']], 'the one program start');
  assert.equal(WINDOWS_MACHINE_KEY, 'HKLM\\SOFTWARE\\Microsoft\\Cryptography');
  assert.equal(WINDOWS_MACHINE_VALUE, 'MachineGuid');
  assert.equal(registryProgram(undefined), 'C:\\Windows\\System32\\reg.exe');
  assert.equal(registryProgram('relative\\path'), 'C:\\Windows\\System32\\reg.exe');
  assert.equal(registryProgram('\\\\server\\share'), 'C:\\Windows\\System32\\reg.exe');
  assert.equal(readMachineId({ platform: 'win32', systemRoot: 'C:\\Windows', runFile: () => 'no value here' }), null, 'an output without the value');
  assert.equal(readMachineId({ platform: 'win32', systemRoot: 'C:\\Windows', runFile: () => { throw new Error('not readable'); } }), null, 'a program that fails');
});

test('host source Linux: /etc/machine-id, otherwise /var/lib/dbus/machine-id; null when neither can be read', () => {
  const reads = [];
  const files = (map) => (file) => {
    reads.push(file);
    if (!Object.hasOwn(map, file)) throw new Error('missing');
    return map[file];
  };
  assert.equal(hostOf(readMachineId({ platform: 'linux', readFile: files({ '/etc/machine-id': RAW_LINUX }), runFile: () => assert.fail('no program on Linux') })), HOST_LINUX);
  assertSameList(reads, ['/etc/machine-id'], 'the first file only');
  reads.length = 0;
  assert.equal(hostOf(readMachineId({ platform: 'linux', readFile: files({ '/var/lib/dbus/machine-id': RAW_LINUX_FALLBACK }) })), HOST_LINUX_FALLBACK);
  assertSameList(reads, [...LINUX_MACHINE_FILES], 'the fallback after the first file');
  reads.length = 0;
  assert.equal(hostOf(readMachineId({ platform: 'linux', readFile: files({ '/etc/machine-id': '  \n', '/var/lib/dbus/machine-id': RAW_LINUX_FALLBACK }) })), HOST_LINUX_FALLBACK, 'an empty first file');
  assert.equal(readMachineId({ platform: 'linux', readFile: files({}) }), null, 'neither file');
});

test('host source macOS: IOPlatformUUID of ioreg -rd1 -c IOPlatformExpertDevice; other platforms give null without a read', () => {
  const runs = [];
  const output = `+-o Mac  <class IOPlatformExpertDevice, id 0x1>\n    {\n      "IOPlatformSerialNumber" = "SERIAL"\n      "IOPlatformUUID" = "${RAW_MACOS}"\n    }\n`;
  const raw = readMachineId({ platform: 'darwin', runFile: (command, args) => { runs.push([command, ...args]); return output; } });
  assert.equal(hostOf(raw), HOST_MACOS);
  assertSameValue(runs, [[MACOS_IOREG, ...MACOS_IOREG_ARGS]], 'the one program start');
  assert.equal(MACOS_IOREG, '/usr/sbin/ioreg');
  assertSameList([...MACOS_IOREG_ARGS], ['-rd1', '-c', 'IOPlatformExpertDevice'], 'the arguments');
  assert.equal(readMachineId({ platform: 'darwin', runFile: () => '{ no uuid }' }), null);
  assert.equal(readMachineId({ platform: 'freebsd', runFile: () => assert.fail('no start'), readFile: () => assert.fail('no read') }), null);
});

test('host: no raw value in the JSON output, the text output or the log line; the host value is in all three', withRig(async (rig) => {
  const raw = 'RAW-Device-Id-Marker-5c1d';
  const host = hostOf(raw);
  for (const json of [true, false]) {
    const r = await ask(rig, { env: { CLAUDE_CODE_SESSION_ID: ORIGINATOR }, hostSource: () => raw, json });
    assert.equal(r.exit, 0);
    const printed = [...r.lines, ...r.errors].join('\n');
    for (const form of [raw, raw.toLowerCase(), raw.toUpperCase()]) {
      assert.ok(!printed.includes(form), `no raw value on stdout or stderr, json ${json}`);
      assert.ok(!r.logText.includes(form), `no raw value in the log, json ${json}`);
    }
    assert.ok(printed.includes(host), `the host value is printed, json ${json}`);
    assert.equal(r.entries[0].origin.host, host);
  }
}));

test('host: exactly one read per ask and one per whole panel (counter on the bound source)', withRig(async (rig) => {
  const one = countingSource();
  await ask(rig, { hostSource: one });
  assert.equal(one.calls, 1, 'ask');
  const text = countingSource();
  await ask(rig, { hostSource: text, json: false });
  assert.equal(text.calls, 1, 'ask in text mode');
  const many = countingSource();
  const seats = [{ id: 'a', tool: 'claude', role: 'voting', model: 'm' }, { id: 'b', tool: 'claude', role: 'voting', model: 'm' }, { id: 'c', tool: 'claude', role: 'advisory', model: 'm' }];
  const r = await panel(rig, { seats, hostSource: many, mode: 'parallel' });
  assert.equal(r.exit, 0, r.lines.join('\n'));
  assert.equal(many.calls, 1, 'panel with three seats');
  for (const id of ['a', 'b', 'c']) assert.equal(r.seatJson(id).origin.host, HOST_WINDOWS, `seat ${id}`);
}));

test('host: an unreadable source gives host null and the text none', withRig(async (rig) => {
  const r = await ask(rig, { env: { CLAUDE_CODE_SESSION_ID: ORIGINATOR }, hostSource: () => { throw new Error('unreadable'); }, json: false });
  assert.equal(r.exit, 0);
  assert.ok(r.lines.includes(`origin: observed - claude ${ORIGINATOR}, host none`), r.lines.join('\n'));
  assert.equal(r.entries[0].origin.host, null);
}));

// ---------------------------------------------------------------------------------------------
// host_label

test('host_label: missing, valid (trimmed), 64 and 65 characters, control characters and characters beyond ASCII', () => {
  const label = (value) => hostLabelOf(value === undefined ? {} : { MODELQUORUM_HOST_LABEL: value });
  assert.equal(label(undefined), null);
  assert.equal(label('  work laptop  '), 'work laptop');
  assert.equal(label('x'.repeat(64)), 'x'.repeat(64));
  assert.equal(label(` ${'x'.repeat(64)} `), 'x'.repeat(64), '64 after trim');
  assert.equal(label('x'.repeat(65)), null);
  for (const value of ['tab\there', 'bell\u0007', 'line\nbreak', 'del\u007f', 'caf\u00e9', '', '   ']) assert.equal(label(value), null, `refused: length ${value.length}`);
  assert.equal(label('~ !"#$%&()*+,-./:;<=>?@[\\]^_`{|}'), '~ !"#$%&()*+,-./:;<=>?@[\\]^_`{|}', 'every printable ASCII character');
  assert.equal(originOf({ option: undefined, env: { MODELQUORUM_HOST_LABEL: 'desk' } }).host_label, 'desk', 'unknown keeps the label');
});

// ---------------------------------------------------------------------------------------------
// The outputs of ask and panel

test('ask: the origin of the caller and the guest session stay apart in the JSON output and the log line; the line origin: follows the line run:', withRig(async (rig) => {
  const env = { CLAUDE_CODE_SESSION_ID: ORIGINATOR, MODELQUORUM_HOST_LABEL: 'work laptop' };
  const expected = { state: 'observed', tool: 'claude', session_id: ORIGINATOR, source: 'CLAUDE_CODE_SESSION_ID', host: HOST_WINDOWS, host_label: 'work laptop' };
  const r = await ask(rig, { env, hostSource: countingSource() });
  assert.equal(r.exit, 0);
  assert.equal(r.json.session_id, GUEST, 'session_id stays the guest');
  assertSameValue(r.json.origin, expected, 'JSON origin');
  const keys = Object.keys(r.json);
  assert.equal(keys[keys.indexOf('session_id') + 1], 'origin', 'origin directly after session_id');
  assert.equal(r.entries[0].session_id, GUEST, 'session_id of the log stays the guest');
  assertSameValue(r.entries[0].origin, expected, 'log origin');
  const logKeys = Object.keys(r.entries[0]);
  assert.equal(logKeys[logKeys.indexOf('session_id') + 1], 'origin', 'origin directly after session_id in the log');
  assert.equal(r.json.format_version, 7);
  assert.equal(FORMAT_VERSION, 7);

  const text = await ask(rig, { env, hostSource: countingSource(), json: false });
  const at = text.lines.findIndex((line) => line.startsWith('run: '));
  assert.equal(text.lines[at + 1], `origin: observed - claude ${ORIGINATOR}, host ${HOST_WINDOWS}`);
  assert.equal(text.lines.filter((line) => line.startsWith('origin: ')).length, 1, 'one origin line');

  const given = await ask(rig, { env, args: ['--origin', 'codex:thread-9'], hostSource: countingSource(), json: false });
  assert.ok(given.lines.includes(`origin: given - codex thread-9, host ${HOST_WINDOWS}`), 'given');
  assertSameValue(given.entries[0].origin, { state: 'given', tool: 'codex', session_id: 'thread-9', source: 'option', host: HOST_WINDOWS, host_label: 'work laptop' }, 'log origin of the option');
}));

test('ask: the line origin: of unknown names the host, none when it is null', () => {
  assert.equal(originLine(UNKNOWN_ORIGIN), UNKNOWN_ORIGIN_LINE);
  assert.equal(UNKNOWN_ORIGIN_LINE, 'origin: unknown, host none');
  assert.equal(originLine({ ...UNKNOWN_ORIGIN, host: HOST_LINUX }), `origin: unknown, host ${HOST_LINUX}`);
  assert.equal(originLine({ state: 'given', tool: 'vibe', session_id: 'v-1', source: 'option', host: null, host_label: 'x' }), 'origin: given - vibe v-1, host none');
});

test('schemas: the ask JSON output and the log line pass their schema with each state of origin; each schema refuses an output without origin', withRig(async (rig) => {
  const outputSchema = readSchema('ask-output.schema.json');
  const logSchema = readSchema('run-log.schema.json');
  const cases = [
    ['observed', { env: { CODEX_THREAD_ID: 'thread-1', MODELQUORUM_HOST_LABEL: 'desk' }, hostSource: countingSource(RAW_LINUX) }],
    ['given', { args: ['--origin', 'vibe:vibe-1'] }],
    ['unknown', {}],
    ['handed off', { args: ['--origin-record', JSON.stringify({ state: 'observed', tool: 'codex', session_id: 't-1', source: 'CODEX_THREAD_ID', host_label: null })], hostSource: countingSource() }],
  ];
  for (const [label, input] of cases) {
    const r = await ask(rig, input);
    assert.equal(r.exit, 0, label);
    assertSameList(validate(outputSchema, outputSchema, r.json), [], `JSON output, ${label}`);
    assertSameList(validate(logSchema, logSchema, r.entries[0]), [], `log line, ${label}`);
    const { origin: _a, ...withoutJson } = r.json;
    assertSameList(validate(outputSchema, outputSchema, withoutJson), ['$.origin: missing'], `JSON output without origin, ${label}`);
    const { origin: _b, ...withoutLog } = r.entries[0];
    assertSameList(validate(logSchema, logSchema, withoutLog), ['$.origin: missing'], `log line without origin, ${label}`);
  }
  assert.ok(validate(outputSchema, outputSchema, { ...(await ask(rig, {})).json, origin: { ...UNKNOWN_ORIGIN, host: 'MachineGuid' } }).length > 0, 'a host value of another form is refused');
}));

test('schemas: the panel JSON output passes docs/panel-output.schema.json (also with a failed seat), the schema refuses it without origin, and names format 3', withRig(async (rig) => {
  const schema = readSchema('panel-output.schema.json');
  assert.equal(schema.properties.format_version.const, PANEL_FORMAT_VERSION);
  assert.equal(PANEL_FORMAT_VERSION, 3);
  let n = 0;
  const call = async () => {
    n += 1;
    if (n === 2) throw new Error('stand-in failure');
    return provenResult();
  };
  const r = await panel(rig, { seats: [{ id: 'a', tool: 'claude', role: 'voting', model: 'm' }, { id: 'b', tool: 'claude', role: 'voting', model: 'm' }], call, env: { CLAUDE_CODE_SESSION_ID: ORIGINATOR }, hostSource: countingSource() });
  assert.equal(r.json.format_version, 3);
  assertSameList(validate(schema, schema, r.json), [], 'panel JSON');
  const { origin: _origin, ...without } = r.json;
  assertSameList(validate(schema, schema, without), ['$.origin: missing'], 'panel JSON without origin');
  const keys = Object.keys(r.json);
  assertSameList(keys.slice(0, 4), ['format_version', 'panel', 'origin', 'seats'], 'origin next to panel');
}));

test('panel: its own origin reaches every seat unchanged, host included, in the seat files and the log lines; a failed seat keeps it and its state', withRig(async (rig) => {
  let n = 0;
  const call = async () => {
    n += 1;
    if (n === 2) throw new Error('stand-in failure');
    return provenResult();
  };
  const source = countingSource();
  const r = await panel(rig, { seats: [{ id: 'a', tool: 'claude', role: 'voting', model: 'm' }, { id: 'b', tool: 'claude', role: 'voting', model: 'm' }], call, env: { CLAUDE_CODE_SESSION_ID: ORIGINATOR, MODELQUORUM_HOST_LABEL: 'desk' }, hostSource: source });
  const expected = { state: 'observed', tool: 'claude', session_id: ORIGINATOR, source: 'CLAUDE_CODE_SESSION_ID', host: HOST_WINDOWS, host_label: 'desk' };
  assertSameValue(r.json.origin, expected, 'panel origin');
  assertSameList(r.json.seats.map((seat) => seat.state), ['approved', 'error'], 'the seat states');
  for (const id of ['a', 'b']) assertSameValue(r.seatJson(id).origin, expected, `seat file of ${id}`);
  const entries = r.entries();
  assert.equal(entries.length, 2);
  for (const entry of entries) assertSameValue(entry.origin, expected, `log line of ${entry.panel.seat}`);
  assert.equal(r.seatJson('a').session_id, GUEST, 'the seat keeps the guest session');
  assert.equal(source.calls, 1);
  assert.equal(r.json.state, 'not_conducted', 'the failed seat counts as before');
}));

test('panel: an origin given with --origin reaches every seat unchanged, host included, also against a variable of the environment; text mode shows it after panel: started', withRig(async (rig) => {
  const seats = [{ id: 'a', tool: 'claude', role: 'voting', model: 'm' }, { id: 'b', tool: 'codex', role: 'advisory' }];
  const env = { CLAUDE_CODE_SESSION_ID: ORIGINATOR };
  const r = await panel(rig, { seats, args: ['--origin', 'vibe:vibe-session-3'], env, hostSource: countingSource(RAW_MACOS) });
  const expected = { state: 'given', tool: 'vibe', session_id: 'vibe-session-3', source: 'option', host: HOST_MACOS, host_label: null };
  assertSameValue(r.json.origin, expected, 'panel origin');
  for (const id of ['a', 'b']) assertSameValue(r.seatJson(id).origin, expected, `seat file of ${id}`);
  for (const entry of r.entries()) assertSameValue(entry.origin, expected, `log line of ${entry.panel.seat}`);

  const text = await panel(rig, { seats, args: ['--origin', 'vibe:vibe-session-3'], env, hostSource: countingSource(RAW_MACOS), json: false });
  assert.ok(text.lines[0].startsWith('panel: started - '), text.lines[0]);
  assert.ok(text.lines[0].endsWith(', format 3'), text.lines[0]);
  assert.equal(text.lines[1], `origin: given - vibe vibe-session-3, host ${HOST_MACOS}`);
  assert.equal(text.lines.filter((line) => line.startsWith('origin: ')).length, 1, 'one origin line on stdout');
  const seatLines = text.seatText('a').split('\n');
  assert.equal(seatLines[seatLines.findIndex((line) => line.startsWith('run: ')) + 1], `origin: given - vibe vibe-session-3, host ${HOST_MACOS}`, 'the seat file a.ask.txt');
}));

test('ask --handoff prints exactly the one line handoff: and writes the origin record without host into the envelope; no host is read', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-origin-handoff-'));
  try {
    const cwd = path.join(base, 'work');
    const root = path.join(cwd, 'ws');
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, 'a.txt'), 'a');
    const request = path.join(base, 'request.json');
    fs.writeFileSync(request, JSON.stringify(validRequest({ tool: 'vibe' })));
    const source = countingSource();
    for (const [label, args, env, expected] of [
      ['observed', [], { CODEX_THREAD_ID: 'thread-7', MODELQUORUM_HOST_LABEL: 'desk' }, { state: 'observed', tool: 'codex', session_id: 'thread-7', source: 'CODEX_THREAD_ID', host_label: 'desk' }],
      ['given', ['--origin', 'claude:claude-8'], { CODEX_THREAD_ID: 'thread-7' }, { state: 'given', tool: 'claude', session_id: 'claude-8', source: 'option', host_label: null }],
      ['unknown', [], {}, { state: 'unknown', tool: null, session_id: null, source: null, host_label: null }],
    ]) {
      const lines = [];
      const exit = await runAsk({ args: ['--request', request, '--root', root, '--model', 'model-under-test', '--handoff', ...args], callPaths: {}, env, print: (line) => lines.push(line), printError: (line) => lines.push(`stderr: ${line}`), cwd, platform: 'win32', hostSource: source });
      assert.equal(exit, 0, `${label}: ${lines.join('\n')}`);
      assert.equal(lines.length, 1, `${label}: exactly one line`);
      const match = /^handoff: (\.modelquorum-handoff\/handoff-[0-9a-f]{24}\/envelope\.json)$/.exec(lines[0]);
      assert.ok(match !== null, label);
      const envelope = JSON.parse(fs.readFileSync(path.join(cwd, match[1]), 'utf8'));
      assert.equal(envelope.format_version, 2);
      assertSameValue(envelope.origin, expected, `${label}: the origin record`);
      assert.equal(Object.hasOwn(envelope.origin, 'host'), false, `${label}: no host in the envelope`);
    }
    assert.equal(source.calls, 0, 'no host read with --handoff');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------------------------
// The origin record: direct --origin-record and the Codex hook

test('ask --origin-record: a valid record gives its state, tool, id and label, source with handoff:, and the host of this process', withRig(async (rig) => {
  const record = { state: 'observed', tool: 'codex', session_id: 'thread-42', source: 'CODEX_THREAD_ID', host_label: 'desk' };
  const source = countingSource(RAW_LINUX);
  const r = await ask(rig, { args: ['--origin-record', JSON.stringify(record)], env: { CLAUDE_CODE_SESSION_ID: ORIGINATOR, MODELQUORUM_HOST_LABEL: 'other' }, hostSource: source });
  assert.equal(r.exit, 0);
  assertSameValue(r.json.origin, { state: 'observed', tool: 'codex', session_id: 'thread-42', source: 'handoff:CODEX_THREAD_ID', host: HOST_LINUX, host_label: 'desk' }, 'the handed origin');
  assert.equal(source.calls, 1);
  assert.equal(ASK_USAGE.includes('--origin-record'), false, 'the internal option is not in the usage line');
}));

// The refusal of --origin-record together with --handoff is a case of the option table in tests/ask-handoff.test.mjs.
test('ask --origin-record: an invalid record, or one together with --origin, is a usage error; no host is read', withRig(async (rig) => {
  const good = { state: 'observed', tool: 'codex', session_id: 'thread-42', source: 'CODEX_THREAD_ID', host_label: null };
  const bad = [
    'not json',
    '[]',
    JSON.stringify({ ...good, host: HOST_WINDOWS }),
    JSON.stringify({ ...good, source: 'CLAUDE_CODE_SESSION_ID' }),
    JSON.stringify({ ...good, source: 'handoff:CODEX_THREAD_ID' }),
    JSON.stringify({ ...good, session_id: 'bad id' }),
    JSON.stringify({ ...good, state: 'estimated' }),
    JSON.stringify({ ...good, host_label: ' padded ' }),
    JSON.stringify({ ...good, host_label: 'x'.repeat(65) }),
    JSON.stringify({ state: 'unknown', tool: 'codex', session_id: null, source: null, host_label: null }),
    JSON.stringify({ state: 'given', tool: 'vibe', session_id: 'v', source: 'CODEX_THREAD_ID', host_label: null }),
    '{"state":"unknown","state":"unknown","tool":null,"session_id":null,"source":null,"host_label":null}',
    `${JSON.stringify(good)}${' '.repeat(1024)}`,
  ];
  for (const text of bad) {
    const source = countingSource();
    const r = await ask(rig, { args: ['--origin-record', text], hostSource: source });
    assert.equal(r.exit, 2);
    assertSameList(r.lines, [ASK_USAGE, `usage error: --origin-record: ${ORIGIN_RECORD_REASON}`], `refused record of length ${text.length}`);
    assert.equal(source.calls, 0);
    assert.equal(r.calls.length, 0);
  }
  const both = await ask(rig, { args: ['--origin-record', JSON.stringify(good), '--origin', 'claude:abc'] });
  assert.equal(both.exit, 2);
  assert.equal(both.lines[1], 'usage error: --origin-record: not with --origin');
  assert.equal(checkOriginRecord({ state: 'unknown', tool: null, session_id: null, source: null, host_label: null }) !== null, true, 'the record of unknown');
  assert.equal(parseOriginRecord(JSON.stringify(good)) !== null, true);
}));

/** A working folder with a root below it, and the PostToolUse event of a handoff. */
function makeHookRig() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-origin-hook-'));
  const cwd = path.join(base, 'work');
  const root = path.join(cwd, 'ws');
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, 'a.txt'), 'a');
  const id = 'handoff-0123456789abcdef01234567';
  const folder = path.join(cwd, HANDOFF_FOLDER, id);
  return {
    base,
    cwd,
    root,
    /** Write the envelope into a fresh folder (the answer of an earlier run is removed). */
    writeEnvelope(fields) {
      fs.rmSync(folder, { recursive: true, force: true });
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.join(folder, 'envelope.json'), JSON.stringify(fields));
    },
    fields: (over = {}) => ({ format_version: 2, request_base64: Buffer.from(JSON.stringify(validRequest({ tool: 'vibe' }))).toString('base64'), root, model: 'model-under-test', max_turns: 20, timeout_ms: 540000, ...over }),
    event: () => Buffer.from(JSON.stringify({ session_id: 's', turn_id: 't', cwd, hook_event_name: 'PostToolUse', model: 'm', tool_name: 'Bash', tool_input: { command: 'modelquorum ask --request r.json --root ws --model m --handoff' }, tool_response: `handoff: ${HANDOFF_FOLDER}/${id}/envelope.json\n`, tool_use_id: 'u' }), 'utf8'),
    randomBytes: () => Buffer.from('0123456789abcdef01234567', 'hex'),
    cleanup: () => fs.rmSync(base, { recursive: true, force: true }),
  };
}

/**
 * The hook on the event of `rig`, with `ask` run in this process (`runAsk` with the arguments the hook
 * built, the environment `env` of the hook process and the host source `hostSource`). Returns the
 * arguments and the JSON object `ask` printed.
 */
async function hookRun(rig, { env, hostSource }) {
  const runs = [];
  const failures = [];
  const startAsk = async ({ args }) => {
    try {
      const lines = [];
      const vibe = async () => provenResult('vibe', { answer: 'VERDICT: APPROVED' });
      const exitCode = await runAsk({ args: args.slice(2), callPaths: { vibe }, env, print: (line) => lines.push(line), printError: () => {}, hostSource });
      assert.notEqual(exitCode, 2, lines.join('\n'));
      runs.push({ args, exitCode, json: JSON.parse(lines[0]) });
      return { started: true, timedOut: false, exitCode, stdout: `${lines.join('\n')}\n` };
    } catch (error) {
      failures.push(error);
      throw error;
    }
  };
  const output = await runHandoffHook({ input: rig.event(), platform: 'win32', startAsk });
  if (failures.length > 0) throw failures[0];
  assert.ok(output !== '', 'the hook answered');
  assert.equal(runs.length, 1, 'ask ran once');
  assert.equal(runs[0].args[1], 'ask');
  return runs[0];
}

const withHookRig = (fn) => async () => {
  const rig = makeHookRig();
  try {
    await fn(rig);
  } finally {
    rig.cleanup();
  }
};

const HOOK_ENV = Object.freeze({ CLAUDE_CODE_SESSION_ID: 'hook-claude-session', CODEX_THREAD_ID: 'hook-thread', MODELQUORUM_HOST_LABEL: 'hook label' });

test('Codex hook: an envelope of format 2 with origin observed, given or unknown gives the same state, tool, id and label, source with handoff: (null for unknown) and the host of the ask on the host, also against another environment of the hook', withHookRig(async (rig) => {
  const cases = [
    [{ state: 'observed', tool: 'codex', session_id: 'thread-1', source: 'CODEX_THREAD_ID', host_label: 'sandbox' }, 'handoff:CODEX_THREAD_ID'],
    [{ state: 'given', tool: 'vibe', session_id: 'vibe-2', source: 'option', host_label: null }, 'handoff:option'],
    [{ state: 'unknown', tool: null, session_id: null, source: null, host_label: null }, null],
  ];
  for (const [record, source] of cases) {
    rig.writeEnvelope(rig.fields({ origin: record }));
    const hostSource = countingSource(RAW_WINDOWS);
    const run = await hookRun(rig, { env: HOOK_ENV, hostSource });
    assert.equal(run.exitCode, 0, record.state);
    assertSameValue(run.args.slice(-2), ['--origin-record', JSON.stringify(record)], `the record passed on, ${record.state}`);
    assertSameValue(run.json.origin, { ...record, source, host: HOST_WINDOWS, host_label: record.host_label }, `the final origin, ${record.state}`);
    assert.deepEqual(Object.keys(run.json.origin), ['state', 'tool', 'session_id', 'source', 'host', 'host_label']);
    assert.equal(hostSource.calls, 1, `one host read, ${record.state}`);
    assert.equal(run.json.session_id, GUEST, 'session_id stays the guest');
  }
}));

test('Codex hook: an envelope without origin (format 1, and format 2 without the field) starts ask without --origin-record; the normal determination of the hook process applies', withHookRig(async (rig) => {
  for (const fields of [rig.fields({ format_version: 1 }), rig.fields()]) {
    rig.writeEnvelope(fields);
    const run = await hookRun(rig, { env: HOOK_ENV, hostSource: countingSource(RAW_LINUX) });
    assert.equal(run.args.includes('--origin-record'), false, `format ${fields.format_version}`);
    assertSameValue(run.json.origin, { state: 'observed', tool: 'claude', session_id: 'hook-claude-session', source: 'CLAUDE_CODE_SESSION_ID', host: HOST_LINUX, host_label: 'hook label' }, `format ${fields.format_version}`);
  }
  assert.equal(askArguments({ entry: 'e', requestFile: 'r', root: 'w', answerFile: 'a', model: 'm', thinking: undefined, maxTurns: 1, timeoutMs: 1, origin: undefined }).includes('--origin-record'), false);
}));

test('Codex hook: an envelope of format 1 with origin, or with an invalid origin, is refused and starts nothing', withHookRig(async (rig) => {
  for (const fields of [rig.fields({ format_version: 1, origin: { state: 'unknown', tool: null, session_id: null, source: null, host_label: null } }), rig.fields({ origin: { state: 'observed', tool: 'claude', session_id: 'x', source: 'CODEX_THREAD_ID', host_label: null } }), rig.fields({ origin: null })]) {
    rig.writeEnvelope(fields);
    let started = 0;
    const output = await runHandoffHook({ input: rig.event(), platform: 'win32', startAsk: async () => { started += 1; return { started: false }; } });
    assert.equal(started, 0);
    assert.ok(JSON.parse(output).hookSpecificOutput.additionalContext.includes('envelope refused: origin, nothing run'), 'the fixed field name');
  }
}));

test('Codex hook: the whole way from ask --handoff in a Codex session to the ask on the host keeps the origin of the Codex session', withHookRig(async (rig) => {
  const request = path.join(rig.base, 'request.json');
  fs.writeFileSync(request, JSON.stringify(validRequest({ tool: 'vibe' })));
  const lines = [];
  const exit = await runAsk({ args: ['--request', request, '--root', rig.root, '--model', 'model-under-test', '--handoff'], callPaths: {}, env: { CODEX_THREAD_ID: 'codex-thread-77' }, print: (line) => lines.push(line), printError: () => {}, cwd: rig.cwd, platform: 'win32', randomBytes: rig.randomBytes, hostSource: () => assert.fail('no host read in the sandbox') });
  assert.equal(exit, 0, lines.join('\n'));
  const run = await hookRun(rig, { env: HOOK_ENV, hostSource: countingSource(RAW_MACOS) });
  assertSameValue(run.json.origin, { state: 'observed', tool: 'codex', session_id: 'codex-thread-77', source: 'handoff:CODEX_THREAD_ID', host: HOST_MACOS, host_label: null }, 'the final origin');
}));

// ---------------------------------------------------------------------------------------------
// The guest never sees the origin; old log lines stay

test('the call of the building block carries no origin: the request text is the request file, and no field but the environment names the originating session', withRig(async (rig) => {
  const requestText = JSON.stringify(validRequest());
  for (const args of [[], ['--origin', 'vibe:vibe-origin-55']]) {
    const r = await ask(rig, { args, env: { CLAUDE_CODE_SESSION_ID: ORIGINATOR }, request: rig.request(requestText), hostSource: countingSource() });
    assert.equal(r.exit, 0);
    const [call] = r.calls;
    assert.equal(Object.hasOwn(call, 'origin'), false);
    assert.equal(call.requestText, requestText, 'the request text unchanged');
    const { env: _env, ...rest } = call;
    const shown = JSON.stringify(rest);
    for (const text of [ORIGINATOR, 'vibe-origin-55', HOST_WINDOWS, 'origin']) assert.ok(!shown.includes(text), `the call names no origin (${text.length} characters)`);
  }
}));

test('an old log line of format 6 stays as it is; the new line is appended in format 7', withRig(async (rig) => {
  const log = rig.next('old.jsonl');
  const old = '{"time":"2026-12-01T08:00:00.000Z","tool":"claude","version":"0.0.0-test","model":"model-under-test","duration_ms":1200,"tokens":{"input_tokens":10,"output_tokens":5},"state":"approved","findings":{"MUST":0,"SHOULD":0,"MAY":0},"format_version":6,"rubric_id":null,"run_id":"mq-20261201T080000000Z-07070707","run":{},"request_type":"review","session_id":"session-under-test","reason":"verdict line found","abort_reason":{"state":"observed","value":null}}\n';
  fs.writeFileSync(log, old);
  const r = await ask(rig, { log, env: { CLAUDE_CODE_SESSION_ID: ORIGINATOR } });
  assert.equal(r.exit, 0);
  const text = fs.readFileSync(log, 'utf8');
  assert.ok(text.startsWith(old), 'the old line byte for byte');
  assert.equal(r.entries.length, 2);
  assert.equal(r.entries[0].format_version, 6);
  assert.equal(Object.hasOwn(r.entries[0], 'origin'), false);
  assert.equal(r.entries[1].format_version, 7);
  assert.equal(r.entries[1].origin.session_id, ORIGINATOR);
}));

test('package: scripts/origin.mjs and the Vibe hook are in the package and in the public release list', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8'));
  assert.ok(pkg.files.includes('scripts/origin.mjs'), 'scripts/origin.mjs in files');
  assert.ok(pkg.files.includes('tools/'), 'the hook below tools/');
  const list = JSON.parse(fs.readFileSync(path.join(repo, 'release', 'public-files.json'), 'utf8'));
  for (const file of ['scripts/origin.mjs', 'docs/panel-output.schema.json', 'tests/origin.test.mjs', 'tools/vibe/hooks/pretool-origin.mjs']) {
    assert.ok(list.public.includes(file), `public: ${file}`);
  }
});

// ---------------------------------------------------------------------------------------------
// The Vibe hook

const SESSION = 'vibe-session-0a1b';
const vibeEvent = (command, { toolName = 'file_system.bash', sessionId = SESSION, extra = {} } = {}) => Buffer.from(JSON.stringify({ session_id: sessionId, tool_name: toolName, tool_input: { command, timeout: 30, ...extra }, hook_event_name: 'pre_tool' }), 'utf8');
const commandOf = (output) => JSON.parse(output).hook_specific_output.tool_input.command;

test('Vibe hook: a direct call of modelquorum ask or panel gets --origin vibe:<session id> appended; the other fields of the tool input stay', () => {
  for (const [command, toolName] of [
    ['modelquorum ask --request r.json --root ws', 'file_system.bash'],
    ['modelquorum panel --request lineup.json --root ws --out out', 'process.start'],
    ['modelquorum ask --request "my file.json" --root \'w s\'', 'file_system.bash'],
  ]) {
    const output = runOriginHook({ input: vibeEvent(command, { toolName }) });
    assert.notEqual(output, '', command);
    const value = JSON.parse(output);
    assertSameList(Object.keys(value), ['hook_specific_output'], 'the one key');
    assertSameList(Object.keys(value.hook_specific_output), ['tool_input'], 'only tool_input');
    assert.equal(value.hook_specific_output.tool_input.command, `${command} --origin vibe:${SESSION}`);
    assert.equal(value.hook_specific_output.tool_input.timeout, 30, 'the other field');
  }
  // white space at the start or end: the command stays unchanged (no trim)
  assert.equal(runOriginHook({ input: vibeEvent('  modelquorum ask --request "my file.json" --root \'w s\'  ') }), '');
  assert.equal(extendedCommand('modelquorum ask --json', 'a.b_c-1'), 'modelquorum ask --json --origin vibe:a.b_c-1');
});

test('Vibe hook: the file stands alone; it has only static imports from node: and no dynamic import or require', () => {
  const source = fs.readFileSync(VIBE_HOOK_FILE, 'utf8');
  // Allowed: `import <bindings> from 'node:...';` at the very start of a line, where <bindings> is a
  // default name, `{ a, b as c }`, `* as ns`, or a default name followed by one of the other two.
  // Everything else that names `import` or `require` (indented imports, side-effect imports,
  // `import (` with a space, parentheses or comments in the binding part, require) fails;
  // `import.meta` is allowed.
  const name = String.raw`[A-Za-z_$][A-Za-z0-9_$]*`;
  const specifier = String.raw`${name}(?:[ \t]+as[ \t]+${name})?`;
  const named = String.raw`\{[ \t]*${specifier}(?:[ \t]*,[ \t]*${specifier})*[ \t]*,?[ \t]*\}`;
  const namespace = String.raw`\*[ \t]+as[ \t]+${name}`;
  const bindings = String.raw`(?:${name}(?:[ \t]*,[ \t]*(?:${named}|${namespace}))?|${named}|${namespace})`;
  const allowedImport = new RegExp(String.raw`^import[ \t]+${bindings}[ \t]+from[ \t]+(['"])node:[a-z/]+\1;[ \t]*\r?$`, 'gm');
  assert.ok((source.match(allowedImport) ?? []).length > 0, 'the file has imports');
  const rest = source.replace(allowedImport, '').replace(/\bimport\.meta\b/g, '');
  assert.doesNotMatch(rest, /\b(?:import|require)\b/, 'only static imports from node:, no dynamic import or require');
});

test('Vibe hook: its id rule equals ORIGIN_ID of scripts/origin.mjs', () => {
  assert.equal(VIBE_ORIGIN_ID.source, ORIGIN_ID.source);
  assert.equal(VIBE_ORIGIN_ID.flags, ORIGIN_ID.flags);
});

test('Vibe hook: a copy alone in an empty folder under the house name gives the same answer as the original', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-vibe-origin-copy-'));
  try {
    const copy = path.join(dir, 'pretool-modelquorum-origin-add.mjs');
    fs.copyFileSync(VIBE_HOOK_FILE, copy);
    const input = JSON.stringify({ session_id: 'probe-1', tool_name: 'file_system.bash', tool_input: { command: 'modelquorum ask probe' } });
    const outputs = [VIBE_HOOK_FILE, copy].map((file) => {
      const result = spawnSync(process.execPath, [file], { input, encoding: 'utf8', env: { SystemRoot: process.env.SystemRoot ?? '' } });
      assert.equal(result.status, 0, file);
      assert.equal(commandOf(result.stdout), 'modelquorum ask probe --origin vibe:probe-1', file);
      return result.stdout;
    });
    assert.equal(outputs[1], outputs[0]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Vibe hook: white space at the start or end (U+00A0 included) leaves the command unchanged; an accepted command keeps its text as the prefix', () => {
  for (const command of [' modelquorum ask probe', ' modelquorum ask probe', 'modelquorum ask probe ']) {
    assert.equal(runOriginHook({ input: vibeEvent(command) }), '', `unchanged: ${JSON.stringify(command)}`);
  }
  const command = 'modelquorum ask probe';
  const output = runOriginHook({ input: vibeEvent(command) });
  assert.notEqual(output, '');
  assert.ok(commandOf(output).startsWith(command), 'the original text is the prefix');
});

test('Vibe hook: the command stays unchanged (no output) for an existing --origin, a chain, a comment, an odd number of quotes, a final backslash, a foreign command', () => {
  const unchanged = [
    'modelquorum ask --request r.json --origin claude:abc',
    'modelquorum ask --request r.json --origin-record x',
    'modelquorum ask --request r.json "--origin" claude:abc',
    "modelquorum ask --request r.json '--origin-record' x",
    'modelquorum ask --request r.json --ori"gin" claude:abc',
    'modelquorum panel --origin claude:abc --request r.json',
    // an escaped quote inside "..." does not end the quote: --origin is an argument of its own here
    'modelquorum ask --request "a\\".json" --origin claude:abc --root "b\\"c"',
    // an escaped quote outside quotes: the shell gives --origin as an argument of its own
    "modelquorum ask --request x\\' --origin claude:abc y\\'",
    'modelquorum ask --request r.json && rm -rf x',
    'modelquorum ask --request r.json # note',
    'modelquorum ask --request "r.json',
    "modelquorum ask --request 'r.json",
    'modelquorum ask --request r.json \\',
    'modelquorum ask --request r.json; echo x',
    'modelquorum ask --request r.json | tee x',
    'modelquorum ask --request $(cat x)',
    'modelquorum ask --request r.json > out.txt',
    'modelquorum ask --request `x`',
    'modelquorum ask --request {a,b}',
    'modelquorum ask --request r.json\nmodelquorum panel',
    'git status',
    'echo modelquorum ask --json',
    'modelquorumx ask --json',
    'modelquorum ask',
    'modelquorum selftest --tool claude',
    'npx modelquorum ask --json',
    // one case per refused character (CR included in the line breaks)
    ...[';', '&', '|', '<', '>', '#', '\x60', '$', '(', ')', '{', '}', '\n', '\r'].map((part) => `modelquorum ask --request a${part}b`),
  ];
  for (const command of unchanged) assert.equal(runOriginHook({ input: vibeEvent(command) }), '', `unchanged: ${command.length} characters`);
});

test('Vibe hook: --origin counts only as a whole argument; inside a value or as part of a longer word the command is extended', () => {
  for (const command of [
    'modelquorum ask --request a--originb --root ws',
    'modelquorum ask --request "x --origin y.json" --root ws',
    'modelquorum ask --request r.json --originx',
    'modelquorum ask --request r.json --origin-records',
    // escaped quotes inside "..." without the option
    'modelquorum ask --request "a\\".json" --root "b\\"c"',
    'modelquorum ask --request "a\\" --origin \\"b.json" --root ws',
    // the form with = is no option of ask or panel (usage error: value must be given as a separate argument)
    'modelquorum ask --request r.json --origin=claude:abc',
  ]) {
    const output = runOriginHook({ input: vibeEvent(command) });
    assert.notEqual(output, '', command);
    assert.equal(commandOf(output), `${command} --origin vibe:${SESSION}`);
  }
});

test('Vibe hook: an id that breaks the id rule, another tool and a broken event give no output', () => {
  const command = 'modelquorum ask --request r.json';
  for (const sessionId of ['has space', '-x', 'a;b', 'x'.repeat(129), '', 42, null]) assert.equal(runOriginHook({ input: vibeEvent(command, { sessionId }) }), '', `id ${String(sessionId).length}`);
  for (const toolName of ['file_system.read', 'bash', 'Bash', '', null]) assert.equal(runOriginHook({ input: vibeEvent(command, { toolName }) }), '', `tool ${toolName}`);
  const broken = [
    Buffer.alloc(0),
    Buffer.from('not json'),
    Buffer.from('[]'),
    Buffer.from('null'),
    Buffer.from(JSON.stringify({ session_id: SESSION, tool_name: 'file_system.bash' })),
    Buffer.from(JSON.stringify({ session_id: SESSION, tool_name: 'file_system.bash', tool_input: 'modelquorum ask --json' })),
    Buffer.from(JSON.stringify({ session_id: SESSION, tool_name: 'file_system.bash', tool_input: { command: 7 } })),
    Buffer.from([0xff, 0xfe, 0x00]),
    Buffer.alloc(VIBE_MAX_EVENT_BYTES + 1, 0x20),
  ];
  for (const input of broken) assert.equal(runOriginHook({ input }), '', `broken event of ${input.length} bytes`);
  assert.equal(runOriginHook({ input: 'not bytes' }), '');
});

test('Vibe hook: started as a program it reads the event from stdin, prints the answer and ends with exit code 0, also for a broken event', () => {
  const good = spawnSync(process.execPath, [VIBE_HOOK_FILE], { input: vibeEvent('modelquorum ask --json'), encoding: 'utf8', env: { SystemRoot: process.env.SystemRoot ?? '' } });
  assert.equal(good.status, 0);
  assert.equal(commandOf(good.stdout), `modelquorum ask --json --origin vibe:${SESSION}`);
  const broken = spawnSync(process.execPath, [VIBE_HOOK_FILE], { input: 'not json', encoding: 'utf8', env: { SystemRoot: process.env.SystemRoot ?? '' } });
  assert.equal(broken.status, 0);
  assert.equal(broken.stdout, '');
});
