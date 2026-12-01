import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { REQUEST_TYPES } from '../protocol/contract.mjs';
import { validateRequest } from '../protocol/validate.mjs';
import { makeWorkspace, validRequest } from './helpers.mjs';

function setup(t) {
  const ws = makeWorkspace();
  t.after(ws.cleanup);
  return ws;
}

function assertRejected(result, field) {
  assert.equal(result.ok, false, 'expected a rejection');
  assert.equal(typeof result.reason, 'string');
  assert.ok(result.reason.length > 0);
  if (field !== undefined) assert.equal(result.field, field);
}

// C1: a valid request per request type is accepted.
for (const type of REQUEST_TYPES) {
  test(`C1: valid ${type} request is accepted`, (t) => {
    const ws = setup(t);
    const paths = type === 'second_opinion' ? [] : ['a.txt', 'src/main.mjs'];
    const result = validateRequest(JSON.stringify(validRequest({ type, paths })), ws.root);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.request.type, type);
    assert.equal(result.request.tool, 'claude');
    assert.equal(result.request.paths.length, paths.length);
    for (const resolved of result.request.paths) assert.ok(path.isAbsolute(resolved));
  });
}

test('a request has no number field: a round field is an unknown field', (t) => {
  const ws = setup(t);
  const result = validateRequest(JSON.stringify(validRequest({ round: 2 })), ws.root);
  assertRejected(result, 'round');
  assert.match(result.reason, /unknown field/);
});

test('C1: Buffer input is accepted like text input', (t) => {
  const ws = setup(t);
  const result = validateRequest(Buffer.from(JSON.stringify(validRequest()), 'utf8'), ws.root);
  assert.equal(result.ok, true, JSON.stringify(result));
});

// C2: unknown type, missing required field, oversize are rejected with a reason.
test('C2: unknown request type is rejected with the field name', (t) => {
  const ws = setup(t);
  assertRejected(validateRequest(JSON.stringify(validRequest({ type: 'write' })), ws.root), 'type');
  assertRejected(validateRequest(JSON.stringify(validRequest({ type: 'Review' })), ws.root), 'type');
});

for (const field of ['type', 'tool', 'question', 'paths']) {
  test(`C2: missing required field ${field} is rejected`, (t) => {
    const ws = setup(t);
    const request = validRequest();
    delete request[field];
    assertRejected(validateRequest(JSON.stringify(request), ws.root), field);
  });
}

test('C2: review and plan discussion need at least one path', (t) => {
  const ws = setup(t);
  assertRejected(validateRequest(JSON.stringify(validRequest({ type: 'review', paths: [] })), ws.root), 'paths');
  assertRejected(validateRequest(JSON.stringify(validRequest({ type: 'plan_discussion', paths: [] })), ws.root), 'paths');
});

test('C2: oversize request file is rejected', (t) => {
  const ws = setup(t);
  const huge = ' '.repeat(2 * 1024 * 1024) + JSON.stringify(validRequest());
  assertRejected(validateRequest(huge, ws.root), 'request');
});

test('C2: invalid JSON is rejected, never thrown', (t) => {
  const ws = setup(t);
  for (const text of ['', '{', '{"type":', 'not json', '{"type":"review",}', '[1,2', '{"a":1} trailing']) {
    assertRejected(validateRequest(text, ws.root), 'request');
  }
});

test('the request check never throws on odd inputs', (t) => {
  const ws = setup(t);
  for (const input of [undefined, null, 42, {}, [], Buffer.alloc(0), Buffer.from([0xff, 0xfe, 0x00])]) {
    const result = validateRequest(input, ws.root);
    assert.equal(result.ok, false);
  }
  for (const root of [undefined, null, 42, '', path.join(ws.base, 'does-not-exist'), path.join(ws.root, 'a.txt')]) {
    const result = validateRequest(JSON.stringify(validRequest()), root);
    assertRejected(result, 'root');
  }
});

test('a root field in the request file is an unknown field and is rejected', (t) => {
  const ws = setup(t);
  const result = validateRequest(JSON.stringify(validRequest({ root: ws.outside })), ws.root);
  assertRejected(result, 'root');
  assert.match(result.reason, /unknown field/);
});

test('the root comes only from the caller argument', (t) => {
  const ws = setup(t);
  const request = JSON.stringify(validRequest({ paths: ['secret.txt'] }));
  assertRejected(validateRequest(request, ws.root), 'paths[0]');
  const other = validateRequest(request, ws.outside);
  assert.equal(other.ok, true, JSON.stringify(other));
});

test('the workspace file list is the same before and after a check', (t) => {
  const ws = setup(t);
  const before = fs.readdirSync(ws.root).sort();
  validateRequest(JSON.stringify(validRequest()), ws.root);
  assert.deepEqual(fs.readdirSync(ws.root).sort(), before);
});
