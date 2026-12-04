import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  REQUEST_TYPES,
  TOOLS,
  RESULT_STATES,
  VERDICT_APPROVED,
  VERDICT_REVISE,
  PROOF_FIELDS,
  FINDING_LEVELS,
  MAX_REQUEST_BYTES,
  MAX_PATHS,
  MAX_QUESTION_LENGTH,
  MAX_ANSWER_LENGTH,
} from '../protocol/contract.mjs';
import { validateRequest } from '../protocol/validate.mjs';
import { makeWorkspace, validRequest } from './helpers.mjs';

test('request types come from the fixed list', () => {
  assert.deepEqual([...REQUEST_TYPES], ['review', 'plan_discussion', 'second_opinion', 'plain_question']);
});

test('tool names come from the fixed list', () => {
  assert.deepEqual([...TOOLS], ['claude', 'codex', 'vibe']);
});

test('verdict line spellings are exact', () => {
  assert.equal(VERDICT_APPROVED, 'VERDICT: APPROVED');
  assert.equal(VERDICT_REVISE, 'VERDICT: REVISE');
});

test('proof record has the fixed field list', () => {
  assert.deepEqual(
    [...PROOF_FIELDS],
    ['tool', 'version', 'model', 'duration_ms', 'usage', 'is_error', 'exit_code', 'session_id', 'abort_reason'],
  );
});

test('finding levels are MUST, SHOULD, MAY', () => {
  assert.deepEqual([...FINDING_LEVELS], ['MUST', 'SHOULD', 'MAY']);
});

test('six result states, each with exactly one distinct exit code', () => {
  assert.deepEqual(Object.keys(RESULT_STATES).sort(), ['answered', 'approved', 'error', 'no_answer', 'revise', 'skipped']);
  const codes = Object.values(RESULT_STATES);
  assert.equal(new Set(codes).size, codes.length);
  for (const code of codes) assert.ok(Number.isInteger(code) && code >= 0 && code <= 255);
  assert.equal(RESULT_STATES.approved, 0);
  for (const [state, code] of Object.entries(RESULT_STATES)) {
    if (state !== 'approved') assert.notEqual(code, 0, `${state} must not share the success exit code`);
  }
});

test('exit codes are exactly the contract numbers', () => {
  assert.deepEqual({ ...RESULT_STATES }, { approved: 0, revise: 10, no_answer: 11, error: 12, skipped: 13, answered: 16 });
});

test('the five states of the request types with a verdict are the states before answered, with the same exit codes', async () => {
  const { VERDICT_REQUEST_STATES } = await import('../protocol/contract.mjs');
  assert.deepEqual({ ...VERDICT_REQUEST_STATES }, { approved: 0, revise: 10, no_answer: 11, error: 12, skipped: 13 });
  assert.ok(Object.isFrozen(VERDICT_REQUEST_STATES));
});

test('result state table is frozen', () => {
  assert.ok(Object.isFrozen(RESULT_STATES));
  assert.ok(Object.isFrozen(TOOLS));
  assert.ok(Object.isFrozen(REQUEST_TYPES));
});

test('the contract names exactly the four specified limits', async () => {
  const names = Object.keys(await import('../protocol/contract.mjs')).filter((name) => name.startsWith('MAX_') || name.endsWith('_MAX_LENGTH'));
  assert.deepEqual(names.sort(), ['MAX_ANSWER_LENGTH', 'MAX_PATHS', 'MAX_QUESTION_LENGTH', 'MAX_REQUEST_BYTES']);
});

test('every limit is a named positive integer constant', () => {
  for (const limit of [MAX_REQUEST_BYTES, MAX_PATHS, MAX_QUESTION_LENGTH, MAX_ANSWER_LENGTH]) {
    assert.ok(Number.isInteger(limit) && limit > 0);
  }
});

test('a same-named folder in the workspace has no effect on a listed tool name', (t) => {
  const ws = makeWorkspace();
  t.after(ws.cleanup);
  for (const tool of TOOLS) {
    fs.mkdirSync(path.join(ws.root, tool), { recursive: true });
    const withFolder = validateRequest(JSON.stringify(validRequest({ tool })), ws.root);
    assert.equal(withFolder.ok, true, `${tool} with a same-named folder`);
    assert.equal(withFolder.request.tool, tool);
    fs.rmSync(path.join(ws.root, tool), { recursive: true, force: true });
    const withoutFolder = validateRequest(JSON.stringify(validRequest({ tool })), ws.root);
    assert.equal(withoutFolder.ok, true, `${tool} without a same-named folder`);
    assert.equal(withoutFolder.request.tool, tool);
  }
});

test('a folder named like an unlisted tool does not make that tool valid', (t) => {
  const ws = makeWorkspace();
  t.after(ws.cleanup);
  fs.mkdirSync(path.join(ws.root, 'other-tool'));
  for (const tool of ['other-tool', 'Claude', 'CODEX', '', 'vibe ', 'claude\u00AD']) {
    const result = validateRequest(JSON.stringify(validRequest({ tool })), ws.root);
    assert.equal(result.ok, false, JSON.stringify(tool));
    assert.equal(result.field, 'tool');
  }
});
