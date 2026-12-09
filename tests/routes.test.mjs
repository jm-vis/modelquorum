// The routes file and the environment of a route: every form of the routes table as its own
// test, read through the one reader (`readRoutesFile`) from a file
// of the test; the copy of the environment (`routeEnvironment`); the option forms of `ask`
// (`parseAskArguments`); the route records of the record file (`readRecord`, `recordText`). Pure
// functions and files only; the runs with child processes are in `routes-run.test.mjs`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAX_REQUEST_BYTES } from '../protocol/contract.mjs';
import { MAX_RUN_TEXT_LENGTH, parseAskArguments } from '../scripts/ask.mjs';
import * as routesModule from '../scripts/routes.mjs';
import { readRecord, recordText } from '../scripts/version-record.mjs';
import * as recipe from '../tools/claude/recipe.mjs';
import { assertSameValue } from './helpers.mjs';

const { readRoutesFile, routeEnvironment, recordMismatch } = routesModule;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-forms-'));
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
let n = 0;
/** Write a routes file (an object as JSON, a text, or bytes) and read it with the reader. */
function readAs(content) {
  n += 1;
  const file = path.join(dir, `routes-${n}.json`);
  fs.writeFileSync(file, typeof content === 'string' || Buffer.isBuffer(content) ? content : JSON.stringify(content));
  return readRoutesFile(file);
}

const ADDRESS = 'https://eu.provider.example/api';
const claudeRoute = (over = {}) => ({ id: 'local', tool: 'claude', model: 'org/qwen3.5:9b', data_class: 'internal', provider: { base_url: ADDRESS, credential_env: 'MQ_SYNTH_ACCESS' }, ...over });
const plainRoute = (over = {}) => ({ id: 'plain', tool: 'codex', model: 'gpt-x', data_class: 'internal', ...over });
const fileOf = (routes, extra = {}) => ({ routes, ...extra });
const refusal = (result) => (result.ok ? 'accepted' : `${result.option}: ${result.reason}`);
const accepted = (result) => assert.equal(refusal(result), 'accepted');
const refusedAt = (result, option) => {
  assert.equal(result.ok, false, 'refused');
  assert.equal(result.option, option);
};

// ---------------------------------------------------------------------------------------------
// The file `--routes`

test('file: a missing file is a usage error of --routes', () => {
  refusedAt(readRoutesFile(path.join(dir, 'missing.json')), '--routes');
});

test('file: a folder is a usage error of --routes', () => {
  refusedAt(readRoutesFile(dir), '--routes');
});

test('file: MAX_REQUEST_BYTES bytes are read, one byte more is refused (the request limit of the protocol)', () => {
  // padding computed so that the file has exactly MAX_REQUEST_BYTES bytes: the JSON text plus spaces
  const base = JSON.stringify(fileOf([plainRoute()]));
  const exact = `${base}${' '.repeat(MAX_REQUEST_BYTES - Buffer.byteLength(base))}`;
  assert.equal(Buffer.byteLength(exact), MAX_REQUEST_BYTES);
  accepted(readAs(exact));
  const over = `${exact} `;
  assert.equal(Buffer.byteLength(over), MAX_REQUEST_BYTES + 1);
  const result = readAs(over);
  refusedAt(result, '--routes');
  assert.ok(result.reason.includes(`exceeds the limit of ${MAX_REQUEST_BYTES} bytes`), result.reason);
});

test('file: invalid UTF-8 is refused', () => {
  refusedAt(readAs(Buffer.concat([Buffer.from('{"routes":[{"id":"'), Buffer.from([0xff]), Buffer.from('"}]}')])), '--routes');
});

test('file: UTF-8 cut inside a character is refused', () => {
  const text = Buffer.from(JSON.stringify(fileOf([plainRoute({ data_class: 'internalä' })])));
  const cut = text.subarray(0, text.indexOf(0xc3) + 1);
  const result = readAs(cut);
  refusedAt(result, '--routes');
  // refused by the decoder, not only later by the JSON reader (the cut also ends the JSON text)
  assert.equal(result.reason, 'not valid UTF-8');
});

test('file: a byte order mark is refused', () => {
  const result = readAs(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(JSON.stringify(fileOf([plainRoute()])))]));
  refusedAt(result, '--routes');
  assert.equal(result.reason, 'byte order mark is not allowed');
});

test('file: cut JSON is refused', () => {
  refusedAt(readAs(JSON.stringify(fileOf([plainRoute()])).slice(0, -3)), '--routes');
});

test('file: CRLF line endings are accepted', () => {
  accepted(readAs(JSON.stringify(fileOf([plainRoute()]), null, 2).replaceAll('\n', '\r\n')));
});

// ---------------------------------------------------------------------------------------------
// The top level

test('top: not an object is refused', () => refusedAt(readAs('[]'), 'routes file'));
test('top: routes missing is refused', () => refusedAt(readAs({}), 'routes'));
test('top: routes empty is refused', () => {
  const result = readAs({ routes: [] });
  refusedAt(result, 'routes');
  assert.equal(result.reason, 'must not be empty');
});
test('top: a duplicate key is refused with its field path', () => refusedAt(readAs('{"routes":[],"routes":[]}'), 'routes'));
test('top: __proto__ is refused as a reserved key', () => refusedAt(readAs('{"__proto__":{},"routes":[]}'), '__proto__'));
test('top: constructor is refused as a reserved key', () => refusedAt(readAs('{"constructor":{},"routes":[]}'), 'constructor'));
test('top: an extra field is refused with its field path', () => refusedAt(readAs(fileOf([plainRoute()], { env: {} })), 'env'));

// ---------------------------------------------------------------------------------------------
// routes[]

test('routes[]: an entry that is not an object is refused', () => refusedAt(readAs(fileOf(['x'])), 'routes[0]'));
for (const extra of ['env', 'tools', 'args']) {
  test(`routes[]: the extra field ${extra} is refused with its field path`, () => refusedAt(readAs(fileOf([plainRoute({ [extra]: 'x' })])), `routes[0].${extra}`));
}
for (const field of ['id', 'tool', 'model', 'data_class']) {
  test(`routes[]: the required field ${field} missing is refused`, () => {
    const route = plainRoute();
    delete route[field];
    refusedAt(readAs(fileOf([route])), `routes[0].${field}`);
  });
}

// ---------------------------------------------------------------------------------------------
// id and fallback names (the seat id form: 1 to 32 characters; no device name; no reserved key)

const idCases = [
  ['one character', 'a', true],
  ['32 characters', `a${'b'.repeat(31)}`, true],
  ['33 characters', `a${'b'.repeat(32)}`, false],
  ['empty', '', false],
  ['an upper-case letter', 'Local', false],
  ['a digit first', '1local', false],
  ['the device name con', 'con', false],
  ['the device name com1', 'com1', false],
  ['con1 (no device name)', 'con1', true],
  ['constructor', 'constructor', false],
  ['prototype', 'prototype', false],
  ['NUL', 'lo\u0000cal', false],
  ['U+00AD', 'lo\u00ADcal', false],
];
for (const [label, id, ok] of idCases) {
  test(`id: ${label} is ${ok ? 'accepted' : 'refused'}`, () => {
    const result = readAs(fileOf([plainRoute({ id })]));
    if (ok) accepted(result);
    else refusedAt(result, 'routes[0].id');
  });
  test(`fallback name: ${label} is ${ok ? 'accepted' : 'refused'}`, () => {
    const result = readAs(fileOf([plainRoute()], { fallbacks: { [id]: ['plain'] } }));
    if (ok) accepted(result);
    else assert.equal(result.ok, false, 'refused');
  });
}

test('id: a route id given twice is refused', () => refusedAt(readAs(fileOf([plainRoute(), plainRoute()])), 'routes[1].id'));

// ---------------------------------------------------------------------------------------------
// tool

for (const tool of ['claude', 'codex', 'vibe']) test(`tool: ${tool} is accepted`, () => accepted(readAs(fileOf([plainRoute({ tool })]))));
for (const [label, tool] of [['Claude', 'Claude'], ['another text', 'gemini'], ['null', null], ['a number', 1]]) {
  test(`tool: ${label} is refused`, () => refusedAt(readAs(fileOf([plainRoute({ tool })])), 'routes[0].tool'));
}

// ---------------------------------------------------------------------------------------------
// model (PLAIN_TOKEN of the recipes)

test('model: a text with / and : is accepted', () => accepted(readAs(fileOf([plainRoute({ model: 'org/qwen3.5:9b' })]))));
for (const [label, model] of [['empty', ''], ['white space only', '   '], ['a leading -', '-x'], ['white space inside', 'a b'], ['NUL', 'a\u0000b'], ['U+00AD', 'a\u00ADb'], ['the wrong type', 3]]) {
  test(`model: ${label} is refused`, () => refusedAt(readAs(fileOf([plainRoute({ model })])), 'routes[0].model'));
}

// ---------------------------------------------------------------------------------------------
// data_class (MAX_RUN_TEXT_LENGTH, 200 UTF-16 code units, and HIDDEN_IN_VALUE of ask.mjs)

test('data_class: 200 code units are accepted, 201 refused (MAX_RUN_TEXT_LENGTH)', () => {
  assert.equal(MAX_RUN_TEXT_LENGTH, 200);
  accepted(readAs(fileOf([plainRoute({ data_class: 'x'.repeat(200) })])));
  refusedAt(readAs(fileOf([plainRoute({ data_class: 'x'.repeat(201) })])), 'routes[0].data_class');
});
for (const [label, value] of [['empty', ''], ['white space only', '  '], ['NUL', 'a\u0000'], ['U+00AD', 'a\u00AD'], ['a line break', 'a\nb'], ['the wrong type', 1]]) {
  test(`data_class: ${label} is refused`, () => refusedAt(readAs(fileOf([plainRoute({ data_class: value })])), 'routes[0].data_class'));
}

// ---------------------------------------------------------------------------------------------
// provider, base_url, credential_env

test('provider: with tool codex is refused', () => refusedAt(readAs(fileOf([claudeRoute({ tool: 'codex' })])), 'routes[0].provider'));
test('provider: with tool vibe is refused', () => refusedAt(readAs(fileOf([claudeRoute({ tool: 'vibe' })])), 'routes[0].provider'));
test('provider: without base_url is refused', () => refusedAt(readAs(fileOf([claudeRoute({ provider: { credential_env: 'X' } })])), 'routes[0].provider.base_url'));
test('provider: without credential_env is refused', () => refusedAt(readAs(fileOf([claudeRoute({ provider: { base_url: ADDRESS } })])), 'routes[0].provider.credential_env'));
test('provider: an extra field is refused', () => refusedAt(readAs(fileOf([claudeRoute({ provider: { base_url: ADDRESS, credential_env: 'X', token: 'y' } })])), 'routes[0].provider.token'));
test('provider: not an object is refused', () => refusedAt(readAs(fileOf([claudeRoute({ provider: 'x' })])), 'routes[0].provider'));
test('provider: null is refused', () => refusedAt(readAs(fileOf([claudeRoute({ provider: null })])), 'routes[0].provider'));

const urlCases = [
  ['https', 'https://eu.provider.example/api', true],
  ['http to localhost with a port', 'http://localhost:11434', true],
  ['user information', 'https://user:pw@example.com/api', false],
  ['an empty user part', 'https://@eu.provider.example/api', false],
  ['a query', 'https://eu.provider.example/api?key=x', false],
  ['a fragment', 'https://eu.provider.example/api#x', false],
  ['ftp:', 'ftp://eu.provider.example/', false],
  ['relative', '/api', false],
  ['empty', '', false],
  ['NUL', 'https://eu.provider.example/\u0000', false],
];
for (const [label, base_url, ok] of urlCases) {
  test(`base_url: ${label} is ${ok ? 'accepted' : 'refused'}`, () => {
    const result = readAs(fileOf([claudeRoute({ provider: { base_url, credential_env: 'X' } })]));
    if (ok) accepted(result);
    else refusedAt(result, 'routes[0].provider.base_url');
  });
}

const nameCases = [
  ['a valid name', 'MQ_SYNTH_ACCESS', true],
  ['128 characters (a form limit of the diagnostic)', `A${'B'.repeat(127)}`, true],
  ['129 characters', `A${'B'.repeat(128)}`, false],
  ['a digit first', '1ACCESS', false],
  ['= in the name', 'A=B', false],
  ['empty', '', false],
  ['NUL', 'A\u0000B', false],
  ['the wrong type', 1],
];
for (const [label, credential_env, ok = false] of nameCases) {
  test(`credential_env: ${label} is ${ok ? 'accepted' : 'refused'}`, () => {
    const result = readAs(fileOf([claudeRoute({ provider: { base_url: ADDRESS, credential_env } })]));
    if (ok) accepted(result);
    else refusedAt(result, 'routes[0].provider.credential_env');
  });
}

test('diagnostics: a refusal of credential_env names the field, never the variable name or a value', () => {
  const result = readAs(fileOf([claudeRoute({ provider: { base_url: 'https://secretuser@example.com', credential_env: 'MQ_NAME_SHOWN' } })]));
  assert.equal(result.ok, false);
  assert.ok(!`${result.option} ${result.reason}`.includes('MQ_NAME_SHOWN') && !`${result.option} ${result.reason}`.includes('secretuser'));
});

// ---------------------------------------------------------------------------------------------
// fallbacks

test('fallbacks: an empty list is refused', () => refusedAt(readAs(fileOf([plainRoute()], { fallbacks: { review: [] } })), 'fallbacks.review'));
test('fallbacks: an unknown route id is refused', () => refusedAt(readAs(fileOf([plainRoute()], { fallbacks: { review: ['other'] } })), 'fallbacks.review[0]'));
test('fallbacks: a route id twice is refused', () => refusedAt(readAs(fileOf([plainRoute()], { fallbacks: { review: ['plain', 'plain'] } })), 'fallbacks.review[1]'));
test('fallbacks: not a list is refused', () => refusedAt(readAs(fileOf([plainRoute()], { fallbacks: { review: 'plain' } })), 'fallbacks.review'));
test('fallbacks: an element that is not a text is refused', () => refusedAt(readAs(fileOf([plainRoute()], { fallbacks: { review: [1] } })), 'fallbacks.review[0]'));
test('fallbacks: a valid list is read in its order', () => {
  const result = readAs(fileOf([plainRoute(), claudeRoute()], { fallbacks: { review: ['local', 'plain'] } }));
  accepted(result);
  assert.deepEqual(result.fallbacks.review, ['local', 'plain']);
});

// ---------------------------------------------------------------------------------------------
// The copy of the environment

test('PROVIDER_VARIABLES names the two targets of the recipe, ANTHROPIC_API_KEY is cleared', () => {
  assert.deepEqual([...recipe.PROVIDER_VARIABLES], ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN']);
  assert.deepEqual([...recipe.CLEARED_VARIABLES], ['ANTHROPIC_API_KEY']);
});

test('a route with provider: the two targets exactly once in the spelling of the recipe, other spellings and ANTHROPIC_API_KEY in any case dropped, every other key kept, the input unchanged', () => {
  const caller = { PATH: '/bin', anthropic_base_url: 'http://other', Anthropic_Auth_Token: 'other-value', anthropic_api_key: 'k1', ANTHROPIC_API_KEY: 'k2', MQ_SYNTH_ACCESS: 'synthetic-access', KEEP: 'x' };
  const before = JSON.stringify(caller);
  const copy = routeEnvironment(caller, claudeRoute());
  assert.equal(JSON.stringify(caller), before, 'the input is not changed');
  assert.notEqual(copy, caller);
  assertSameValue(Object.keys(copy).sort(), ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'KEEP', 'MQ_SYNTH_ACCESS', 'PATH'], 'the keys of the copy');
  assert.equal(copy.ANTHROPIC_BASE_URL === ADDRESS, true, 'the address');
  assert.equal(copy.ANTHROPIC_AUTH_TOKEN === 'synthetic-access', true, 'the access value of the named variable');
});

test('a route without provider leaves the environment as it is', () => {
  const caller = { PATH: '/bin', ANTHROPIC_API_KEY: 'k' };
  assert.equal(routeEnvironment(caller, plainRoute()), caller);
});

test('HOST_SESSION_VARIABLES names the two variables of a tool session of the Claude desktop app', () => {
  assert.deepEqual([...recipe.HOST_SESSION_VARIABLES], ['CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_CHILD_SESSION']);
});

test('a route with provider: CLAUDE_CODE_ENTRYPOINT and CLAUDE_CODE_CHILD_SESSION in any ASCII letter case are dropped, another CLAUDE_CODE_ variable and an ordinary one are kept, the input unchanged', () => {
  const caller = { PATH: '/bin', CLAUDE_CODE_ENTRYPOINT: 'synthetic-a', claude_code_entrypoint: 'synthetic-b', CLAUDE_CODE_CHILD_SESSION: 'synthetic-c', Claude_Code_Child_Session: 'synthetic-d', CLAUDE_CODE_SYNTH_OTHER: 'synthetic-e', MQ_SYNTH_ACCESS: 'synthetic-access', KEEP: 'x' };
  const before = JSON.stringify(caller);
  const copy = routeEnvironment(caller, claudeRoute());
  assert.equal(JSON.stringify(caller), before, 'the input is not changed');
  assertSameValue(Object.keys(copy).sort(), ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_SYNTH_OTHER', 'KEEP', 'MQ_SYNTH_ACCESS', 'PATH'], 'the keys of the copy');
});

test('a route without provider keeps CLAUDE_CODE_ENTRYPOINT and CLAUDE_CODE_CHILD_SESSION (the call needs the sign-in of the caller)', () => {
  const caller = { PATH: '/bin', CLAUDE_CODE_ENTRYPOINT: 'synthetic-a', CLAUDE_CODE_CHILD_SESSION: 'synthetic-c' };
  const before = JSON.stringify(caller);
  assert.equal(routeEnvironment(caller, plainRoute()), caller);
  assert.equal(JSON.stringify(caller), before, 'the input is not changed');
});

// ---------------------------------------------------------------------------------------------
// The comparison of a route record, field by field

test('the record fits on tool, address and requested model; each other value is named; model_observed is not compared', () => {
  const route = claudeRoute();
  const entry = { tool: 'claude', address: ADDRESS, model_requested: 'org/qwen3.5:9b', model_observed: 'anything', version: '1', checked: '2026-11-30' };
  assert.equal(recordMismatch(entry, route), null);
  assert.equal(recordMismatch(undefined, route), 'missing');
  assert.equal(recordMismatch({ ...entry, tool: 'codex' }, route), 'tool');
  assert.equal(recordMismatch({ ...entry, address: 'https://other.example' }, route), 'address');
  assert.equal(recordMismatch({ ...entry, model_requested: 'other' }, route), 'model_requested');
  assert.equal(recordMismatch({ ...entry, model_observed: 'other' }, route), null);
  assert.equal(recordMismatch({ ...entry, address: null }, plainRoute({ tool: 'claude', model: 'org/qwen3.5:9b' })), null, 'no provider: address null');
});

// ---------------------------------------------------------------------------------------------
// Option forms of ask

const askBase = ['--request', 'r.json', '--root', 'w'];
const optionCases = [
  ['--route with --fallback', ['--route', 'a', '--fallback', 'b'], '--route'],
  ['--route with --model', ['--route', 'a', '--model', 'm'], '--model'],
  ['--fallback with --model', ['--fallback', 'b', '--model', 'm'], '--model'],
  ['--route twice', ['--route', 'a', '--route', 'a'], '--route'],
  ['--route with an empty value', ['--route', ' '], '--route'],
  ['--routes without --route or --fallback', ['--routes', 'r'], '--routes'],
  ['--state without --route or --fallback', ['--state', 's'], '--state'],
];
for (const [label, extra, option] of optionCases) {
  test(`option forms of ask: ${label} is a usage error of ${option}`, () => {
    const result = parseAskArguments([...askBase, ...extra]);
    assert.equal(result.ok, false);
    assert.equal(result.option, option);
  });
}

test('option forms of ask: --route with --routes and --state is accepted', () => {
  assert.equal(parseAskArguments([...askBase, '--route', 'a', '--routes', 'r', '--state', 's']).ok, true);
});

// ---------------------------------------------------------------------------------------------
// The record file with route records

const ROUTE_RECORD = Object.freeze({ tool: 'claude', address: ADDRESS, model_requested: 'org/qwen3.5:9b', model_observed: 'qwen3.5:9b', version: '2.1.332', checked: '2026-11-30' });

test('record: a record file without routes is read; its tool entries stay, there is no route record', () => {
  const file = path.join(dir, 'state-no-routes.json');
  fs.writeFileSync(file, recordText({ claude: { version: '2.1.319', checked: '2026-11-25' } }));
  const read = readRecord(file);
  assert.equal(read.status, 'read');
  assert.deepEqual(Object.keys(read.routes), []);
  assert.deepEqual({ ...read.entries.claude }, { version: '2.1.319', checked: '2026-11-25' });
});

test('record: tool entries and route records are written and read back together', () => {
  const file = path.join(dir, 'state-both.json');
  fs.writeFileSync(file, recordText({ claude: { version: '2.1.319', checked: '2026-11-25' } }, { local: ROUTE_RECORD }));
  const read = readRecord(file);
  assert.equal(read.status, 'read');
  assert.deepEqual({ ...read.routes.local }, { ...ROUTE_RECORD });
  assert.deepEqual({ ...read.entries.claude }, { version: '2.1.319', checked: '2026-11-25' });
});

const invalidRecords = [
  ['routes with an extra field', { routes: { local: { ...ROUTE_RECORD, token: 'x' } } }],
  ['routes with an invalid date', { routes: { local: { ...ROUTE_RECORD, checked: '2026-02-30' } } }],
  ['routes with a version with white space', { routes: { local: { ...ROUTE_RECORD, version: '2.1 332' } } }],
  // a key no routes file can hold (no device name of Windows), as `isRouteId` of the routes reader
  ['routes with the id con', { routes: { con: ROUTE_RECORD } }],
  ['routes with the id com1', { routes: { com1: ROUTE_RECORD } }],
];
for (const [label, value] of invalidRecords) {
  test(`record: ${label} makes the whole file refused (counts as missing; tool entries and route records empty)`, () => {
    const file = path.join(dir, `state-${label.replaceAll(' ', '-')}.json`);
    fs.writeFileSync(file, JSON.stringify({ claude: { version: '2.1.319', checked: '2026-11-25' }, ...value }));
    const read = readRecord(file);
    assert.equal(read.status, 'refused');
    assert.deepEqual(Object.keys(read.routes), []);
    assert.deepEqual(Object.keys(read.entries), []);
  });
}

test('record: a route record with the id con1 (no device name) is read', () => {
  const file = path.join(dir, 'state-con1.json');
  fs.writeFileSync(file, recordText({}, { con1: ROUTE_RECORD }));
  assert.equal(readRecord(file).status, 'read');
});

test('record: a duplicate key inside routes makes the whole file refused', () => {
  const file = path.join(dir, 'state-duplicate.json');
  const entry = JSON.stringify(ROUTE_RECORD);
  fs.writeFileSync(file, `{"routes":{"local":${entry},"local":${entry}}}`);
  assert.equal(readRecord(file).status, 'refused');
});

// ---------------------------------------------------------------------------------------------
// The example file and the schema describe what the reader takes

const docs = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'docs');

test('docs/routes.example.json is accepted by the reader; it names a variable, never a value, and no real address', () => {
  const result = readRoutesFile(path.join(docs, 'routes.example.json'));
  accepted(result);
  assert.ok(result.routes.some((route) => route.provider !== undefined), 'the example shows a provider');
  assert.ok(result.routes.every((route) => route.provider === undefined || new URL(route.provider.base_url).hostname.endsWith('.example')), 'a placeholder address');
});

test('docs/routes.schema.json names the same required fields, the same field lists and the same forms as the reader', () => {
  const schema = JSON.parse(fs.readFileSync(path.join(docs, 'routes.schema.json'), 'utf8'));
  assert.deepEqual(schema.required, ['routes']);
  assert.deepEqual(Object.keys(schema.properties), [...routesModule.TOP_FIELDS]);
  const route = schema.$defs.route;
  assert.deepEqual(route.required, [...routesModule.ROUTE_REQUIRED]);
  assert.deepEqual(Object.keys(route.properties), [...routesModule.ROUTE_FIELDS]);
  assert.deepEqual(route.properties.provider.required, [...routesModule.PROVIDER_FIELDS]);
  assert.equal(route.additionalProperties, false);
  assert.equal(route.properties.provider.additionalProperties, false);
  assert.equal(route.properties.data_class.maxLength, MAX_RUN_TEXT_LENGTH);
  assert.equal(route.properties.provider.properties.credential_env.pattern, routesModule.CREDENTIAL_NAME.source);
  assert.deepEqual(route.properties.tool.enum, ['claude', 'codex', 'vibe']);
});

test('the reader is binding and the schema takes every form the reader takes; the forms only the reader refuses are named in the schema description', () => {
  const schema = JSON.parse(fs.readFileSync(path.join(docs, 'routes.schema.json'), 'utf8'));
  const route = schema.$defs.route.properties;
  const urlPattern = new RegExp(route.provider.properties.base_url.pattern, 'u');
  // accepted by the reader, so also by the schema: a scheme in capitals, a port, a path with @
  for (const url of ['HTTPS://eu.provider.example/api', 'Http://localhost:11434', 'https://eu.provider.example/a@b']) {
    accepted(readAs(fileOf([claudeRoute({ provider: { base_url: url, credential_env: 'MQ_SYNTH_ACCESS' } })])));
    assert.ok(urlPattern.test(url), `schema pattern takes ${url}`);
  }
  // refused by both: user information, query, fragment, another scheme
  for (const url of ['https://user@example.com', 'https://eu.provider.example/?q=1', 'https://eu.provider.example/#f', 'ftp://eu.provider.example']) {
    refusedAt(readAs(fileOf([claudeRoute({ provider: { base_url: url, credential_env: 'MQ_SYNTH_ACCESS' } })])), 'routes[0].provider.base_url');
    assert.equal(urlPattern.test(url), false, `schema pattern refuses ${url}`);
  }
  // refused by the reader only, named in the description: a port that is not a number (new URL) ...
  const port = 'https://eu.provider.example:abc';
  refusedAt(readAs(fileOf([claudeRoute({ provider: { base_url: port, credential_env: 'MQ_SYNTH_ACCESS' } })])), 'routes[0].provider.base_url');
  assert.ok(urlPattern.test(port));
  assert.match(schema.description, /base_url that the URL parser \(new URL\) refuses/);
  // ... a base_url that new URL parses with a user name: the pattern lets it through as a path ...
  const user = 'https:////user@example.com';
  refusedAt(readAs(fileOf([claudeRoute({ provider: { base_url: user, credential_env: 'MQ_SYNTH_ACCESS' } })])), 'routes[0].provider.base_url');
  assert.ok(urlPattern.test(user));
  assert.equal(new URL(user).username, 'user');
  assert.match(schema.description, /or parses with a nonempty username or password/);
  // ... and a data_class of 101 characters outside the BMP: 101 characters for maxLength, 202 UTF-16 code units for the reader
  const wide = '\u{1F600}'.repeat(101);
  assert.deepEqual([[...wide].length, wide.length], [101, 202]);
  assert.ok([...wide].length <= route.data_class.maxLength);
  refusedAt(readAs(fileOf([plainRoute({ data_class: wide })])), 'routes[0].data_class');
  assert.match(schema.description, /more than 200 UTF-16 code units/);
  assert.match(schema.description, /reader of the repository \(scripts\/routes\.mjs\) is binding/);
});

test('record: the route record holds no variable name and no access value', () => {
  const text = recordText({}, { local: ROUTE_RECORD });
  assert.ok(!text.includes('credential_env') && !text.includes('MQ_SYNTH_ACCESS'));
});
