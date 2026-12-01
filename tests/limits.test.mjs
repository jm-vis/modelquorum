// Per limit two tests: exactly on the limit is accepted, one above is rejected.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  MAX_REQUEST_BYTES,
  MAX_PATHS,
  MAX_QUESTION_LENGTH,
  MAX_ANSWER_LENGTH,
} from '../protocol/contract.mjs';
import { validateRequest, checkAnswer } from '../protocol/validate.mjs';
import { makeWorkspace, validRequest, validProof, APPROVED_LINE } from './helpers.mjs';

function setup(t) {
  const ws = makeWorkspace();
  t.after(ws.cleanup);
  return ws;
}

function paddedToBytes(request, bytes) {
  const json = JSON.stringify(request);
  const pad = bytes - Buffer.byteLength(json, 'utf8');
  assert.ok(pad >= 0, 'test request is larger than the target size');
  return ' '.repeat(pad) + json;
}

test('limit request file size: exactly on the limit is accepted', (t) => {
  const ws = setup(t);
  const text = paddedToBytes(validRequest(), MAX_REQUEST_BYTES);
  assert.equal(Buffer.byteLength(text, 'utf8'), MAX_REQUEST_BYTES);
  const result = validateRequest(text, ws.root);
  assert.equal(result.ok, true, JSON.stringify(result));
});

test('limit request file size: one byte above is rejected', (t) => {
  const ws = setup(t);
  const text = paddedToBytes(validRequest(), MAX_REQUEST_BYTES + 1);
  const result = validateRequest(Buffer.from(text, 'utf8'), ws.root);
  assert.equal(result.ok, false);
  assert.equal(result.field, 'request');
  assert.match(result.reason, /limit/);
});

function makeFiles(ws, count) {
  const names = [];
  for (let i = 0; i < count; i += 1) {
    const name = `f${i}.txt`;
    fs.writeFileSync(path.join(ws.root, name), String(i));
    names.push(name);
  }
  return names;
}

test('limit number of paths: exactly on the limit is accepted', (t) => {
  const ws = setup(t);
  const names = makeFiles(ws, MAX_PATHS);
  const result = validateRequest(JSON.stringify(validRequest({ paths: names })), ws.root);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.request.paths.length, MAX_PATHS);
});

test('limit number of paths counts distinct paths: a repetition on top of the limit is accepted', (t) => {
  const ws = setup(t);
  const names = makeFiles(ws, MAX_PATHS);
  const result = validateRequest(JSON.stringify(validRequest({ paths: [...names, names[0], names[7]] })), ws.root);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.request.paths.length, MAX_PATHS);
});

test('limit number of paths: many repetitions of one path are accepted and counted once', (t) => {
  const ws = setup(t);
  const result = validateRequest(JSON.stringify(validRequest({ paths: new Array(MAX_PATHS + 1).fill('a.txt') })), ws.root);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.request.paths.length, 1);
});

test('limit number of paths: one distinct path above is rejected', (t) => {
  const ws = setup(t);
  const names = makeFiles(ws, MAX_PATHS + 1);
  const result = validateRequest(JSON.stringify(validRequest({ paths: names })), ws.root);
  assert.equal(result.ok, false);
  assert.equal(result.field, 'paths');
  assert.match(result.reason, /limit/);
});

test('limit question length: exactly on the limit is accepted', (t) => {
  const ws = setup(t);
  const result = validateRequest(JSON.stringify(validRequest({ question: 'q'.repeat(MAX_QUESTION_LENGTH) })), ws.root);
  assert.equal(result.ok, true, JSON.stringify(result));
});

test('limit question length: one above is rejected', (t) => {
  const ws = setup(t);
  const result = validateRequest(JSON.stringify(validRequest({ question: 'q'.repeat(MAX_QUESTION_LENGTH + 1) })), ws.root);
  assert.equal(result.ok, false);
  assert.equal(result.field, 'question');
  assert.match(result.reason, /limit/);
});

function answerOfLength(length) {
  const filler = 'x'.repeat(length - APPROVED_LINE.length - 1);
  const answer = `${filler}\n${APPROVED_LINE}`;
  assert.equal(answer.length, length);
  return answer;
}

test('limit answer length: exactly on the limit is read', () => {
  const result = checkAnswer({ exitCode: 0, proof: validProof(), answer: answerOfLength(MAX_ANSWER_LENGTH) });
  assert.equal(result.state, 'approved', JSON.stringify(result));
});

test('limit answer length: one above is no answer', () => {
  const result = checkAnswer({ exitCode: 0, proof: validProof(), answer: answerOfLength(MAX_ANSWER_LENGTH + 1) });
  assert.equal(result.state, 'no_answer');
  assert.match(result.reason, /limit/);
});
