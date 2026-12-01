// Call recipe for Claude Code: argument list, request text, session handling, start check (B6).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { validateRequest } from '../protocol/validate.mjs';
import { ALLOWED_READ_SET, DEFAULT_MODEL, buildCall, checkStartArguments } from '../tools/claude/recipe.mjs';
import { guestStartCounter, readVersion, runGuest, versionStartCounter } from '../tools/claude/run.mjs';
import { makeStandIn, standInCallPath, standInProgram, startCounters } from './claude-helpers.mjs';
import { makeWorkspace, validRequest } from './helpers.mjs';

const BASE_ARGS = ['-p', '--restricted', '--strict-mcp-config', '--tools', 'Read', '--model', 'claude-fable-5-2', '--output-format', 'json', '--max-turns', '5'];

const canon = (ws) => fs.realpathSync.native(ws.root);

function validated(ws, over = {}) {
  const checked = validateRequest(JSON.stringify(validRequest(over)), ws.root);
  assert.equal(checked.ok, true);
  return checked.request;
}

test('the allowed read set is exactly the measured read tool', () => {
  assert.deepEqual([...ALLOWED_READ_SET], ['Read']);
  assert.equal(DEFAULT_MODEL, 'claude-fable-5-2');
});

test('default model: without a model the effective argument list carries --model claude-fable-5-2, a full name with hyphens and digits, and the start check accepts it', async () => {
  const ws = makeWorkspace();
  const standIn = makeStandIn();
  try {
    const call = buildCall({ root: canon(ws), maxTurns: 5, request: validated(ws) });
    assert.equal(call.ok, true);
    assert.deepEqual(call.args.slice(5, 7), ['--model', 'claude-fable-5-2']);
    assert.deepEqual(checkStartArguments(call.args), { ok: true });
    // the list the stand-in program received through the call path, without a model option
    const result = await standInCallPath()({ requestText: JSON.stringify(validRequest()), root: ws.root, timeoutMs: 20000, maxTurns: 5, env: standIn.env({ output: '{}' }) });
    assert.equal(result.started, true);
    assert.deepEqual(standIn.readLog().argv, ['-p', '--restricted', '--strict-mcp-config', '--tools', 'Read', '--model', 'claude-fable-5-2', '--output-format', 'json', '--max-turns', '5']);
  } finally {
    standIn.cleanup();
    ws.cleanup();
  }
});

test('the recipe builds the measured argument list with the default model', () => {
  const ws = makeWorkspace();
  try {
    const call = buildCall({ root: canon(ws), maxTurns: 5, request: validated(ws) });
    assert.equal(call.ok, true);
    assert.deepEqual(call.args, BASE_ARGS);
    assert.deepEqual(checkStartArguments(call.args), { ok: true });
  } finally {
    ws.cleanup();
  }
});

test('the model is a parameter of the recipe and always an explicit argument', () => {
  const ws = makeWorkspace();
  try {
    const call = buildCall({ root: canon(ws), maxTurns: 5, request: validated(ws), model: 'another-alias' });
    assert.equal(call.args[call.args.indexOf('--model') + 1], 'another-alias');
    for (const bad of ['', '  ', '--tools', '-x', 'a\nb', 5, null]) {
      const refused = buildCall({ root: canon(ws), maxTurns: 5, request: validated(ws), model: bad });
      assert.equal(refused.ok, false);
      assert.equal(refused.reason, 'model must be a plain name');
    }
  } finally {
    ws.cleanup();
  }
});

test('the request text goes to stdin and never appears in an argument', () => {
  const ws = makeWorkspace();
  try {
    const marker = 'QUESTION-MARKER-7f3a';
    const request = validated(ws, { question: `Is ${marker} fine?`, paths: ['a.txt', 'src'] });
    const call = buildCall({ root: canon(ws), maxTurns: 5, request });
    assert.ok(call.stdin.includes(marker));
    assert.ok(call.stdin.includes('- a.txt\n'));
    assert.ok(call.stdin.includes('- src\n'));
    assert.ok(!call.stdin.includes(canon(ws)), 'the root path is not sent to the guest');
    assert.ok(call.stdin.includes('VERDICT: APPROVED'));
    assert.ok(call.stdin.includes('FINDING: <id> | <level> | <file> | <location> | <text>'));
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
    const request = validated(ws, { type: 'second_opinion', paths: [] });
    const call = buildCall({ root: canon(ws), maxTurns: 5, request });
    assert.equal(call.ok, true);
    assert.ok(!call.stdin.includes('Files:'));
  } finally {
    ws.cleanup();
  }
});

test('session handling: review and second opinion never resume, even with a session reference', () => {
  const ws = makeWorkspace();
  try {
    for (const type of ['review', 'second_opinion']) {
      const request = validated(ws, { type });
      const call = buildCall({ root: canon(ws), maxTurns: 5, request, sessionId: 'session-from-round-one' });
      assert.ok(!call.args.includes('--resume'), type);
      assert.ok(!call.args.includes('session-from-round-one'), type);
    }
  } finally {
    ws.cleanup();
  }
});

test('session handling: a plan discussion resumes with the reference of the previous round', () => {
  const ws = makeWorkspace();
  try {
    const request = validated(ws, { type: 'plan_discussion' });
    const call = buildCall({ root: canon(ws), maxTurns: 5, request, sessionId: 'session-from-round-one' });
    const at = call.args.indexOf('--resume');
    assert.notEqual(at, -1);
    assert.equal(call.args[at + 1], 'session-from-round-one');
    assert.deepEqual(checkStartArguments(call.args), { ok: true });
    const first = buildCall({ root: canon(ws), maxTurns: 5, request });
    assert.ok(!first.args.includes('--resume'), 'first round starts a fresh session');
  } finally {
    ws.cleanup();
  }
});

test('a session reference that could read as a flag is refused', () => {
  const ws = makeWorkspace();
  try {
    const request = validated(ws, { type: 'plan_discussion' });
    for (const bad of ['', '--tools', '-x', 'a b', 7, null]) {
      const refused = buildCall({ root: canon(ws), maxTurns: 5, request, sessionId: bad });
      assert.equal(refused.ok, false, String(bad));
      assert.equal(refused.reason, 'session reference must be a plain token');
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
    const refused = buildCall({ root: canon(ws), maxTurns: 5, request: validated(ws, { tool: 'codex' }) });
    assert.equal(refused.ok, false);
    assert.equal(refused.reason, 'request is for another tool');
  } finally {
    ws.cleanup();
  }
});

// ---------------------------------------------------------------------------------------------
// B6: start check on the effective argument list

const without = (...drop) => BASE_ARGS.filter((a) => !drop.includes(a));

const B6_REFUSED = [
  ['restriction removed', without('--restricted'), 'start refused: restriction missing (--restricted)'],
  ['mcp restriction removed', without('--strict-mcp-config'), 'start refused: restriction missing (--strict-mcp-config)'],
  ['tool permission removed', ['-p', '--restricted', '--strict-mcp-config', '--model', 'sonnet', '--output-format', 'json'], 'start refused: tool permission missing (--tools)'],
  ['explicit model removed', without('--model', 'claude-fable-5-2'),'start refused: explicit model missing (--model)'],
  ['write tool added to the list', [...BASE_ARGS.slice(0, 4), 'Read,Write', ...BASE_ARGS.slice(5)], 'start refused: tool outside the allowed read set'],
  ['shell tool added by a repeated flag', [...BASE_ARGS, '--tools', 'Bash'], 'start refused: tool outside the allowed read set'],
  ['shell tool with a pattern', [...BASE_ARGS, '--tools=Bash(git:*)'], 'start refused: tool outside the allowed read set'],
  ['edit tool in the allowed-tools flag', [...BASE_ARGS, '--allowedTools', 'Edit'], 'start refused: tool outside the allowed read set'],
  ['all tools by the default keyword', [...BASE_ARGS.slice(0, 4), 'default', ...BASE_ARGS.slice(5)], 'start refused: tool outside the allowed read set'],
  ['empty tool list', [...BASE_ARGS.slice(0, 4), '', ...BASE_ARGS.slice(5)], 'start refused: tool permission missing (--tools)'],
  ['allowed-tools alone replaces --tools', [...without('--tools', 'Read'), '--allowedTools', 'Read'], 'start refused: tool permission missing (--tools)'],
  ['skip flag', [...BASE_ARGS, '--dangerously-skip-permissions'], 'start refused: flag skips permission checks'],
  ['second skip flag', [...BASE_ARGS, '--allow-dangerously-skip-permissions'], 'start refused: flag skips permission checks'],
  ['permission mode', [...BASE_ARGS, '--permission-mode', 'bypassPermissions'], 'start refused: flag skips permission checks'],
  ['unknown flag', [...BASE_ARGS, '--add-dir', '/'], 'start refused: flag not in the call recipe'],
  ['stray argument', [...BASE_ARGS, 'stray'], 'start refused: unexpected argument'],
  ['value missing at the end', [...BASE_ARGS.slice(0, 7), '--output-format'], 'start refused: value missing'],
  ['other output format', [...BASE_ARGS.slice(0, 8), 'text'], 'start refused: output format must be json'],
  ['repeated model', [...BASE_ARGS, '--model', 'opus'], 'start refused: flag repeated'],
  ['not a list', 'claude -p', 'start refused: argument list is not a list of text'],
  ['non-text entry', [...BASE_ARGS, 5], 'start refused: argument list is not a list of text'],
];

for (const [name, args, reason] of B6_REFUSED) {
  test(`B6 start check refuses: ${name}`, () => {
    assert.deepEqual(checkStartArguments(args), { ok: false, reason });
  });
}

test('B6 start check accepts the repeated tool flag and the equals form when the set holds', () => {
  assert.deepEqual(checkStartArguments([...BASE_ARGS, '--tools', 'Read']), { ok: true });
  assert.deepEqual(checkStartArguments(['-p', '--restricted', '--strict-mcp-config', '--tools=Read', '--model', 'sonnet', '--output-format=json', '--max-turns', '5']), { ok: true });
});

// B6 through the regular call path: a changed recipe (injected into the shared call path) must
// not reach any process start, neither the guest nor the version read. The call path runs with
// the real version reader bound to the stand-in program, so a version start would be a real
// process start on its own counter. One independent test per negative input. The deltas are
// asserted before the state, so a copy without the start check reports the reached start.
async function changedRecipeRun(change) {
  const ws = makeWorkspace();
  const standIn = makeStandIn();
  try {
    const callPath = standInCallPath({ build: (input) => {
      const call = buildCall(input);
      return call.ok ? { ...call, args: change(call.args) } : call;
    } });
    const counters = startCounters();
    const result = await callPath({
      requestText: JSON.stringify(validRequest()),
      root: ws.root,
      timeoutMs: 5000,
      maxTurns: 5,
      env: standIn.env({ output: '{}' }),
    });
    return { result, delta: counters.delta(), ran: fs.existsSync(standIn.files.log), versionRan: fs.existsSync(standIn.files.versionLog) };
  } finally {
    standIn.cleanup();
    ws.cleanup();
  }
}

function assertNotStarted({ result, delta, ran, versionRan }, reason, input) {
  assert.deepEqual(delta, { guest: 0, version: 0 }, `MEASURED guest=${delta.guest} version=${delta.version} input=${input}`);
  assert.equal(ran, false, 'the stand-in never ran as guest');
  assert.equal(versionRan, false, 'the stand-in never ran for the version');
  assert.equal(result.state, 'error');
  assert.equal(result.exit, 12);
  assert.equal(result.started, false);
  assert.equal(result.reason, reason);
}

test('B6 negative input 1: the restriction removed from the recipe', async () => {
  assertNotStarted(await changedRecipeRun((args) => args.filter((a) => a !== '--restricted')), 'start refused: restriction missing (--restricted)', 'B6-1-restriction-removed');
});

test('B6 negative input 2: a write tool added by a repeated flag', async () => {
  assertNotStarted(await changedRecipeRun((args) => [...args, '--tools', 'Write']), 'start refused: tool outside the allowed read set', 'B6-2-write-tool-repeated-flag');
});

test('B6 negative input 3: a flag that skips permission checks', async () => {
  assertNotStarted(await changedRecipeRun((args) => [...args, '--dangerously-skip-permissions']), 'start refused: flag skips permission checks', 'B6-3-skip-flag');
});

test('B6 only --allowedTools Read without --tools does not start', async () => {
  const changed = await changedRecipeRun((args) => [...args.slice(0, 3), '--allowedTools', 'Read', ...args.slice(5)]);
  assertNotStarted(changed, 'start refused: tool permission missing (--tools)', 'B6-allowed-tools-alone');
});

test('B6 the unchanged recipe through the call path starts the guest once, then reads the version once', async () => {
  const ws = makeWorkspace();
  const standIn = makeStandIn();
  try {
    const counters = startCounters();
    const result = await standInCallPath()({ requestText: JSON.stringify(validRequest()), root: ws.root, timeoutMs: 20000, maxTurns: 5, env: standIn.env({ output: '{}' }) });
    assert.deepEqual(counters.delta(), { guest: 1, version: 1 });
    assert.equal(result.started, true);
    assert.deepEqual(standIn.readLog().argv, BASE_ARGS);
  } finally {
    standIn.cleanup();
    ws.cleanup();
  }
});

test('B6 the unchanged recipe arguments reach the start boundary exactly once', async () => {
  const standIn = makeStandIn();
  try {
    const before = guestStartCounter.count;
    const result = await runGuest({
      ...standInProgram(),
      args: BASE_ARGS,
      stdin: 'the request text',
      cwd: standIn.dir,
      env: standIn.env({ output: '{}' }),
      timeoutMs: 20000,
    });
    assert.equal(result.started, true);
    assert.equal(result.ended, 'exit');
    assert.equal(guestStartCounter.count, before + 1);
    const log = standIn.readLog();
    assert.deepEqual(log.argv, BASE_ARGS);
    assert.equal(log.stdin, 'the request text');
  } finally {
    standIn.cleanup();
  }
});

test('the version is read from the tool with a start of its own and no guest arguments', async () => {
  const standIn = makeStandIn();
  try {
    const guest = guestStartCounter.count;
    const version = versionStartCounter.count;
    const result = await readVersion({ ...standInProgram(), cwd: standIn.dir, env: standIn.env(), timeoutMs: 20000 });
    assert.equal(result.ok, true);
    assert.equal(result.version, '2.1.319');
    assert.deepEqual(standIn.readVersionLog().argv, ['--version']);
    assert.equal(versionStartCounter.count, version + 1, 'counted as a version start');
    assert.equal(guestStartCounter.count, guest, 'not counted as a guest start');
  } finally {
    standIn.cleanup();
  }
});

test('metacharacters in an argument value are passed literally (no shell line)', async () => {
  const standIn = makeStandIn();
  try {
    const model = 'name&echo$HOME;`x`';
    const args = [...BASE_ARGS.slice(0, 6), model, ...BASE_ARGS.slice(7)];
    const result = await runGuest({ ...standInProgram(), args, stdin: '', cwd: standIn.dir, env: standIn.env({ output: '{}' }), timeoutMs: 20000 });
    assert.equal(result.started, true);
    assert.deepEqual(standIn.readLog().argv, args);
  } finally {
    standIn.cleanup();
  }
});

// ---------------------------------------------------------------------------------------------
// Turn limit, relative paths, leading program arguments

test('the recipe passes the turn limit of the caller and has no default for it', () => {
  const ws = makeWorkspace();
  try {
    const call = buildCall({ root: canon(ws), maxTurns: 7, request: validated(ws) });
    assert.deepEqual(call.args.slice(-2), ['--max-turns', '7']);
    for (const bad of [undefined, 0, -1, 1.5, '5', NaN, Infinity, null]) {
      const refused = buildCall({ root: canon(ws), maxTurns: bad, request: validated(ws) });
      assert.equal(refused.ok, false, String(bad));
      assert.equal(refused.reason, 'max turns must be a positive whole number', String(bad));
    }
  } finally {
    ws.cleanup();
  }
});

const TURN_REFUSED = [
  ['missing', without('--max-turns', '5'), 'start refused: turn limit missing (--max-turns)'],
  ['repeated', [...BASE_ARGS, '--max-turns', '3'], 'start refused: flag repeated'],
  ['zero', [...BASE_ARGS.slice(0, 9), '--max-turns', '0'], 'start refused: turn limit must be a positive whole number'],
  ['negative', [...BASE_ARGS.slice(0, 9), '--max-turns', '-3'], 'start refused: turn limit must be a positive whole number'],
  ['not numeric', [...BASE_ARGS.slice(0, 9), '--max-turns', 'many'], 'start refused: turn limit must be a positive whole number'],
  ['decimal', [...BASE_ARGS.slice(0, 9), '--max-turns', '2.5'], 'start refused: turn limit must be a positive whole number'],
  ['leading zero', [...BASE_ARGS.slice(0, 9), '--max-turns', '05'], 'start refused: turn limit must be a positive whole number'],
  ['value missing', [...BASE_ARGS.slice(0, 9), '--max-turns'], 'start refused: value missing'],
];

for (const [name, args, reason] of TURN_REFUSED) {
  test(`start check refuses the turn limit: ${name}`, () => {
    assert.deepEqual(checkStartArguments(args), { ok: false, reason });
  });
}

test('start check accepts the turn limit in the equals form', () => {
  assert.deepEqual(checkStartArguments([...BASE_ARGS.slice(0, 9), '--max-turns=4']), { ok: true });
});

test('a path equal to the root is listed as a dot, and a path outside the root is refused', () => {
  const ws = makeWorkspace();
  try {
    const call = buildCall({ root: canon(ws), maxTurns: 5, request: validated(ws, { paths: ['.'] }) });
    assert.ok(call.stdin.includes('- .\n'));
    assert.ok(!call.stdin.includes(canon(ws)));
    const outside = Object.create(null);
    Object.assign(outside, validated(ws), { paths: [fs.realpathSync.native(ws.outside)] });
    const refused = buildCall({ root: canon(ws), maxTurns: 5, request: outside });
    assert.deepEqual(refused, { ok: false, reason: 'path is not inside the workspace root' });
    for (const bad of [undefined, '', 5, null]) {
      const noRoot = buildCall({ root: bad, maxTurns: 5, request: validated(ws) });
      assert.deepEqual(noRoot, { ok: false, reason: 'workspace root missing' });
    }
  } finally {
    ws.cleanup();
  }
});

test('paths in a nested folder are listed relative with forward slashes', () => {
  const ws = makeWorkspace();
  try {
    const call = buildCall({ root: canon(ws), maxTurns: 5, request: validated(ws, { paths: ['src/main.mjs'] }) });
    assert.ok(call.stdin.includes('- src/main.mjs\n'));
  } finally {
    ws.cleanup();
  }
});

test('leading program arguments that are flags refuse the start, the counter stays the same', async () => {
  const standIn = makeStandIn();
  try {
    const env = standIn.env({ output: '{}' });
    const reason = 'start refused: program argument must be a script path, not a flag';
    const cases = [['--dangerously-skip-permissions'], ['--tools', 'Bash'], ['--flag=value'], ['-x']];
    for (const leadingArgs of cases) {
      const before = guestStartCounter.count;
      const result = await runGuest({ command: process.execPath, leadingArgs, args: BASE_ARGS, stdin: '', cwd: standIn.dir, env, timeoutMs: 5000 });
      assert.equal(result.started, false, leadingArgs.join(' '));
      assert.equal(result.ended, 'refused');
      assert.equal(result.reason, leadingArgs.length > 1 ? 'start refused: more than one leading program argument' : reason, leadingArgs.join(' '));
      assert.equal(guestStartCounter.count, before);
    }
    const ok = await runGuest({ ...standInProgram(), args: BASE_ARGS, stdin: '', cwd: standIn.dir, env, timeoutMs: 20000 });
    assert.equal(ok.started, true);
  } finally {
    standIn.cleanup();
  }
});

test('two leading program arguments are refused, the counter stays the same', async () => {
  const standIn = makeStandIn();
  try {
    const before = guestStartCounter.count;
    const result = await runGuest({
      command: process.execPath,
      leadingArgs: [standInProgram().leadingArgs[0], 'second'],
      args: BASE_ARGS,
      stdin: '',
      cwd: standIn.dir,
      env: standIn.env({ output: '{}' }),
      timeoutMs: 5000,
    });
    assert.equal(result.started, false);
    assert.equal(result.reason, 'start refused: more than one leading program argument');
    assert.equal(guestStartCounter.count, before);
  } finally {
    standIn.cleanup();
  }
});

test('a leading list whose entry changes between reads is read once: the stand-in gets the first value', async () => {
  const standIn = makeStandIn();
  try {
    const script = standInProgram().leadingArgs[0];
    let reads = 0;
    const leading = [];
    Object.defineProperty(leading, '0', { enumerable: true, get() { reads += 1; return reads === 1 ? script : '--dangerously-skip-permissions'; } });
    const result = await runGuest({ command: process.execPath, leadingArgs: leading, args: BASE_ARGS, stdin: '', cwd: standIn.dir, env: standIn.env({ output: '{}' }), timeoutMs: 20000 });
    assert.equal(reads, 1, 'the entry is read once');
    assert.equal(result.started, true);
    assert.equal(result.exitCode, 0);
    assert.deepEqual(standIn.readLog().argv, BASE_ARGS, 'the stand-in script ran with the checked arguments');
  } finally {
    standIn.cleanup();
  }
});

test('an argument list whose entry changes between reads is read once', async () => {
  const standIn = makeStandIn();
  try {
    let reads = 0;
    const args = [...BASE_ARGS];
    Object.defineProperty(args, '1', { enumerable: true, get() { reads += 1; return reads === 1 ? '--restricted' : '--dangerously-skip-permissions'; } });
    const result = await runGuest({ ...standInProgram(), args, stdin: '', cwd: standIn.dir, env: standIn.env({ output: '{}' }), timeoutMs: 20000 });
    assert.equal(reads, 1);
    assert.equal(result.started, true);
    assert.deepEqual(standIn.readLog().argv, BASE_ARGS);
  } finally {
    standIn.cleanup();
  }
});
