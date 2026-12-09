// The thinking level of Codex (B2 and B3): the recipe, the start check and the source of the
// applied level in the session file. No model tool is ever started.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validateRequest } from '../protocol/validate.mjs';
import { DEFAULT_THINKING, buildCall, checkStartArguments } from '../tools/codex/recipe.mjs';
import { observationsOf } from '../tools/codex/proof.mjs';
import { FIXTURE_THREAD_ID, loadEvents } from './codex-helpers.mjs';
import { makeWorkspace, validRequest } from './helpers.mjs';

const ANSWER_FOLDER = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-test-answer-'));
const ANSWER = path.join(ANSWER_FOLDER, 'answer.txt');
test.after(() => fs.rmSync(ANSWER_FOLDER, { recursive: true, force: true }));

const S0 = 'default_permissions="mqguest"';
const S1 = 'permissions.mqguest.filesystem={":minimal"="read", ":workspace_roots"={"."="read"}}';
const BASE_ARGS = ['exec', '--enable', 'prefer_mxc', '--skip-git-repo-check', '--ignore-user-config', '--model', 'gpt-6.2-astra', '--json', '-c', S0, '-c', S1, '-c', 'skills.include_instructions=false', '-o', ANSWER, '-'];
const BEFORE_STDIN = BASE_ARGS.slice(0, -1);
const effort = (level) => `model_reasoning_effort="${level}"`;

function validated(ws, over = {}) {
  const checked = validateRequest(JSON.stringify(validRequest({ tool: 'codex', ...over })), ws.root);
  assert.equal(checked.ok, true);
  return checked.request;
}

test('recipe: medium and high add exactly -c model_reasoning_effort="<level>" before the last -, and the start check accepts it', () => {
  const ws = makeWorkspace();
  try {
    const root = fs.realpathSync.native(ws.root);
    for (const level of ['medium', 'high']) {
      const call = buildCall({ root, answerFile: ANSWER, request: validated(ws), thinking: level });
      assert.equal(call.ok, true, level);
      assert.deepEqual(call.args, [...BEFORE_STDIN, '-c', effort(level), '-'], level);
      assert.deepEqual(checkStartArguments(call.args), { ok: true }, level);
    }
    // without a level the default medium: the same list as with medium
    assert.deepEqual(buildCall({ root, answerFile: ANSWER, request: validated(ws) }).args, [...BEFORE_STDIN, '-c', effort('medium'), '-']);
  } finally {
    ws.cleanup();
  }
});

test('default thinking: without a level a fresh thread carries -c model_reasoning_effort="medium" directly before the last -, the list of --thinking medium, and the start check accepts it', () => {
  const ws = makeWorkspace();
  try {
    const root = fs.realpathSync.native(ws.root);
    assert.equal(DEFAULT_THINKING, 'medium');
    for (const type of ['review', 'second_opinion', 'plan_discussion']) {
      const call = buildCall({ root, answerFile: ANSWER, request: validated(ws, { type }) });
      assert.equal(call.ok, true, type);
      assert.deepEqual(call.args, ['exec', '--enable', 'prefer_mxc', '--skip-git-repo-check', '--ignore-user-config', '--model', 'gpt-6.2-astra', '--json', '-c', S0, '-c', S1, '-c', 'skills.include_instructions=false', '-o', ANSWER, '-c', 'model_reasoning_effort="medium"', '-'], type);
      assert.deepEqual(call.args, buildCall({ root, answerFile: ANSWER, request: validated(ws, { type }), thinking: 'medium' }).args, `${type}: equal to --thinking medium`);
      assert.deepEqual(checkStartArguments(call.args), { ok: true }, type);
    }
    // high stays selectable and replaces the default, never beside it
    const high = buildCall({ root, answerFile: ANSWER, request: validated(ws), thinking: 'high' });
    assert.equal(high.args.filter((arg) => arg.startsWith('model_reasoning_effort')).length, 1);
    assert.ok(high.args.includes(effort('high')));
  } finally {
    ws.cleanup();
  }
});

test('recipe: any other level is refused', () => {
  const ws = makeWorkspace();
  try {
    const root = fs.realpathSync.native(ws.root);
    for (const bad of ['low', 'xhigh', 'MEDIUM', '', ' high', 'high"', 5, null]) {
      assert.deepEqual(buildCall({ root, answerFile: ANSWER, request: validated(ws), thinking: bad }), { ok: false, reason: 'thinking level must be medium or high' }, String(bad));
    }
  } finally {
    ws.cleanup();
  }
});

test('recipe: a resumed thread gets no level (the rule of Vibe)', () => {
  const ws = makeWorkspace();
  try {
    const root = fs.realpathSync.native(ws.root);
    // the first round of a plan discussion (no session yet) carries the level
    const first = buildCall({ root, answerFile: ANSWER, request: validated(ws, { type: 'plan_discussion' }), thinking: 'high' });
    assert.deepEqual(first.args, [...BEFORE_STDIN, '-c', effort('high'), '-'], 'the first round');
    const call = buildCall({ root, answerFile: ANSWER, request: validated(ws, { type: 'plan_discussion' }), sessionId: FIXTURE_THREAD_ID, thinking: 'high' });
    assert.equal(call.ok, true);
    assert.equal(call.resumed, true);
    assert.ok(!call.args.some((arg) => arg.startsWith('model_reasoning_effort')), 'no level on resume');
    // nor the default: a resumed thread without the option gets no level either, and starts
    const plain = buildCall({ root, answerFile: ANSWER, request: validated(ws, { type: 'plan_discussion' }), sessionId: FIXTURE_THREAD_ID });
    assert.equal(plain.resumed, true);
    assert.ok(!plain.args.some((arg) => arg.startsWith('model_reasoning_effort')), 'no default level on resume');
    assert.deepEqual(checkStartArguments(plain.args), { ok: true });
  } finally {
    ws.cleanup();
  }
});

const REFUSED = [
  ['a second model_reasoning_effort with the same value', [...BEFORE_STDIN, '-c', effort('high'), '-c', effort('high'), '-'], 'start refused: setting repeated'],
  ['a second model_reasoning_effort with another value', [...BEFORE_STDIN, '-c', effort('medium'), '-c', effort('high'), '-'], 'start refused: setting repeated'],
  ['a level outside the two', [...BEFORE_STDIN, '-c', effort('low'), '-'], 'start refused: -c setting not set by the call recipe'],
  ['the level without quotes', [...BEFORE_STDIN, '-c', 'model_reasoning_effort=high', '-'], 'start refused: -c setting not set by the call recipe'],
  ['the level with spaces', [...BEFORE_STDIN, '-c', 'model_reasoning_effort = "high"', '-'], 'start refused: -c setting not set by the call recipe'],
  ['another -c beside a valid level', [...BEFORE_STDIN, '-c', effort('high'), '-c', 'model_verbosity="high"', '-'], 'start refused: -c setting not set by the call recipe'],
  ['a sandbox setting beside a valid level', [...BEFORE_STDIN, '-c', effort('high'), '-c', 'sandbox_mode="danger-full-access"', '-'], 'start refused: sandbox setting is not allowed'],
  ['a level on a resumed thread', ['exec', 'resume', FIXTURE_THREAD_ID, ...BEFORE_STDIN.slice(1), '-c', effort('high'), '-'], 'start refused: reasoning effort with resume (a resumed thread gets no level)'],
];

for (const [name, args, reason] of REFUSED) {
  test(`start check refuses: ${name}`, () => {
    assert.deepEqual(checkStartArguments(args), { ok: false, reason });
  });
}

test('source: observationsOf reads payload.effort of the one turn context of the round, and nothing without it', () => {
  const events = loadEvents();
  const meta = [{ id: FIXTURE_THREAD_ID, model_provider: 'openai' }];
  const round = (context) => ({ sessionMeta: meta, turnContext: [context], taskComplete: [] });
  assert.equal(observationsOf(events, round({ effort: 'high' })).thinking_effective, 'high');
  assert.equal(observationsOf(events, round({ effort: 'medium' })).thinking_effective, 'medium');
  assert.equal(Object.hasOwn(observationsOf(events, round({})), 'thinking_effective'), false, 'no effort');
  assert.equal(Object.hasOwn(observationsOf(events, undefined), 'thinking_effective'), false, 'no round');
  // the setting of collaboration_mode is not the source (measured: null without a level)
  assert.equal(Object.hasOwn(observationsOf(events, round({ collaboration_mode: { settings: { reasoning_effort: 'high' } } })), 'thinking_effective'), false, 'collaboration_mode is not read');
});
