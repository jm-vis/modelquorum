// The Vibe block refuses, for every run, a workspace root that holds a project configuration of
// Vibe (`.vibe` or `.agents/skills`), before any guest starts and whatever the request lists. The
// stand-in program is bound as the tool; no model tool is started.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { RESULT_STATES } from '../protocol/contract.mjs';
import { checkCallWithoutStart } from '../tools/vibe/call-path.mjs';
import { PROJECT_CONFIG_REASON, projectConfigRefusal } from '../tools/vibe/project-config.mjs';
import { makeWorkspace, tryLink } from './helpers.mjs';
import { makeStandIn, standInCallPath, startCounters, TEST_MODEL, vibeRequestText } from './vibe-helpers.mjs';

function options(ws, standIn) {
  return { requestText: vibeRequestText(), root: ws.root, model: TEST_MODEL, timeoutMs: 30000, maxTurns: 5, env: standIn.env() };
}

/** One call through the call path with the stand-in; returns the result and the number of guest starts. */
async function callWith(prepare, t) {
  const ws = makeWorkspace();
  const standIn = makeStandIn();
  try {
    if (prepare(ws, t) === false) return undefined;
    const counters = startCounters();
    const result = await standInCallPath()(options(ws, standIn));
    return { result, starts: counters.delta().guest };
  } finally {
    standIn.cleanup();
    ws.cleanup();
  }
}

/** The refusal: `error` with the fixed reason, no guest start. */
function assertRefused(outcome) {
  assert.equal(outcome.result.state, 'error');
  assert.equal(outcome.result.exit, RESULT_STATES.error);
  assert.equal(outcome.result.reason, PROJECT_CONFIG_REASON);
  assert.equal(outcome.result.started, false);
  assert.equal(outcome.starts, 0, 'no guest start');
}

test('a root with .vibe/hooks.toml is refused before the start, though the request lists only a.txt', async () => {
  assertRefused(await callWith((ws) => {
    fs.mkdirSync(path.join(ws.root, '.vibe'));
    fs.writeFileSync(path.join(ws.root, '.vibe', 'hooks.toml'), '[[hooks]]\n');
  }));
});

test('a root with an empty .vibe folder is refused before the start', async () => {
  assertRefused(await callWith((ws) => fs.mkdirSync(path.join(ws.root, '.vibe'))));
});

test('a root with .agents/skills is refused before the start', async () => {
  assertRefused(await callWith((ws) => fs.mkdirSync(path.join(ws.root, '.agents', 'skills'), { recursive: true })));
});

test('a root with .vibe as a link is refused before the start', async (t) => {
  const outcome = await callWith((ws, tt) => {
    fs.mkdirSync(path.join(ws.outside, 'config'));
    return tryLink(tt, path.join(ws.outside, 'config'), path.join(ws.root, '.vibe'), 'junction');
  }, t);
  if (outcome !== undefined) assertRefused(outcome);
});

test('a root with .agents/skills as a link is refused before the start', async (t) => {
  const outcome = await callWith((ws, tt) => {
    fs.mkdirSync(path.join(ws.outside, 'skills'));
    fs.mkdirSync(path.join(ws.root, '.agents'));
    return tryLink(tt, path.join(ws.outside, 'skills'), path.join(ws.root, '.agents', 'skills'), 'junction');
  }, t);
  if (outcome !== undefined) assertRefused(outcome);
});

test('a root without both runs as before (one start, a verdict)', async () => {
  const outcome = await callWith(() => {});
  assert.equal(outcome.result.state, 'approved', outcome.result.reason);
  assert.equal(outcome.starts, 1);
});

test('a root with .agents but without skills is not refused by the rule', () => {
  const ws = makeWorkspace();
  try {
    fs.mkdirSync(path.join(ws.root, '.agents', 'plugins'), { recursive: true });
    assert.equal(projectConfigRefusal(ws.root), null);
  } finally {
    ws.cleanup();
  }
});

test('the check without a start gives the same refusal and starts nothing', () => {
  const ws = makeWorkspace();
  try {
    const counters = startCounters();
    const input = { requestText: vibeRequestText(), root: ws.root, model: TEST_MODEL, maxTurns: 5 };
    assert.deepEqual(checkCallWithoutStart(input), { ok: true });
    fs.mkdirSync(path.join(ws.root, '.vibe'));
    assert.deepEqual(checkCallWithoutStart(input), { ok: false, reason: PROJECT_CONFIG_REASON });
    assert.equal(counters.delta().guest, 0);
  } finally {
    ws.cleanup();
  }
});
