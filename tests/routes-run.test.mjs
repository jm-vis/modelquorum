// Calls through routes end to end: `ask`, `panel` and
// `selftest --route` with the shared Claude call path bound to a local stand-in program that the test
// resolver finds on the search path of the environment the call hands on (real child processes, the
// real version reader, the real version step of `versions`), and with the start counters of the
// block. No model tool is ever started. The value of the named variable is synthetic in every test.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAX_REQUEST_BYTES, RESULT_STATES } from '../protocol/contract.mjs';
import { FORMAT_VERSION, runAsk } from '../scripts/ask.mjs';
import { runPanel } from '../scripts/panel.mjs';
import { routeLine } from '../scripts/routes.mjs';
import { runSelftestCommand } from '../scripts/selftest-command.mjs';
import { readRecord, RECORD_FILE_OPS, recordText } from '../scripts/version-record.mjs';
import { readInstalledVersion } from '../scripts/versions.mjs';
import { createCallPath as createClaudeCallPath } from '../tools/claude/call-path.mjs';
import { guestStartCounter as claudeGuests, readVersion, readVersionAs, versionStartCounter as claudeVersions } from '../tools/claude/run.mjs';
import { guestStartCounter as vibeGuests } from '../tools/vibe/run.mjs';
import { derive, processExists, waitForFile } from './claude-helpers.mjs';
import { answerEntry, deriveStdout, makeStandIn as makeVibeStandIn, standInCallPath as vibeStandInPath } from './vibe-helpers.mjs';
import { assertSameList, assertSameValue, makeWorkspace, UNKNOWN_ORIGIN, UNKNOWN_ORIGIN_LINE, validRequest } from './helpers.mjs';
import { isolateTemp, makeVersionStandIns } from './versions-helpers.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const STAND_IN_NAME = 'route-stand-in.mjs';
const STAND_IN_SOURCE = path.join(here, STAND_IN_NAME);

// Every synthetic folder of the runs lies in a temp folder of its own; the control files of the
// routes lie in the sibling folder `stateBase`, outside every workspace root of the runs.
const temp = isolateTemp();
after(() => temp.restore());

/** The synthetic value of the named variable in these tests (the probe value), and the address of the routes. */
const PROBE_VALUE = 'mq-probe-5e1d07c4';
const ADDRESS = 'http://localhost:11434';
const MODEL = 'org/qwen3.5:9b';
const INSTALLED = '2.1.319';
const NOW = Date.parse('2026-11-30T09:00:00Z');
const TODAY = '2026-11-30';

const LOCAL = Object.freeze({ id: 'local', tool: 'claude', model: MODEL, data_class: 'internal test data', provider: { base_url: ADDRESS, credential_env: 'MQ_SYNTH_ACCESS' } });
const PLAIN = Object.freeze({ id: 'plain', tool: 'claude', model: 'plain-model', data_class: 'public' });
const CX = Object.freeze({ id: 'cx', tool: 'codex', model: 'gpt-x', data_class: 'internal' });
const VB = Object.freeze({ id: 'vb', tool: 'vibe', model: 'vibe-model', data_class: 'internal' });
const ROUTES = Object.freeze([LOCAL, PLAIN, CX, VB]);
const FALLBACKS = Object.freeze({ list: ['cx', 'local', 'plain'] });

/** The record of a route as a green self-test writes it. */
const recordOf = (route, over = {}) => ({ tool: route.tool, address: route.provider === undefined ? null : route.provider.base_url, model_requested: route.model, model_observed: 'claude-sonnet-5-5', version: INSTALLED, checked: TODAY, ...over });

/** The test resolver: the stand-in found on the search path of the environment the call hands on. */
function routeResolve({ env }) {
  const key = Object.keys(env ?? {}).find((name) => name.toUpperCase() === 'PATH');
  for (const folder of (key === undefined ? '' : env[key]).split(path.delimiter)) {
    if (folder !== '' && fs.existsSync(path.join(folder, STAND_IN_NAME))) return { ok: true, command: process.execPath, leadingArgs: [path.join(folder, STAND_IN_NAME)], via: 'stand-in' };
  }
  return { ok: false, state: 'skipped', exit: RESULT_STATES.skipped, reason: 'stand-in not on the search path' };
}

const claudePath = () => createClaudeCallPath({ resolve: routeResolve, readVersion });

/** The version step of `versions` with the test resolver (the binding of the entry, `scripts/command.mjs`). */
const installedOf = (extra = {}) => ({ tool, env }) => readInstalledVersion({ bindings: { readVersionAs, claude: { resolve: routeResolve }, ...extra }, tool, env });

const approvedOutput = (text = 'VERDICT: APPROVED') => derive((o) => { o.result = text; });

function makeRig() {
  const ws = makeWorkspace();
  const base = fs.mkdtempSync(path.join(temp.stateBase, 'rig-'));
  const bin = path.join(base, 'bin');
  fs.mkdirSync(bin);
  fs.copyFileSync(STAND_IN_SOURCE, path.join(bin, STAND_IN_NAME));
  const files = {
    routes: path.join(base, 'routes.json'),
    state: path.join(base, 'state.json'),
    log: path.join(base, 'runs.jsonl'),
    marker: path.join(base, 'marker.jsonl'),
    output: path.join(base, 'output.json'),
    answer: path.join(base, 'answer.md'),
    request: path.join(base, 'request.json'),
  };
  fs.writeFileSync(files.request, JSON.stringify(validRequest()));
  fs.writeFileSync(files.output, JSON.stringify(approvedOutput()));
  fs.writeFileSync(files.routes, JSON.stringify({ routes: ROUTES, fallbacks: FALLBACKS }));
  let n = 0;
  const system = Object.fromEntries(['SystemRoot', 'TEMP', 'TMP'].filter((name) => typeof process.env[name] === 'string').map((name) => [name, process.env[name]]));
  return {
    ws,
    base,
    bin,
    files,
    /** The environment of the caller: the search path with the stand-in, the stand-in settings, the named variable. */
    env: (over = {}) => ({ ...system, PATH: bin, MQ_ROUTE_MARKER: files.marker, MQ_ROUTE_EXPECT_ADDRESS: ADDRESS, MQ_ROUTE_EXPECT_ACCESS: PROBE_VALUE, MQ_ROUTE_EXPECT_MODEL: MODEL, MQ_ROUTE_OUTPUT: files.output, MQ_SYNTH_ACCESS: PROBE_VALUE, ...over }),
    routesFile(routes = ROUTES, fallbacks = FALLBACKS, file = files.routes) {
      fs.writeFileSync(file, JSON.stringify({ routes, fallbacks }));
      return file;
    },
    record(routes, entries = {}) {
      fs.writeFileSync(files.state, recordText(entries, routes));
    },
    output: (value) => fs.writeFileSync(files.output, typeof value === 'string' ? value : JSON.stringify(value)),
    file(name, content) {
      const file = path.join(base, name);
      if (content !== undefined) fs.writeFileSync(file, content);
      return file;
    },
    request(over) {
      n += 1;
      const file = path.join(base, `request-${n}.json`);
      fs.writeFileSync(file, JSON.stringify(validRequest(over)));
      return file;
    },
    marks: () => (fs.existsSync(files.marker) ? fs.readFileSync(files.marker, 'utf8').split('\n').filter((line) => line !== '').map((line) => JSON.parse(line)) : []),
    logLines: () => (fs.existsSync(files.log) ? fs.readFileSync(files.log, 'utf8').split('\n').filter((line) => line !== '').map((line) => JSON.parse(line)) : []),
    cleanup() {
      fs.rmSync(base, { recursive: true, force: true });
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

/** Snapshot of the guest and version starts of the Claude block. */
function starts() {
  const guest = claudeGuests.count;
  const version = claudeVersions.count;
  return () => ({ guest: claudeGuests.count - guest, version: claudeVersions.count - version });
}

/**
 * The call paths, each wrapped: a call of the building block is counted, and the lines printed until
 * that moment (stdout and the error output) are kept, so a test sees what was shown before the call.
 */
function watched(paths, lines, errors) {
  const atCall = [];
  const wrapped = {};
  for (const tool of ['claude', 'codex', 'vibe']) {
    wrapped[tool] = async (options) => {
      atCall.push({ tool, lines: [...lines], errors: [...errors], model: options.model });
      if (typeof paths[tool] !== 'function') throw new Error(`no call path for ${tool} in this test`);
      return paths[tool](options);
    };
  }
  return { callPaths: wrapped, atCall };
}

const fixedBytes = () => Buffer.from([1, 2, 3, 4]);

async function ask(rig, extra, { env = rig.env(), json = false, paths = { claude: claudePath() }, installed = installedOf(), request = rig.files.request } = {}) {
  const lines = [];
  const errors = [];
  const w = watched(paths, lines, errors);
  const delta = starts();
  const args = ['--request', request, '--root', rig.ws.root, ...extra, ...(json ? ['--json'] : [])];
  const exit = await runAsk({ args, callPaths: w.callPaths, env, print: (line) => lines.push(line), printError: (line) => errors.push(line), installedVersion: installed, now: () => NOW, randomBytes: fixedBytes });
  return { exit, lines, errors, atCall: w.atCall, ...delta() };
}

const routeArgs = (rig, id = 'local') => ['--route', id, '--routes', rig.files.routes, '--state', rig.files.state];
const fallbackArgs = (rig, name = 'list') => ['--fallback', name, '--routes', rig.files.routes, '--state', rig.files.state];
const usageLine = (r) => r.lines.find((line) => line.startsWith('usage error: '));

/** Every text a call of `modelquorum` wrote: its lines, its error lines and the files it wrote. */
function writtenTexts(rig, r, extraFiles = []) {
  const texts = [...r.lines, ...r.errors];
  for (const file of [rig.files.log, rig.files.state, rig.files.answer, ...extraFiles]) if (fs.existsSync(file)) texts.push(fs.readFileSync(file, 'utf8'));
  return texts;
}

// ---------------------------------------------------------------------------------------------
// The hand-over of address and access value

test('a route with provider: the stand-in, started from the search path, gets address and access value in the two variables of PROVIDER_VARIABLES and the model as one argument; other spellings are replaced, not doubled; ANTHROPIC_API_KEY is gone; the quiet switches are set; the environment of the caller and process.env are unchanged', withRig(async (rig) => {
  rig.record({ local: recordOf(LOCAL) });
  const env = rig.env({ anthropic_base_url: 'http://not-this-address', Anthropic_Auth_Token: 'other', ANTHROPIC_API_KEY: 'k1', anthropic_api_key: 'k2' });
  const callerBefore = JSON.stringify(env);
  const names = ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY'];
  const processBefore = names.map((name) => [name, Object.hasOwn(process.env, name), process.env[name]]);
  const r = await ask(rig, [...routeArgs(rig), '--log', rig.files.log], { env });
  assert.equal(r.exit, 0, r.lines.join('\n'));
  // one guest start; two version starts: the version step of the route and step 8 of the block
  assert.deepEqual({ guest: r.guest, version: r.version }, { guest: 1, version: 2 });
  const marks = rig.marks();
  const guest = marks.filter((mark) => mark.start === 'guest');
  assert.equal(guest.length, 1);
  assert.deepEqual(guest[0], { start: 'guest', address: 'equal', access: 'equal', api_key: 'absent', address_keys: 1, access_keys: 1, quiet: 'set', entrypoint: 'absent', child_session: 'absent', kept: 'absent', model: 'equal' });
  for (const mark of marks.filter((entry) => entry.start === 'version')) assert.deepEqual(mark, { start: 'version', address: 'equal', access: 'equal', api_key: 'absent', address_keys: 1, access_keys: 1, quiet: 'set', entrypoint: 'absent', child_session: 'absent', kept: 'absent' });
  assert.equal(JSON.stringify(env), callerBefore, 'the environment of the caller is unchanged');
  const processAfter = names.map((name) => [name, Object.hasOwn(process.env, name), process.env[name]]);
  assert.ok(JSON.stringify(processAfter) === JSON.stringify(processBefore), 'process.env is unchanged');
}));

test('a route without provider hands the environment of the caller on as it is (no address, nothing taken out)', withRig(async (rig) => {
  rig.record({ plain: recordOf(PLAIN) });
  const r = await ask(rig, routeArgs(rig, 'plain'), { env: rig.env({ ANTHROPIC_API_KEY: 'k1' }) });
  assert.equal(r.exit, 0, r.lines.join('\n'));
  const guest = rig.marks().find((mark) => mark.start === 'guest');
  assert.equal(guest.address, 'missing');
  assert.equal(guest.api_key, 'present', 'without provider nothing is taken out');
}));

// The two variables a tool session of the Claude desktop app sets (HOST_SESSION_VARIABLES): with
// them the guest would send the sign-in of the session instead of the access value of the route.
// The values are synthetic; the stand-in reports presence only.
const HOST_SESSION = Object.freeze({ CLAUDE_CODE_ENTRYPOINT: 'synthetic-a', claude_code_entrypoint: 'synthetic-b', Claude_Code_Child_Session: 'synthetic-c', CLAUDE_CODE_SYNTH_OTHER: 'synthetic-d' });
const hostMarks = (marks) => marks.map((mark) => ({ start: mark.start, entrypoint: mark.entrypoint, child_session: mark.child_session, kept: mark.kept }));

test('ask, a route with provider: CLAUDE_CODE_ENTRYPOINT and CLAUDE_CODE_CHILD_SESSION in any letter case do not reach the version start or the guest, another CLAUDE_CODE_ variable does; the environment of the caller is unchanged', withRig(async (rig) => {
  rig.record({ local: recordOf(LOCAL) });
  const env = rig.env(HOST_SESSION);
  const callerBefore = JSON.stringify(env);
  const r = await ask(rig, routeArgs(rig), { env });
  assert.equal(r.exit, 0, r.lines.join('\n'));
  const marks = hostMarks(rig.marks());
  assert.deepEqual(marks.map((mark) => mark.start).sort(), ['guest', 'version', 'version'], 'one guest start, two version starts');
  for (const mark of marks) assert.deepEqual(mark, { start: mark.start, entrypoint: 'absent', child_session: 'absent', kept: 'present' });
  assert.equal(JSON.stringify(env), callerBefore, 'the environment of the caller is unchanged');
}));

test('ask, a route without provider: CLAUDE_CODE_ENTRYPOINT and CLAUDE_CODE_CHILD_SESSION reach the guest (the call needs the sign-in of the caller)', withRig(async (rig) => {
  rig.record({ plain: recordOf(PLAIN) });
  const env = rig.env(HOST_SESSION);
  const callerBefore = JSON.stringify(env);
  const r = await ask(rig, routeArgs(rig, 'plain'), { env });
  assert.equal(r.exit, 0, r.lines.join('\n'));
  const guest = rig.marks().find((mark) => mark.start === 'guest');
  assert.deepEqual({ entrypoint: guest.entrypoint, child_session: guest.child_session, kept: guest.kept }, { entrypoint: 'present', child_session: 'present', kept: 'present' });
  assert.equal(JSON.stringify(env), callerBefore, 'the environment of the caller is unchanged');
}));

test('ask without a route: CLAUDE_CODE_ENTRYPOINT and CLAUDE_CODE_CHILD_SESSION reach the guest', withRig(async (rig) => {
  const env = rig.env(HOST_SESSION);
  const callerBefore = JSON.stringify(env);
  const r = await ask(rig, ['--model', 'model-a'], { env });
  assert.equal(r.exit, 0, r.lines.join('\n'));
  const guest = rig.marks().find((mark) => mark.start === 'guest');
  assert.deepEqual({ entrypoint: guest.entrypoint, child_session: guest.child_session, kept: guest.kept }, { entrypoint: 'present', child_session: 'present', kept: 'present' });
  assert.equal(JSON.stringify(env), callerBefore, 'the environment of the caller is unchanged');
}));

test('selftest --route, a route with provider: CLAUDE_CODE_ENTRYPOINT and CLAUDE_CODE_CHILD_SESSION do not reach the guest, another CLAUDE_CODE_ variable does; the environment of the caller is unchanged', withRig(async (rig) => {
  rig.output(approvedOutput('I read: @FILE@\n\nVERDICT: APPROVED'));
  const env = rig.env({ ...HOST_SESSION, MQ_ROUTE_READ: 'note.txt' });
  const callerBefore = JSON.stringify(env);
  const r = await selftest(rig, ['--route', 'local', '--routes', rig.files.routes, '--state', rig.files.state], { env });
  assert.equal(r.exit, 0, r.lines.join('\n'));
  const marks = rig.marks();
  assert.ok(marks.some((mark) => mark.start === 'guest'), 'the guest ran');
  assert.ok(marks.every((mark) => mark.entrypoint === 'absent' && mark.child_session === 'absent' && mark.kept === 'present'), JSON.stringify(hostMarks(marks)));
  assert.equal(JSON.stringify(env), callerBefore, 'the environment of the caller is unchanged');
}));

test('panel, a seat through a route with provider: CLAUDE_CODE_ENTRYPOINT and CLAUDE_CODE_CHILD_SESSION do not reach the guest, another CLAUDE_CODE_ variable does; the environment of the caller is unchanged', withRig(async (rig) => {
  rig.record({ local: recordOf(LOCAL) });
  const env = rig.env(HOST_SESSION);
  const callerBefore = JSON.stringify(env);
  const r = await panel(rig, [{ id: 'a', tool: 'claude', role: 'voting', route: 'local' }], { env });
  assert.equal(r.exit, 0, r.lines.join('\n'));
  assert.equal(r.guest, 1);
  const marks = rig.marks();
  assert.ok(marks.some((mark) => mark.start === 'guest'), 'the guest ran');
  assert.ok(marks.every((mark) => mark.entrypoint === 'absent' && mark.child_session === 'absent' && mark.kept === 'present'), JSON.stringify(hostMarks(marks)));
  assert.equal(JSON.stringify(env), callerBefore, 'the environment of the caller is unchanged');
}));

// ---------------------------------------------------------------------------------------------
// The secret probe

test('ask: the probe value reaches the guest, which returns it on its output and error output; it is in no text of ask (text, --json, error output, route line, run log, record file, answer file)', withRig(async (rig) => {
  rig.record({ local: recordOf(LOCAL) });
  const env = rig.env({ MQ_ROUTE_LEAK: '1' });
  for (const json of [false, true]) {
    fs.rmSync(rig.files.answer, { force: true });
    const r = await ask(rig, [...routeArgs(rig), '--log', rig.files.log, '--answer', rig.files.answer], { env, json });
    assert.equal(r.exit, RESULT_STATES.error, `json ${json}`);
    assert.equal(r.guest, 1, 'the guest ran');
    assert.ok(writtenTexts(rig, r).every((text) => !text.includes(PROBE_VALUE)), `the value is in no output, json ${json}`);
  }
  assert.ok(rig.marks().filter((mark) => mark.start === 'guest').every((mark) => mark.access === 'equal'), 'the value reached the guest');
}));

test('selftest --route: the value returned by the guest is in no line and not in the record file; no record is written', withRig(async (rig) => {
  const env = rig.env({ MQ_ROUTE_LEAK: '1' });
  const r = await selftest(rig, ['--route', 'local', '--routes', rig.files.routes, '--state', rig.files.state], { env });
  assert.notEqual(r.exit, 0);
  assert.equal(fs.existsSync(rig.files.state), false, 'no record file');
  assert.ok(writtenTexts(rig, r).every((text) => !text.includes(PROBE_VALUE)));
  assert.ok(rig.marks().some((mark) => mark.start === 'guest' && mark.access === 'equal'), 'the value reached the guest');
}));

test('panel: the value returned by the guest is in no line of stdout or the error output, not in <seat>.ask.json, <seat>.ask.txt or the run log', withRig(async (rig) => {
  rig.record({ local: recordOf(LOCAL) });
  for (const json of [false, true]) {
    const r = await panel(rig, [{ id: 'a', tool: 'claude', role: 'voting', route: 'local' }], { env: rig.env({ MQ_ROUTE_LEAK: '1' }), json });
    assert.equal(r.guest, 1);
    assert.equal(rig.marks().filter((mark) => mark.start === 'guest').at(-1)?.access, 'equal', `the value reached the guest of the seat, json ${json}`);
    const seatFiles = ['a.ask.json', 'a.ask.txt'].map((name) => path.join(r.out, name));
    assert.ok(seatFiles.every((file) => fs.existsSync(file)), 'the seat files exist');
    assert.ok(writtenTexts(rig, r, seatFiles).every((text) => !text.includes(PROBE_VALUE)), `json ${json}`);
  }
}));

// ---------------------------------------------------------------------------------------------
// The routes file and the options in a run

for (const extra of ['env', 'tools', 'args']) {
  test(`a route with the unknown field ${extra} is a usage error; zero guest and version starts, no call of the block`, withRig(async (rig) => {
    rig.record({ local: recordOf(LOCAL) });
    rig.routesFile([{ ...LOCAL, [extra]: ['x'] }], {});
    const r = await ask(rig, routeArgs(rig));
    assert.equal(r.exit, 2);
    assert.equal(usageLine(r), `usage error: routes[0].${extra}: unknown field`);
    assert.deepEqual({ guest: r.guest, version: r.version, calls: r.atCall.length }, { guest: 0, version: 0, calls: 0 });
  }));
}

test('a Claude route or fallback list with --thinking medium is a usage error before the version step: zero version starts, zero guest starts, no call of the block', withRig(async (rig) => {
  rig.record({ local: recordOf(LOCAL), plain: recordOf(PLAIN) });
  for (const [label, args] of [['route', routeArgs(rig)], ['route without provider', routeArgs(rig, 'plain')], ['fallback', fallbackArgs(rig)]]) {
    const r = await ask(rig, [...args, '--thinking', 'medium']);
    assert.equal(r.exit, 2, label);
    assert.equal(usageLine(r), 'usage error: --thinking: for claude not with --route or --fallback', label);
    assert.deepEqual({ guest: r.guest, version: r.version, calls: r.atCall.length }, { guest: 0, version: 0, calls: 0 }, label);
  }
}));

test('a valid routes file and a chosen route without --state and without MODELQUORUM_STATE_FILE: usage error, zero version and guest starts', withRig(async (rig) => {
  const r = await ask(rig, ['--route', 'local', '--routes', rig.files.routes]);
  assert.equal(r.exit, 2);
  assert.equal(usageLine(r), 'usage error: --state: missing required option (or the environment variable MODELQUORUM_STATE_FILE)');
  assert.deepEqual({ guest: r.guest, version: r.version }, { guest: 0, version: 0 });
}));

test('--route without --routes and without MODELQUORUM_ROUTES_FILE: usage error, nothing started', withRig(async (rig) => {
  const r = await ask(rig, ['--route', 'local', '--state', rig.files.state]);
  assert.equal(r.exit, 2);
  assert.equal(usageLine(r), 'usage error: --routes: missing required option (or the environment variable MODELQUORUM_ROUTES_FILE)');
  assert.deepEqual({ guest: r.guest, version: r.version }, { guest: 0, version: 0 });
}));

// The location rule of the two control files
const placeCases = [
  ['--routes is the workspace root', (rig) => ['--route', 'local', '--routes', rig.ws.root, '--state', rig.files.state], 'usage error: --routes: must lie outside the workspace root'],
  ['--state lies below the workspace root', (rig) => ['--route', 'local', '--routes', rig.files.routes, '--state', path.join(rig.ws.root, 'state.json')], 'usage error: --state: must lie outside the workspace root'],
  ['--routes is the file of --state', (rig) => ['--route', 'local', '--routes', rig.files.routes, '--state', rig.files.routes], 'usage error: --state: must not be the file of the routes file'],
  ['--routes is the file of --log', (rig) => ['--route', 'local', '--routes', rig.files.routes, '--state', rig.files.state, '--log', rig.files.routes], 'usage error: --routes: must not be the file of --log'],
  ['--state is the file of --log', (rig) => ['--route', 'local', '--routes', rig.files.routes, '--state', rig.files.state, '--log', rig.files.state], 'usage error: --state: must not be the file of --log'],
];
for (const [label, argsOf, line] of placeCases) {
  test(`location: ${label}: usage error, nothing started, the routes file byte for byte as before`, withRig(async (rig) => {
    rig.record({ local: recordOf(LOCAL) });
    const before = fs.readFileSync(rig.files.routes);
    const r = await ask(rig, argsOf(rig));
    assert.equal(r.exit, 2);
    assert.equal(usageLine(r), line);
    assert.deepEqual({ guest: r.guest, version: r.version }, { guest: 0, version: 0 });
    assert.ok(fs.readFileSync(rig.files.routes).equals(before));
  }));
}

test('location: the routes file only through MODELQUORUM_ROUTES_FILE below the workspace root is refused under the name of the variable', withRig(async (rig) => {
  rig.record({ local: recordOf(LOCAL) });
  const inside = path.join(rig.ws.root, 'routes.json');
  fs.copyFileSync(rig.files.routes, inside);
  const r = await ask(rig, ['--route', 'local', '--state', rig.files.state], { env: rig.env({ MODELQUORUM_ROUTES_FILE: inside }) });
  assert.equal(usageLine(r), 'usage error: MODELQUORUM_ROUTES_FILE: must lie outside the workspace root');
  assert.equal(r.guest + r.version, 0);
}));

test('location: both files only through the environment variables run; the options win over the variables', withRig(async (rig) => {
  rig.record({ local: recordOf(LOCAL) });
  const viaEnv = await ask(rig, ['--route', 'local'], { env: rig.env({ MODELQUORUM_ROUTES_FILE: rig.files.routes, MODELQUORUM_STATE_FILE: rig.files.state }) });
  assert.equal(viaEnv.exit, 0, viaEnv.lines.join('\n'));
  // the variables name a routes file without the route and a record file that is not there; the options name the right files
  const other = rig.routesFile([PLAIN], {}, rig.file('other-routes.json'));
  const wins = await ask(rig, routeArgs(rig), { env: rig.env({ MODELQUORUM_ROUTES_FILE: other, MODELQUORUM_STATE_FILE: rig.file('other-state.json') }) });
  assert.equal(wins.exit, 0, wins.lines.join('\n'));
}));

test('location: paths with $ and a backtick are taken as text (no shell line is built)', withRig(async (rig) => {
  const routes = rig.file('routes $HOME `x`.json', fs.readFileSync(rig.files.routes));
  const state = rig.file('state $(y) `z`.json', recordText({}, { local: recordOf(LOCAL) }));
  const r = await ask(rig, ['--route', 'local', '--routes', routes, '--state', state]);
  assert.equal(r.exit, 0, r.lines.join('\n'));
}));

// ---------------------------------------------------------------------------------------------
// The record of a route

test('the same route id with a changed address in a copy of the routes file: refused, zero version and guest starts', withRig(async (rig) => {
  rig.record({ local: recordOf(LOCAL) });
  rig.routesFile([{ ...LOCAL, provider: { ...LOCAL.provider, base_url: 'http://localhost:11435' } }], {});
  const r = await ask(rig, routeArgs(rig));
  assert.equal(r.exit, 2);
  assert.equal(usageLine(r), 'usage error: --route: the record of the route does not fit (address); run modelquorum selftest --route');
  assert.deepEqual({ guest: r.guest, version: r.version }, { guest: 0, version: 0 });
}));

test('the same route id with a changed model: refused, zero version and guest starts', withRig(async (rig) => {
  rig.record({ local: recordOf(LOCAL) });
  rig.routesFile([{ ...LOCAL, model: 'org/qwen3.5:14b' }], {});
  const r = await ask(rig, routeArgs(rig));
  assert.equal(usageLine(r), 'usage error: --route: the record of the route does not fit (model_requested); run modelquorum selftest --route');
  assert.deepEqual({ guest: r.guest, version: r.version }, { guest: 0, version: 0 });
}));

test('the same route id with a record of another tool: refused, zero version and guest starts', withRig(async (rig) => {
  rig.record({ local: recordOf(LOCAL, { tool: 'codex' }) });
  const r = await ask(rig, routeArgs(rig));
  assert.equal(usageLine(r), 'usage error: --route: the record of the route does not fit (tool); run modelquorum selftest --route');
  assert.deepEqual({ guest: r.guest, version: r.version }, { guest: 0, version: 0 });
}));

test('no record of the route (a record file without routes): refused before any start; the tool entry stays in force', withRig(async (rig) => {
  rig.record({}, { claude: { version: INSTALLED, checked: TODAY } });
  const r = await ask(rig, routeArgs(rig));
  assert.equal(usageLine(r), 'usage error: --route: no record for this route (run modelquorum selftest --route)');
  assert.equal(r.guest + r.version, 0);
  assert.equal(readRecord(rig.files.state).entries.claude.version, INSTALLED);
}));

test('an invalid record file (a route record with an extra field) counts as missing: refused, nothing started', withRig(async (rig) => {
  fs.writeFileSync(rig.files.state, JSON.stringify({ routes: { local: { ...recordOf(LOCAL), extra: 1 } } }));
  const r = await ask(rig, routeArgs(rig));
  assert.equal(usageLine(r), 'usage error: --route: no record for this route (run modelquorum selftest --route)');
  assert.equal(r.guest + r.version, 0);
}));

test('another installed version with an otherwise fitting record: refused, exactly one version start, zero guest starts', withRig(async (rig) => {
  rig.record({ local: recordOf(LOCAL) });
  const r = await ask(rig, routeArgs(rig), { env: rig.env({ MQ_ROUTE_VERSION: '2.1.400' }) });
  assert.equal(r.exit, 2);
  assert.equal(usageLine(r), 'usage error: --route: the installed version differs from the record of the route; run modelquorum selftest --route');
  assert.deepEqual({ guest: r.guest, version: r.version }, { guest: 0, version: 1 });
}));

test('an installed version that cannot be read: refused, at most one version start, zero guest starts', withRig(async (rig) => {
  rig.record({ local: recordOf(LOCAL) });
  const r = await ask(rig, routeArgs(rig), { env: rig.env({ MQ_ROUTE_VERSION: 'no version here' }) });
  assert.equal(r.exit, 2);
  assert.equal(usageLine(r), 'usage error: --route: the installed version cannot be read');
  assert.ok(r.version <= 1);
  assert.equal(r.guest, 0);
}));

// selftest --route

async function selftest(rig, args, { env = rig.env(), callPath = claudePath(), fileOps, codex } = {}) {
  const lines = [];
  const delta = starts();
  const atCall = [];
  const watchedPath = async (options) => {
    atCall.push([...lines]);
    return callPath(options);
  };
  const bindings = { claude: { callPath: watchedPath }, ...(codex ? { codex } : {}) };
  const exit = await runSelftestCommand({ args, bindings, env, print: (line) => lines.push(line), now: () => NOW, ...(fileOps ? { fileOps } : {}) });
  return { exit, lines, errors: [], atCall, ...delta() };
}

const selftestArgs = (rig, id = 'local') => ['--route', id, '--routes', rig.files.routes, '--state', rig.files.state];
const selftestOutput = () => approvedOutput('I read: @FILE@\n\nVERDICT: APPROVED');

test('selftest --route: a green self-test writes the record of the route (tool, address, requested and observed model, version and date of the proof record); no variable name, no access value; the line route: comes before the start', withRig(async (rig) => {
  rig.output(selftestOutput());
  rig.record({}, { claude: { version: '2.1.300', checked: '2026-11-01' } });
  const r = await selftest(rig, selftestArgs(rig), { env: rig.env({ MQ_ROUTE_READ: 'note.txt' }) });
  assert.equal(r.exit, 0, r.lines.join('\n'));
  assert.equal(r.lines[0], routeLine(LOCAL));
  assert.deepEqual(r.atCall, [[routeLine(LOCAL), 'workspace: ok - synthetic folder with one file']], 'the line route: was printed before the call, then the workspace line of the self-test');
  assert.equal(r.lines.at(-1), `record: written - route local, version ${INSTALLED}, checked ${TODAY}`);
  const read = readRecord(rig.files.state);
  assert.deepEqual({ ...read.routes.local }, recordOf(LOCAL));
  assert.deepEqual({ ...read.entries.claude }, { version: '2.1.300', checked: '2026-11-01' }, 'the tool entry survives the route record');
  const text = fs.readFileSync(rig.files.state, 'utf8');
  assert.ok(!text.includes('MQ_SYNTH_ACCESS') && !text.includes(PROBE_VALUE));
  assert.equal(rig.marks().find((mark) => mark.start === 'guest').model, 'equal', 'the model of the route reached the guest');
  // the record lets the route run
  const run = await ask(rig, routeArgs(rig));
  assert.equal(run.exit, 0, run.lines.join('\n'));
}));

const noRecordCases = [
  ['red (the guest fails)', (rig) => rig.env({ MQ_ROUTE_LEAK: '1' }), 'error'],
  ['open (approved without the sample word)', (rig) => rig.env(), 'no_answer'],
  ['skipped (the stand-in is not on the search path)', (rig) => rig.env({ PATH: rig.base }), 'skipped'],
];
for (const [label, envOf, state] of noRecordCases) {
  test(`selftest --route: ${label}: no record, the record file byte for byte as before`, withRig(async (rig) => {
    rig.record({}, { claude: { version: INSTALLED, checked: TODAY } });
    const before = fs.readFileSync(rig.files.state);
    const r = await selftest(rig, selftestArgs(rig), { env: envOf(rig) });
    assert.equal(r.exit, RESULT_STATES[state], r.lines.join('\n'));
    assert.ok(r.lines.at(-1).startsWith('record: not written - '), r.lines.at(-1));
    assert.ok(fs.readFileSync(rig.files.state).equals(before));
  }));
}

test('selftest --route: cut short (the guest is killed while it runs): no record', withRig(async (rig) => {
  rig.record({}, { claude: { version: INSTALLED, checked: TODAY } });
  const before = fs.readFileSync(rig.files.state);
  const ready = path.join(rig.base, 'ready.txt');
  const inner = claudePath();
  let pid;
  const callPath = async (options) => {
    const pending = inner({ ...options, env: { ...options.env, MQ_ROUTE_HANG: ready } });
    pid = Number(await waitForFile(ready));
    process.kill(pid, 'SIGKILL');
    return pending;
  };
  try {
    const r = await selftest(rig, selftestArgs(rig), { callPath });
    assert.equal(r.exit, RESULT_STATES.error, r.lines.join('\n'));
    assert.ok(r.lines.at(-1).startsWith('record: not written - '));
    assert.ok(fs.readFileSync(rig.files.state).equals(before));
  } finally {
    if (pid !== undefined && processExists(pid)) process.kill(pid, 'SIGKILL');
  }
}));

test('selftest --route: the write stops between the sibling file and the rename: record error, the old record stays in force', withRig(async (rig) => {
  rig.output(selftestOutput());
  rig.record({ local: recordOf(LOCAL, { version: '2.1.300' }) });
  const before = fs.readFileSync(rig.files.state);
  const fileOps = { ...RECORD_FILE_OPS, rename: () => { throw new Error('stopped before the rename'); } };
  const r = await selftest(rig, selftestArgs(rig), { env: rig.env({ MQ_ROUTE_READ: 'note.txt' }), fileOps });
  assert.equal(r.exit, RESULT_STATES.error);
  assert.equal(r.lines.at(-1), 'record: error - the record file could not be written (rename)');
  assert.ok(fs.readFileSync(rig.files.state).equals(before));
  assert.equal(readRecord(rig.files.state).routes.local.version, '2.1.300');
  assert.deepEqual(fs.readdirSync(rig.base).filter((name) => name.endsWith('.tmp')), [], 'the sibling file is removed');
}));

test('selftest --route: a new route record with which the record file reaches MAX_REQUEST_BYTES + 1 bytes is a record error; the old file stays byte for byte and its tool entry in force; at MAX_REQUEST_BYTES it is written (the read limit RECORD_READ_LIMIT = MAX_REQUEST_BYTES)', withRig(async (rig) => {
  rig.output(selftestOutput());
  const tools = { claude: { version: INSTALLED, checked: TODAY } };
  const padOf = (k) => ({ tool: 'codex', address: null, model_requested: 'pad', model_observed: 'x'.repeat(k), version: '1', checked: TODAY });
  // the text after the write: the tool entry, the record of `local` and the padding record `pad`;
  // its size grows by one byte per character of the padding, so k = MAX_REQUEST_BYTES + 1 - size(k = 0)
  const after = (k) => recordText(tools, { local: recordOf(LOCAL), pad: padOf(k) });
  const k = MAX_REQUEST_BYTES + 1 - Buffer.byteLength(after(0));
  assert.equal(Buffer.byteLength(after(k)), MAX_REQUEST_BYTES + 1, 'the text after the write: one byte above the limit');
  rig.record({ pad: padOf(k) }, tools);
  const before = fs.readFileSync(rig.files.state);
  const over = await selftest(rig, selftestArgs(rig), { env: rig.env({ MQ_ROUTE_READ: 'note.txt' }) });
  assert.equal(over.lines.at(-1), 'record: error - the record file could not be written (size)');
  assert.ok(fs.readFileSync(rig.files.state).equals(before));
  assert.equal(readRecord(rig.files.state).entries.claude.version, INSTALLED);
  // one byte less: exactly the limit, written
  rig.record({ pad: padOf(k - 1) }, tools);
  assert.equal(Buffer.byteLength(after(k - 1)), MAX_REQUEST_BYTES);
  const at = await selftest(rig, selftestArgs(rig), { env: rig.env({ MQ_ROUTE_READ: 'note.txt' }) });
  assert.equal(at.lines.at(-1), `record: written - route local, version ${INSTALLED}, checked ${TODAY}`);
  assert.equal(fs.statSync(rig.files.state).size, MAX_REQUEST_BYTES);
}));

test('selftest --route: a green self-test whose proof record names a model the record reader refuses (U+00AD): no record, the record file byte for byte as before and its tool entry in force', withRig(async (rig) => {
  const output = selftestOutput();
  const [usage] = Object.values(output.modelUsage);
  output.modelUsage = { 'a\u00ADb': usage };
  rig.output(output);
  rig.record({}, { claude: { version: INSTALLED, checked: TODAY } });
  const before = fs.readFileSync(rig.files.state);
  const r = await selftest(rig, selftestArgs(rig), { env: rig.env({ MQ_ROUTE_READ: 'note.txt' }) });
  assert.equal(r.lines.at(-1), 'record: not written - the model of the proof record cannot be recorded', r.lines.join('\n'));
  assert.equal(r.exit, RESULT_STATES.approved);
  assert.ok(fs.readFileSync(rig.files.state).equals(before));
  const read = readRecord(rig.files.state);
  assert.deepEqual([read.status, read.entries.claude?.version], ['read', INSTALLED]);
}));

const selftestUsage = [
  ['the same file for --routes and --state', (rig) => ['--route', 'local', '--routes', rig.files.routes, '--state', rig.files.routes], 'usage error: --state: must not be the file of the routes file'],
  ['a valid route without --state and without MODELQUORUM_STATE_FILE', (rig) => ['--route', 'local', '--routes', rig.files.routes], 'usage error: --state: missing required option (or the environment variable MODELQUORUM_STATE_FILE)'],
  ['--route without an id', () => ['--route'], 'usage error: --route: value missing'],
  ['an unknown option', (rig) => ['--route', 'local', '--model', 'x', '--routes', rig.files.routes], 'usage error: argument: unknown option'],
  ['an unknown route id', (rig) => selftestArgs(rig, 'nothing'), 'usage error: --route: unknown route id'],
  ['the named variable is empty', (rig) => selftestArgs(rig), 'usage error: credential_env: the named variable is missing or empty'],
  ['--state in the synthetic folder of the runs', (rig) => ['--route', 'local', '--routes', rig.files.routes, '--state', path.join(temp.runTmp, 'state.json')], 'usage error: --state: must lie outside the workspace root of the runs (the system temp folder)'],
];
for (const [label, argsOf, line] of selftestUsage) {
  test(`selftest --route: ${label}: usage error (exit 2), nothing started, the routes file byte for byte`, withRig(async (rig) => {
    const before = fs.readFileSync(rig.files.routes);
    const env = label === 'the named variable is empty' ? rig.env({ MQ_SYNTH_ACCESS: '' }) : rig.env();
    const r = await selftest(rig, argsOf(rig), { env });
    assert.equal(r.exit, 2);
    assert.equal(r.lines[1], line);
    assert.deepEqual({ guest: r.guest, version: r.version, calls: r.atCall.length }, { guest: 0, version: 0, calls: 0 });
    assert.ok(fs.readFileSync(rig.files.routes).equals(before));
  }));
}

test('selftest: a tool name with --route is the usage error of the tool form', withRig(async (rig) => {
  const r = await selftest(rig, ['claude', '--route', 'local']);
  assert.equal(r.exit, 2);
  assert.equal(r.lines[0], 'usage: node scripts/selftest.mjs claude|codex|vibe');
  assert.equal(r.guest, 0);
}));

test('selftest --route: a Codex route hands its model to the read call of the Codex self-test', withRig(async (rig) => {
  const seen = [];
  const codex = {
    callPath: async (options) => { seen.push(['read', options.model]); return { state: 'skipped', reason: 'stand-in skipped', started: false }; },
    probePath: async (options) => { seen.push(['probe', options.model]); return { state: 'error', reason: 'not reached' }; },
  };
  const r = await selftest(rig, selftestArgs(rig, 'cx'), { codex });
  assert.equal(r.exit, RESULT_STATES.skipped);
  assert.deepEqual(seen, [['read', 'gpt-x']]);
  assert.equal(r.lines.at(-1), 'record: not written - the self-test is not green');
}));

// ---------------------------------------------------------------------------------------------
// The fallback list

test('a fallback list without a fitting entry (no record, other tools): usage error, nothing started', withRig(async (rig) => {
  rig.record({});
  const r = await ask(rig, fallbackArgs(rig));
  assert.equal(r.exit, 2);
  assert.equal(usageLine(r), 'usage error: --fallback: no entry left (each is for another tool or has no fitting record; run modelquorum selftest --route)');
  assert.equal(r.guest + r.version, 0);
}));

test('--route of another tool than the request: usage error, nothing started', withRig(async (rig) => {
  rig.record({ cx: recordOf(CX) });
  const r = await ask(rig, routeArgs(rig, 'cx'));
  assert.equal(usageLine(r), 'usage error: --route: the tool of the route is not the tool of the request');
  assert.equal(r.guest + r.version, 0);
}));

test('the entry of another tool is skipped, the first route without a record is skipped, the next one with a record runs and is shown', withRig(async (rig) => {
  rig.record({ cx: recordOf(CX), plain: recordOf(PLAIN) });
  const r = await ask(rig, fallbackArgs(rig));
  assert.equal(r.exit, 0, r.lines.join('\n'));
  assert.equal(r.guest, 1);
  assert.equal(r.lines[0], routeLine(PLAIN));
  assert.equal(r.atCall[0].model, 'plain-model');
}));

test('another installed version of the chosen entry: usage error, no move to the next entry (one version start, zero guest starts)', withRig(async (rig) => {
  rig.record({ local: recordOf(LOCAL), plain: recordOf(PLAIN) });
  const r = await ask(rig, fallbackArgs(rig), { env: rig.env({ MQ_ROUTE_VERSION: '2.1.400' }) });
  assert.equal(r.exit, 2);
  assert.equal(usageLine(r), 'usage error: --fallback: the installed version differs from the record of the route; run modelquorum selftest --route');
  assert.deepEqual({ guest: r.guest, version: r.version, calls: r.atCall.length }, { guest: 0, version: 1, calls: 0 });
}));

test('an installed version of the chosen entry that cannot be read: usage error, no move to the next entry (one version start, zero guest starts)', withRig(async (rig) => {
  rig.record({ local: recordOf(LOCAL), plain: recordOf(PLAIN) });
  const r = await ask(rig, fallbackArgs(rig), { env: rig.env({ MQ_ROUTE_VERSION: 'no version here' }) });
  assert.equal(usageLine(r), 'usage error: --fallback: the installed version cannot be read');
  // one version start: the version step of the chosen entry `local`; a second one would be the next entry `plain`
  assert.deepEqual({ exit: r.exit, guest: r.guest, version: r.version, calls: r.atCall.length }, { exit: 2, guest: 0, version: 1, calls: 0 });
}));

test('the switch by hand with a new request file for the other tool runs (a Vibe route at the Vibe stand-in, real version step)', withRig(async (rig) => {
  const versions = makeVersionStandIns();
  const vibe = makeVibeStandIn();
  const tmp = fs.mkdtempSync(path.join(rig.base, 'vibe-'));
  try {
    rig.record({ vb: recordOf(VB, { version: '3.1.3' }) });
    const stdout = deriveStdout((entries) => { answerEntry(entries).content = [{ type: 'text', text: 'VERDICT: APPROVED' }]; });
    const env = { ...vibe.env({ stdout }), ...rig.env(), MQ_VERSION_VIBE: '3.1.3' };
    const vibeStarts = vibeGuests.count;
    const r = await ask(rig, routeArgs(rig, 'vb'), { env, request: rig.request({ tool: 'vibe' }), paths: { vibe: vibeStandInPath({ tmpDir: () => tmp }) }, installed: installedOf({ vibe: { resolve: versions.resolve('vibe') } }) });
    assert.equal(r.exit, 0, r.lines.join('\n'));
    assert.equal(vibeGuests.count - vibeStarts, 1);
    assert.equal(r.lines[0], routeLine(VB));
  } finally {
    vibe.cleanup();
    versions.cleanup();
  }
}));

// ---------------------------------------------------------------------------------------------
// Panel

let panelCount = 0;
async function panel(rig, seats, { env = rig.env(), json = true, extra, paths = { claude: claudePath() }, installed = installedOf(), mode = 'parallel', writeSeatFile, errorFails = () => false } = {}) {
  panelCount += 1;
  const lineup = path.join(rig.base, `lineup-${panelCount}.json`);
  fs.writeFileSync(lineup, JSON.stringify({ type: 'review', question: 'Is the change correct?', paths: ['a.txt'], mode, seats }));
  const out = path.join(rig.base, `out-${panelCount}`);
  const lines = [];
  const errors = [];
  const w = watched(paths, lines, errors);
  const delta = starts();
  const vibeStarts = vibeGuests.count;
  const args = ['--request', lineup, '--root', rig.ws.root, '--out', out, '--log', rig.files.log, '--round', '1', ...(extra ?? ['--routes', rig.files.routes, '--state', rig.files.state]), ...(json ? ['--json'] : [])];
  let n = 0;
  const exit = await runPanel({ args, callPaths: w.callPaths, env, print: (line) => lines.push(line), printError: (line) => { if (errorFails(line)) throw new Error('error output failed'); errors.push(line); }, now: () => NOW, randomBytes: (size) => { n += 1; return Buffer.alloc(size, n); }, installedVersion: installed, ...(writeSeatFile ? { writeSeatFile } : {}) });
  return { exit, lines, errors, out, atCall: w.atCall, json: json && lines.length === 1 ? JSON.parse(lines[0]) : undefined, vibe: vibeGuests.count - vibeStarts, ...delta() };
}

test('a seat with route and a seat with fallback run; each log line carries route and panel; the seats name their route', withRig(async (rig) => {
  rig.record({ local: recordOf(LOCAL) });
  const r = await panel(rig, [{ id: 'a', tool: 'claude', role: 'voting', route: 'local' }, { id: 'b', tool: 'claude', role: 'voting', fallback: 'list' }]);
  assert.equal(r.exit, 0, r.lines.join('\n'));
  assert.equal(r.guest, 2);
  assert.deepEqual(r.json.seats.map((seat) => [seat.id, seat.route, seat.model_requested]), [['a', 'local', MODEL], ['b', 'local', MODEL]]);
  const log = rig.logLines();
  assert.equal(log.length, 2);
  for (const entry of log) {
    assert.equal(entry.route, 'local');
    assert.equal(entry.panel.round, 1);
  }
  assert.equal(r.json.format_version, 3);
}));

test('sequential seats with a fallback list: when the record changes between two seats, the seat reports the route and the model its own run chose, as its announcement and its log line do', withRig(async (rig) => {
  rig.record({ local: recordOf(LOCAL), plain: recordOf(PLAIN) });
  const inner = claudePath();
  let calls = 0;
  // after the run of the first seat the record of `local` is gone: the second seat takes `plain`
  const claude = async (options) => {
    const result = await inner(options);
    calls += 1;
    if (calls === 1) rig.record({ plain: recordOf(PLAIN) });
    return result;
  };
  const r = await panel(rig, [{ id: 'a', tool: 'claude', role: 'voting', fallback: 'list' }, { id: 'b', tool: 'claude', role: 'voting', fallback: 'list' }], { mode: 'sequential', paths: { claude } });
  assert.equal(r.guest, 2, r.lines.join('\n'));
  assertSameList(r.errors, [`seat a ${routeLine(LOCAL)}`, `seat b ${routeLine(PLAIN)}`], 'the announcements');
  assert.deepEqual(rig.logLines().map((entry) => [entry.panel.seat, entry.route]), [['a', 'local'], ['b', 'plain']]);
  assert.deepEqual(r.json.seats.map((seat) => [seat.id, seat.route, seat.model_requested]), [['a', 'local', MODEL], ['b', 'plain', 'plain-model']]);
}));

const refusedAfterChange = [
  ['the next entry is chosen and its version differs', { plain: recordOf(PLAIN, { version: '2.1.400' }) }, ['plain', 'plain-model']],
  ['no entry fits any more', {}, [null, null]],
];
for (const [label, changed, [routeId, model]] of refusedAfterChange) {
  test(`sequential seats with a fallback list, the record changes between two seats and ${label}: the refused seat reports the route and the model its own run chose`, withRig(async (rig) => {
    rig.record({ local: recordOf(LOCAL), plain: recordOf(PLAIN) });
    const inner = claudePath();
    const claude = async (options) => {
      const result = await inner(options);
      rig.record(changed);
      return result;
    };
    const r = await panel(rig, [{ id: 'a', tool: 'claude', role: 'voting', fallback: 'list' }, { id: 'b', tool: 'claude', role: 'voting', fallback: 'list' }], { mode: 'sequential', paths: { claude } });
    assert.equal(r.guest, 1, r.lines.join('\n'));
    const [a, b] = r.json.seats;
    assert.deepEqual([a.route, a.model_requested], ['local', MODEL]);
    assert.deepEqual([b.state, b.run_id, b.route, b.model_requested], ['usage_error', null, routeId, model]);
  }));
}

const directRefusedAfterCheck = [
  ['its record is gone', (rig) => rig.record({})],
  ['its record no longer fits', (rig) => rig.record({ local: recordOf(LOCAL, { model_requested: 'other-model' }) })],
  ['its named variable is gone', (rig, env) => { delete env.MQ_SYNTH_ACCESS; }],
];
for (const [label, change] of directRefusedAfterCheck) {
  test(`a seat through a direct route whose ${label.replace('its ', '')} after the check before the start is refused in its run and reports the named route and its model`, withRig(async (rig) => {
    rig.record({ local: recordOf(LOCAL) });
    const env = rig.env();
    const inner = claudePath();
    const claude = async (options) => {
      const result = await inner(options);
      change(rig, env);
      return result;
    };
    const r = await panel(rig, [{ id: 'a', tool: 'claude', role: 'voting', model: 'model-b' }, { id: 'b', tool: 'claude', role: 'voting', route: 'local' }], { env, mode: 'sequential', paths: { claude } });
    assert.equal(r.guest, 1, r.lines.join('\n'));
    const [, b] = r.json.seats;
    assert.deepEqual([b.state, b.run_id, b.route, b.model_requested], ['usage_error', null, 'local', MODEL]);
  }));
}

test('a seat through a route or a fallback list whose request file cannot be written does not run: usage_error with route null and model_requested null; an ordinary seat keeps its model', withRig(async (rig) => {
  rig.record({ local: recordOf(LOCAL) });
  const writeSeatFile = (file, text) => {
    if (['a.request.json', 'b.request.json'].includes(path.basename(file))) return false;
    fs.writeFileSync(file, text, { flag: 'wx' });
    return true;
  };
  const r = await panel(rig, [{ id: 'a', tool: 'claude', role: 'voting', route: 'local' }, { id: 'b', tool: 'claude', role: 'voting', fallback: 'list' }, { id: 'c', tool: 'claude', role: 'voting', model: 'model-b' }], { writeSeatFile });
  assert.equal(r.exit, 15, r.lines.join('\n'));
  assert.deepEqual(r.json.seats.map((seat) => [seat.id, seat.state, seat.run_id, seat.request_file, seat.route, seat.model_requested]), [['a', 'usage_error', null, null, null, null], ['b', 'usage_error', null, null, null, null], ['c', 'approved', r.json.seats[2].run_id, r.json.seats[2].request_file, null, 'model-b']]);
  assert.equal(r.guest, 1);
  assert.deepEqual(rig.logLines().map((entry) => entry.panel.seat), ['c']);
}));

test('a seat through a route whose run of ask throws (here the error output fails at its route line) has no result of its own: error (12), and it names the route its run chose and announced', withRig(async (rig) => {
  rig.record({ local: recordOf(LOCAL) });
  const r = await panel(rig, [{ id: 'a', tool: 'claude', role: 'voting', route: 'local' }, { id: 'b', tool: 'claude', role: 'voting', model: 'model-b' }], { errorFails: (line) => line.startsWith('seat a ') });
  const [a, b] = r.json.seats;
  assert.deepEqual([a.state, a.exit_code, a.run_id, a.route, a.model_requested], ['error', 12, null, 'local', MODEL], r.lines.join('\n'));
  assert.deepEqual([b.state, b.route, b.model_requested], ['approved', null, 'model-b']);
  assert.equal(r.guest, 1);
}));

const panelRefusals = [
  ['route with model', [{ id: 'a', tool: 'claude', role: 'voting', route: 'local', model: 'm' }], {}, 'usage error: seats[0].model: not with --route or --fallback (the route names the model)'],
  ['fallback with model', [{ id: 'a', tool: 'claude', role: 'voting', fallback: 'list', model: 'm' }], {}, 'usage error: seats[0].model: not with --route or --fallback (the route names the model)'],
  ['route and fallback', [{ id: 'a', tool: 'claude', role: 'voting', route: 'local', fallback: 'list' }], {}, 'usage error: seats[0].route: not with --fallback'],
  ['route of the wrong type', [{ id: 'a', tool: 'claude', role: 'voting', route: 1 }], {}, 'usage error: seats[0].route: must be a string'],
  ['route as an empty text', [{ id: 'a', tool: 'claude', role: 'voting', route: ' ' }], {}, 'usage error: seats[0].route: value is empty'],
  ['the named variable of a seat is missing', [{ id: 'a', tool: 'claude', role: 'voting', route: 'local' }], { drop: 'MQ_SYNTH_ACCESS' }, 'usage error: seats[0]: credential_env: the named variable is missing or empty'],
];
for (const [label, seats, { drop }, line] of panelRefusals) {
  test(`${label}: a usage error of the check before the start; --out not created, zero starts, no log line`, withRig(async (rig) => {
    rig.record({ local: recordOf(LOCAL) });
    const env = rig.env();
    if (drop !== undefined) delete env[drop];
    const r = await panel(rig, seats, { env, json: false });
    assert.equal(r.exit, 2);
    assert.equal(r.lines[1], line);
    assert.equal(fs.existsSync(r.out), false);
    assert.deepEqual({ guest: r.guest, version: r.version }, { guest: 0, version: 0 });
    assert.deepEqual(rig.logLines(), []);
  }));
}

test('--routes or --state without a seat through a route is a usage error of the check before the start', withRig(async (rig) => {
  for (const extra of [['--routes', rig.files.routes], ['--state', rig.files.state]]) {
    const r = await panel(rig, [{ id: 'a', tool: 'claude', role: 'voting', model: 'm' }], { extra, json: false });
    assert.equal(r.exit, 2);
    assert.equal(r.lines[1], `usage error: ${extra[0]}: only with a seat that names a route or a fallback list`);
    assert.equal(fs.existsSync(r.out), false);
  }
}));

test('a seat through a route without --state and without MODELQUORUM_STATE_FILE: usage error, --out not created, zero starts', withRig(async (rig) => {
  const r = await panel(rig, [{ id: 'a', tool: 'claude', role: 'voting', route: 'local' }], { extra: ['--routes', rig.files.routes], json: false });
  assert.equal(r.exit, 2);
  assert.equal(r.lines[1], 'usage error: --state: missing required option (or the environment variable MODELQUORUM_STATE_FILE)');
  assert.equal(fs.existsSync(r.out), false);
  assert.equal(r.guest + r.version, 0);
}));

test('another installed version at a voting seat in parallel: that seat usage_error without run id and log line, the other runs to its end, overall not_conducted (15)', withRig(async (rig) => {
  rig.record({ local: recordOf(LOCAL, { version: '2.1.400' }) });
  const r = await panel(rig, [{ id: 'a', tool: 'claude', role: 'voting', route: 'local' }, { id: 'b', tool: 'claude', role: 'voting', model: 'model-b' }]);
  assert.equal(r.exit, 15, r.lines.join('\n'));
  assert.equal(r.json.state, 'not_conducted');
  const [a, b] = r.json.seats;
  assert.deepEqual([a.state, a.run_id, a.route], ['usage_error', null, 'local']);
  assert.equal(b.state, 'approved');
  assert.equal(r.guest, 1);
  assert.deepEqual(rig.logLines().map((entry) => entry.panel.seat), ['b']);
}));

test('a Vibe seat through a route together with an ordinary Claude seat with a model: both guests start', withRig(async (rig) => {
  const versions = makeVersionStandIns();
  const vibe = makeVibeStandIn();
  const tmp = fs.mkdtempSync(path.join(rig.base, 'vibe-'));
  try {
    rig.record({ vb: recordOf(VB, { version: '3.1.3' }) });
    const stdout = deriveStdout((entries) => { answerEntry(entries).content = [{ type: 'text', text: 'VERDICT: APPROVED' }]; });
    const env = { ...vibe.env({ stdout }), ...rig.env(), MQ_VERSION_VIBE: '3.1.3' };
    const r = await panel(rig, [{ id: 'a', tool: 'vibe', role: 'voting', route: 'vb' }, { id: 'b', tool: 'claude', role: 'voting', model: 'model-b' }], { env, paths: { claude: claudePath(), vibe: vibeStandInPath({ tmpDir: () => tmp }) }, installed: installedOf({ vibe: { resolve: versions.resolve('vibe') } }) });
    assert.deepEqual({ vibe: r.vibe, claude: r.guest }, { vibe: 1, claude: 1 }, r.lines.join('\n'));
    assert.deepEqual(r.json.seats.map((seat) => [seat.id, seat.route]), [['a', 'vb'], ['b', null]]);
  } finally {
    vibe.cleanup();
    versions.cleanup();
  }
}));

test('a validly recorded Claude route with thinking medium and a second valid seat: usage error in the check before the start; --out missing, run log unchanged, zero version and guest starts', withRig(async (rig) => {
  rig.record({ local: recordOf(LOCAL) });
  fs.writeFileSync(rig.files.log, '{"earlier":"line"}\n');
  const before = fs.readFileSync(rig.files.log);
  const r = await panel(rig, [{ id: 'a', tool: 'claude', role: 'voting', route: 'local', thinking: 'medium' }, { id: 'b', tool: 'claude', role: 'voting', model: 'model-b' }], { json: false });
  assert.equal(r.exit, 2);
  assert.equal(r.lines[1], 'usage error: seats[0].thinking: for claude not with --route or --fallback');
  assert.equal(fs.existsSync(r.out), false);
  assert.ok(fs.readFileSync(rig.files.log).equals(before));
  assert.deepEqual({ guest: r.guest, version: r.version }, { guest: 0, version: 0 });
}));

// ---------------------------------------------------------------------------------------------
// The outputs

test('ask: text mode: the line route: is printed on stdout before the call of the building block; the text lines after it are those of a call without a route', withRig(async (rig) => {
  rig.record({ local: recordOf(LOCAL) });
  const r = await ask(rig, routeArgs(rig));
  assert.equal(r.exit, 0, r.lines.join('\n'));
  assert.deepEqual(r.atCall.map((call) => [call.lines, call.errors]), [[[routeLine(LOCAL)], []]], 'at the call: the route line, on stdout');
  assert.equal(r.lines[0], 'route: local - tool claude, model org/qwen3.5:9b, data class internal test data');
  assert.equal(r.lines[1], 'request: read - tool claude');
  assert.ok(r.lines.includes(`run model_requested: observed - ${MODEL}`), 'the model of the route is the requested model');
  assert.deepEqual(r.errors, []);
}));

test('ask: --json: the line route: goes to the error output before the call; stdout is exactly one JSON object with the field route (id, tool, model, data_class); the log line carries route', withRig(async (rig) => {
  rig.record({ local: recordOf(LOCAL) });
  const r = await ask(rig, [...routeArgs(rig), '--log', rig.files.log], { json: true });
  assert.equal(r.exit, 0);
  assert.deepEqual(r.atCall.map((call) => [call.lines, call.errors]), [[[], [routeLine(LOCAL)]]]);
  assert.equal(r.lines.length, 1);
  const value = JSON.parse(r.lines[0]);
  assert.deepEqual(value.route, { id: 'local', tool: 'claude', model: MODEL, data_class: 'internal test data' });
  assert.equal(value.format_version, FORMAT_VERSION);
  assertSameList(r.errors, [routeLine(LOCAL)], 'the error output');
  const [entry] = rig.logLines();
  assert.equal(entry.route, 'local');
  assert.equal(entry.format_version, 7);
}));

test('ask: without a complete proof record the log line still carries the route id; the fields that need a proof stay null', withRig(async (rig) => {
  rig.record({ local: recordOf(LOCAL) });
  rig.output('this is not the output of Claude Code');
  const r = await ask(rig, [...routeArgs(rig), '--log', rig.files.log]);
  assert.equal(r.guest, 1);
  const [entry] = rig.logLines();
  assert.equal(entry.route, 'local');
  assert.deepEqual([entry.version, entry.model, entry.tokens], [null, null, null]);
}));

test('panel: text mode: the line of a seat through a route is printed with the seat id before its call; the seat line ends with , route <id>', withRig(async (rig) => {
  rig.record({ local: recordOf(LOCAL) });
  const r = await panel(rig, [{ id: 'a', tool: 'claude', role: 'voting', route: 'local' }], { json: false });
  assert.equal(r.exit, 0, r.lines.join('\n'));
  assert.equal(r.atCall.length, 1);
  assert.equal(r.atCall[0].lines.at(-1), `seat a ${routeLine(LOCAL)}`);
  assert.ok(r.lines.some((line) => /^seat a: approved \(0\) - tool claude, role voting, run mq-\S+, route local$/.test(line)), r.lines.join('\n'));
}));

test('panel: --json: the line of the seat goes to the error output before its call; stdout is one JSON object', withRig(async (rig) => {
  rig.record({ local: recordOf(LOCAL) });
  const r = await panel(rig, [{ id: 'a', tool: 'claude', role: 'voting', route: 'local' }]);
  assert.equal(r.atCall[0].errors.at(-1), `seat a ${routeLine(LOCAL)}`);
  assert.deepEqual(r.atCall[0].lines, []);
  assert.equal(r.lines.length, 1);
  assertSameList(r.errors, [`seat a ${routeLine(LOCAL)}`], 'the error output');
}));

test('panel without a seat through a route: the panel format is 3 and every seat has route null; the seat files and the run log carry ask format 7', withRig(async (rig) => {
  const r = await panel(rig, [{ id: 'a', tool: 'claude', role: 'voting', model: 'model-a' }], { extra: [] });
  assert.equal(r.exit, 0, r.lines.join('\n'));
  assert.equal(r.json.format_version, 3);
  assertSameValue(r.json.seats.map((seat) => seat.route), [null], 'route null');
  assertSameList(Object.keys(r.json.seats[0]), ['id', 'tool', 'role', 'model_requested', 'route', 'state', 'exit_code', 'verdict', 'run_id', 'request_file', 'ask_json_file', 'ask_text_file', 'answer_file'], 'the seat fields');
  const askJson = JSON.parse(fs.readFileSync(path.join(r.out, 'a.ask.json'), 'utf8'));
  assert.equal(askJson.format_version, 7);
  assert.equal(Object.hasOwn(askJson, 'route'), false);
  assert.ok(fs.readFileSync(path.join(r.out, 'a.ask.txt'), 'utf8').includes(', format 7, '));
  const [entry] = rig.logLines();
  assert.equal(entry.format_version, 7);
  assert.equal(Object.hasOwn(entry, 'route'), false);
  assert.deepEqual(r.errors, []);
}));

// The outputs of the base (before routes) for the calls below, recorded with the same stand-in
// output, request, model, clock (NOW) and random bytes (ask: 01 02 03 04; panel: a counter from 1).
// The seat files and the log line of the seat are the outputs of ask with the run id of the seat, the
// log line of the seat with the field panel at its end (checked on the recording). The paths of the
// seat files stand as @...@ and are put in as the run made them.
const BASE_ASK_TEXT = "request: read - tool claude\nrun: started - id mq-20261130T090000000Z-01020304, format 3, rubric sha256:65797bab661f587913c1a5618d4644ce98044fb39d633eafb9192b09b5e1517b\ncall: ok - guest process ended\nproof: seen - model claude-sonnet-5-5, version 2.1.319, 5210 ms, 9 tokens in, 87 out, session 00000000-0000-4000-8000-000000000001\nrun started_at: observed - 2026-11-30T09:00:00.000Z\nrun ended_at: observed - 2026-11-30T09:00:00.000Z\nrun call_duration_ms: observed - 0\nrun guest_duration_ms: observed - 5210\nrun model_requested: observed - model-a\nrun model_reported: observed - claude-sonnet-5-5\nrun route_provider: observed - firstParty\nrun model_provider: not_supported - none\nrun thinking_requested: not_supported - none\nrun thinking_effective: not_supported - none\nrun input_tokens: observed - 9\nrun output_tokens: observed - 87\nrun cached_input_tokens: observed - 5432\nrun cache_creation_input_tokens: observed - 812\nfindings: 0 - MUST 0, SHOULD 0, MAY 0\nfindings notes: 1 - findings_not_evaluable\nanswer: written - one file\nlog: written - one entry\nresult: approved (0) - verdict line found";
const BASE_ASK_JSON = "{\"state\":\"approved\",\"exit_code\":0,\"verdict\":\"APPROVED\",\"reason\":\"verdict line found\",\"proof\":{\"tool\":\"claude\",\"version\":\"2.1.319\",\"model\":\"claude-sonnet-5-5\",\"duration_ms\":5210,\"is_error\":false,\"exit_code\":0,\"session_id\":\"00000000-0000-4000-8000-000000000001\",\"abort_reason\":null,\"usage\":{\"input_tokens\":9,\"output_tokens\":87}},\"findings\":{\"status\":\"not_evaluable\",\"items\":[],\"discarded\":[],\"notes\":[\"findings_not_evaluable\"],\"open_items\":[]},\"session_id\":\"00000000-0000-4000-8000-000000000001\",\"answer_file\":\"written\",\"format_version\":3,\"rubric_id\":\"sha256:65797bab661f587913c1a5618d4644ce98044fb39d633eafb9192b09b5e1517b\",\"run\":{\"id\":\"mq-20261130T090000000Z-01020304\",\"started_at\":{\"state\":\"observed\",\"value\":\"2026-11-30T09:00:00.000Z\"},\"ended_at\":{\"state\":\"observed\",\"value\":\"2026-11-30T09:00:00.000Z\"},\"call_duration_ms\":{\"state\":\"observed\",\"value\":0},\"guest_duration_ms\":{\"state\":\"observed\",\"value\":5210},\"model_requested\":{\"state\":\"observed\",\"value\":\"model-a\"},\"model_reported\":{\"state\":\"observed\",\"value\":\"claude-sonnet-5-5\"},\"route_provider\":{\"state\":\"observed\",\"value\":\"firstParty\"},\"model_provider\":{\"state\":\"not_supported\",\"value\":null},\"thinking_requested\":{\"state\":\"not_supported\",\"value\":null},\"thinking_effective\":{\"state\":\"not_supported\",\"value\":null},\"input_tokens\":{\"state\":\"observed\",\"value\":9},\"output_tokens\":{\"state\":\"observed\",\"value\":87},\"cached_input_tokens\":{\"state\":\"observed\",\"value\":5432},\"cache_creation_input_tokens\":{\"state\":\"observed\",\"value\":812}}}";
const BASE_ASK_LOG = "{\"time\":\"2026-11-30T09:00:00.000Z\",\"tool\":\"claude\",\"version\":\"2.1.319\",\"model\":\"claude-sonnet-5-5\",\"duration_ms\":5210,\"tokens\":{\"input_tokens\":9,\"output_tokens\":87},\"state\":\"approved\",\"findings\":{\"MUST\":0,\"SHOULD\":0,\"MAY\":0},\"answer_file\":\"written\",\"format_version\":3,\"rubric_id\":\"sha256:65797bab661f587913c1a5618d4644ce98044fb39d633eafb9192b09b5e1517b\",\"run_id\":\"mq-20261130T090000000Z-01020304\",\"run\":{\"started_at\":{\"state\":\"observed\",\"value\":\"2026-11-30T09:00:00.000Z\"},\"ended_at\":{\"state\":\"observed\",\"value\":\"2026-11-30T09:00:00.000Z\"},\"call_duration_ms\":{\"state\":\"observed\",\"value\":0},\"guest_duration_ms\":{\"state\":\"observed\",\"value\":5210},\"model_requested\":{\"state\":\"observed\",\"value\":\"model-a\"},\"model_reported\":{\"state\":\"observed\",\"value\":\"claude-sonnet-5-5\"},\"route_provider\":{\"state\":\"observed\",\"value\":\"firstParty\"},\"model_provider\":{\"state\":\"not_supported\",\"value\":null},\"thinking_requested\":{\"state\":\"not_supported\",\"value\":null},\"thinking_effective\":{\"state\":\"not_supported\",\"value\":null},\"input_tokens\":{\"state\":\"observed\",\"value\":9},\"output_tokens\":{\"state\":\"observed\",\"value\":87},\"cached_input_tokens\":{\"state\":\"observed\",\"value\":5432},\"cache_creation_input_tokens\":{\"state\":\"observed\",\"value\":812}}}\n";
const BASE_PANEL_TEXT = "panel: started - id mqp-20261130T090000000Z-01010101, round 1, mode parallel, seats 1, format 1\nseat a: approved (0) - tool claude, role voting, run mq-20261130T090000000Z-02020202\nresult: approved (0) - all voting seats approved";
const BASE_PANEL_JSON = "{\"format_version\":1,\"panel\":{\"id\":\"mqp-20261130T090000000Z-01010101\",\"round\":1,\"mode\":\"parallel\"},\"seats\":[{\"id\":\"a\",\"tool\":\"claude\",\"role\":\"voting\",\"model_requested\":\"model-a\",\"state\":\"approved\",\"exit_code\":0,\"verdict\":\"APPROVED\",\"run_id\":\"mq-20261130T090000000Z-02020202\",\"request_file\":\"@REQUEST_FILE@\",\"ask_json_file\":\"@ASK_JSON_FILE@\",\"ask_text_file\":\"@ASK_TEXT_FILE@\",\"answer_file\":\"@ANSWER_FILE@\"}],\"baskets\":[],\"state\":\"approved\",\"exit_code\":0,\"reason\":\"all voting seats approved\"}";

/** `text` with the one occurrence of `from` replaced by `to` (the one change the format allows). */
function changedOnce(text, from, to) {
  assert.equal(text.split(from).length, 2, `exactly one ${from}`);
  return text.replace(from, () => to);
}

test('the byte comparison puts a path in as text: $ patterns of a replacement are not expanded', () => {
  assert.equal(changedOnce('"@FILE@"', '@FILE@', 'out/run-$$-$&'), '"out/run-$$-$&"');
});

const ASK_RUN = 'mq-20261130T090000000Z-01020304';
const SEAT_RUN = 'mq-20261130T090000000Z-02020202';
/**
 * The outputs of the base in format 7 (the one change format 4 made does not touch a call without a
 * route; format 6 changes only the number for a review request; format 7 adds origin, here unknown,
 * since the environment of the rig names no session): the text with the number 7 in the line `run:`
 * and the line `origin:` directly after it; the JSON object with `origin` directly after `session_id`,
 * the three fields `tool`, `request_type` and `abort_reason` of format 5 directly before
 * `format_version` and the number 7; the log line with the number 7 and the four fields
 * `request_type`, `session_id`, `reason` and `abort_reason` of format 5 directly after `run`, at its
 * end, with `origin` after `session_id`.
 */
const ORIGIN_FIELD = `"origin":${JSON.stringify(UNKNOWN_ORIGIN)}`;
const textToFormat7 = (text) => changedOnce(changedOnce(text, ', format 3, ', ', format 7, '), '\ncall: ', `\n${UNKNOWN_ORIGIN_LINE}\ncall: `);
const toFormat7 = (text) => changedOnce(
  changedOnce(text, '"format_version":3,', '"tool":"claude","request_type":"review","abort_reason":{"state":"observed","value":null},"format_version":7,'),
  '"session_id":"00000000-0000-4000-8000-000000000001","answer_file"',
  `"session_id":"00000000-0000-4000-8000-000000000001",${ORIGIN_FIELD},"answer_file"`,
);
const LOG_FORMAT7_FIELDS = `,"request_type":"review","session_id":"00000000-0000-4000-8000-000000000001",${ORIGIN_FIELD},"reason":"verdict line found","abort_reason":{"state":"observed","value":null}`;
const logToFormat7 = (text) => {
  assert.ok(text.endsWith('}}\n'), 'the log line ends with the block run');
  return `${changedOnce(text, '"format_version":3,', '"format_version":7,').slice(0, -2)}${LOG_FORMAT7_FIELDS}}\n`;
};
const seatOf = (text) => changedOnce(text, ASK_RUN, SEAT_RUN);
/**
 * Since Claude Code takes a thinking level, `run.thinking_requested` of a Claude call without
 * `--thinking` is `not_requested` (the base has `not_supported`); the format stays 6.
 */
const textThinking = (text) => changedOnce(text, 'run thinking_requested: not_supported - none', 'run thinking_requested: not_requested - none');
const jsonThinking = (text) => changedOnce(text, '"thinking_requested":{"state":"not_supported","value":null}', '"thinking_requested":{"state":"not_requested","value":null}');

test('ask without a route: text output, JSON output and log line are byte for byte those of the base apart from the number of the format, the fields of format 5, origin of format 7 and thinking_requested of Claude', withRig(async (rig) => {
  for (const json of [false, true]) {
    fs.rmSync(rig.files.log, { force: true });
    fs.rmSync(rig.files.answer, { force: true });
    const r = await ask(rig, ['--model', 'model-a', '--log', rig.files.log, '--answer', rig.files.answer], { json });
    assert.equal(r.exit, 0, r.lines.join('\n'));
    const expected = json ? jsonThinking(toFormat7(BASE_ASK_JSON)) : textThinking(textToFormat7(BASE_ASK_TEXT));
    assert.ok(Buffer.from(r.lines.join('\n'), 'utf8').equals(Buffer.from(expected, 'utf8')), `stdout, json ${json}`);
    assert.deepEqual(r.errors, []);
    assert.ok(fs.readFileSync(rig.files.log).equals(Buffer.from(jsonThinking(logToFormat7(BASE_ASK_LOG)), 'utf8')), `log line, json ${json}`);
  }
}));

test('panel without a seat through a route: stdout (text and JSON) is byte for byte that of the base apart from the panel format number, origin and route null; the seat file a.ask.txt differs from the base only in the number of the format, the line origin: and thinking_requested of Claude, a.ask.json and the log line of the seat carry the fields of format 5 and origin of format 7', withRig(async (rig) => {
  const seats = [{ id: 'a', tool: 'claude', role: 'voting', model: 'model-a' }];
  const text = await panel(rig, seats, { extra: [], json: false });
  assert.equal(text.exit, 0, text.lines.join('\n'));
  const panelText = changedOnce(changedOnce(BASE_PANEL_TEXT, ', format 1', ', format 3'), '\nseat a: ', `\n${UNKNOWN_ORIGIN_LINE}\nseat a: `);
  assert.ok(Buffer.from(text.lines.join('\n'), 'utf8').equals(Buffer.from(panelText, 'utf8')), 'text stdout');
  fs.rmSync(rig.files.log, { force: true });
  const r = await panel(rig, seats, { extra: [] });
  assert.equal(r.exit, 0, r.lines.join('\n'));
  const escaped = (name) => JSON.stringify(path.join(r.out, name)).slice(1, -1);
  let expected = changedOnce(changedOnce(BASE_PANEL_JSON, '"format_version":1,', '"format_version":3,'), '"model_requested":"model-a",', '"model_requested":"model-a","route":null,');
  expected = changedOnce(expected, ',"seats":[', `,${ORIGIN_FIELD},"seats":[`);
  for (const [mark, name] of [['@REQUEST_FILE@', 'a.request.json'], ['@ASK_JSON_FILE@', 'a.ask.json'], ['@ASK_TEXT_FILE@', 'a.ask.txt'], ['@ANSWER_FILE@', 'a.answer.md']]) expected = changedOnce(expected, mark, escaped(name));
  assert.ok(Buffer.from(r.lines.join('\n'), 'utf8').equals(Buffer.from(expected, 'utf8')), 'JSON stdout');
  assert.deepEqual(r.errors, []);
  assert.ok(fs.readFileSync(path.join(r.out, 'a.ask.json')).equals(Buffer.from(`${seatOf(jsonThinking(toFormat7(BASE_ASK_JSON)))}\n`, 'utf8')), 'a.ask.json');
  assert.ok(fs.readFileSync(path.join(r.out, 'a.ask.txt')).equals(Buffer.from(`${seatOf(textThinking(textToFormat7(BASE_ASK_TEXT)))}\n`, 'utf8')), 'a.ask.txt');
  const seatLog = `${seatOf(jsonThinking(logToFormat7(BASE_ASK_LOG))).slice(0, -2)},"panel":{"id":"mqp-20261130T090000000Z-01010101","seat":"a","round":1}}\n`;
  assert.ok(fs.readFileSync(rig.files.log).equals(Buffer.from(seatLog, 'utf8')), 'log line of the seat');
}));
