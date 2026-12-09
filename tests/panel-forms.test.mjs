// The forms of `modelquorum panel` that its check before the start (`panelPrecheck`) accepts or
// refuses. Every refusal is a usage error: exit 2, exactly the two lines of the usage error, no seat
// starts, the run log gets no line, a missing `--out` stays absent, an existing folder stays as it was.
// An accepted form is checked by `panelPrecheck` alone; no seat runs here and no model is called.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PANEL_USAGE, fieldPath, panelPrecheck, runPanel } from '../scripts/panel.mjs';
import { MAX_QUESTION_LENGTH, MAX_REQUEST_BYTES, TOOLS } from '../protocol/contract.mjs';
import { assertSameList } from './helpers.mjs';

const VALID_SEAT = Object.freeze({ id: 'a', tool: 'claude', role: 'voting' });
const validLineup = (over = {}) => ({ type: 'review', question: 'Is the change correct?', paths: ['a.txt'], mode: 'parallel', seats: [{ ...VALID_SEAT }], ...over });
const seatOf = (extra) => validLineup({ seats: [{ ...VALID_SEAT, ...extra }] });
const FIELD_FORM = 'must be a positive whole number';
const ID_FORM = '1 to 32 characters a-z, 0-9 and -, the first a letter';
const TIME_LIMIT = 2147483647;

/** A fresh temp fixture: base folder, root with a.txt, lineup file outside the root, `--out` and `--log` absent. */
function makeFixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-forms-'));
  const root = path.join(base, 'workspace');
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'a.txt'), 'a');
  return { base, root, request: path.join(base, 'lineup.json'), out: path.join(base, 'out'), log: path.join(base, 'runs.jsonl') };
}

function withFixture(fn) {
  return async () => {
    const fx = makeFixture();
    try {
      await fn(fx);
    } finally {
      fs.rmSync(fx.base, { recursive: true, force: true });
    }
  };
}

/** The content of a lineup file: text and bytes as they are, an object as JSON. */
const contentOf = (content) => (typeof content === 'string' || Buffer.isBuffer(content) ? content : JSON.stringify(content));
const writeLineup = (fx, content) => fs.writeFileSync(fx.request, contentOf(content));

/** The lineup as raw text with raw text added to the seat (to write `1e3` as it is). */
const rawSeatLineup = (rawFields) => `{"type":"review","question":"Q","paths":["a.txt"],"mode":"parallel","seats":[{"id":"a","tool":"claude","role":"voting",${rawFields}}]}`;

const optionArgs = (fx, over = {}) => {
  const values = { '--request': fx.request, '--root': fx.root, '--out': fx.out, '--log': fx.log, '--round': '1', ...over };
  const args = [];
  for (const [name, value] of Object.entries(values)) if (value !== undefined) args.push(name, value);
  return args;
};

/** A listing of a file or folder with its content, or null when it is not there; never printed. */
function snapshot(target) {
  let stat;
  try {
    stat = fs.lstatSync(target);
  } catch {
    return null;
  }
  if (!stat.isDirectory()) return `file:${fs.readFileSync(target).toString('base64')}`;
  return `dir:${fs.readdirSync(target).sort().map((name) => `${name}=${snapshot(path.join(target, name))}`).join('|')}`;
}

function countingCallPaths() {
  const calls = { claude: 0, codex: 0, vibe: 0 };
  const callPaths = {};
  for (const name of Object.keys(calls)) {
    callPaths[name] = async () => {
      calls[name] += 1;
      throw new Error('a call path must not be called');
    };
  }
  return { calls, callPaths };
}

/** Runs the command and asserts the refusal: exit 2, the two lines, no call, no change to the places. */
async function expectRefusal(fx, args, option, reason, { absent = [fx.out, fx.log], watch = [] } = {}) {
  const label = `${option}: ${reason}`;
  const places = [fx.base, ...watch];
  const before = places.map(snapshot);
  const { calls, callPaths } = countingCallPaths();
  const lines = [];
  const code = await runPanel({ args, callPaths, env: {}, print: (line) => lines.push(line), now: () => Date.UTC(2026, 10, 29, 10, 0, 0), randomBytes: () => Buffer.from([1, 2, 3, 4]) });
  assert.equal(code, 2, `${label}: exit code`);
  assertSameList(lines, [PANEL_USAGE, `usage error: ${option}: ${reason}`], label);
  assert.equal(calls.claude + calls.codex + calls.vibe, 0, `${label}: a seat started`);
  for (const place of absent) assert.equal(fs.existsSync(place), false, `${label}: a place that must stay absent exists`);
  assert.ok(places.every((place, i) => snapshot(place) === before[i]), `${label}: a place changed`);
}

const lineupRefusal = (name, content, option, reason) => test(`forms:${name}`, withFixture(async (fx) => {
  writeLineup(fx, content);
  await expectRefusal(fx, optionArgs(fx), option, reason);
}));

const optionRefusal = (name, args, option, reason, over) => test(`forms:${name}`, withFixture(async (fx) => {
  writeLineup(fx, validLineup());
  await expectRefusal(fx, typeof args === 'function' ? args(fx) : args, option, reason, over);
}));

/** Accepted by the check before the start; `inspect` gets the check. */
const accepted = (name, content, inspect, argsOver) => test(`forms:${name}`, withFixture(async (fx) => {
  writeLineup(fx, content);
  const check = panelPrecheck(optionArgs(fx, argsOver), (v) => path.resolve(v));
  assert.ok(check.ok === true, `${name}: not accepted (${check.option}: ${check.reason})`);
  if (inspect) inspect(check);
}));

const argValue = (args, option) => args[args.indexOf(option) + 1];

// 1. The `--request` file.
test('forms:request file missing', withFixture(async (fx) => {
  await expectRefusal(fx, optionArgs(fx), '--request', 'lineup file cannot be read');
}));

test('forms:request is a folder instead of a file', withFixture(async (fx) => {
  fs.mkdirSync(fx.request);
  await expectRefusal(fx, optionArgs(fx), '--request', 'lineup file cannot be read');
}));

// MAX_REQUEST_BYTES: the JSON object padded with spaces to exactly MAX_REQUEST_BYTES (the limit is
// accepted); one more space is one byte above (refused).
const padTo = (size) => {
  const text = JSON.stringify(validLineup());
  return text + ' '.repeat(size - Buffer.byteLength(text));
};
accepted('request file of exactly MAX_REQUEST_BYTES bytes is accepted', padTo(MAX_REQUEST_BYTES));
lineupRefusal('request file of MAX_REQUEST_BYTES + 1 bytes is refused', padTo(MAX_REQUEST_BYTES + 1), '--request', `lineup file exceeds the limit of ${MAX_REQUEST_BYTES} bytes`);

lineupRefusal('request file with invalid UTF-8', Buffer.concat([Buffer.from('{"question":"'), Buffer.from([0xc3, 0x28]), Buffer.from('"}')]), 'request', 'not valid UTF-8');

// A byte order mark: decodeStrict keeps U+FEFF (tools/codex/session.mjs:30, ignoreBOM true), the strict
// reader skips only space, tab, LF and CR (protocol/strict-json.mjs:29-35) and fails with "unexpected
// token" without a key (protocol/strict-json.mjs:114), so the reason is the fixed `invalid JSON`.
lineupRefusal('request file with a byte order mark', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(JSON.stringify(validLineup()))]), 'request', 'invalid JSON');
lineupRefusal('request file with truncated JSON', '{"type":"review","question":', 'request', 'invalid JSON');
accepted('request file with CRLF line endings is accepted', JSON.stringify(validLineup(), null, 2).replace(/\n/g, '\r\n'));

// 2. The top level.
for (const [name, text] of [['a list', '[]'], ['a number', '5'], ['null', 'null']]) {
  lineupRefusal(`top level is ${name}`, text, 'request', 'must be a JSON object');
}
lineupRefusal('duplicate key type', '{"type":"review","type":"review","question":"Q","paths":[],"mode":"parallel","seats":[]}', 'type', 'duplicate key');
// A duplicate key that is no field of the lineup file is named by its key as well.
lineupRefusal('duplicate key extra (not a field) is named by its key', '{"type":"review","extra":1,"extra":2,"question":"Q","paths":["a.txt"],"mode":"parallel","seats":[{"id":"a","tool":"claude","role":"voting"}]}', 'extra', 'duplicate key');
lineupRefusal('key __proto__', '{"__proto__":{},"type":"review","question":"Q","paths":[],"mode":"parallel","seats":[]}', '__proto__', 'reserved key');
lineupRefusal('key constructor', '{"constructor":{},"type":"review","question":"Q","paths":[],"mode":"parallel","seats":[]}', 'constructor', 'reserved key');
for (const field of ['type', 'question', 'paths', 'mode', 'seats']) {
  const lineup = validLineup();
  delete lineup[field];
  lineupRefusal(`missing field ${field}`, lineup, field, 'missing required field');
}
// An extra field is named by its key: the caller sees which field to correct.
lineupRefusal('extra field at the top level', validLineup({ extra: 1 }), 'extra', 'unknown field');
lineupRefusal('two extra fields at the top level: the first one is named', validLineup({ extra: 1, other: 2 }), 'extra', 'unknown field');
// A key that is not a plain name stands as a JSON string in brackets: one key, one line (the line
// break of the key, outside printable ASCII, is the escape \u000a), never the value.
lineupRefusal('extra field at the top level with a dot and a line break in its key', `{"type":"review","question":"Q","paths":["a.txt"],"mode":"parallel","seats":[{"id":"a","tool":"claude","role":"voting"}],"a.b\\nc":"value-not-shown"}`, '["a.b\\u000ac"]', 'unknown field');

// 3. type
accepted('type review is accepted', validLineup());
lineupRefusal('type plan_discussion is refused', validLineup({ type: 'plan_discussion' }), 'type', 'only review is allowed');
lineupRefusal('type plain_question is refused', validLineup({ type: 'plain_question' }), 'type', 'only review is allowed');
lineupRefusal('type with other text is refused', validLineup({ type: 'summary' }), 'type', 'only review is allowed');
lineupRefusal('type of the wrong type (number)', validLineup({ type: 5 }), 'type', 'must be a string');

// 4. question (a count of UTF-16 code units)
accepted('question with text is accepted', validLineup({ question: 'Is it fine?' }));
accepted('question empty is accepted by the check (the building block refuses it later)', validLineup({ question: '' }));
// MAX_QUESTION_LENGTH code units: 'x' repeated that often is the limit (accepted); one more is above (refused).
const QUESTION_OVER = `exceeds the limit of ${MAX_QUESTION_LENGTH} characters`;
accepted('question of exactly MAX_QUESTION_LENGTH code units is accepted', validLineup({ question: 'x'.repeat(MAX_QUESTION_LENGTH) }));
lineupRefusal('question of MAX_QUESTION_LENGTH + 1 code units is refused', validLineup({ question: 'x'.repeat(MAX_QUESTION_LENGTH + 1) }), 'question', QUESTION_OVER);
// An astral character is two code units: half the limit of them is exactly the limit (accepted), one more is two units above (refused).
accepted('question of MAX_QUESTION_LENGTH / 2 astral characters (the limit in code units) is accepted', validLineup({ question: '\u{1F600}'.repeat(MAX_QUESTION_LENGTH / 2) }));
lineupRefusal('question of MAX_QUESTION_LENGTH / 2 + 1 astral characters (two code units above) is refused', validLineup({ question: '\u{1F600}'.repeat(MAX_QUESTION_LENGTH / 2 + 1) }), 'question', QUESTION_OVER);
lineupRefusal('question of the wrong type (number)', validLineup({ question: 5 }), 'question', 'must be a string');
lineupRefusal('question null', validLineup({ question: null }), 'question', 'must be a string');

// 5. paths
accepted('paths as a list of texts is accepted', validLineup({ paths: ['a.txt', 'b.txt'] }));
accepted('paths as an empty list is accepted by the check (the building block refuses it later)', validLineup({ paths: [] }));
lineupRefusal('paths is not a list', validLineup({ paths: 'a.txt' }), 'paths', 'must be a list of strings');
lineupRefusal('paths with an entry that is not a text', validLineup({ paths: ['a.txt', 5] }), 'paths[1]', 'must be a string');
// 50 entries: p0..p49 is the limit (accepted); 51 entries is one above (refused).
const distinct = (n) => Array.from({ length: n }, (_, i) => `p${i}.txt`);
accepted('paths with exactly 50 entries is accepted', validLineup({ paths: distinct(50) }));
lineupRefusal('paths with 51 entries is refused', validLineup({ paths: distinct(51) }), 'paths', 'more than 50 entries');
// 50 distinct entries plus one equal to the first make 51 entries: refused by the count, not merged.
lineupRefusal('paths with 51 entries including a duplicate is refused', validLineup({ paths: [...distinct(50), 'p0.txt'] }), 'paths', 'more than 50 entries');
accepted('paths with duplicates within the limit are passed on unchanged in order', validLineup({ paths: ['b.txt', 'a.txt', 'b.txt', 'a.txt'] }), (check) => {
  const request = JSON.parse(check.seats[0].text);
  assert.ok(Array.isArray(request.paths) && request.paths.length === 4 && ['b.txt', 'a.txt', 'b.txt', 'a.txt'].every((p, i) => request.paths[i] === p), 'paths differ from the input');
});

// 6. mode
accepted('mode parallel is accepted', validLineup({ mode: 'parallel' }));
accepted('mode sequential is accepted', validLineup({ mode: 'sequential' }));
lineupRefusal('mode with other text is refused', validLineup({ mode: 'serial' }), 'mode', 'only parallel or sequential');
lineupRefusal('mode Parallel is refused (ordinal)', validLineup({ mode: 'Parallel' }), 'mode', 'only parallel or sequential');
lineupRefusal('mode of the wrong type (number)', validLineup({ mode: 1 }), 'mode', 'must be a string');

// 7. seats
lineupRefusal('seats with 0 entries is refused', validLineup({ seats: [] }), 'seats', '1 to 3 seats');
accepted('seats with 1 entry is accepted', validLineup());
accepted('seats with 3 entries is accepted', validLineup({ seats: ['a', 'b', 'c'].map((id) => ({ ...VALID_SEAT, id })) }));
lineupRefusal('seats with 4 entries is refused', validLineup({ seats: ['a', 'b', 'c', 'd'].map((id) => ({ ...VALID_SEAT, id })) }), 'seats', '1 to 3 seats');
lineupRefusal('seats is not an array', validLineup({ seats: { id: 'a' } }), 'seats', 'must be a list');
lineupRefusal('seats entry is not an object', validLineup({ seats: ['a'] }), 'seats[0]', 'must be a JSON object');
lineupRefusal('seats without a voting seat (all advisory)', seatOf({ role: 'advisory' }), 'seats', 'at least one seat must be voting');
lineupRefusal('seat with an extra field', seatOf({ colour: 'red' }), 'seats[0].colour', 'unknown field');
// Only a key of A-Z, a-z, 0-9, _ and - is a plain name; a space,
// a colon or a dot makes it a JSON string in brackets.
lineupRefusal('second seat with an extra field whose key holds a space', validLineup({ seats: [{ ...VALID_SEAT }, { id: 'b', tool: 'claude', role: 'voting', 'my colour': 'red' }] }), 'seats[1]["my colour"]', 'unknown field');
lineupRefusal('second seat with an extra field whose key holds a colon', validLineup({ seats: [{ ...VALID_SEAT }, { id: 'b', tool: 'claude', role: 'voting', 'a: b': 'red' }] }), 'seats[1]["a: b"]', 'unknown field');
lineupRefusal('extra field at the top level whose key has a space at its end', validLineup({ 'extra ': 1 }), '["extra "]', 'unknown field');
lineupRefusal('second seat with an extra field whose key is not a plain name', validLineup({ seats: [{ ...VALID_SEAT }, { id: 'b', tool: 'claude', role: 'voting', 'my.colour': 'red' }] }), 'seats[1]["my.colour"]', 'unknown field');
// The keys "a b" and "a \u200bb" (ZERO WIDTH SPACE) and "a b" and
// "a \u034fb" (COMBINING GRAPHEME JOINER) differ; their shown field paths must differ too. The seat
// holds both keys of a pair; the first key in the file is the one named, so the two orders name one
// key each. Both keys stand as JSON strings in brackets ("a b" holds a space); the other key carries
// the escape of its invisible character. Each line is checked as
// printed, after the output boundary `lineSafe`.
const ZWSP_KEY = `a ${String.fromCodePoint(0x200b)}b`;
const CGJ_KEY = `a ${String.fromCodePoint(0x034f)}b`;
const bothKeys = (first, second) => `{"type":"review","question":"Q","paths":["a.txt"],"mode":"parallel","seats":[{"id":"a","tool":"claude","role":"voting",${JSON.stringify(first)}:1,${JSON.stringify(second)}:2}]}`;
lineupRefusal('seat with the keys "a b" and "a \\u200bb": "a b" first is named in brackets', bothKeys('a b', ZWSP_KEY), 'seats[0]["a b"]', 'unknown field');
lineupRefusal('seat with the keys "a b" and "a \\u200bb": "a \\u200bb" first is named with the escape', bothKeys(ZWSP_KEY, 'a b'), 'seats[0]["a \\u200bb"]', 'unknown field');
lineupRefusal('seat with the keys "a b" and "a \\u034fb": "a b" first is named in brackets', bothKeys('a b', CGJ_KEY), 'seats[0]["a b"]', 'unknown field');
lineupRefusal('seat with the keys "a b" and "a \\u034fb": "a \\u034fb" first is named with the escape', bothKeys(CGJ_KEY, 'a b'), 'seats[0]["a \\u034fb"]', 'unknown field');

/** True when every UTF-16 code unit of the text is printable ASCII (U+0020 to U+007E). */
const printableAscii = (text) => [...text].every((char) => char.length === 1 && char.charCodeAt(0) >= 0x20 && char.charCodeAt(0) <= 0x7e);

// The case list: each character between `a` and `b` in a key
// shows as its JSON escape, one `\uXXXX` per UTF-16 code unit in lower-case hex: U+034F, U+200B, U+00AD,
// U+00A0, U+00E4 (a letter, escaped as well), U+1F600 (two code units, `\ud83d\ude00`), NUL. Every case
// is checked and the cases that differ are reported together (seven cases, the expected list holds
// seven entries).
test('forms:fieldPath shows every character outside printable ASCII as its JSON escape, per UTF-16 code unit, and reads back', () => {
  const cases = [
    [0x034f, '\\u034f'], [0x200b, '\\u200b'], [0x00ad, '\\u00ad'], [0x00a0, '\\u00a0'],
    [0x00e4, '\\u00e4'], [0x1f600, '\\ud83d\\ude00'], [0x0000, '\\u0000'],
  ];
  assert.equal(cases.length, 7, 'the case list has seven entries');
  const wrong = [];
  for (const [code, escape] of cases) {
    const key = `a${String.fromCodePoint(code)}b`;
    const shownPath = fieldPath('', key);
    const nested = fieldPath('seats[0]', key);
    const ok = shownPath === `["a${escape}b"]` && nested === `seats[0]["a${escape}b"]` && printableAscii(shownPath) && JSON.parse(shownPath.slice(1, -1)) === key;
    if (!ok) wrong.push(`U+${code.toString(16).padStart(4, '0')} shown as ${JSON.stringify(shownPath)}`);
  }
  assert.deepEqual(wrong, [], `cases that differ: ${wrong.join('; ')}`);
});

// The plain form and the bracket form side by side: a name of A-Z, a-z, 0-9, _ and - stays plain; any
// other character (a space, also at the edge, a colon, a dot, a bracket, the quotation mark, the
// backslash), or an empty name, gives the bracket form, the quotation mark and the backslash with the
// JSON escapes, a line break and a tab as the six-character escapes of U+000A and U+0009.
test('forms:fieldPath keeps a plain name of A-Z, a-z, 0-9, _ and - and brackets every other name', () => {
  const cases = [
    ['', 'colour', 'colour'], ['seats[0]', 'colour', 'seats[0].colour'], ['', 'x_1-Y', 'x_1-Y'],
    ['', 'a b', '["a b"]'], ['', ' a', '[" a"]'], ['', 'a ', '["a "]'], ['', 'a:b', '["a:b"]'],
    ['', 'x-1:~!', '["x-1:~!"]'], ['', 'a.b', '["a.b"]'], ['', 'a[0]', '["a[0]"]'], ['', 'f(x)', '["f(x)"]'],
    ['', '{x}', '["{x}"]'], ['', '<x>', '["<x>"]'], ['', 'a"b', '["a\\"b"]'], ['', 'a\\b', '["a\\\\b"]'],
    ['', '', '[""]'], ['', 'a\nb', '["a\\u000ab"]'], ['', 'a\tb', '["a\\u0009b"]'],
  ];
  const wrong = [];
  for (const [parent, key, expected] of cases) {
    const shownPath = fieldPath(parent, key);
    const readsBack = !shownPath.startsWith('[') || JSON.parse(shownPath.slice(1, -1)) === key;
    if (shownPath !== expected || !printableAscii(shownPath) || !readsBack) wrong.push(`${JSON.stringify(key)} shown as ${JSON.stringify(shownPath)}`);
  }
  assert.deepEqual(wrong, [], `cases that differ: ${wrong.join('; ')}`);
});

// Through the command: a top-level key with U+00E4 and one with U+1F600 are named in the printed line
// with their escapes; the printed line is printable ASCII only.
lineupRefusal('extra field at the top level with U+00E4 in its key', validLineup({ [String.fromCodePoint(0xe4)]: 1 }), '["\\u00e4"]', 'unknown field');
lineupRefusal('extra field at the top level with U+1F600 in its key', validLineup({ ['\u{1F600}']: 1 }), '["\\ud83d\\ude00"]', 'unknown field');
for (const field of ['id', 'tool', 'role']) {
  const seat = { ...VALID_SEAT };
  delete seat[field];
  lineupRefusal(`seat without ${field}`, validLineup({ seats: [seat] }), `seats[0].${field}`, 'missing required field');
}

// 8. id
accepted('id of 1 character is accepted', seatOf({ id: 'a' }));
// 32 characters: 'a' and 31 more is the limit (accepted); 33 is one above (refused).
accepted('id of 32 characters is accepted', seatOf({ id: `a${'b'.repeat(31)}` }));
lineupRefusal('id of 33 characters is refused', seatOf({ id: `a${'b'.repeat(32)}` }), 'seats[0].id', ID_FORM);
lineupRefusal('id empty is refused', seatOf({ id: '' }), 'seats[0].id', ID_FORM);
lineupRefusal('id with an upper-case letter is refused', seatOf({ id: 'aB' }), 'seats[0].id', ID_FORM);
lineupRefusal('id with a digit first is refused', seatOf({ id: '1a' }), 'seats[0].id', ID_FORM);
lineupRefusal('id with - first is refused', seatOf({ id: '-a' }), 'seats[0].id', ID_FORM);
lineupRefusal('id of the wrong type (number)', seatOf({ id: 5 }), 'seats[0].id', 'must be a string');
for (const device of ['con', 'nul', 'com1', 'lpt9']) {
  lineupRefusal(`id ${device} is a reserved device name`, seatOf({ id: device }), 'seats[0].id', 'reserved device name of Windows');
}
accepted('id con1 is accepted', seatOf({ id: 'con1' }));
lineupRefusal('id with a soft hyphen inside is refused', seatOf({ id: 'a\u00ADb' }), 'seats[0].id', ID_FORM);
lineupRefusal('id with NUL inside is refused', rawSeatLineup('"x":0').replace('"id":"a"', '"id":"a\\u0000b"').replace(',"x":0', ''), 'seats[0].id', ID_FORM);
lineupRefusal('the same id twice is refused', validLineup({ seats: [{ ...VALID_SEAT }, { ...VALID_SEAT, role: 'advisory' }] }), 'seats[1].id', 'given more than once');

// 9. tool
for (const tool of ['claude', 'codex']) accepted(`tool ${tool} is accepted`, seatOf({ tool }));
accepted('tool vibe is accepted (with a model)', seatOf({ tool: 'vibe', model: 'test-model' }));
lineupRefusal('tool Claude is refused', seatOf({ tool: 'Claude' }), 'seats[0].tool', `only ${TOOLS.join(', ')}`);
lineupRefusal('tool with other text is refused', seatOf({ tool: 'gemini' }), 'seats[0].tool', `only ${TOOLS.join(', ')}`);
lineupRefusal('tool of the wrong type (number)', seatOf({ tool: 5 }), 'seats[0].tool', `only ${TOOLS.join(', ')}`);

// 10. role
accepted('role voting is accepted', seatOf({ role: 'voting' }));
accepted('role advisory is accepted beside a voting seat', validLineup({ seats: [{ ...VALID_SEAT }, { ...VALID_SEAT, id: 'b', role: 'advisory' }] }));
lineupRefusal('role with other text is refused', seatOf({ role: 'observer' }), 'seats[0].role', 'only voting or advisory');

// 11. model and thinking
accepted('model with text is accepted', seatOf({ model: 'test-model' }), (check) => assert.equal(argValue(check.seats[0].args, '--model'), 'test-model'));
accepted('thinking with text is accepted (vibe)', seatOf({ tool: 'vibe', model: 'test-model', thinking: 'high' }), (check) => assert.equal(argValue(check.seats[0].args, '--thinking'), 'high'));
lineupRefusal('model empty is refused', seatOf({ model: '' }), 'seats[0].model', 'value is empty');
lineupRefusal('thinking empty is refused', seatOf({ tool: 'codex', thinking: '' }), 'seats[0].thinking', 'value is empty');
lineupRefusal('model of the wrong type (number)', seatOf({ model: 5 }), 'seats[0].model', 'must be a string');
lineupRefusal('thinking of the wrong type (number)', seatOf({ tool: 'codex', thinking: 5 }), 'seats[0].thinking', 'must be a string');
accepted('vibe without model is accepted: the seat runs ask without --model, so the Vibe call takes the default model of its recipe', seatOf({ tool: 'vibe' }), (check) => assert.equal(check.seats[0].args.includes('--model'), false));
for (const level of ['low', 'medium', 'high', 'xhigh', 'max']) {
  accepted(`claude thinking ${level} is accepted and passed as --thinking`, seatOf({ thinking: level }), (check) => assert.equal(argValue(check.seats[0].args, '--thinking'), level));
}
lineupRefusal('claude thinking outside the five levels is refused', seatOf({ thinking: 'quatsch' }), 'seats[0].thinking', 'for claude only low, medium, high, xhigh or max');
lineupRefusal('codex thinking low is refused', seatOf({ tool: 'codex', thinking: 'low' }), 'seats[0].thinking', 'for codex only medium or high');
for (const level of ['medium', 'high']) accepted(`codex thinking ${level} is accepted`, seatOf({ tool: 'codex', thinking: level }));

// 12. timeout_ms and max_turns
accepted('timeout_ms 1 is accepted', seatOf({ timeout_ms: 1 }), (check) => assert.equal(argValue(check.seats[0].args, '--timeout-ms'), '1'));
// 2147483647 (2^31 - 1) is the upper limit of ask for the time (accepted); 2147483648 is one above (refused).
accepted('timeout_ms 2147483647 is accepted', seatOf({ timeout_ms: TIME_LIMIT }));
lineupRefusal('timeout_ms 2147483648 is refused', seatOf({ timeout_ms: TIME_LIMIT + 1 }), 'seats[0].timeout_ms', `above the limit the building block accepts (${TIME_LIMIT})`);
lineupRefusal('timeout_ms 0 is refused', seatOf({ timeout_ms: 0 }), 'seats[0].timeout_ms', FIELD_FORM);
lineupRefusal('timeout_ms negative is refused', seatOf({ timeout_ms: -1 }), 'seats[0].timeout_ms', FIELD_FORM);
lineupRefusal('timeout_ms 1.5 is refused', rawSeatLineup('"timeout_ms":1.5'), 'seats[0].timeout_ms', FIELD_FORM);
accepted('timeout_ms 1e3 is accepted and passed as 1000', rawSeatLineup('"timeout_ms":1e3'), (check) => assert.equal(argValue(check.seats[0].args, '--timeout-ms'), '1000'));
lineupRefusal('timeout_ms as text "5" is refused', seatOf({ timeout_ms: '5' }), 'seats[0].timeout_ms', FIELD_FORM);
lineupRefusal('timeout_ms 1e300 is refused', rawSeatLineup('"timeout_ms":1e300'), 'seats[0].timeout_ms', FIELD_FORM);

accepted('max_turns 1 is accepted', seatOf({ max_turns: 1 }), (check) => assert.equal(argValue(check.seats[0].args, '--max-turns'), '1'));
// Number.MAX_SAFE_INTEGER = 9007199254740991 (2^53 - 1) is the upper limit (accepted); 9007199254740992 is not a safe integer (refused).
accepted('max_turns Number.MAX_SAFE_INTEGER is accepted', rawSeatLineup('"max_turns":9007199254740991'), (check) => assert.equal(argValue(check.seats[0].args, '--max-turns'), '9007199254740991'));
lineupRefusal('max_turns 9007199254740992 is refused', rawSeatLineup('"max_turns":9007199254740992'), 'seats[0].max_turns', FIELD_FORM);
lineupRefusal('max_turns 0 is refused', seatOf({ max_turns: 0 }), 'seats[0].max_turns', FIELD_FORM);
lineupRefusal('max_turns negative is refused', seatOf({ max_turns: -1 }), 'seats[0].max_turns', FIELD_FORM);
lineupRefusal('max_turns 1.5 is refused', rawSeatLineup('"max_turns":1.5'), 'seats[0].max_turns', FIELD_FORM);
accepted('max_turns 1e3 is accepted and passed as 1000', rawSeatLineup('"max_turns":1e3'), (check) => assert.equal(argValue(check.seats[0].args, '--max-turns'), '1000'));
lineupRefusal('max_turns as text "5" is refused', seatOf({ max_turns: '5' }), 'seats[0].max_turns', FIELD_FORM);
lineupRefusal('max_turns 1e300 is refused', rawSeatLineup('"max_turns":1e300'), 'seats[0].max_turns', FIELD_FORM);
lineupRefusal('max_turns with codex is refused', seatOf({ tool: 'codex', max_turns: 3 }), 'seats[0].max_turns', 'not an option for codex (its building block has no turn limit)');

// 13. --round
for (const round of ['1', '99']) accepted(`round ${round} is accepted`, validLineup(), (check) => assert.equal(check.round, Number(round)), { '--round': round });
const ROUND_FORM_TEXT = 'must be a whole number from 1 to 99 (decimal digits, no sign, no leading zero)';
for (const [name, round] of [['0', '0'], ['100', '100'], ['05', '05'], ['+1', '+1'], ['1.5', '1.5'], ['1,5', '1,5']]) {
  optionRefusal(`round ${name} is refused`, (fx) => optionArgs(fx, { '--round': round }), '--round', ROUND_FORM_TEXT);
}
optionRefusal('round empty is refused', (fx) => optionArgs(fx, { '--round': '' }), '--round', 'value is empty');
optionRefusal('round missing is refused', (fx) => optionArgs(fx, { '--round': undefined }), '--round', 'missing required option');
optionRefusal('round given twice is refused', (fx) => [...optionArgs(fx), '--round', '1'], '--round', 'given more than once');

// 14. The places.
test('forms:--out exists and is empty', withFixture(async (fx) => {
  writeLineup(fx, validLineup());
  fs.mkdirSync(fx.out);
  await expectRefusal(fx, optionArgs(fx), '--out', 'already exists', { absent: [fx.log] });
  assert.deepEqual(fs.readdirSync(fx.out), []);
}));

test('forms:--out exists with content', withFixture(async (fx) => {
  writeLineup(fx, validLineup());
  fs.mkdirSync(fx.out);
  fs.writeFileSync(path.join(fx.out, 'keep.txt'), 'keep');
  await expectRefusal(fx, optionArgs(fx), '--out', 'already exists', { absent: [fx.log] });
  assert.equal(fs.readFileSync(path.join(fx.out, 'keep.txt'), 'utf8'), 'keep');
}));

test('forms:parent folder of --out is missing', withFixture(async (fx) => {
  writeLineup(fx, validLineup());
  const out = path.join(fx.base, 'missing', 'out');
  await expectRefusal(fx, optionArgs(fx, { '--out': out }), '--out', 'parent folder does not exist', { absent: [out, path.dirname(out), fx.log] });
}));

// The parent of --out is there, but as a file: its own reason, the file unchanged.
test('forms:the parent of --out is a file, not a folder', withFixture(async (fx) => {
  writeLineup(fx, validLineup());
  const parent = path.join(fx.base, 'parent-file');
  fs.writeFileSync(parent, 'a file');
  const out = path.join(parent, 'out');
  await expectRefusal(fx, optionArgs(fx, { '--out': out }), '--out', 'parent of --out is not a folder', { absent: [out, fx.log] });
  assert.equal(fs.readFileSync(parent, 'utf8'), 'a file');
}));

test('forms:--log inside --out (--out absent)', withFixture(async (fx) => {
  writeLineup(fx, validLineup());
  const log = path.join(fx.out, 'runs.jsonl');
  await expectRefusal(fx, optionArgs(fx, { '--log': log }), '--log', 'must not lie in --out', { absent: [fx.out, log] });
}));

test('forms:--log is the --request file by the text rule', withFixture(async (fx) => {
  writeLineup(fx, validLineup());
  // On Windows the same path in other letter case; elsewhere the identical path.
  const log = process.platform === 'win32' ? fx.request.toUpperCase() : fx.request;
  await expectRefusal(fx, optionArgs(fx, { '--log': log }), '--log', 'must not be the file of --request', { absent: [fx.out] });
}));

test('forms:--request equal to --root', withFixture(async (fx) => {
  await expectRefusal(fx, optionArgs(fx, { '--request': fx.root }), '--request', 'must lie outside the workspace root');
}));

test('forms:--request below --root', withFixture(async (fx) => {
  const request = path.join(fx.root, 'lineup.json');
  fs.writeFileSync(request, JSON.stringify(validLineup()));
  await expectRefusal(fx, optionArgs(fx, { '--request': request }), '--request', 'must lie outside the workspace root');
}));

test('forms:--out equal to --root', withFixture(async (fx) => {
  writeLineup(fx, validLineup());
  await expectRefusal(fx, optionArgs(fx, { '--out': fx.root }), '--out', 'must lie outside the workspace root', { absent: [fx.log] });
}));

test('forms:--out below --root', withFixture(async (fx) => {
  writeLineup(fx, validLineup());
  const out = path.join(fx.root, 'out');
  await expectRefusal(fx, optionArgs(fx, { '--out': out }), '--out', 'must lie outside the workspace root', { absent: [out, fx.log] });
}));

test('forms:--log equal to --root', withFixture(async (fx) => {
  writeLineup(fx, validLineup());
  await expectRefusal(fx, optionArgs(fx, { '--log': fx.root }), '--log', 'must lie outside the workspace root', { absent: [fx.out] });
}));

test('forms:--log below --root', withFixture(async (fx) => {
  writeLineup(fx, validLineup());
  const log = path.join(fx.root, 'runs.jsonl');
  await expectRefusal(fx, optionArgs(fx, { '--log': log }), '--log', 'must lie outside the workspace root', { absent: [fx.out, log] });
}));

test('forms:a path with $ and a backtick in --out and --log is accepted', withFixture(async (fx) => {
  writeLineup(fx, validLineup());
  const out = path.join(fx.base, 'o$ut`x');
  const log = path.join(fx.base, 'l$og`x.jsonl');
  const check = panelPrecheck(optionArgs(fx, { '--out': out, '--log': log }), (v) => path.resolve(v));
  assert.ok(check.ok === true, `not accepted (${check.option}: ${check.reason})`);
}));

// 15. The options.
optionRefusal('unknown option', (fx) => [...optionArgs(fx), '--bogus'], 'argument', 'unknown option');
optionRefusal('option --session is not an option of panel', (fx) => [...optionArgs(fx), '--session', 'x'], 'argument', 'unknown option');
optionRefusal('option --model is not an option of panel', (fx) => [...optionArgs(fx), '--model', 'x'], 'argument', 'unknown option');
optionRefusal('--json given twice', (fx) => [...optionArgs(fx), '--json', '--json'], '--json', 'given more than once');
optionRefusal('--round given twice with different values', (fx) => [...optionArgs(fx), '--round', '2'], '--round', 'given more than once');

// A refusal with --json prints the same two lines, not a JSON object.
optionRefusal('a refusal with --json prints exactly the two lines', (fx) => [...optionArgs(fx, { '--round': '0' }), '--json'], '--round', ROUND_FORM_TEXT);
