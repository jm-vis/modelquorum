// The Codex hook `tools/codex/hooks/posttool-vibe-handoff-run.mjs`.
// `ask` is replaced by a counting function (or, in two tests, by a local stand-in program started
// through the real start of the hook); no model tool is ever started.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HANDOFF_FOLDER, runAsk } from '../scripts/ask.mjs';
import { MAX_REQUEST_BYTES } from '../protocol/contract.mjs';
import { Readable } from 'node:stream';
import { checkEnvelope, entryOf, fieldMessage, MAX_EVENT_BYTES, MESSAGES, NOT_REPORTED, readInput, runHandoffHook, startAskProcess } from '../tools/codex/hooks/posttool-vibe-handoff-run.mjs';
import { tryLink, validRequest } from './helpers.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const HOOK_FILE = path.join(here, '..', 'tools', 'codex', 'hooks', 'posttool-vibe-handoff-run.mjs');
const ASK_STAND_IN = path.join(here, 'handoff-ask-stand-in.mjs');
const ID = `handoff-${'0123456789abcdef01234567'}`;
const RELATIVE = `${HANDOFF_FOLDER}/${ID}/envelope.json`;
const MODEL = 'model-under-test';
const MARKER = 'MQ-GUEST-MARKER-7f3a';

/** A working folder with a root `ws` (with `a.txt`) below it. */
function makeRig() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-hook-'));
  const cwd = path.join(base, 'work');
  const root = path.join(cwd, 'ws');
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, 'a.txt'), 'a');
  const folder = path.join(cwd, HANDOFF_FOLDER, ID);
  return {
    base,
    cwd,
    root,
    folder,
    file: (name) => path.join(folder, name),
    /** The envelope fields of a good handoff, with `over` applied (a key with the value undefined is left out). */
    fields(over = {}) {
      const fields = { format_version: 1, request_base64: Buffer.from(JSON.stringify(validRequest({ tool: 'vibe' }))).toString('base64'), root, model: MODEL, max_turns: 20, timeout_ms: 540000, ...over };
      for (const key of Object.keys(fields)) if (fields[key] === undefined) delete fields[key];
      return fields;
    },
    /** Write the envelope: an object as JSON, or a text as it is. */
    envelope(content = this.fields()) {
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.join(folder, 'envelope.json'), typeof content === 'string' ? content : JSON.stringify(content));
    },
    /** The names in the folder of this handoff, sorted, or null when the folder is gone. */
    listing: () => (fs.existsSync(folder) ? fs.readdirSync(folder).sort() : null),
    cleanup: () => fs.rmSync(base, { recursive: true, force: true }),
  };
}

/** The bytes of a PostToolUse event of the measured form. */
function eventBytes(rig, { output = `handoff: ${RELATIVE}\n`, command = 'node scripts/modelquorum.mjs ask --request r.json --root ws --model m --handoff', toolName = 'Bash', cwd = rig.cwd, extra = {} } = {}) {
  return Buffer.from(JSON.stringify({ session_id: 's', turn_id: 't', cwd, hook_event_name: 'PostToolUse', model: 'm', tool_name: toolName, tool_input: { command }, tool_response: output, tool_use_id: 'u', ...extra }), 'utf8');
}

/** A JSON object as `ask --json` prints it; `over` replaces fields. */
function askJson(over = {}) {
  const observed = (value) => ({ state: 'observed', value });
  return {
    state: 'approved',
    exit_code: 0,
    verdict: 'APPROVED',
    reason: `answer of the guest ${MARKER}`,
    proof: { tool: 'vibe', version: '3.1.5', model: 'reported-model', duration_ms: 10, usage: { input_tokens: 100, output_tokens: 20 }, is_error: false, exit_code: 0, session_id: 'session-1', abort_reason: null },
    findings: { status: null, items: [{ id: 'F1', level: 'MUST', text: `fix ${MARKER}` }, { id: 'F2', level: 'MAY', text: 'note' }, { id: 'F3', level: 'MAY', text: 'note' }], discarded: [], notes: [], open_items: [] },
    session_id: 'session-1',
    answer_file: 'written',
    format_version: 3,
    rubric_id: 'sha256:0',
    run: {
      id: 'mq-1',
      started_at: observed('2026-11-30T10:00:00.000Z'),
      ended_at: observed('2026-11-30T10:00:01.234Z'),
      call_duration_ms: observed(1234),
      guest_duration_ms: observed(10),
      model_requested: observed('requested-alias'),
      model_reported: observed('reported-model'),
      route_provider: { state: 'not_observed', value: null },
      model_provider: { state: 'not_supported', value: null },
      thinking_requested: observed('high'),
      thinking_effective: { state: 'not_supported', value: null },
      input_tokens: observed(100),
      output_tokens: observed(20),
      cached_input_tokens: observed(30),
      cache_creation_input_tokens: { state: 'not_supported', value: null },
    },
    ...over,
  };
}

/**
 * A replacement of `ask`: counts its calls, keeps their arguments, writes the answer file (`answer`:
 * a text, or null for none) and returns `{started, timedOut, exitCode, stdout}`.
 */
function fakeAsk({ json = askJson(), exitCode = 0, answer = `answer ${MARKER}`, stdout, result, during } = {}) {
  const calls = [];
  const fn = async (input) => {
    calls.push(input);
    const after = (flag) => input.args[input.args.indexOf(flag) + 1];
    calls.request = fs.readFileSync(after('--request'));
    if (answer !== null) fs.writeFileSync(after('--answer'), answer);
    if (during) await during(input);
    if (result) return result;
    return { started: true, timedOut: false, exitCode, stdout: stdout ?? `${JSON.stringify(json)}\n` };
  };
  fn.calls = calls;
  return fn;
}

/** The hook on an event; returns the output text, the parsed context (or null) and the calls of `ask`. */
async function hook(rig, { input, platform = 'win32', ask = fakeAsk(), event = {}, ...rest } = {}) {
  const output = await runHandoffHook({ input: input ?? eventBytes(rig, event), platform, startAsk: ask, ...rest });
  let context = null;
  if (output !== '') {
    const parsed = JSON.parse(output);
    assert.deepEqual(Object.keys(parsed), ['hookSpecificOutput']);
    assert.equal(parsed.hookSpecificOutput.hookEventName, 'PostToolUse');
    assert.equal(Object.hasOwn(parsed.hookSpecificOutput, 'decision'), false);
    context = parsed.hookSpecificOutput.additionalContext;
  }
  return { output, context, calls: ask.calls ?? [] };
}

const refusalText = (message) => `ModelQuorum handoff (Mistral Vibe on the host): ${message}`;

async function withRig(fn) {
  const rig = makeRig();
  try {
    await fn(rig);
  } finally {
    rig.cleanup();
  }
}

// ---------------------------------------------------------------------------------------------
// Step 1 and 2: platform, prefilter, event forms

test('outside Windows the hook returns at once and leaves the envelope as it is', () =>
  withRig(async (rig) => {
    rig.envelope();
    const r = await hook(rig, { platform: 'linux' });
    assert.equal(r.output, '');
    assert.equal(r.calls.length, 0);
    assert.deepEqual(rig.listing(), ['envelope.json']);
  }));

test('a foreign command or another tool gives no output and no run', () =>
  withRig(async (rig) => {
    rig.envelope();
    for (const event of [{ command: 'git status' }, { toolName: 'apply_patch' }, { command: 'echo handoff' }]) {
      const r = await hook(rig, { event });
      assert.equal(r.output, '', JSON.stringify(event));
      assert.equal(r.calls.length, 0);
    }
    assert.deepEqual(rig.listing(), ['envelope.json']);
  }));

test('event forms without a run and without output', () =>
  withRig(async (rig) => {
    rig.envelope();
    const good = JSON.parse(eventBytes(rig).toString('utf8'));
    const without = (key) => {
      const copy = structuredClone(good);
      delete copy[key];
      return Buffer.from(JSON.stringify(copy));
    };
    // The two UTF-8 forms sit in a string of an otherwise good event: a tolerant decoder would give a
    // valid event with a claimable envelope, so only the strict decoder keeps them from a run.
    const inString = (bytes) => Buffer.concat([eventBytes(rig).subarray(0, -1), Buffer.from(',"pad":"'), Buffer.from(bytes), Buffer.from('"}')]);
    const cases = {
      empty: Buffer.alloc(0),
      'not JSON': Buffer.from('not json'),
      'not an object': Buffer.from('[1,2]'),
      'cut UTF-8': inString([0xe2, 0x82]),
      'invalid UTF-8': inString([0xff]),
      'with BOM': Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), eventBytes(rig)]),
      'tool_name missing': without('tool_name'),
      'tool_name not a string': Buffer.from(JSON.stringify({ ...good, tool_name: 1 })),
      'tool_response missing': without('tool_response'),
      'tool_response not a string': Buffer.from(JSON.stringify({ ...good, tool_response: { output: good.tool_response } })),
      'command missing': Buffer.from(JSON.stringify({ ...good, tool_input: {} })),
    };
    for (const [label, input] of Object.entries(cases)) {
      const ask = fakeAsk();
      const r = await hook(rig, { input, ask });
      assert.equal(r.output, '', label);
      assert.equal(ask.calls.length, 0, label);
    }
    assert.deepEqual(rig.listing(), ['envelope.json']);
  }));

/** An event of exactly `size` bytes: the good event with a padding field. */
function eventOfSize(rig, size) {
  const plain = eventBytes(rig, { extra: { pad: '' } });
  return eventBytes(rig, { extra: { pad: 'x'.repeat(size - plain.length) } });
}

// The limit, written out: the tests never take it from the product under test.
const ONE_MIB = 1048576;

test('the event limit of the hook is 1 MiB', () => {
  assert.equal(MAX_EVENT_BYTES, ONE_MIB);
});

test('an event of exactly 1 MiB is allowed', () =>
  withRig(async (rig) => {
    rig.envelope();
    const input = eventOfSize(rig, ONE_MIB);
    assert.equal(input.length, ONE_MIB);
    const ask = fakeAsk();
    const r = await hook(rig, { input, ask });
    assert.equal(ask.calls.length, 1, r.context);
  }));

test('the stdin reader keeps at most 1 MiB plus 1 byte, also of a last large chunk', async () => {
  const chunks = [Buffer.alloc(ONE_MIB, 0x61), Buffer.alloc(65536, 0x62), Buffer.alloc(10, 0x63)];
  const kept = await readInput(ONE_MIB, Readable.from(chunks));
  assert.equal(kept.length, ONE_MIB + 1);
  assert.equal(kept[ONE_MIB], 0x62);
  const small = await readInput(ONE_MIB, Readable.from([Buffer.from('ab'), Buffer.from('c')]));
  assert.equal(small.toString('latin1'), 'abc');
});

test('the stdin reader holds no view of the memory of a cut last chunk', async (t) => {
  const last = Buffer.alloc(65536, 0x62);
  const concat = t.mock.method(Buffer, 'concat');
  const kept = await readInput(ONE_MIB, Readable.from([Buffer.alloc(ONE_MIB, 0x61), last]));
  assert.equal(kept.length, ONE_MIB + 1);
  assert.ok(concat.mock.callCount() >= 1);
  for (const call of concat.mock.calls) {
    for (const part of call.arguments[0]) assert.notEqual(part.buffer, last.buffer, 'a kept part shares the memory of the cut chunk');
  }
});

test('an event of 1 MiB plus 1 byte is refused with a fixed message', () =>
  withRig(async (rig) => {
    rig.envelope();
    const input = eventOfSize(rig, ONE_MIB + 1);
    const ask = fakeAsk();
    const r = await hook(rig, { input, ask });
    assert.equal(r.context, refusalText(MESSAGES.eventTooLarge));
    assert.equal(ask.calls.length, 0);
    assert.deepEqual(rig.listing(), ['envelope.json']);
  }));

// README: up to 1 MiB a command without --handoff is ignored; a larger event gets the size warning first.
test('an event over 1 MiB of a command without --handoff gets the size warning, an event up to 1 MiB nothing', () =>
  withRig(async (rig) => {
    const foreign = (size) => {
      const plain = Buffer.from(JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git diff' }, tool_response: '' }));
      return Buffer.from(JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git diff' }, tool_response: 'x'.repeat(size - plain.length) }));
    };
    const ask = fakeAsk();
    const atLimit = await hook(rig, { input: foreign(ONE_MIB), ask });
    assert.equal(atLimit.output, '');
    const over = await hook(rig, { input: foreign(ONE_MIB + 1), ask });
    assert.equal(over.context, refusalText(MESSAGES.eventTooLarge));
    assert.equal(ask.calls.length, 0);
  }));

// ---------------------------------------------------------------------------------------------
// Step 3: output field and path

for (const [label, output] of [['without a line ending', `handoff: ${RELATIVE}`], ['with LF', `handoff: ${RELATIVE}\n`], ['with CRLF', `handoff: ${RELATIVE}\r\n`]]) {
  test(`output field: one handoff line ${label} is allowed`, () =>
    withRig(async (rig) => {
      rig.envelope();
      const ask = fakeAsk();
      await hook(rig, { event: { output }, ask });
      assert.equal(ask.calls.length, 1);
    }));
}

for (const [label, output] of [
  ['no handoff line', 'usage: modelquorum ask ...\n'],
  ['two handoff lines', `handoff: ${RELATIVE}\nhandoff: ${RELATIVE}\n`],
  ['text before the line', `note\nhandoff: ${RELATIVE}\n`],
  ['text after the line', `handoff: ${RELATIVE}\nextra\n`],
  ['a leading space', ` handoff: ${RELATIVE}\n`],
  ['an empty path', 'handoff: \n'],
  ['an empty output', ''],
]) {
  test(`output field: ${label} is refused with a fixed message`, () =>
    withRig(async (rig) => {
      rig.envelope();
      const ask = fakeAsk();
      const r = await hook(rig, { event: { output }, ask });
      assert.equal(r.context, refusalText(MESSAGES.outputForm));
      assert.equal(ask.calls.length, 0);
      assert.deepEqual(rig.listing(), ['envelope.json']);
    }));
}

for (const [label, relative] of [
  ['NUL', `${HANDOFF_FOLDER}/${ID}\0/envelope.json`],
  ['soft hyphen', `${HANDOFF_FOLDER}/${ID}\u00ad/envelope.json`],
  ['..', `${HANDOFF_FOLDER}/../${ID}/envelope.json`],
  ['absolute', `/${HANDOFF_FOLDER}/${ID}/envelope.json`],
  ['drive letter', `C:${HANDOFF_FOLDER}/${ID}/envelope.json`],
  ['mixed separators', `${HANDOFF_FOLDER}\\${ID}/envelope.json`],
  ['wrong name form', `${HANDOFF_FOLDER}/handoff-XYZ/envelope.json`],
  ['another file', `${HANDOFF_FOLDER}/${ID}/request.json`],
]) {
  test(`path: ${label} is refused with a fixed message`, () =>
    withRig(async (rig) => {
      rig.envelope();
      const ask = fakeAsk();
      const r = await hook(rig, { event: { output: `handoff: ${relative}\n` }, ask });
      assert.equal(r.context, refusalText(MESSAGES.pathForm));
      assert.equal(ask.calls.length, 0);
    }));
}

test('path: backslashes only are allowed', () =>
  withRig(async (rig) => {
    rig.envelope();
    const ask = fakeAsk();
    await hook(rig, { event: { output: `handoff: ${RELATIVE.replaceAll('/', '\\')}\n` }, ask });
    assert.equal(ask.calls.length, 1);
  }));

test('a working folder that is missing or not absolute is refused', () =>
  withRig(async (rig) => {
    rig.envelope();
    for (const cwd of ['', 'work', 7]) {
      const r = await hook(rig, { event: { cwd } });
      assert.equal(r.context, refusalText(MESSAGES.workingFolder));
    }
  }));

test('an envelope that is a link is refused, nothing removed', (t) =>
  withRig(async (rig) => {
    fs.mkdirSync(rig.folder, { recursive: true });
    const target = path.join(rig.base, 'elsewhere.json');
    fs.writeFileSync(target, JSON.stringify(rig.fields()));
    if (!tryLink(t, target, rig.file('envelope.json'), 'file')) return;
    const ask = fakeAsk();
    const r = await hook(rig, { ask });
    assert.equal(r.context, refusalText(MESSAGES.notAFile));
    assert.equal(ask.calls.length, 0);
    assert.ok(fs.existsSync(target));
  }));

test('an envelope that is a folder is refused', () =>
  withRig(async (rig) => {
    fs.mkdirSync(rig.file('envelope.json'), { recursive: true });
    const r = await hook(rig);
    assert.equal(r.context, refusalText(MESSAGES.notAFile));
  }));

// ---------------------------------------------------------------------------------------------
// Step 4: claim, second delivery

test('envelope missing without a claim: "envelope missing", nothing run, nothing removed', () =>
  withRig(async (rig) => {
    fs.mkdirSync(rig.folder, { recursive: true });
    fs.writeFileSync(rig.file('answer.md'), 'kept');
    const ask = fakeAsk();
    const r = await hook(rig, { ask });
    assert.equal(r.context, refusalText(MESSAGES.missing));
    assert.equal(ask.calls.length, 0);
    assert.deepEqual(rig.listing(), ['answer.md']);
  }));

test('a claim left behind by a hard abort: "already claimed", nothing removed', () =>
  withRig(async (rig) => {
    fs.mkdirSync(rig.folder, { recursive: true });
    fs.writeFileSync(rig.file('envelope.claimed.json'), JSON.stringify(rig.fields()));
    fs.writeFileSync(rig.file('request.json'), 'r');
    const ask = fakeAsk();
    const r = await hook(rig, { ask });
    assert.equal(r.context, refusalText(MESSAGES.alreadyClaimed));
    assert.equal(ask.calls.length, 0);
    assert.deepEqual(rig.listing(), ['envelope.claimed.json', 'request.json']);
    assert.equal(fs.readFileSync(rig.file('envelope.claimed.json'), 'utf8'), JSON.stringify(rig.fields()), 'the claim is untouched');
    assert.equal(fs.readFileSync(rig.file('request.json'), 'utf8'), 'r', 'the request copy is untouched');
  }));

/** Run `fn` with `fs.renameSync` replaced for a rename of `envelope.json`: `before(from, originalRename)` runs first. */
async function withRenameHook(before, fn) {
  const original = fs.renameSync;
  fs.renameSync = (from, to) => {
    if (String(from).endsWith(`${path.sep}envelope.json`)) before(from, original);
    return original(from, to);
  };
  try {
    await fn();
  } finally {
    fs.renameSync = original;
  }
}

test('the envelope vanishes between the check and the claim, without a claim: "envelope missing"', () =>
  withRig(async (rig) => {
    rig.envelope();
    const ask = fakeAsk();
    await withRenameHook((from) => fs.unlinkSync(from), async () => {
      const r = await hook(rig, { ask });
      assert.equal(r.context, refusalText(MESSAGES.missing));
    });
    assert.equal(ask.calls.length, 0);
    assert.deepEqual(rig.listing(), []);
  }));

test('the envelope vanishes between the check and the claim, claimed by another: "already claimed"', () =>
  withRig(async (rig) => {
    rig.envelope();
    const ask = fakeAsk();
    await withRenameHook((from, rename) => rename(from, rig.file('envelope.claimed.json')), async () => {
      const r = await hook(rig, { ask });
      assert.equal(r.context, refusalText(MESSAGES.alreadyClaimed));
    });
    assert.equal(ask.calls.length, 0);
    assert.deepEqual(rig.listing(), ['envelope.claimed.json']);
  }));

test('a second delivery during the run says "already claimed", removes nothing, the first run reads its request intact', () =>
  withRig(async (rig) => {
    rig.envelope();
    let second;
    let duringListing;
    let duringRequest;
    const ask = fakeAsk({
      during: async () => {
        second = await hook(rig, { ask: fakeAsk() });
        duringListing = rig.listing();
        // the request copy of the first run, read again right after the second delivery (not the bytes read before it)
        duringRequest = fs.readFileSync(rig.file('request.json'), 'utf8');
      },
    });
    const first = await hook(rig, { ask });
    assert.equal(duringRequest, JSON.stringify(validRequest({ tool: 'vibe' })));
    assert.equal(second.context, refusalText(MESSAGES.alreadyClaimed));
    assert.equal(second.calls.length, 0);
    assert.deepEqual(duringListing, ['answer.md', 'envelope.claimed.json', 'request.json']);
    assert.equal(ask.calls.length, 1);
    assert.equal(ask.calls.request.toString('utf8'), JSON.stringify(validRequest({ tool: 'vibe' })));
    assert.ok(first.context.startsWith('ModelQuorum handoff (Mistral Vibe on the host)\nstate: approved'), first.context);
  }));

test('after a finished run the same path again: "envelope missing", no second run, answer.md unchanged', () =>
  withRig(async (rig) => {
    rig.envelope();
    const ask = fakeAsk();
    await hook(rig, { ask });
    const before = fs.readFileSync(rig.file('answer.md'));
    const again = fakeAsk();
    const r = await hook(rig, { ask: again });
    assert.equal(r.context, refusalText(MESSAGES.missing));
    assert.equal(again.calls.length, 0);
    assert.ok(fs.readFileSync(rig.file('answer.md')).equals(before));
  }));

// ---------------------------------------------------------------------------------------------
// Step 5: the envelope

/** The hook on an envelope text or object; asserts no run and a cleaned folder; returns the context. */
async function refusedEnvelope(rig, content) {
  rig.envelope(content);
  const ask = fakeAsk();
  const r = await hook(rig, { ask });
  assert.equal(ask.calls.length, 0, 'no host call');
  assert.equal(rig.listing(), null, 'claimed and cleaned up');
  return r.context;
}

test('envelope: an unknown field is refused without the key text (marker in the key)', () =>
  withRig(async (rig) => {
    const context = await refusedEnvelope(rig, { ...rig.fields(), [`x_${MARKER}`]: 1 });
    assert.equal(context, refusalText(MESSAGES.unknownField));
    assert.ok(!context.includes(MARKER));
  }));

for (const [label, text] of [
  ['not JSON', 'not json'],
  ['a duplicate key', '{"format_version":1,"format_version":1}'],
  ['__proto__', '{"__proto__":{}}'],
  ['constructor', '{"constructor":1}'],
  ['a list', '[]'],
]) {
  test(`envelope: ${label} is refused as invalid`, () =>
    withRig(async (rig) => {
      assert.equal(await refusedEnvelope(rig, text), refusalText(MESSAGES.invalid));
    }));
}

const BAD_FIELDS = [
  ['format_version', undefined, 'missing'],
  ['format_version', 3, 'neither 1 nor 2'],
  ['format_version', 0, 'neither 1 nor 2, below'],
  ['format_version', '1', 'wrong type'],
  ['request_base64', undefined, 'missing'],
  ['request_base64', '', 'empty'],
  ['request_base64', '***', 'not base64'],
  ['request_base64', 'eyJ', 'not canonical'],
  ['root', undefined, 'missing'],
  ['root', '', 'empty'],
  ['root', 7, 'wrong type'],
  ['model', undefined, 'missing'],
  ['model', '', 'empty'],
  ['model', 'two words', 'isModelName fails'],
  ['max_turns', undefined, 'missing'],
  ['max_turns', 1.5, 'not whole'],
  ['max_turns', -1, 'negative'],
  ['max_turns', 0, 'zero'],
  ['max_turns', null, 'null'],
  ['max_turns', Number.MAX_SAFE_INTEGER + 1, 'above MAX_SAFE_INTEGER'],
  ['max_turns', '5', 'wrong type'],
  ['timeout_ms', undefined, 'missing'],
  ['timeout_ms', 1.5, 'not whole'],
  ['timeout_ms', -1, 'negative'],
  ['timeout_ms', 0, 'zero'],
  ['timeout_ms', null, 'null'],
  ['timeout_ms', 540001, 'above 540000'],
  ['thinking', 'two words', 'isThinkingLevel fails'],
  ['thinking', '', 'empty'],
  ['thinking', null, 'null'],
];
for (const [field, value, label] of BAD_FIELDS) {
  test(`envelope: ${field} ${label} is refused with the fixed field name`, () =>
    withRig(async (rig) => {
      const fields = rig.fields();
      if (value === undefined) delete fields[field];
      else fields[field] = value;
      assert.equal(await refusedEnvelope(rig, fields), refusalText(fieldMessage(field)));
    }));
}

test('envelope: an infinite turn or time limit is refused (1e400 in the text)', () =>
  withRig(async (rig) => {
    const text = JSON.stringify(rig.fields());
    assert.equal(await refusedEnvelope(rig, text.replace('"max_turns":20', '"max_turns":1e400')), refusalText(fieldMessage('max_turns')));
    assert.equal(await refusedEnvelope(rig, text.replace('"timeout_ms":540000', '"timeout_ms":1e400')), refusalText(fieldMessage('timeout_ms')));
  }));

test('envelope: max_turns exactly MAX_SAFE_INTEGER and timeout_ms exactly 540000 are allowed', () =>
  withRig(async (rig) => {
    rig.envelope(rig.fields({ max_turns: Number.MAX_SAFE_INTEGER, timeout_ms: 540000 }));
    const ask = fakeAsk();
    await hook(rig, { ask });
    assert.equal(ask.calls.length, 1);
    const args = ask.calls[0].args;
    assert.equal(args[args.indexOf('--max-turns') + 1], String(Number.MAX_SAFE_INTEGER));
    assert.equal(args[args.indexOf('--timeout-ms') + 1], '540000');
  }));

/** A Vibe request of exactly `size` bytes: the request object and spaces after it. */
function requestOfSize(size) {
  const text = JSON.stringify(validRequest({ tool: 'vibe' }));
  return Buffer.from(text + ' '.repeat(size - Buffer.byteLength(text)));
}

// The hook keeps its own copy of the request limit; these two tests hold it equal to MAX_REQUEST_BYTES.
test('envelope: exactly MAX_REQUEST_BYTES request bytes are allowed', () =>
  withRig(async (rig) => {
    rig.envelope(rig.fields({ request_base64: requestOfSize(MAX_REQUEST_BYTES).toString('base64') }));
    const ask = fakeAsk();
    await hook(rig, { ask });
    assert.equal(ask.calls.length, 1);
    assert.equal(ask.calls.request.length, MAX_REQUEST_BYTES);
  }));

test('envelope: MAX_REQUEST_BYTES + 1 request bytes are refused', () =>
  withRig(async (rig) => {
    assert.equal(await refusedEnvelope(rig, rig.fields({ request_base64: requestOfSize(MAX_REQUEST_BYTES + 1).toString('base64') })), refusalText(fieldMessage('request_base64')));
  }));

test('a request for tool codex is refused', () =>
  withRig(async (rig) => {
    const request = Buffer.from(JSON.stringify(validRequest({ tool: 'codex' }))).toString('base64');
    assert.equal(await refusedEnvelope(rig, rig.fields({ request_base64: request })), refusalText(fieldMessage('request_base64')));
  }));

test('an otherwise valid envelope whose request has the type plain_question is refused, no host call', () =>
  withRig(async (rig) => {
    const request = Buffer.from(JSON.stringify(validRequest({ tool: 'vibe', type: 'plain_question', paths: [] }))).toString('base64');
    assert.equal(await refusedEnvelope(rig, rig.fields({ request_base64: request })), refusalText(fieldMessage('request_base64')));
    // the same envelope with a second_opinion request runs once
    const control = Buffer.from(JSON.stringify(validRequest({ tool: 'vibe', type: 'second_opinion', paths: [] }))).toString('base64');
    rig.envelope(rig.fields({ request_base64: control }));
    const ask = fakeAsk();
    await hook(rig, { ask });
    assert.equal(ask.calls.length, 1);
  }));

for (const [label, rootOf] of [
  ['relative', () => 'ws'],
  ['equal to the working folder', (rig) => rig.cwd],
  ['outside the working folder', (rig) => path.join(rig.base, 'other')],
  ['containing the handoff folder', (rig) => rig.base],
  ['in the handoff folder', (rig) => path.join(rig.cwd, HANDOFF_FOLDER, 'review')],
  ['not resolved (a dot segment)', (rig) => `${rig.cwd}${path.sep}.${path.sep}ws`],
]) {
  test(`envelope: a root ${label} is refused`, () =>
    withRig(async (rig) => {
      assert.equal(await refusedEnvelope(rig, rig.fields({ root: rootOf(rig) })), refusalText(fieldMessage('root')));
    }));
}

test('envelope: a root below .MODELQUORUM-HANDOFF is refused on Windows', { skip: process.platform === 'win32' ? false : 'Windows path rule' }, () =>
  withRig(async (rig) => {
    assert.equal(await refusedEnvelope(rig, rig.fields({ root: path.join(rig.cwd, '.MODELQUORUM-HANDOFF', 'review') })), refusalText(fieldMessage('root')));
  }));

test('envelope: checkEnvelope accepts the good envelope and gives the request bytes', () =>
  withRig(async (rig) => {
    const checked = checkEnvelope(Buffer.from(JSON.stringify(rig.fields({ thinking: 'high' }))), rig.cwd);
    assert.equal(checked.ok, true);
    assert.equal(checked.request.toString('utf8'), JSON.stringify(validRequest({ tool: 'vibe' })));
    assert.equal(checked.thinking, 'high');
  }));

// ---------------------------------------------------------------------------------------------
// Steps 6 and 7: request copy, the fixed command

test('the entry is resolved from the place of the hook file, and it is the entry of this repository', () =>
  withRig(async (rig) => {
    const expected = path.resolve(here, '..', 'scripts', 'modelquorum.mjs');
    assert.equal(entryOf(), expected);
    assert.equal(entryOf(HOOK_FILE), expected);
    assert.ok(fs.statSync(expected).isFile());
    rig.envelope();
    const ask = fakeAsk();
    await hook(rig, { ask });
    assert.equal(ask.calls[0].args[0], expected, 'the default entry reaches the start of ask');
  }));

test('the fixed command: node, the entry, ask, every option exactly once, from the envelope only', () =>
  withRig(async (rig) => {
    rig.envelope(rig.fields({ thinking: 'high', max_turns: 7, timeout_ms: 1000 }));
    const ask = fakeAsk();
    await hook(rig, { ask, entry: 'ENTRY' });
    const [call] = ask.calls;
    assert.equal(call.command, process.execPath);
    assert.equal(call.cwd, rig.cwd);
    assert.equal(call.timeoutMs, 1000 + 30000);
    assert.deepEqual(call.args, ['ENTRY', 'ask', '--request', rig.file('request.json'), '--root', rig.root, '--answer', rig.file('answer.md'), '--json', '--model', MODEL, '--thinking', 'high', '--max-turns', '7', '--timeout-ms', '1000']);
    const options = call.args.filter((arg) => arg.startsWith('--'));
    assert.equal(new Set(options).size, options.length, 'every option once');
  }));

test('a failed write of request.json cleans up and runs nothing, no .tmp left', () =>
  withRig(async (rig) => {
    rig.envelope();
    const ask = fakeAsk();
    const r = await hook(rig, { ask, requestWrite: () => 0 });
    assert.equal(r.context, refusalText(MESSAGES.requestWrite));
    assert.equal(ask.calls.length, 0);
    assert.equal(rig.listing(), null);
  }));

// ---------------------------------------------------------------------------------------------
// Steps 8 to 10: the context and the cleanup

test('approved: the context holds only the formatted fields, no guest text; only answer.md stays', () =>
  withRig(async (rig) => {
    rig.envelope();
    const r = await hook(rig);
    assert.equal(r.context, [
      'ModelQuorum handoff (Mistral Vibe on the host)',
      'state: approved',
      'verdict: APPROVED',
      'exit code: 0',
      'proof: accepted',
      'findings: MUST 1, SHOULD 0, MAY 2',
      `answer file: ${HANDOFF_FOLDER}/${ID}/answer.md`,
      'statistics: started_at 2026-11-30T10:00:00.000Z; model reported-model; thinking_requested high; thinking_effective not reported; call_duration_ms 1234; input_tokens 100; output_tokens 20; cached_input_tokens 30; tool_version 3.1.5',
    ].join('\n'));
    assert.ok(!r.output.includes(MARKER), 'no guest text');
    assert.deepEqual(rig.listing(), ['answer.md']);
  }));

test('revise with exit code 10 is read with its verdict', () =>
  withRig(async (rig) => {
    rig.envelope();
    const r = await hook(rig, { ask: fakeAsk({ json: askJson({ state: 'revise', exit_code: 10, verdict: 'REVISE' }), exitCode: 10 }) });
    assert.ok(r.context.includes('state: revise\nverdict: REVISE\nexit code: 10\nproof: accepted\nfindings: MUST 1, SHOULD 0, MAY 2'), r.context);
  }));

test('no_answer without an answer file: no verdict, no findings, no answer path', () =>
  withRig(async (rig) => {
    rig.envelope();
    const json = askJson({ state: 'no_answer', exit_code: 11, verdict: null, session_id: null, answer_file: 'none' });
    const r = await hook(rig, { ask: fakeAsk({ json, exitCode: 11, answer: null }) });
    assert.ok(r.context.includes('state: no_answer\nverdict: none\nexit code: 11\nproof: not accepted\nfindings: not reported\nstatistics: '), r.context);
    assert.ok(!r.context.includes('answer file'));
    assert.ok(r.context.includes(`tool_version ${NOT_REPORTED}`));
    assert.equal(rig.listing(), null);
  }));

test('no_answer with an accepted proof and a written answer names the answer file', () =>
  withRig(async (rig) => {
    rig.envelope();
    const json = askJson({ state: 'no_answer', exit_code: 11, verdict: null, answer_file: 'written' });
    const r = await hook(rig, { ask: fakeAsk({ json, exitCode: 11 }) });
    assert.ok(r.context.includes('state: no_answer\nverdict: none\nexit code: 11\nproof: accepted\nfindings: not reported\n'), r.context);
    assert.ok(r.context.includes(`answer file: ${HANDOFF_FOLDER}/${ID}/answer.md`));
    assert.ok(r.context.includes('tool_version 3.1.5'));
    assert.deepEqual(rig.listing(), ['answer.md']);
  }));

test('a usage error of ask (no JSON) gives a fixed message and cleans up', () =>
  withRig(async (rig) => {
    rig.envelope();
    const r = await hook(rig, { ask: fakeAsk({ stdout: 'usage: modelquorum ask ...\nusage error: --model: value missing\n', exitCode: 2, answer: null }) });
    assert.equal(r.context, refusalText(`${MESSAGES.noResult}; exit code 2`));
    assert.equal(rig.listing(), null);
  }));

test('a JSON object of ask with the state answered is no result of the hook, as before (the hook never runs a plain_question request)', () =>
  withRig(async (rig) => {
    rig.envelope();
    const r = await hook(rig, { ask: fakeAsk({ json: askJson({ state: 'answered', exit_code: 16, verdict: null, findings: null }), exitCode: 16 }) });
    assert.equal(r.context, refusalText(`${MESSAGES.noResult}; exit code 16`));
    assert.equal(rig.listing(), null);
  }));

test('error with a formally complete, rejected proof: version not reported', () =>
  withRig(async (rig) => {
    rig.envelope();
    const json = askJson({ state: 'error', exit_code: 12, verdict: null, session_id: null, answer_file: 'none' });
    const r = await hook(rig, { ask: fakeAsk({ json, exitCode: 12, answer: null }) });
    assert.ok(r.context.includes('state: error\nverdict: none\nexit code: 12\nproof: not accepted'), r.context);
    assert.ok(r.context.includes(`tool_version ${NOT_REPORTED}`));
  }));

test('answer_file error with a partial answer: the partial answer is removed', () =>
  withRig(async (rig) => {
    rig.envelope();
    const json = askJson({ answer_file: 'error' });
    const r = await hook(rig, { ask: fakeAsk({ json, answer: 'partial' }) });
    assert.ok(!r.context.includes('answer file'));
    assert.equal(rig.listing(), null);
  }));

test('statistics only of the expected type, otherwise not reported', () =>
  withRig(async (rig) => {
    rig.envelope();
    const json = askJson();
    json.run.started_at = { state: 'observed', value: `2026 ${MARKER}` };
    json.run.model_reported = { state: 'observed', value: `model with ${MARKER}` };
    json.run.thinking_requested = { state: 'observed', value: 'two words' };
    json.run.call_duration_ms = { state: 'observed', value: -1 };
    json.run.input_tokens = { state: 'observed', value: '100' };
    json.run.output_tokens = { state: 'observed', value: 1.5 };
    json.run.cached_input_tokens = { state: 'not_observed', value: 30 };
    json.proof.version = `3.1.5 ${MARKER}`;
    const r = await hook(rig, { ask: fakeAsk({ json }) });
    const statistics = r.context.split('\n').find((line) => line.startsWith('statistics: '));
    assert.equal(statistics, `statistics: ${['started_at', 'model', 'thinking_requested', 'thinking_effective', 'call_duration_ms', 'input_tokens', 'output_tokens', 'cached_input_tokens', 'tool_version'].map((key) => `${key} ${NOT_REPORTED}`).join('; ')}`);
    assert.ok(!r.output.includes(MARKER));
  }));

test('the model is the reported one; not observed gives not reported although a model was requested', () =>
  withRig(async (rig) => {
    rig.envelope();
    const json = askJson();
    const first = await hook(rig, { ask: fakeAsk({ json }) });
    assert.ok(first.context.includes('; model reported-model;'), first.context);
    assert.ok(!first.context.includes('requested-alias'));
    rig.envelope();
    fs.rmSync(rig.file('answer.md'));
    json.run.model_reported = { state: 'not_observed', value: null };
    const second = await hook(rig, { ask: fakeAsk({ json }) });
    assert.ok(second.context.includes(`; model ${NOT_REPORTED};`), second.context);
    assert.ok(!second.context.includes('requested-alias'));
  }));

test('a start failure and a time out clean up and say so', () =>
  withRig(async (rig) => {
    for (const [result, message] of [[{ started: false, timedOut: false, exitCode: null, stdout: null }, MESSAGES.startFailed], [{ started: true, timedOut: true, exitCode: null, stdout: null }, MESSAGES.timedOut]]) {
      rig.envelope();
      const r = await hook(rig, { ask: fakeAsk({ result }) });
      assert.equal(r.context, refusalText(message));
      assert.equal(rig.listing(), null);
    }
  }));

test('a start that throws is a start failure and cleans up', () =>
  withRig(async (rig) => {
    rig.envelope();
    const r = await hook(rig, { ask: async () => { throw new Error('spawn'); } });
    assert.equal(r.context, refusalText(MESSAGES.startFailed));
    assert.equal(rig.listing(), null);
  }));

// ---------------------------------------------------------------------------------------------
// The plugin points to the one hook file, no copy

test('the plugin hooks name the one hook file through PLUGIN_ROOT, synchronously, 600 seconds; version and marketplace match', () => {
  const repo = path.resolve(here, '..');
  const read = (relative) => JSON.parse(fs.readFileSync(path.join(repo, relative), 'utf8'));
  const hooks = read('hooks/hooks.json');
  assert.deepEqual(Object.keys(hooks.hooks), ['PostToolUse']);
  const [group] = hooks.hooks.PostToolUse;
  assert.equal(group.matcher, 'Bash');
  assert.deepEqual(group.hooks, [{ type: 'command', command: 'node "${PLUGIN_ROOT}/tools/codex/hooks/posttool-vibe-handoff-run.mjs"', timeout: 600, statusMessage: 'posttool-vibe-handoff-run', async: false }]);
  assert.ok(fs.statSync(path.join(repo, 'tools', 'codex', 'hooks', 'posttool-vibe-handoff-run.mjs')).isFile());
  assert.deepEqual(fs.readdirSync(path.join(repo, 'hooks')), ['hooks.json'], 'no copy of the hook file next to the plugin hooks');
  const plugin = read('.codex-plugin/plugin.json');
  assert.equal(plugin.version, read('package.json').version, 'the version of package.json is the single source');
  const market = read('.agents/plugins/marketplace.json');
  assert.equal(market.plugins.length, 1);
  assert.equal(market.plugins[0].name, plugin.name);
  assert.deepEqual(market.plugins[0].source, { source: 'local', path: './' });
  // `.agents/skills` is refused in a root; the marketplace folder is `.agents/plugins`
  assert.equal(fs.existsSync(path.join(repo, '.agents', 'skills')), false);
});

// ---------------------------------------------------------------------------------------------
// Round trip and the real start

test('round trip: the envelope of ask --handoff goes unchanged to the hook and is accepted', () =>
  withRig(async (rig) => {
    const requestFile = path.join(rig.base, 'request.json');
    const requestText = JSON.stringify(validRequest({ tool: 'vibe' }));
    fs.writeFileSync(requestFile, requestText);
    const lines = [];
    const exit = await runAsk({ args: ['--request', requestFile, '--root', rig.root, '--model', MODEL, '--thinking', 'high', '--handoff'], callPaths: {}, env: {}, print: (line) => lines.push(line), cwd: rig.cwd, platform: 'win32' });
    assert.equal(exit, 0, lines.join('\n'));
    const ask = fakeAsk();
    const r = await runHandoffHook({ input: eventBytes(rig, { output: `${lines[0]}\n` }), platform: 'win32', startAsk: ask });
    assert.equal(ask.calls.length, 1, r);
    assert.equal(ask.calls.request.toString('utf8'), requestText);
    const args = ask.calls[0].args;
    assert.equal(args[args.indexOf('--root') + 1], rig.root);
    assert.equal(args[args.indexOf('--thinking') + 1], 'high');
  }));

test('the real start runs the entry without a shell and reads its JSON', () =>
  withRig(async (rig) => {
    // A valid model name with a shell metacharacter: the stand-in answers only when it gets the name
    // unchanged, which a start through a shell would not deliver.
    rig.envelope(rig.fields({ model: 'stand-in&literal' }));
    const r = await runHandoffHook({ input: eventBytes(rig), platform: 'win32', entry: ASK_STAND_IN });
    const context = JSON.parse(r).hookSpecificOutput.additionalContext;
    assert.ok(context.includes('state: approved\nverdict: APPROVED\nexit code: 0\nproof: accepted'), context);
    assert.deepEqual(rig.listing(), ['answer.md']);
    assert.equal(fs.readFileSync(rig.file('answer.md'), 'utf8'), 'answer text');
  }));

test('the real start ends a run that does not end in time', () =>
  withRig(async (rig) => {
    const result = await startAskProcess({ command: process.execPath, args: [ASK_STAND_IN, 'ask', '--model', 'stand-in-sleep'], cwd: rig.cwd, timeoutMs: 300 });
    assert.equal(result.started, true);
    assert.equal(result.timedOut, true);
  }));

test('the hook file as a program ends with 0 and prints nothing for a foreign command', () =>
  withRig(async (rig) => {
    const run = spawnSync(process.execPath, [HOOK_FILE], { input: eventBytes(rig, { command: 'git status' }), encoding: 'utf8' });
    assert.equal(run.status, 0);
    assert.equal(run.stdout, '');
  }));

test('the hook file as a program prints the context of a refusal and ends with 0', { skip: process.platform === 'win32' ? false : 'the hook acts on Windows only' }, () =>
  withRig(async (rig) => {
    const run = spawnSync(process.execPath, [HOOK_FILE], { input: eventBytes(rig), encoding: 'utf8' });
    assert.equal(run.status, 0);
    assert.equal(JSON.parse(run.stdout).hookSpecificOutput.additionalContext, refusalText(MESSAGES.missing));
  }));
