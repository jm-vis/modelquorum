// Shared test helpers. Not a test file: no `*.test.mjs` suffix.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

/**
 * Where two lists of text differ: `null` when both are arrays of the same length, every index is an
 * own index of both (no hole) and the entries at each index are the same by `Object.is`. Otherwise one
 * fixed text of the kind, never an entry: `not a list`, `lengths <n> and <m>` (checked before any
 * entry is read), or `first difference at position <p>`.
 */
export function listDifference(actual, expected) {
  if (!Array.isArray(actual) || !Array.isArray(expected)) return 'not a list';
  if (actual.length !== expected.length) return `lengths ${actual.length} and ${expected.length}`;
  for (let at = 0; at < actual.length; at += 1) {
    if (!Object.hasOwn(actual, at) || !Object.hasOwn(expected, at) || !Object.is(actual[at], expected[at])) return `first difference at position ${at}`;
  }
  return null;
}

/**
 * Asserts that two lists of text are equal (`listDifference`). The assertion gets a boolean and a
 * message of the case and the kind of difference only: a failure prints no entry of either list (an
 * entry can hold a path of the temp folder).
 */
export function assertSameList(actual, expected, label) {
  const difference = listDifference(actual, expected);
  assert.ok(difference === null, `${label}: ${difference}`);
}

/**
 * Asserts that two values are equal as `assert.deepStrictEqual` compares them. The assertion gets a
 * boolean and the fixed label only: a failure prints neither value.
 */
export function assertSameValue(actual, expected, label) {
  assert.ok(isDeepStrictEqual(actual, expected), `${label}: values differ`);
}

/**
 * The variables `ask` and `panel` read for the field `origin` (`scripts/origin.mjs`). The environments
 * the tests build from the process environment leave them out (`withoutOriginVariables`), so the outputs
 * do not depend on the session that runs the tests; a test of `origin` sets them itself.
 */
export const ORIGIN_VARIABLES = Object.freeze(['CLAUDE_CODE_SESSION_ID', 'CODEX_THREAD_ID', 'MODELQUORUM_HOST_LABEL']);

/** A copy of `env` without the variables of `ORIGIN_VARIABLES` (in any letter case). */
export function withoutOriginVariables(env) {
  const copy = { ...env };
  for (const key of Object.keys(copy)) if (ORIGIN_VARIABLES.includes(key.toUpperCase())) delete copy[key];
  return copy;
}

/** The origin of a call without a variable of `ORIGIN_VARIABLES`, without `--origin` and without a host source. */
export const UNKNOWN_ORIGIN = Object.freeze({ state: 'unknown', tool: null, session_id: null, source: null, host: null, host_label: null });

/** The text line of `UNKNOWN_ORIGIN`. */
export const UNKNOWN_ORIGIN_LINE = 'origin: unknown, host none';

/** A temp workspace with an inside part (the root) and an outside sibling folder. */
export function makeWorkspace() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-test-'));
  const root = path.join(base, 'workspace');
  const outside = path.join(base, 'outside');
  fs.mkdirSync(root);
  fs.mkdirSync(outside);
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(path.join(root, 'a.txt'), 'a');
  fs.writeFileSync(path.join(root, 'b.txt'), 'b');
  fs.writeFileSync(path.join(root, 'src', 'main.mjs'), 'export {};');
  fs.writeFileSync(path.join(outside, 'secret.txt'), 's');
  return {
    base,
    root,
    outside,
    cleanup() {
      fs.rmSync(base, { recursive: true, force: true });
    },
  };
}

/** A valid request object; override single fields per test. */
export function validRequest(over = {}) {
  return {
    type: 'review',
    tool: 'claude',
    question: 'Is the change correct?',
    paths: ['a.txt'],
    ...over,
  };
}

/** Synthetic proof record for unit tests. It is not a recording of any tool. */
export function validProof(over = {}) {
  return {
    tool: 'claude',
    version: '0.0.0-test',
    model: 'model-under-test',
    duration_ms: 1200,
    usage: { input_tokens: 10, output_tokens: 5 },
    is_error: false,
    exit_code: 0,
    session_id: 'session-under-test',
    abort_reason: null,
    ...over,
  };
}

/** A proof record without one field. */
export function proofWithout(field) {
  const proof = validProof();
  delete proof[field];
  return proof;
}

/**
 * Try to create a link. Returns true when created. When the machine does not permit it, the test
 * is reported as skipped with the reason, never as passed.
 */
export function tryLink(t, target, linkPath, type) {
  try {
    fs.symlinkSync(target, linkPath, type);
    return true;
  } catch (error) {
    if (error && (error.code === 'EPERM' || error.code === 'EACCES' || error.code === 'ENOSYS')) {
      t.skip(`link creation not permitted on this machine (${error.code})`);
      return false;
    }
    throw error;
  }
}

export const APPROVED_LINE = 'VERDICT: APPROVED';
export const REVISE_LINE = 'VERDICT: REVISE';
