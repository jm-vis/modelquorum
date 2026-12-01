// Form checks of the request file: one test per case.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { validateRequest } from '../protocol/validate.mjs';
import { makeWorkspace, validRequest } from './helpers.mjs';

function setup(t) {
  const ws = makeWorkspace();
  t.after(ws.cleanup);
  return ws;
}

function reject(result, field) {
  assert.equal(result.ok, false, 'expected a rejection: ' + JSON.stringify(result));
  assert.equal(typeof result.reason, 'string');
  assert.ok(result.reason.length > 0);
  if (field !== undefined) assert.equal(result.field, field);
}

const VALID_TEXT = JSON.stringify(validRequest());

test('form: wrong type is rejected with the field name', (t) => {
  const ws = setup(t);
  reject(validateRequest(JSON.stringify(validRequest({ question: 42 })), ws.root), 'question');
  reject(validateRequest(JSON.stringify(validRequest({ question: ['x'] })), ws.root), 'question');
  reject(validateRequest(JSON.stringify(validRequest({ question: { a: 1 } })), ws.root), 'question');
  reject(validateRequest(JSON.stringify(validRequest({ type: 7 })), ws.root), 'type');
  reject(validateRequest(JSON.stringify(validRequest({ tool: true })), ws.root), 'tool');
  reject(validateRequest(JSON.stringify(validRequest({ paths: 'a.txt' })), ws.root), 'paths');
  reject(validateRequest(JSON.stringify(validRequest({ paths: { 0: 'a.txt' } })), ws.root), 'paths');
  reject(validateRequest(JSON.stringify(validRequest({ paths: [5] })), ws.root), 'paths[0]');
  reject(validateRequest(JSON.stringify(validRequest({ paths: [['a.txt']] })), ws.root), 'paths[0]');
  reject(validateRequest('[]', ws.root), 'request');
  reject(validateRequest('"text"', ws.root), 'request');
  reject(validateRequest('12', ws.root), 'request');
});

test('form: null is rejected with the field name', (t) => {
  const ws = setup(t);
  reject(validateRequest('null', ws.root), 'request');
  for (const field of ['type', 'tool', 'question', 'paths']) {
    reject(validateRequest(JSON.stringify(validRequest({ [field]: null })), ws.root), field);
  }
  reject(validateRequest(JSON.stringify(validRequest({ paths: [null] })), ws.root), 'paths[0]');
});

test('form: empty string and whitespace-only strings are rejected', (t) => {
  const ws = setup(t);
  for (const blank of ['', ' ', '   \n\t ']) {
    reject(validateRequest(JSON.stringify(validRequest({ question: blank })), ws.root), 'question');
    reject(validateRequest(JSON.stringify(validRequest({ paths: [blank] })), ws.root), 'paths[0]');
    reject(validateRequest(JSON.stringify(validRequest({ type: blank })), ws.root), 'type');
    reject(validateRequest(JSON.stringify(validRequest({ tool: blank })), ws.root), 'tool');
  }
});

test('form: duplicate key is rejected', (t) => {
  const ws = setup(t);
  const text = '{"type":"review","type":"review","tool":"claude","question":"q","paths":["a.txt"]}';
  const top = validateRequest(text, ws.root);
  reject(top, 'type');
  assert.match(top.reason, /duplicate key/);
  // Nested duplicate inside an otherwise valid-looking request: the duplicate itself is reported.
  const nested = '{"type":"review","tool":"claude","question":"q","paths":["a.txt"],"extra":{"k":1,"k":2}}';
  const inner = validateRequest(nested, ws.root);
  reject(inner, 'k');
  assert.match(inner.reason, /duplicate key/);
});

test('form: duplicate path is counted once', (t) => {
  const ws = setup(t);
  const result = validateRequest(JSON.stringify(validRequest({ paths: ['a.txt', 'a.txt', './a.txt'] })), ws.root);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.request.paths.length, 1);
});

test('form: a request has no number field, so a number in a text field is a wrong type', (t) => {
  const ws = setup(t);
  for (const literal of ['1e999', '-1e999', '1e20', '99999999999999999999999', '1.5', '0', '7']) {
    const question = validateRequest(`{"type":"review","tool":"claude","question":${literal},"paths":["a.txt"]}`, ws.root);
    reject(question, 'question');
    assert.match(question.reason, /string/);
    reject(validateRequest(`{"type":${literal},"tool":"claude","question":"q","paths":["a.txt"]}`, ws.root), 'type');
    reject(validateRequest(`{"type":"review","tool":${literal},"question":"q","paths":["a.txt"]}`, ws.root), 'tool');
    reject(validateRequest(`{"type":"review","tool":"claude","question":"q","paths":[${literal}]}`, ws.root), 'paths[0]');
  }
  for (const literal of ['NaN', 'Infinity', '-Infinity']) {
    reject(validateRequest(`{"type":"review","tool":"claude","question":${literal},"paths":["a.txt"]}`, ws.root), 'request');
  }
});

test('form: unreadable or truncated UTF-8 is rejected', (t) => {
  const ws = setup(t);
  const prefix = Buffer.from('{"type":"review","tool":"claude","question":"');
  const suffix = Buffer.from('","paths":["a.txt"]}');
  reject(validateRequest(Buffer.concat([prefix, Buffer.from([0xff, 0xfe]), suffix]), ws.root), 'request');
  reject(validateRequest(Buffer.concat([prefix, Buffer.from([0xc3]), suffix]), ws.root), 'request');
  reject(validateRequest(Buffer.concat([Buffer.from(VALID_TEXT), Buffer.from([0xe2, 0x82])]), ws.root), 'request');
  reject(validateRequest(Buffer.concat([prefix, Buffer.from([0xed, 0xa0, 0x80]), suffix]), ws.root), 'request');
});

test('form: byte order mark is rejected', (t) => {
  const ws = setup(t);
  reject(validateRequest(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(VALID_TEXT)]), ws.root), 'request');
  reject(validateRequest('\uFEFF' + VALID_TEXT, ws.root), 'request');
});

test('form: foreign line endings between tokens are accepted', (t) => {
  const ws = setup(t);
  const crlf = '{\r\n"type":"review",\r\n"tool":"claude",\r\n"question":"q",\r\n"paths":["a.txt"]\r\n}\r\n';
  const cr = '{\r"type":"review",\r"tool":"claude",\r"question":"q",\r"paths":["a.txt"]\r}\r';
  assert.equal(validateRequest(crlf, ws.root).ok, true);
  assert.equal(validateRequest(cr, ws.root).ok, true);
  const multiline = validateRequest(JSON.stringify(validRequest({ question: 'line one\r\nline two\rline three' })), ws.root);
  assert.equal(multiline.ok, true);
});

test('form: NUL, soft hyphen and other invisible characters in a path are rejected', (t) => {
  const ws = setup(t);
  try {
    fs.writeFileSync(path.join(ws.root, 'a\u00AD.txt'), 'x');
  } catch {
    // The file system may refuse the name; the lexical rejection is tested either way.
  }
  for (const bad of ['a\u0000.txt', 'a\u00AD.txt', 'a\u200B.txt', 'a\u2060.txt', '\u202Ea.txt', 'a\uFEFF.txt', 'a\u0007.txt', 'a\u0085.txt', 'a\uFE0F.txt', 'a\u034F.txt', 'a\u3164.txt']) {
    const result = validateRequest(JSON.stringify(validRequest({ paths: [bad] })), ws.root);
    reject(result, 'paths[0]');
    assert.match(result.reason, /invisible/, JSON.stringify(bad));
  }
});

test('form: NUL in the question is rejected', (t) => {
  const ws = setup(t);
  reject(validateRequest(JSON.stringify(validRequest({ question: 'a\u0000b' })), ws.root), 'question');
});

test('form: reserved keys are rejected and the result has no prototype', (t) => {
  const ws = setup(t);
  const proto = '{"__proto__":{"polluted":true},"type":"review","tool":"claude","question":"q","paths":["a.txt"]}';
  const top = validateRequest(proto, ws.root);
  reject(top, '__proto__');
  assert.match(top.reason, /reserved key/);
  const ctor = '{"constructor":{"prototype":{"polluted":true}},"type":"review","tool":"claude","question":"q","paths":["a.txt"]}';
  const ctorResult = validateRequest(ctor, ws.root);
  reject(ctorResult, 'constructor');
  assert.match(ctorResult.reason, /reserved key/);
  // Nested: the reserved key itself is reported, not an unknown outer field.
  const nested = '{"type":"review","tool":"claude","question":"q","paths":["a.txt"],"extra":{"__proto__":1}}';
  const inner = validateRequest(nested, ws.root);
  reject(inner, '__proto__');
  assert.match(inner.reason, /reserved key/);
  assert.equal({}.polluted, undefined);
  const ok = validateRequest(VALID_TEXT, ws.root);
  assert.equal(ok.ok, true);
  assert.equal(Object.getPrototypeOf(ok.request), null);
});

test('form: shell-meaningful path characters are accepted verbatim', (t) => {
  const ws = setup(t);
  const names = ['a$b.txt', 'a`b.txt', 'a&b.txt', 'a;b.txt', "a'b.txt", 'a b.txt', 'a(b).txt'];
  if (process.platform !== 'win32') names.push('a"b.txt');
  for (const name of names) {
    fs.writeFileSync(path.join(ws.root, name), 'x');
    const result = validateRequest(JSON.stringify(validRequest({ paths: [name] })), ws.root);
    assert.equal(result.ok, true, `${name}: ${JSON.stringify(result)}`);
    assert.equal(path.basename(result.request.paths[0]), name);
  }
});

test('form: unknown extra field is rejected', (t) => {
  const ws = setup(t);
  const result = validateRequest(JSON.stringify(validRequest({ extra: 'x' })), ws.root);
  reject(result, 'extra');
  assert.match(result.reason, /unknown field/);
});
