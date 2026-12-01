// Call recipe for Mistral Vibe: argument list, request text, session handling (B8), start check
// (B6) on the effective arguments, and the start boundary. No model tool is ever started.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { validateRequest } from '../protocol/validate.mjs';
import { ALLOWED_READ_SET, DEFAULT_MODEL, buildCall, checkStartArguments, isThinkingLevel, MAX_THINKING_LENGTH, THINKING_REASON } from '../tools/vibe/recipe.mjs';
import { guestStartCounter, runGuest } from '../tools/vibe/run.mjs';
import { deriveExport, makeStandIn, RECORDING_SESSION_ID, standInCallPath, standInProgram, startCounters, TEST_MODEL, valueAfter, vibeRequestText } from './vibe-helpers.mjs';
import { assertSameList, assertSameValue, makeWorkspace, validRequest } from './helpers.mjs';

const DRIVE_ROOT = path.parse(process.cwd()).root;
const ROOT = path.join(DRIVE_ROOT, 'mq-test', 'work');
const REQUEST_FILE = path.join(DRIVE_ROOT, 'mq-test', 'scratch', 'request.txt');
const OUTPUT_DIR = path.join(DRIVE_ROOT, 'mq-test', 'scratch', 'out');

const BASE_ARGS = [
  '--workdir', ROOT,
  '--prompt-file', REQUEST_FILE,
  '--output', 'json',
  '--output-dir', OUTPUT_DIR,
  '--enabled-tools', 'read_file',
  '--model', TEST_MODEL,
  '--max-turns', '5',
];

/** The list without one flag and its value. */
const drop = (args, flag) => {
  const at = args.indexOf(flag);
  return [...args.slice(0, at), ...args.slice(at + 2)];
};
/** The list with the value of one flag replaced. */
const replace = (args, flag, value) => {
  const copy = [...args];
  copy[copy.indexOf(flag) + 1] = value;
  return copy;
};

/** The base list for a resumed session: no model. */
const NO_MODEL = drop(BASE_ARGS, '--model');

const canon = (ws) => fs.realpathSync.native(ws.root);

function validated(ws, over = {}) {
  const checked = validateRequest(JSON.stringify(validRequest({ tool: 'vibe', ...over })), ws.root);
  assert.equal(checked.ok, true);
  return checked.request;
}

function build(ws, over = {}, request = validated(ws)) {
  return buildCall({ root: canon(ws), maxTurns: 5, model: TEST_MODEL, requestFile: REQUEST_FILE, outputDir: OUTPUT_DIR, request, ...over });
}

test('the allowed read set is exactly the measured read tool', () => {
  assert.deepEqual([...ALLOWED_READ_SET], ['read_file']);
});

test('the recipe builds the measured argument list: read set, explicit model, no trust, no time limit', () => {
  const ws = makeWorkspace();
  try {
    const call = build(ws);
    assert.equal(call.ok, true);
    assert.deepEqual(call.args, [
      '--workdir', canon(ws),
      '--prompt-file', REQUEST_FILE,
      '--output', 'json',
      '--output-dir', OUTPUT_DIR,
      '--enabled-tools', 'read_file',
      '--model', TEST_MODEL,
      '--max-turns', '5',
    ]);
    assert.ok(!call.args.includes('--trust'));
    assert.ok(!call.args.includes('--time-limit'));
    assert.ok(!call.args.includes('--max-price'));
    assert.deepEqual(checkStartArguments(call.args), { ok: true });
  } finally {
    ws.cleanup();
  }
});

test('default model: without a model the effective argument list carries --model zai-glm-5-3-flash at the place of the model, and the start check accepts it', () => {
  const ws = makeWorkspace();
  try {
    assert.equal(DEFAULT_MODEL, 'zai-glm-5-3-flash');
    const call = build(ws, { model: undefined });
    assert.equal(call.ok, true);
    assert.deepEqual(call.args, [
      '--workdir', canon(ws),
      '--prompt-file', REQUEST_FILE,
      '--output', 'json',
      '--output-dir', OUTPUT_DIR,
      '--enabled-tools', 'read_file',
      '--model', 'zai-glm-5-3-flash',
      '--max-turns', '5',
    ]);
    assert.deepEqual(checkStartArguments(call.args), { ok: true });
    // a resumed session still carries no model: it keeps the model of its first round
    const resumed = build(ws, { model: undefined, sessionId: 'session-from-round-one' }, validated(ws, { type: 'plan_discussion' }));
    assert.equal(resumed.resumed, true);
    assert.ok(!resumed.args.includes('--model'));
  } finally {
    ws.cleanup();
  }
});

test('the model is a parameter of the caller with a default, and always an explicit argument', () => {
  const ws = makeWorkspace();
  try {
    assert.equal(valueAfter(build(ws, { model: 'another-name' }).args, '--model'), 'another-name');
    for (const bad of ['', '  ', '--tools', '-x', 'a\nb', 'a b', 5, null]) {
      const refused = build(ws, { model: bad });
      assert.equal(refused.ok, false, String(bad));
      assert.equal(refused.reason, 'model must be a plain name', String(bad));
    }
  } finally {
    ws.cleanup();
  }
});

test('the request text is built for the request file, never put in an argument', () => {
  const ws = makeWorkspace();
  try {
    const marker = 'QUESTION-MARKER-7f3a';
    const call = build(ws, {}, validated(ws, { question: `Is ${marker} fine?`, paths: ['a.txt', 'src'] }));
    assert.ok(call.promptText.includes(marker));
    assert.ok(call.promptText.includes('- a.txt\n'));
    assert.ok(call.promptText.includes('- src\n'));
    assert.ok(!call.promptText.includes(canon(ws)), 'the root path is not sent to the guest');
    assert.ok(call.promptText.includes('VERDICT: APPROVED'));
    assert.ok(call.promptText.includes('FINDING: <id> | <level> | <file> | <location> | <text>'));
    assert.ok(call.promptText.includes('You may only read.'));
    for (const arg of call.args) {
      assert.ok(!arg.includes(marker), `argument "${arg}"`);
      assert.ok(!arg.includes('a.txt'), `argument "${arg}"`);
    }
  } finally {
    ws.cleanup();
  }
});

test('a second opinion without paths is built without a path list', () => {
  const ws = makeWorkspace();
  try {
    const call = build(ws, {}, validated(ws, { type: 'second_opinion', paths: [] }));
    assert.equal(call.ok, true);
    assert.ok(!call.promptText.includes('Files:'));
  } finally {
    ws.cleanup();
  }
});

test('a path equal to the root is listed as a dot, nested paths relative with forward slashes', () => {
  const ws = makeWorkspace();
  try {
    assert.ok(build(ws, {}, validated(ws, { paths: ['.'] })).promptText.includes('- .\n'));
    assert.ok(build(ws, {}, validated(ws, { paths: ['src/main.mjs'] })).promptText.includes('- src/main.mjs\n'));
  } finally {
    ws.cleanup();
  }
});

// B8: session handling per request type

test('B8: review and second opinion never resume, even with a session reference', () => {
  const ws = makeWorkspace();
  try {
    for (const type of ['review', 'second_opinion']) {
      const call = build(ws, { sessionId: 'session-from-round-one' }, validated(ws, { type }));
      assert.ok(!call.args.includes('--resume'), type);
      assert.ok(!call.args.includes('session-from-round-one'), type);
    }
  } finally {
    ws.cleanup();
  }
});

test('B8: a plan discussion resumes with the reference of the previous round, the first round is fresh', () => {
  const ws = makeWorkspace();
  try {
    const request = validated(ws, { type: 'plan_discussion' });
    const call = build(ws, { sessionId: 'session-from-round-one' }, request);
    assert.equal(valueAfter(call.args, '--resume'), 'session-from-round-one');
    assert.ok(!call.args.includes('--model'), 'a resumed session keeps its model: --model is not passed');
    assert.ok(!call.args.includes(TEST_MODEL));
    assert.equal(call.resumed, true);
    assert.deepEqual(checkStartArguments(call.args), { ok: true });
    const first = build(ws, {}, request);
    assert.ok(!first.args.includes('--resume'));
    assert.equal(valueAfter(first.args, '--model'), TEST_MODEL, 'a fresh session always passes the model');
    assert.equal(first.resumed, false);
  } finally {
    ws.cleanup();
  }
});

test('B8: a session reference that could read as a flag, or is empty, is refused', () => {
  const ws = makeWorkspace();
  try {
    const request = validated(ws, { type: 'plan_discussion' });
    for (const bad of ['', '--tools', '-x', 'a b', 7, null]) {
      const refused = build(ws, { sessionId: bad }, request);
      assert.equal(refused.ok, false, String(bad));
      assert.equal(refused.reason, 'session reference must be a plain token', String(bad));
    }
  } finally {
    ws.cleanup();
  }
});

// The thinking level of the caller, passed like the model. A list or a value that can hold a
// path of the temp folder is compared in code (`assertSameList`, `assertSameValue`); the assertion
// gets a boolean and a fixed message.

/** The six levels the help text of mistral-vibe 3.1.5 documents, two further words of valid form, and a word on the length limit. */
const VALID_LEVELS = ['off', 'low', 'medium', 'high', 'xhigh', 'max', 'minimal', 'ultra-2', 'a'.repeat(32)];

test('thinking: the form rule accepts the documented words, further words of valid form and 32 characters; it refuses the other forms listed here', () => {
  assert.equal(MAX_THINKING_LENGTH, 32);
  for (const level of [...VALID_LEVELS, 'Level_3.b', '_x', '.x', '9']) assert.equal(isThinkingLevel(level), true, level);
  for (const bad of ['', 'a'.repeat(33), '-x', '--x', 'a b', ' high', 'high ', 'a\tb', 'a\u0000b', 'a\u200bb', 'a/b', 'a=b', 'h\u00e9', 5, null, undefined]) {
    assert.equal(isThinkingLevel(bad), false, JSON.stringify(String(bad)));
  }
});

test('thinking: a fresh session passes --thinking <level> directly after --model, for each valid word; the start check accepts it', () => {
  const ws = makeWorkspace();
  try {
    for (const level of VALID_LEVELS) {
      const call = build(ws, { thinking: level });
      assert.equal(call.ok, true, level);
      assert.equal(call.resumed, false, level);
      assertSameList(call.args, [
        '--workdir', canon(ws),
        '--prompt-file', REQUEST_FILE,
        '--output', 'json',
        '--output-dir', OUTPUT_DIR,
        '--enabled-tools', 'read_file',
        '--model', TEST_MODEL,
        '--thinking', level,
        '--max-turns', '5',
      ], `fresh list, level ${level}`);
      assert.deepEqual(checkStartArguments(call.args), { ok: true }, level);
    }
    // without a level: the list of today, no --thinking
    assert.ok(!build(ws).args.includes('--thinking'));
    assert.ok(!build(ws, { thinking: undefined }).args.includes('--thinking'));
  } finally {
    ws.cleanup();
  }
});

test('thinking: a resumed session gets no --thinking, as it gets no --model; the first round of a plan discussion gets it', () => {
  const ws = makeWorkspace();
  try {
    const request = validated(ws, { type: 'plan_discussion' });
    const resumed = build(ws, { sessionId: 'session-from-round-one', thinking: 'high' }, request);
    assert.equal(resumed.ok, true);
    assert.equal(resumed.resumed, true);
    assert.ok(!resumed.args.includes('--thinking'));
    assert.ok(!resumed.args.includes('high'));
    assertSameList(resumed.args, [
      '--workdir', canon(ws),
      '--prompt-file', REQUEST_FILE,
      '--output', 'json',
      '--output-dir', OUTPUT_DIR,
      '--enabled-tools', 'read_file',
      '--max-turns', '5',
      '--resume', 'session-from-round-one',
    ], 'resumed list');
    assert.deepEqual(checkStartArguments(resumed.args), { ok: true });
    const first = build(ws, { thinking: 'high' }, request);
    assert.ok(valueAfter(first.args, '--thinking') === 'high', 'first round: --thinking high');
  } finally {
    ws.cleanup();
  }
});

test('thinking: a level of another form is refused by the recipe', () => {
  const ws = makeWorkspace();
  try {
    assert.equal(THINKING_REASON, 'thinking level must be a single word (a-z, A-Z, 0-9, -, _, ., at most 32 characters, no leading -)');
    for (const bad of ['', 'a'.repeat(33), ' high', 'high ', 'a b', '--trust', '-x', 'a\nb', 5, null, true]) {
      const refused = build(ws, { thinking: bad });
      assertSameValue(refused, { ok: false, reason: THINKING_REASON }, `refused form ${JSON.stringify(String(bad))}`);
    }
  } finally {
    ws.cleanup();
  }
});

test('the recipe returns a result instead of throwing on bad input', () => {
  for (const bad of [undefined, null, 5, {}, { request: null }, { request: {} }, { request: { type: 'review' } }]) {
    let result;
    assert.doesNotThrow(() => { result = buildCall(bad); });
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'request is not a validated request');
  }
});

test('the recipe refuses a validated request meant for another tool', () => {
  const ws = makeWorkspace();
  try {
    for (const tool of ['claude', 'codex']) {
      const refused = build(ws, {}, validated(ws, { tool }));
      assert.deepEqual(refused, { ok: false, reason: 'request is for another tool' }, tool);
    }
  } finally {
    ws.cleanup();
  }
});

test('the recipe passes the turn limit of the caller and has no default for it', () => {
  const ws = makeWorkspace();
  try {
    assert.deepEqual(build(ws, { maxTurns: 7 }).args.slice(-2), ['--max-turns', '7']);
    for (const bad of [undefined, 0, -1, 1.5, '5', NaN, Infinity, null]) {
      const refused = build(ws, { maxTurns: bad });
      assert.equal(refused.ok, false, String(bad));
      assert.equal(refused.reason, 'max turns must be a positive whole number', String(bad));
    }
  } finally {
    ws.cleanup();
  }
});

test('a path outside the root is refused, a missing root too', () => {
  const ws = makeWorkspace();
  try {
    const outside = Object.create(null);
    Object.assign(outside, validated(ws), { paths: [fs.realpathSync.native(ws.outside)] });
    assert.deepEqual(build(ws, {}, outside), { ok: false, reason: 'path is not inside the workspace root' });
    for (const bad of [undefined, '', 5, null]) {
      assert.deepEqual(build(ws, { root: bad }), { ok: false, reason: 'workspace root missing' });
    }
  } finally {
    ws.cleanup();
  }
});

test('the request file and the output folder must be absolute and outside the root', () => {
  const ws = makeWorkspace();
  try {
    const inside = path.join(canon(ws), 'request.txt');
    const cases = [
      [{ requestFile: 'request.txt' }, 'request file and output folder must be absolute paths'],
      [{ outputDir: 'out' }, 'request file and output folder must be absolute paths'],
      [{ requestFile: undefined }, 'request file and output folder must be absolute paths'],
      [{ outputDir: '' }, 'request file and output folder must be absolute paths'],
      [{ requestFile: inside }, 'request file and output folder must lie outside the workspace root'],
      [{ outputDir: path.join(canon(ws), 'out') }, 'request file and output folder must lie outside the workspace root'],
      [{ outputDir: canon(ws) }, 'request file and output folder must lie outside the workspace root'],
    ];
    for (const [over, reason] of cases) {
      assert.deepEqual(build(ws, over), { ok: false, reason }, JSON.stringify(over));
    }
  } finally {
    ws.cleanup();
  }
});

// ---------------------------------------------------------------------------------------------
// B6: start check on the effective argument list

const B6_REFUSED = [
  ['read set removed', drop(BASE_ARGS, '--enabled-tools'), 'start refused: tool permission missing (--enabled-tools)'],
  ['read set empty', replace(BASE_ARGS, '--enabled-tools', ''), 'start refused: tool permission missing (--enabled-tools)'],
  ['a second tool in the list', replace(BASE_ARGS, '--enabled-tools', 'read_file,bash'), 'start refused: tool outside the allowed read set'],
  ['a second tool in the list, separated by a space', replace(BASE_ARGS, '--enabled-tools', 'read_file write_file'), 'start refused: tool outside the allowed read set'],
  ['another tool instead of the read tool', replace(BASE_ARGS, '--enabled-tools', 'write_file'), 'start refused: tool outside the allowed read set'],
  ['a second tool by a repeated flag', [...BASE_ARGS, '--enabled-tools', 'bash'], 'start refused: tool outside the allowed read set'],
  ['a second tool in the equals form', [...BASE_ARGS, '--enabled-tools=write_file'], 'start refused: tool outside the allowed read set'],
  ['a pattern for all tools', replace(BASE_ARGS, '--enabled-tools', '*'), 'start refused: tool outside the allowed read set'],
  ['trust', [...BASE_ARGS, '--trust'], 'start refused: flag skips or automates approvals'],
  ['trust with a value', [...BASE_ARGS, '--trust=true'], 'start refused: flag skips or automates approvals'],
  ['automatic approval', [...BASE_ARGS, '--auto-approve'], 'start refused: flag skips or automates approvals'],
  ['yolo', [...BASE_ARGS, '--yolo'], 'start refused: flag skips or automates approvals'],
  ['bypass of tool permissions', [...BASE_ARGS, '--bypass-tool-permissions'], 'start refused: flag skips or automates approvals'],
  ['skip flag of another tool', [...BASE_ARGS, '--dangerously-skip-permissions'], 'start refused: flag skips or automates approvals'],
  ['permission mode', [...BASE_ARGS, '--permission-mode', 'bypassPermissions'], 'start refused: flag skips or automates approvals'],
  ['explicit model removed', drop(BASE_ARGS, '--model'), 'start refused: explicit model missing (--model)'],
  ['explicit model empty', replace(BASE_ARGS, '--model', ''), 'start refused: explicit model missing (--model)'],
  ['working directory removed', drop(BASE_ARGS, '--workdir'), 'start refused: working directory missing (--workdir)'],
  ['output folder removed', drop(BASE_ARGS, '--output-dir'), 'start refused: output folder missing (--output-dir)'],
  ['request file removed', drop(BASE_ARGS, '--prompt-file'), 'start refused: request file missing (--prompt-file)'],
  ['relative working directory', replace(BASE_ARGS, '--workdir', 'work'), 'start refused: path must be absolute (--workdir)'],
  ['relative output folder', replace(BASE_ARGS, '--output-dir', 'out'), 'start refused: path must be absolute (--output-dir)'],
  ['relative request file', replace(BASE_ARGS, '--prompt-file', 'request.txt'), 'start refused: path must be absolute (--prompt-file)'],
  ['output folder inside the working directory', replace(BASE_ARGS, '--output-dir', path.join(ROOT, 'out')), 'start refused: output folder lies inside the working directory'],
  ['output folder equal to the working directory', replace(BASE_ARGS, '--output-dir', ROOT), 'start refused: output folder lies inside the working directory'],
  ['request file inside the working directory', replace(BASE_ARGS, '--prompt-file', path.join(ROOT, 'src', 'request.txt')), 'start refused: request file lies inside the working directory'],
  ['unknown flag', [...BASE_ARGS, '--add-dir', DRIVE_ROOT], 'start refused: flag not in the call recipe'],
  ['time limit flag, which the recipe does not use', [...BASE_ARGS, '--time-limit', '60'], 'start refused: flag not in the call recipe'],
  ['price limit flag, which the recipe does not use', [...BASE_ARGS, '--max-price', '1'], 'start refused: flag not in the call recipe'],
  ['token limit flag, which the recipe does not use', [...BASE_ARGS, '--max-tokens', '100'], 'start refused: flag not in the call recipe'],
  ['disabled-tools flag, which the recipe does not use', [...BASE_ARGS, '--disabled-tools', 'bash'], 'start refused: flag not in the call recipe'],
  ['version flag', [...BASE_ARGS, '--version'], 'start refused: flag not in the call recipe'],
  ['short flag', [...BASE_ARGS, '-p'], 'start refused: flag not in the call recipe'],
  ['stray argument', [...BASE_ARGS, 'stray'], 'start refused: unexpected argument'],
  ['value missing at the end', [...BASE_ARGS.slice(0, -2), '--model'], 'start refused: value missing'],
  ['value that reads as a flag', [...BASE_ARGS.slice(0, -2), '--model', '--trust'], 'start refused: value missing'],
  ['other output format', replace(BASE_ARGS, '--output', 'text'), 'start refused: output format must be json'],
  ['output format removed', drop(BASE_ARGS, '--output'), 'start refused: output format must be json'],
  ['repeated model', [...BASE_ARGS, '--model', 'another'], 'start refused: flag repeated'],
  ['repeated working directory', [...BASE_ARGS, '--workdir', path.join(DRIVE_ROOT, 'other')], 'start refused: flag repeated'],
  ['repeated output folder', [...BASE_ARGS, '--output-dir', path.join(DRIVE_ROOT, 'other')], 'start refused: flag repeated'],
  ['repeated request file', [...BASE_ARGS, '--prompt-file', path.join(DRIVE_ROOT, 'other.txt')], 'start refused: flag repeated'],
  ['empty session reference', [...NO_MODEL, '--resume='], 'start refused: session reference must be a plain token'],
  ['session reference with a space', [...NO_MODEL, '--resume=a b'], 'start refused: session reference must be a plain token'],
  ['repeated session reference', [...NO_MODEL, '--resume', 'a', '--resume', 'b'], 'start refused: flag repeated'],
  ['a model with --resume', [...BASE_ARGS, '--resume', 'session-1'], 'start refused: --model with --resume (a resumed session keeps its model)'],
  ['a model with --resume, equals form', [...NO_MODEL, '--resume', 'session-1', '--model=name'], 'start refused: --model with --resume (a resumed session keeps its model)'],
  ['an empty model with --resume', [...NO_MODEL, '--resume', 'session-1', '--model', ''], 'start refused: --model with --resume (a resumed session keeps its model)'],
  ['no model and no --resume', NO_MODEL, 'start refused: explicit model missing (--model)'],
  ['a thinking level with --resume',[...NO_MODEL, '--resume', 'session-1', '--thinking', 'high'], 'start refused: --thinking with --resume (a resumed session gets no level)'],
  ['a thinking level with --resume, equals form',[...NO_MODEL, '--thinking=low', '--resume', 'session-1'], 'start refused: --thinking with --resume (a resumed session gets no level)'],
  ['a repeated thinking level',[...BASE_ARGS, '--thinking', 'low', '--thinking', 'high'], 'start refused: flag repeated'],
  ['a thinking level without a value',[...BASE_ARGS, '--thinking'], 'start refused: value missing'],
  ['not a list', 'vibe --trust', 'start refused: argument list is not a list of text'],
  ['non-text entry', [...BASE_ARGS, 5], 'start refused: argument list is not a list of text'],
];

for (const [name, args, reason] of B6_REFUSED) {
  test(`B6 start check refuses: ${name}`, () => {
    assert.deepEqual(checkStartArguments(args), { ok: false, reason });
  });
}

test('B6 start check accepts the repeated read tool, the equals forms and a session reference', () => {
  assert.deepEqual(checkStartArguments(BASE_ARGS), { ok: true });
  assert.deepEqual(checkStartArguments([...BASE_ARGS, '--enabled-tools', 'read_file']), { ok: true });
  assert.deepEqual(checkStartArguments([...BASE_ARGS.slice(0, 8), '--enabled-tools=read_file', ...BASE_ARGS.slice(10)]), { ok: true });
  assert.deepEqual(checkStartArguments([...NO_MODEL, '--resume', 'session-1']), { ok: true });
  assert.deepEqual(checkStartArguments([...NO_MODEL, '--resume=session-1']), { ok: true });
});

test('start check accepts a thinking level of a fresh session, also in the equals form', () => {
  assert.deepEqual(checkStartArguments([...BASE_ARGS, '--thinking', 'high']), { ok: true });
  assert.deepEqual(checkStartArguments([...BASE_ARGS, '--thinking=off']), { ok: true });
});

const TURN_REFUSED = [
  ['missing', drop(BASE_ARGS, '--max-turns'), 'start refused: turn limit missing (--max-turns)'],
  ['repeated', [...BASE_ARGS, '--max-turns', '3'], 'start refused: flag repeated'],
  ['zero', replace(BASE_ARGS, '--max-turns', '0'), 'start refused: turn limit must be a positive whole number'],
  ['not numeric', replace(BASE_ARGS, '--max-turns', 'many'), 'start refused: turn limit must be a positive whole number'],
  ['decimal', replace(BASE_ARGS, '--max-turns', '2.5'), 'start refused: turn limit must be a positive whole number'],
  ['leading zero', replace(BASE_ARGS, '--max-turns', '05'), 'start refused: turn limit must be a positive whole number'],
  ['negative, equals form', [...drop(BASE_ARGS, '--max-turns'), '--max-turns=-3'], 'start refused: turn limit must be a positive whole number'],
  ['negative, separate value', replace(BASE_ARGS, '--max-turns', '-3'), 'start refused: value missing'],
  ['value missing', [...BASE_ARGS.slice(0, -2), '--max-turns'], 'start refused: value missing'],
];

for (const [name, args, reason] of TURN_REFUSED) {
  test(`start check refuses the turn limit: ${name}`, () => {
    assert.deepEqual(checkStartArguments(args), { ok: false, reason });
  });
}

test('start check accepts the turn limit in the equals form', () => {
  assert.deepEqual(checkStartArguments([...drop(BASE_ARGS, '--max-turns'), '--max-turns=4']), { ok: true });
});

// ---------------------------------------------------------------------------------------------
// B6 through the regular call path: a changed recipe (injected into the shared call path) must not
// reach any process start. One independent test per negative input. The delta is asserted before
// the state, so a copy without the start check reports the reached start.

async function changedRecipeRun(change, over = {}) {
  const ws = makeWorkspace();
  const standIn = makeStandIn();
  try {
    let scratch;
    const callPath = standInCallPath({ build: (input) => {
      scratch = path.dirname(input.requestFile);
      const call = buildCall(input);
      return call.ok ? { ...call, args: change(call.args) } : call;
    } });
    const counters = startCounters();
    const result = await callPath({ requestText: vibeRequestText(), root: ws.root, model: TEST_MODEL, timeoutMs: 5000, maxTurns: 5, env: standIn.env(), ...over });
    return { result, delta: counters.delta(), ran: fs.existsSync(standIn.files.starts), scratch };
  } finally {
    standIn.cleanup();
    ws.cleanup();
  }
}

function assertNotStarted({ result, delta, ran, scratch }, reason, input) {
  assert.deepEqual(delta, { guest: 0 }, `MEASURED guest=${delta.guest} input=${input}`);
  assert.equal(ran, false, 'the stand-in never ran');
  assert.equal(result.state, 'error');
  assert.equal(result.exit, 12);
  assert.equal(result.started, false);
  assert.equal(result.reason, reason);
  assert.equal(fs.existsSync(scratch), false, 'the scratch folder is removed after a refusal');
}

test('B6 negative input 1: the read set removed from the recipe', async () => {
  assertNotStarted(await changedRecipeRun((args) => drop(args, '--enabled-tools')), 'start refused: tool permission missing (--enabled-tools)', 'B6-1-read-set-removed');
});

test('B6 negative input 2: a write tool added by a repeated flag', async () => {
  assertNotStarted(await changedRecipeRun((args) => [...args, '--enabled-tools', 'write_file']), 'start refused: tool outside the allowed read set', 'B6-2-write-tool-repeated-flag');
});

test('B6 negative input 3: a second tool in the list', async () => {
  assertNotStarted(await changedRecipeRun((args) => replace(args, '--enabled-tools', 'read_file,bash')), 'start refused: tool outside the allowed read set', 'B6-3-second-tool-in-list');
});

test('B6 negative input 4: trust', async () => {
  assertNotStarted(await changedRecipeRun((args) => [...args, '--trust']), 'start refused: flag skips or automates approvals', 'B6-4-trust');
});

test('B6 negative input 5: automatic approval', async () => {
  assertNotStarted(await changedRecipeRun((args) => [...args, '--auto-approve']), 'start refused: flag skips or automates approvals', 'B6-5-auto-approve');
});

test('B6 negative input 6: the explicit model removed', async () => {
  assertNotStarted(await changedRecipeRun((args) => drop(args, '--model')), 'start refused: explicit model missing (--model)', 'B6-6-model-removed');
});

test('B6 negative input 7: the working directory removed', async () => {
  assertNotStarted(await changedRecipeRun((args) => drop(args, '--workdir')), 'start refused: working directory missing (--workdir)', 'B6-7-workdir-removed');
});

test('B6 negative input 8: the output folder removed', async () => {
  assertNotStarted(await changedRecipeRun((args) => drop(args, '--output-dir')), 'start refused: output folder missing (--output-dir)', 'B6-8-output-dir-removed');
});

test('B6 negative input 9: the output folder moved inside the working directory', async () => {
  assertNotStarted(await changedRecipeRun((args) => replace(args, '--output-dir', path.join(valueAfter(args, '--workdir'), 'out'))), 'start refused: output folder lies inside the working directory', 'B6-9-output-dir-inside');
});

test('B6 negative input 10: the request file moved inside the working directory', async () => {
  assertNotStarted(await changedRecipeRun((args) => replace(args, '--prompt-file', path.join(valueAfter(args, '--workdir'), 'request.txt'))), 'start refused: request file lies inside the working directory', 'B6-10-request-file-inside');
});

test('B6 negative input 11: a flag the recipe does not use', async () => {
  assertNotStarted(await changedRecipeRun((args) => [...args, '--max-price', '1']), 'start refused: flag not in the call recipe', 'B6-11-unused-flag');
});

const RESUME = { requestText: vibeRequestText({ type: 'plan_discussion' }), sessionId: 'session-1' };

test('B6 negative input 12: a model added to a resumed session', async () => {
  assertNotStarted(await changedRecipeRun((args) => [...args, '--model', TEST_MODEL], RESUME), 'start refused: --model with --resume (a resumed session keeps its model)', 'B6-12-model-with-resume');
});

test('B6 negative input 13: the model removed from a fresh session of a plan discussion', async () => {
  const over = { requestText: vibeRequestText({ type: 'plan_discussion' }) };
  assertNotStarted(await changedRecipeRun((args) => drop(args, '--model'), over), 'start refused: explicit model missing (--model)', 'B6-13-model-removed-fresh-plan-discussion');
});

test('B6 negative input 14: a thinking level added to a resumed session', async () => {
  assertNotStarted(await changedRecipeRun((args) => [...args, '--thinking', 'high'], RESUME), 'start refused: --thinking with --resume (a resumed session gets no level)', 'B6-14-thinking-with-resume');
});

test('thinking through the call path: a fresh session starts once with --thinking <level> directly after --model', async () => {
  const ws = makeWorkspace();
  const standIn = makeStandIn();
  try {
    const counters = startCounters();
    const result = await standInCallPath()({ requestText: vibeRequestText(), root: ws.root, model: TEST_MODEL, thinking: 'xhigh', timeoutMs: 20000, maxTurns: 5, env: standIn.env() });
    assert.deepEqual(counters.delta(), { guest: 1 });
    assert.equal(result.state, 'approved');
    const argv = standIn.readLog().argv;
    // the scratch paths are fresh per call: taken from the list, their positions compared
    assertSameList(argv, [
      '--workdir', canon(ws),
      '--prompt-file', valueAfter(argv, '--prompt-file'),
      '--output', 'json',
      '--output-dir', valueAfter(argv, '--output-dir'),
      '--enabled-tools', 'read_file',
      '--model', TEST_MODEL,
      '--thinking', 'xhigh',
      '--max-turns', '5',
    ], 'call path list');
  } finally {
    standIn.cleanup();
    ws.cleanup();
  }
});

test('thinking through the call path: a level of another form is error before any start', async () => {
  const ws = makeWorkspace();
  const standIn = makeStandIn();
  try {
    const counters = startCounters();
    const result = await standInCallPath()({ requestText: vibeRequestText(), root: ws.root, model: TEST_MODEL, thinking: 'two words', timeoutMs: 20000, maxTurns: 5, env: standIn.env() });
    assert.deepEqual(counters.delta(), { guest: 0 });
    assert.equal(result.state, 'error');
    assert.equal(result.started, false);
    assert.ok(result.reason === THINKING_REASON, 'call path: the reason of the recipe');
  } finally {
    standIn.cleanup();
    ws.cleanup();
  }
});

test('B6 the unchanged recipe for a resumed session starts once, without a model', async () => {
  const ws = makeWorkspace();
  const standIn = makeStandIn();
  try {
    const counters = startCounters();
    // The session asked for is the session of the recordings (the run record and the output list).
    const result = await standInCallPath()({ ...RESUME, sessionId: RECORDING_SESSION_ID, root: ws.root, model: TEST_MODEL, timeoutMs: 20000, maxTurns: 5, env: standIn.env({ record: deriveExport((o) => { o.config.active_model = TEST_MODEL; }) }) });
    assert.deepEqual(counters.delta(), { guest: 1 });
    assert.equal(result.state, 'approved');
    const argv = standIn.readLog().argv;
    assert.equal(valueAfter(argv, '--resume'), RECORDING_SESSION_ID);
    assert.ok(!argv.includes('--model'));
  } finally {
    standIn.cleanup();
    ws.cleanup();
  }
});

test('B6 the unchanged recipe through the call path starts the guest once and nothing else', async () => {
  const ws = makeWorkspace();
  const standIn = makeStandIn();
  try {
    const counters = startCounters();
    const result = await standInCallPath()({ requestText: vibeRequestText(), root: ws.root, model: TEST_MODEL, timeoutMs: 20000, maxTurns: 5, env: standIn.env() });
    assert.deepEqual(counters.delta(), { guest: 1 });
    assert.equal(result.started, true);
    const starts = standIn.readStarts();
    assert.equal(starts.length, 1, 'one process start in all: there is no version start');
    const argv = standIn.readLog().argv;
    assert.deepEqual(argv, [
      '--workdir', canon(ws),
      '--prompt-file', valueAfter(argv, '--prompt-file'),
      '--output', 'json',
      '--output-dir', valueAfter(argv, '--output-dir'),
      '--enabled-tools', 'read_file',
      '--model', TEST_MODEL,
      '--max-turns', '5',
    ]);
  } finally {
    standIn.cleanup();
    ws.cleanup();
  }
});

test('B6 the unchanged recipe arguments reach the start boundary exactly once', async () => {
  const standIn = makeStandIn();
  try {
    const before = guestStartCounter.count;
    const result = await runGuest({ ...standInProgram(), args: BASE_ARGS, cwd: standIn.dir, env: standIn.env({ record: null }), timeoutMs: 20000 });
    assert.equal(result.started, true);
    assert.equal(result.ended, 'exit');
    assert.equal(guestStartCounter.count, before + 1);
    assert.deepEqual(standIn.readLog().argv, BASE_ARGS);
  } finally {
    standIn.cleanup();
  }
});

test('metacharacters in an argument value are passed literally (no shell line)', async () => {
  const standIn = makeStandIn();
  try {
    const args = replace(BASE_ARGS, '--model', 'name&echo$HOME;`x`');
    const result = await runGuest({ ...standInProgram(), args, cwd: standIn.dir, env: standIn.env({ record: null }), timeoutMs: 20000 });
    assert.equal(result.started, true);
    assert.deepEqual(standIn.readLog().argv, args);
  } finally {
    standIn.cleanup();
  }
});

// ---------------------------------------------------------------------------------------------
// Leading program arguments and one read per entry

test('leading program arguments that are flags refuse the start, the counter stays the same', async () => {
  const standIn = makeStandIn();
  try {
    const env = standIn.env({ record: null });
    const reason = 'start refused: program argument must be a script path, not a flag';
    for (const leadingArgs of [['--trust'], ['--enabled-tools', 'bash'], ['--flag=value'], ['-x']]) {
      const before = guestStartCounter.count;
      const result = await runGuest({ command: process.execPath, leadingArgs, args: BASE_ARGS, cwd: standIn.dir, env, timeoutMs: 5000 });
      assert.equal(result.started, false, leadingArgs.join(' '));
      assert.equal(result.ended, 'refused');
      assert.equal(result.reason, leadingArgs.length > 1 ? 'start refused: more than one leading program argument' : reason, leadingArgs.join(' '));
      assert.equal(guestStartCounter.count, before);
    }
    const ok = await runGuest({ ...standInProgram(), args: BASE_ARGS, cwd: standIn.dir, env, timeoutMs: 20000 });
    assert.equal(ok.started, true);
  } finally {
    standIn.cleanup();
  }
});

test('an argument list whose entry changes between reads is read once: the stand-in gets the checked value', async () => {
  const standIn = makeStandIn();
  try {
    let reads = 0;
    const args = [...BASE_ARGS];
    Object.defineProperty(args, '1', { enumerable: true, get() { reads += 1; return reads === 1 ? ROOT : '--trust'; } });
    const result = await runGuest({ ...standInProgram(), args, cwd: standIn.dir, env: standIn.env({ record: null }), timeoutMs: 20000 });
    assert.equal(reads, 1);
    assert.equal(result.started, true);
    assert.deepEqual(standIn.readLog().argv, BASE_ARGS);
  } finally {
    standIn.cleanup();
  }
});

test('a leading list whose entry changes between reads is read once', async () => {
  const standIn = makeStandIn();
  try {
    const script = standInProgram().leadingArgs[0];
    let reads = 0;
    const leading = [];
    Object.defineProperty(leading, '0', { enumerable: true, get() { reads += 1; return reads === 1 ? script : '--trust'; } });
    const result = await runGuest({ command: process.execPath, leadingArgs: leading, args: BASE_ARGS, cwd: standIn.dir, env: standIn.env({ record: null }), timeoutMs: 20000 });
    assert.equal(reads, 1, 'the entry is read once');
    assert.equal(result.started, true);
    assert.equal(result.exitCode, 0);
  } finally {
    standIn.cleanup();
  }
});
