// Contract tests for Codex: B1, C4, C5, C8 against the synthetic example in tests/fixtures/codex/
// (the output of a run and the session file of the same thread; called "the recording" here, it is
// not a recorded run), and the check of the effective boundary of the run. The tests derive
// variants from this example to exercise individual conditions; some are named "derived". No tool
// is started.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { PROOF_FIELDS, RESULT_STATES } from '../protocol/contract.mjs';
import { evaluateCodexRun, mapProof, parseCodexEvents } from '../tools/codex/proof.mjs';
import { checkBoundary, evaluateProbeRun, finalMessageOf } from '../tools/codex/proof.mjs';
import { readRound, readSessionLines } from '../tools/codex/session.mjs';
import {
  FIXTURE_ANSWER,
  FIXTURE_MODEL,
  FIXTURE_THREAD_ID,
  FIXTURE_VERSION,
  OUTSIDE_ANSWER_PATH,
  OUTSIDE_EVENTS_PATH,
  OUTSIDE_ROLLOUT_PATH,
  ROLLOUT_PATH,
  EVENTS_PATH,
  ANSWER_PATH,
  deriveEvents,
  loadEvents,
  loadRollout,
  materialize,
  toLines,
  withFinalMessage,
} from './codex-helpers.mjs';
import fs from 'node:fs';

const WORK = path.resolve(os.tmpdir(), 'mq-dummy-work');
const HOME = path.resolve(os.tmpdir(), 'mq-dummy-home');
const HELPER = path.join(HOME, 'tmp');

/** The lines of the session file of the recording for the dummy folders, optionally changed. */
/** The request text the call wrote to stdin, as the user entry of the round carries it. */
const REQUEST = `Review the files listed below.\nCall reference: ${'0'.repeat(31)}1 (it needs no answer).\n`;

function sessionLines(mutate) {
  const lines = materialize(loadRollout(), { work: WORK, codexHome: HOME, request: REQUEST });
  if (mutate) mutate(lines);
  return lines;
}
const kind = (lines, type) => lines.find((line) => line.type === type);

/**
 * The wall clock window of the example run as the caller would have measured it around the process:
 * the round of the verdict example runs from 1791966070 to 1791966079 (seconds, `task_complete`).
 */
const RECORDED_WINDOW = Object.freeze({ startedMs: 1791966070200, endedMs: 1791966079400 });
const context = (lines) => kind(lines, 'turn_context').payload;
const withoutKind = (type) => (lines) => {
  lines.splice(lines.findIndex((line) => line.type === type), 1);
};

/**
 * One evaluation. `events` and `rollout` are mutators of the derived variants; `text` replaces the
 * session file text, `stdout` the output text. The spy `calls` lists the thread ids asked for.
 */
function run(options = {}) {
  const { events, rollout, text, stdout, readSession, roots = [WORK], helperRoots = [HELPER], resumedSession, priorSession } = options;
  const stdoutValid = Object.hasOwn(options, 'stdoutValid') ? options.stdoutValid : true;
  const stdoutComplete = Object.hasOwn(options, 'stdoutComplete') ? options.stdoutComplete : true;
  const window = Object.hasOwn(options, 'window') ? options.window : RECORDED_WINDOW;
  const requestText = Object.hasOwn(options, 'requestText') ? options.requestText : REQUEST;
  // An explicit `undefined` is a value here: a missing answer or exit code is a case to test.
  const answer = Object.hasOwn(options, 'answer') ? options.answer : FIXTURE_ANSWER;
  const exitCode = Object.hasOwn(options, 'exitCode') ? options.exitCode : 0;
  const calls = [];
  // The answer file of a run holds its final message: a test that gives its own text answer gives
  // it to the output as well, unless it changes the output itself.
  const synced = (list) => (typeof answer === 'string' && answer.trim() !== '' && !Object.hasOwn(options, 'unsynced') ? withFinalMessage(list, answer) : list);
  const output = stdout ?? toLines(synced(deriveEvents(events ?? (() => {}))));
  const fileText = text ?? toLines(sessionLines(rollout));
  const result = evaluateCodexRun({
    stdout: output,
    stdoutValid,
    stdoutComplete,
    answer,
    exitCode,
    roots,
    helperRoots,
    resumedSession,
    priorSession,
    window,
    requestText,
    readSession:
      readSession ??
      ((threadId) => {
        calls.push(threadId);
        return { ok: true, text: fileText };
      }),
  });
  return { ...result, calls };
}

const eventOf = (events, type) => events.find((event) => event.type === type);

test('fixture guard: the recording is the measured shape', () => {
  const events = loadEvents();
  assert.equal(events[0].type, 'thread.started');
  assert.equal(events[0].thread_id, FIXTURE_THREAD_ID);
  const warning = events[1];
  assert.equal(warning.type, 'item.completed');
  assert.equal(warning.item.type, 'error');
  assert.ok(warning.item.message.includes('prefer_mxc'));
  assert.equal(events.filter((event) => event.type === 'turn.completed').length, 1);
  assert.ok(FIXTURE_ANSWER.endsWith('\nVERDICT: APPROVED'));
  const lines = loadRollout();
  assert.equal(kind(lines, 'session_meta').payload.cli_version, FIXTURE_VERSION);
  assert.equal(context(lines).model, FIXTURE_MODEL);
  assert.equal(context(lines).active_permission_profile.id, 'mqguest');
});

test('B1: the example output gives a complete proof record and approved', () => {
  const result = run();
  assert.equal(result.state, 'approved');
  assert.equal(result.exit, RESULT_STATES.approved);
  assert.equal(result.verdict, 'APPROVED');
  assert.deepEqual(Object.keys(result.proof).sort(), [...PROOF_FIELDS].sort());
  assert.deepEqual(result.calls, [FIXTURE_THREAD_ID], 'the session file is asked for once, by the thread id of the run');
});

test('B1: proof mapping field by field, from the output and the session file of the recording', () => {
  const { proof } = run();
  assert.equal(proof.tool, 'codex');
  assert.equal(proof.version, FIXTURE_VERSION);
  assert.equal(proof.model, FIXTURE_MODEL);
  assert.equal(proof.duration_ms, 8352);
  assert.deepEqual(proof.usage, { input_tokens: 41236, output_tokens: 64 });
  assert.equal(proof.is_error, false);
  assert.equal(proof.exit_code, 0);
  assert.equal(proof.session_id, FIXTURE_THREAD_ID);
  assert.equal(proof.abort_reason, null);
});

test('mapping: the model comes from the session file, not from the answer text', () => {
  const result = run({ answer: `The model that answered is "fake-model-from-text".\n\nVERDICT: APPROVED` });
  assert.equal(result.proof.model, FIXTURE_MODEL);
});

test('mapping: the token counts come from the output, not from the token records of the session file', () => {
  const { proof } = run({
    rollout: (lines) => {
      for (const line of lines) {
        if (line.type === 'token_usage_record') line.payload.usage = { input_tokens: 1, output_tokens: 1 };
      }
    },
  });
  assert.deepEqual(proof.usage, { input_tokens: 41236, output_tokens: 64 });
});

test('mapping: only the two token counts of the protocol are carried', () => {
  assert.deepEqual(Object.keys(run().proof.usage), ['input_tokens', 'output_tokens']);
});

test('mapping: the version comes from the session meta line of this thread, not from another thread', () => {
  const other = run({
    rollout: (lines) => {
      kind(lines, 'session_meta').payload.id = '00000000-0000-4000-8000-0000000000ff';
    },
  });
  assert.equal(other.state, 'no_answer');
  assert.equal(other.reason, 'proof field "version" missing');
});

test('mapping: two different versions in the session file leave no version, no_answer', () => {
  const result = run({
    rollout: (lines) => {
      const second = JSON.parse(JSON.stringify(kind(lines, 'session_meta')));
      second.payload.cli_version = '0.0.0-other';
      lines.push(second);
    },
  });
  assert.equal(result.state, 'no_answer');
  assert.equal(result.reason, 'proof field "version" missing');
  const same = run({
    rollout: (lines) => {
      lines.push(JSON.parse(JSON.stringify(kind(lines, 'session_meta'))));
    },
  });
  assert.equal(same.state, 'approved');
});

const NOT_ONE_ROUND = 'the session file does not show one complete round of this run';

test('mapping: a fresh thread whose session file shows a second turn is not one round of this run, no_answer', () => {
  // A second turn context after the round, with another model or the same one: neither model is taken.
  for (const model of ['another-model', FIXTURE_MODEL]) {
    const result = run({
      rollout: (lines) => {
        const second = JSON.parse(JSON.stringify(kind(lines, 'turn_context')));
        second.payload.model = model;
        lines.push(second);
      },
    });
    assert.equal(result.state, 'no_answer', model);
    assert.equal(result.reason, NOT_ONE_ROUND, model);
    assert.ok(!Object.hasOwn(result.proof, 'model'), model);
  }
});

test('mapping: a fresh thread with a second finished turn is not one round, no model time is taken from either', () => {
  const result = run({
    rollout: (lines) => {
      lines.push({ type: 'event_msg', payload: { type: 'task_complete', duration_ms: 123 } });
    },
  });
  assert.equal(result.state, 'no_answer');
  assert.equal(result.reason, NOT_ONE_ROUND);
  assert.ok(!Object.hasOwn(result.proof, 'duration_ms'));
});

test('mapping: the one warning about the feature switch is no error, found by the name in its text', () => {
  const events = loadEvents();
  assert.equal(events[1].item.type, 'error');
  assert.equal(run().proof.is_error, false);
  // The same run without the warning is no different.
  const quiet = run({ events: (list) => list.splice(1, 1) });
  assert.equal(quiet.state, 'approved');
  assert.equal(quiet.proof.is_error, false);
});

test('mapping: every other error item sets the error flag, also one without a message', () => {
  for (const [name, item] of [
    ['another message', { id: 'item_9', type: 'error', message: 'Something else failed.' }],
    ['no message', { id: 'item_9', type: 'error' }],
    ['a message that is not text', { id: 'item_9', type: 'error', message: 5 }],
  ]) {
    const result = run({ events: (list) => list.splice(2, 0, { type: 'item.completed', item }) });
    assert.equal(result.state, 'error', name);
    assert.equal(result.reason, 'proof record: error flag is set', name);
    assert.equal(result.proof.is_error, true, name);
  }
});

test('mapping: a single error item whose text does not name the feature switch is an error, not the warning', () => {
  // The one tolerated warning is found by the name of the feature in its text, not by being the first.
  const result = run({ events: (list) => { list[1].item.message = 'Something else failed.'; } });
  assert.equal(result.state, 'error');
  assert.equal(result.reason, 'proof record: error flag is set');
  assert.equal(result.proof.is_error, true);
});

test('mapping: a second warning about the feature switch is an error', () => {
  const result = run({ events: (list) => list.splice(2, 0, JSON.parse(JSON.stringify(list[1]))) });
  assert.equal(result.state, 'error');
  assert.equal(result.reason, 'proof record: error flag is set');
});

test('mapping: a turn.failed event and an error event set the error flag, never approved', () => {
  for (const event of [{ type: 'turn.failed', error: { message: 'x' } }, { type: 'error', message: 'x' }]) {
    const result = run({ events: (list) => list.splice(list.length - 1, 0, event) });
    assert.equal(result.state, 'error', event.type);
    assert.equal(result.reason, 'proof record: error flag is set', event.type);
    assert.notEqual(result.state, 'approved');
  }
});

test('mapping: a run without a finished turn has no token counts and is cut short, no_answer', () => {
  const result = run({ events: (list) => list.pop() });
  assert.equal(result.state, 'no_answer');
  assert.equal(result.reason, 'proof field "usage" missing');
  assert.equal(result.proof.abort_reason, 'turn did not complete');
});

test('mapping: two finished turns in one output are not one run, no_answer', () => {
  const result = run({ events: (list) => list.push(JSON.parse(JSON.stringify(eventOf(list, 'turn.completed')))) });
  assert.equal(result.state, 'no_answer');
  assert.equal(result.reason, 'proof field "usage" missing');
  assert.equal(result.proof.abort_reason, 'more than one turn completed');
});

test('mapping: the thread id must be there once and a plain identifier', () => {
  const missing = run({ events: (list) => list.shift() });
  assert.equal(missing.state, 'no_answer');
  assert.equal(missing.reason, 'thread id missing or not a plain identifier');
  assert.deepEqual(missing.calls, [], 'no session file is looked for');
  const twice = run({ events: (list) => list.push({ type: 'thread.started', thread_id: '00000000-0000-4000-8000-0000000000aa' }) });
  assert.equal(twice.reason, 'thread id missing or not a plain identifier');
  for (const bad of ['../x', 'a/b', 'a\\b', '', '-x', 5, null]) {
    const result = run({ events: (list) => { list[0].thread_id = bad; } });
    assert.equal(result.state, 'no_answer', String(bad));
    assert.equal(result.reason, 'thread id missing or not a plain identifier', String(bad));
    assert.deepEqual(result.calls, [], String(bad));
  }
});

test('mapping: parseCodexEvents reads JSON lines and nothing else', () => {
  assert.equal(parseCodexEvents(toLines(loadEvents())).length, loadEvents().length);
  assert.equal(parseCodexEvents(`${toLines(loadEvents())}\n\n`).length, loadEvents().length, 'blank lines are skipped');
  assert.equal(parseCodexEvents(toLines(loadEvents()).replaceAll('\n', '\r\n')).length, loadEvents().length, 'CRLF lines');
  assert.equal(parseCodexEvents('VERDICT: APPROVED'), null);
  assert.equal(parseCodexEvents(''), null);
  assert.equal(parseCodexEvents('\n\n'), null);
  assert.equal(parseCodexEvents('[1,2]'), null);
  assert.equal(parseCodexEvents('5'), null);
  assert.equal(parseCodexEvents('{"a":1,"a":2}'), null);
  assert.equal(parseCodexEvents('{"constructor":1}'), null);
  assert.equal(parseCodexEvents('{"type":"turn.started"}\nnot json\n'), null);
  assert.equal(parseCodexEvents(undefined), null);
  assert.equal(parseCodexEvents(5), null);
});

// C4: the recording with a valid last line; each variant leaves exactly one proof field missing.
// `tool` is set by the recipe and `exit_code` comes from the run, so neither is a field of the
// evidence; `exit_code` has its own variant below.
const C4_VARIANTS = [
  ['derived: session meta line removed (version missing)', { rollout: withoutKind('session_meta') }, 'version'],
  ['derived: model removed from the turn context', { rollout: (lines) => { delete context(lines).model; } }, 'model'],
  ['derived: task_complete line removed (duration_ms missing, the round is not complete)', { rollout: (lines) => lines.splice(lines.findIndex((line) => line.payload.type === 'task_complete'), 1) }, 'one complete round'],
  ['derived: usage removed from turn.completed', { events: (list) => { delete eventOf(list, 'turn.completed').usage; } }, 'usage'],
  ['derived: usage.input_tokens removed', { events: (list) => { delete eventOf(list, 'turn.completed').usage.input_tokens; } }, 'usage.input_tokens'],
  ['derived: usage.output_tokens removed', { events: (list) => { delete eventOf(list, 'turn.completed').usage.output_tokens; } }, 'usage.output_tokens'],
  ['derived: thread.started removed (session_id missing)', { events: (list) => list.shift() }, 'thread id'],
  ['derived: turn.completed removed (usage and abort_reason)', { events: (list) => list.pop() }, 'usage'],
];

for (const [name, change, field] of C4_VARIANTS) {
  test(`C4 ${name}: no_answer although the last line is a valid VERDICT: APPROVED`, () => {
    assert.ok(FIXTURE_ANSWER.endsWith('\nVERDICT: APPROVED'));
    const result = run(change);
    assert.equal(result.state, 'no_answer');
    assert.equal(result.exit, RESULT_STATES.no_answer);
    assert.equal(result.verdict, null);
    assert.ok(result.reason.includes(field), `reason names ${field}: ${result.reason}`);
  });
}

test('C4 exit code missing in the run metadata: no_answer', () => {
  const result = run({ exitCode: undefined });
  assert.equal(result.state, 'no_answer');
  assert.equal(result.reason, 'exit code missing');
});

// C5: the recording with its unchanged final line; each variant makes exactly one change.
const C5_VARIANTS = [
  ['derived: non-zero exit code', { exitCode: 1 }, 'error', 'non-zero exit code 1'],
  ['derived: a turn.failed event', { events: (list) => list.splice(list.length - 1, 0, { type: 'turn.failed', error: { message: 'x' } }) }, 'error', 'proof record: error flag is set'],
  ['derived: model empty', { rollout: (lines) => { context(lines).model = ''; } }, 'no_answer', 'proof field "model" must not be empty'],
  ['derived: model not text', { rollout: (lines) => { context(lines).model = 5; } }, 'no_answer', 'proof field "model" missing'],
  ['derived: duration_ms zero', { rollout: (lines) => { kind(lines, 'event_msg').payload.duration_ms = 0; } }, 'no_answer', 'proof field "duration_ms"'],
  ['derived: duration_ms not a number', { rollout: (lines) => { kind(lines, 'event_msg').payload.duration_ms = '8352'; } }, 'no_answer', 'proof field "duration_ms"'],
  ['derived: version empty', { rollout: (lines) => { kind(lines, 'session_meta').payload.cli_version = ''; } }, 'no_answer', 'proof field "version" must not be empty'],
  ['derived: usage count negative', { events: (list) => { eventOf(list, 'turn.completed').usage.output_tokens = -1; } }, 'no_answer', 'proof field "usage.output_tokens"'],
  ['derived: usage not an object', { events: (list) => { eventOf(list, 'turn.completed').usage = 5; } }, 'no_answer', 'proof field "usage" must be an object'],
];

for (const [name, change, state, reason] of C5_VARIANTS) {
  test(`C5 ${name}: ${state}, never approved`, () => {
    const result = run(change);
    assert.equal(result.state, state);
    assert.equal(result.exit, RESULT_STATES[state]);
    assert.notEqual(result.state, 'approved');
    assert.ok(result.reason.includes(reason), `reason "${reason}" in: ${result.reason}`);
  });
}

test('C8: the proof values only in the answer text and no run metadata: no_answer', () => {
  const text = `model: ${FIXTURE_MODEL}, is_error: false, duration_ms: 8352, exit_code: 0,\nsession_id: s-1, usage: {input_tokens: 4, output_tokens: 12}, abort_reason: null\n\nVERDICT: APPROVED`;
  const result = run({ stdout: '{"type":"turn.started"}\n', answer: text });
  assert.equal(result.state, 'no_answer');
  assert.equal(result.reason, 'thread id missing or not a plain identifier');
});

test('C8: the recording without its session file but with proof values in the answer text: no_answer', () => {
  const answer = `model: ${FIXTURE_MODEL}, version: ${FIXTURE_VERSION}, duration_ms: 8352\n\nVERDICT: APPROVED`;
  const result = run({ answer, readSession: () => ({ ok: false, reason: 'session file not found' }) });
  assert.equal(result.state, 'no_answer');
  assert.equal(result.reason, 'session file not found');
});

test('C8: a plain text output with no JSON at all: no_answer, proof record missing', () => {
  const result = run({ stdout: 'model: x, is_error: false\nVERDICT: APPROVED' });
  assert.equal(result.state, 'no_answer');
  assert.equal(result.reason, 'proof record missing');
  assert.equal(result.proof, undefined);
  assert.deepEqual(result.calls, []);
});

test('an unreadable output with a non-zero exit code is error, not no_answer', () => {
  const result = run({ stdout: 'not json', exitCode: 2 });
  assert.equal(result.state, 'error');
  assert.equal(result.reason, 'non-zero exit code 2');
});

test('an empty answer, an answer without a verdict line and a missing answer are no_answer', () => {
  for (const [name, answer, reason] of [
    ['empty', '', 'answer is empty'],
    ['blank lines', '\n\n', 'answer is empty'],
    ['missing', undefined, 'answer is empty'],
    ['null', null, 'answer is empty'],
    ['no verdict line', 'All fine.', 'no verdict line'],
  ]) {
    const result = run({ answer });
    assert.equal(result.state, 'no_answer', name);
    assert.equal(result.reason, reason, name);
  }
});

test('the answer may be bytes, a byte order mark is refused', () => {
  assert.equal(run({ answer: new TextEncoder().encode(FIXTURE_ANSWER) }).state, 'approved');
  const result = run({ answer: new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode(FIXTURE_ANSWER)]) });
  assert.equal(result.state, 'no_answer');
});

test('the verdict REVISE and the findings come from the answer', () => {
  const answer = 'FINDING: F1 | MUST | a.txt | line:1 | The word is wrong.\nVERDICT: REVISE';
  const result = run({ answer });
  assert.equal(result.state, 'revise');
  assert.equal(result.exit, RESULT_STATES.revise);
  assert.equal(result.findings.items.length, 1);
});

test('the checks do not throw on bad input', () => {
  for (const bad of [undefined, null, 5, {}, []]) {
    assert.doesNotThrow(() => evaluateCodexRun(bad));
    assert.doesNotThrow(() => mapProof(bad, bad, bad));
  }
  assert.equal(evaluateCodexRun(undefined).state, 'no_answer');
  assert.equal(mapProof([], undefined, undefined).tool, 'codex');
});

test('a read function that throws is error, never approved', () => {
  const result = run({ readSession: () => { throw new Error('boom'); } });
  assert.equal(result.state, 'error');
  assert.equal(result.reason, 'answer check failed unexpectedly');
});

// ---------------------------------------------------------------------------------------------
// The session file is the evidence: without it there is no verdict

test('a session file that cannot be found is no_answer, also with a valid approved answer', () => {
  const result = run({ readSession: () => ({ ok: false, reason: 'session file not found' }) });
  assert.equal(result.state, 'no_answer');
  assert.equal(result.reason, 'session file not found');
  assert.equal(result.verdict, null);
  assert.equal(Object.hasOwn(result.proof, 'version'), false);
});

test('the reason of a failed session read is passed on, an unusable reason gets the default', () => {
  assert.equal(run({ readSession: () => ({ ok: false, reason: 'more than one session file for the thread' }) }).reason, 'more than one session file for the thread');
  assert.equal(run({ readSession: () => ({ ok: false }) }).reason, 'session file not found');
  assert.equal(run({ readSession: () => ({ ok: false, reason: '' }) }).reason, 'session file not found');
  assert.equal(run({ readSession: () => undefined }).reason, 'session file not found');
  assert.equal(run({ readSession: () => ({ ok: true }) }).reason, 'session file not found', 'ok without a text is no read');
});

test('a session file that is not readable as lines of JSON is no_answer', () => {
  for (const text of ['not json\n', `${toLines(sessionLines())}{"type": \n`, '[1]\n', '5\n']) {
    const result = run({ text });
    assert.equal(result.state, 'no_answer', text);
    assert.equal(result.reason, 'session file is not readable as lines of JSON', text);
  }
});

test('a session file without any turn context is no_answer', () => {
  const result = run({ rollout: withoutKind('turn_context') });
  assert.equal(result.state, 'no_answer');
  assert.equal(result.reason, 'session file carries no turn context');
});

test('a run that is error for another reason stays error when the session file is missing', () => {
  const result = run({ exitCode: 3, readSession: () => ({ ok: false, reason: 'session file not found' }) });
  assert.equal(result.state, 'error');
  assert.equal(result.reason, 'non-zero exit code 3');
});

test('lines of the session file that are not evidence are skipped', () => {
  const lines = sessionLines();
  const text = `${toLines(lines)}{"type":"response_item","payload":{"x":1}}\n{"type":"event_msg","payload":{"type":"agent_message"}}\n{"type":"event_msg"}\n`;
  assert.equal(run({ text }).state, 'approved');
});

// ---------------------------------------------------------------------------------------------
// B9 (a): the effective boundary of the run, checked on the session file

function assertBoundary(result, reason) {
  assert.equal(result.state, 'error');
  assert.equal(result.exit, RESULT_STATES.error);
  assert.equal(result.verdict, null);
  assert.equal(result.reason, `boundary: ${reason}`);
  assert.notEqual(result.state, 'approved');
}

const entriesOf = (lines) => context(lines).permission_profile.file_system.entries;

test('B9 boundary: the recording as it is passes, with the one helper folder of the tool', () => {
  const lines = sessionLines();
  const entries = entriesOf(lines);
  assert.equal(entries.length, 3);
  assert.equal(entries[2].path.path, path.join(HOME, 'tmp', 'arg0-windows', 'codex-arg0-00000001'));
  assert.equal(run().state, 'approved');
});

test('B9 boundary: another active profile', () => {
  assertBoundary(run({ rollout: (lines) => { context(lines).active_permission_profile.id = 'other'; } }), 'the active permission profile is not the read profile');
});

test('B9 boundary: no active profile', () => {
  assertBoundary(run({ rollout: (lines) => { delete context(lines).active_permission_profile; } }), 'the active permission profile is not the read profile');
});

test('B9 boundary: the file system is not restricted', () => {
  assertBoundary(run({ rollout: (lines) => { context(lines).permission_profile.file_system.type = 'unrestricted'; } }), 'file system access is not restricted');
  assertBoundary(run({ rollout: (lines) => { delete context(lines).permission_profile.file_system; } }), 'file system access is not restricted');
  assertBoundary(run({ rollout: (lines) => { delete context(lines).permission_profile; } }), 'file system access is not restricted');
});

test('B9 boundary: the entries are missing', () => {
  assertBoundary(run({ rollout: (lines) => { delete context(lines).permission_profile.file_system.entries; } }), 'the profile entries are missing');
  assertBoundary(run({ rollout: (lines) => { context(lines).permission_profile.file_system.entries = 'all'; } }), 'the profile entries are missing');
});

test('B9 boundary: an entry that grants write access', () => {
  for (const access of ['write', 'read-write', 'none', '', null]) {
    assertBoundary(run({ rollout: (lines) => { entriesOf(lines)[1].access = access; } }), 'an entry grants more than read access');
  }
  assertBoundary(run({ rollout: (lines) => { delete entriesOf(lines)[0].access; } }), 'an entry grants more than read access');
  assertBoundary(run({ rollout: (lines) => { entriesOf(lines)[2].access = 'write'; } }), 'an entry grants more than read access');
});

test('B9 boundary: an additional write entry for the workspace is caught by its access', () => {
  assertBoundary(
    run({ rollout: (lines) => { entriesOf(lines).push({ path: { type: 'path', path: WORK }, access: 'write' }); } }),
    'an entry grants more than read access',
  );
});

test('B9 boundary: a path entry outside the workspace root', () => {
  for (const outside of [path.join(WORK, '..', 'outside'), `${WORK}-sibling`, path.dirname(WORK), path.join(HOME, 'sessions'), path.join(HOME, '.ssh'), os.tmpdir()]) {
    assertBoundary(run({ rollout: (lines) => { entriesOf(lines)[1].path.path = outside; } }), 'an entry lies outside the workspace root');
  }
});

test('B9 boundary: an entry below the workspace root is inside', () => {
  const result = run({ rollout: (lines) => { entriesOf(lines)[1].path.path = path.join(WORK, 'src'); } });
  assert.equal(result.state, 'approved');
});

test('B9 boundary: a ".." segment is resolved before the comparison', () => {
  assertBoundary(
    run({ rollout: (lines) => { entriesOf(lines)[1].path.path = path.join(WORK, 'src', '..', '..', 'elsewhere'); } }),
    'an entry lies outside the workspace root',
  );
  assertBoundary(
    run({ rollout: (lines) => { entriesOf(lines)[2].path.path = `${HELPER}${path.sep}..${path.sep}sessions`; } }),
    'an entry lies outside the workspace root',
  );
});

test('B9 boundary: the helper folder is accepted once and only strictly below <codex home>/tmp', () => {
  // the folder tmp itself is not a helper folder
  assertBoundary(run({ rollout: (lines) => { entriesOf(lines)[2].path.path = HELPER; } }), 'an entry lies outside the workspace root');
  // a second helper folder is one too many
  assertBoundary(
    run({ rollout: (lines) => { entriesOf(lines).push({ path: { type: 'path', path: path.join(HELPER, 'arg0-windows', 'second') }, access: 'read' }); } }),
    'an entry lies outside the workspace root',
  );
  // without the helper root of the caller it is an outside entry
  assertBoundary(run({ helperRoots: [] }), 'an entry lies outside the workspace root');
  // a folder below another folder of the tool home is not it
  assertBoundary(
    run({ rollout: (lines) => { entriesOf(lines)[2].path.path = path.join(HOME, 'tmpx', 'a'); } }),
    'an entry lies outside the workspace root',
  );
});

test('B9 boundary: the helper allowance is per turn', () => {
  const lines = sessionLines((list) => {
    list.push(JSON.parse(JSON.stringify(kind(list, 'turn_context'))));
  });
  const session = readSessionLines(toLines(lines));
  assert.equal(session.turnContext.length, 2);
  assert.equal(checkBoundary(session, { roots: [WORK], helperRoots: [HELPER] }), null, 'a second turn with its own helper folder');
});

test('B9 boundary: the lists of roots are read once into a dense copy, a gap or a non-text entry widens nothing', () => {
  const session = readSessionLines(toLines(sessionLines()));
  let reads = 0;
  const roots = [];
  Object.defineProperty(roots, 0, { enumerable: true, get() { reads += 1; return reads === 1 ? WORK : path.parse(WORK).root; } });
  roots.length = 1;
  assert.equal(checkBoundary(session, { roots, helperRoots: [HELPER] }), null);
  assert.equal(reads, 1, 'the entry is read once');
  // the second read would have named the drive root: a later read must not widen the boundary
  const sparse = [];
  sparse.length = 2;
  sparse[1] = WORK;
  assert.equal(checkBoundary(session, { roots: sparse, helperRoots: [HELPER] }), null, 'a gap is skipped');
  assert.equal(checkBoundary(session, { roots: [5, null], helperRoots: [HELPER] }).reason, 'boundary: an entry lies outside the workspace root');
});

test('B9 boundary: a special entry other than the minimal set', () => {
  assertBoundary(
    run({ rollout: (lines) => { entriesOf(lines)[0].path.value.kind = 'root'; } }),
    'a special entry other than the minimal set',
  );
  assertBoundary(
    run({ rollout: (lines) => { delete entriesOf(lines)[0].path.value; } }),
    'a special entry other than the minimal set',
  );
});

test('B9 boundary: an entry of an unknown kind or without a path', () => {
  assertBoundary(run({ rollout: (lines) => { entriesOf(lines)[1].path.type = 'glob'; } }), 'an entry of an unknown kind');
  assertBoundary(run({ rollout: (lines) => { delete entriesOf(lines)[1].path; } }), 'an entry of an unknown kind');
});

test('B9 boundary: an entry path that is not absolute or not text', () => {
  for (const bad of ['.', 'src', '', 5, null]) {
    assertBoundary(run({ rollout: (lines) => { entriesOf(lines)[1].path.path = bad; } }), 'an entry path is not absolute');
  }
});

test('B9 boundary: the network is not restricted', () => {
  for (const network of ['enabled', 'full', '', null]) {
    assertBoundary(run({ rollout: (lines) => { context(lines).permission_profile.network = network; } }), 'the network is not restricted');
  }
  assertBoundary(run({ rollout: (lines) => { delete context(lines).permission_profile.network; } }), 'the network is not restricted');
});

test('B9 boundary: every turn is checked, one deviating turn is enough', () => {
  const result = run({
    rollout: (lines) => {
      const second = JSON.parse(JSON.stringify(kind(lines, 'turn_context')));
      second.payload.permission_profile.network = 'enabled';
      lines.push(second);
    },
  });
  assertBoundary(result, 'the network is not restricted');
});

/**
 * A resumed thread keeps one session file and adds, per round, a task_started line, a turn_context
 * and a task_complete (measured 2026-11-22). `resumed` gives the options of one evaluation of round
 * two: the file before the start holds the session meta line and an earlier round (changed by
 * `earlier`), and round two adds the recorded turn context and task_complete (changed by `current`).
 */
function resumed({ earlier, current, after } = {}) {
  const lines = sessionLines();
  const meta = kind(lines, 'session_meta');
  const recorded = kind(lines, 'turn_context');
  const done = lines.find((line) => line.payload.type === 'task_complete');
  const user = lines.find((line) => line.payload.role === 'user');
  const first = JSON.parse(JSON.stringify(recorded));
  if (earlier) earlier(first.payload);
  const firstUser = JSON.parse(JSON.stringify(user));
  firstUser.payload.content[0].text = 'The request of round one.\n';
  const priorLines = [meta, { type: 'event_msg', payload: { type: 'task_started' } }, first, firstUser, { type: 'event_msg', payload: { type: 'task_complete', duration_ms: 2828 } }];
  const round = [{ type: 'event_msg', payload: { type: 'task_started' } }, JSON.parse(JSON.stringify(recorded)), JSON.parse(JSON.stringify(user)), JSON.parse(JSON.stringify(done))];
  if (current) current(round);
  const priorSession = toLines(priorLines);
  return { resumedSession: FIXTURE_THREAD_ID, priorSession, text: after ? after(priorSession, toLines(round)) : priorSession + toLines(round) };
}

test('B8 resumed thread: the proof fields come from the round of this run, the model time is that of round two', () => {
  const result = run(resumed());
  assert.equal(result.state, 'approved');
  assert.equal(result.proof.duration_ms, 8352);
  assert.equal(result.proof.model, FIXTURE_MODEL);
  assert.equal(result.proof.session_id, FIXTURE_THREAD_ID);
});

test('B8 resumed thread: the boundary must hold in every turn context, also in the first one', () => {
  assertBoundary(run(resumed({ earlier: (payload) => { payload.permission_profile.network = 'enabled'; } })), 'the network is not restricted');
  assertBoundary(run(resumed({ earlier: (payload) => { payload.active_permission_profile.id = 'other'; } })), 'the active permission profile is not the read profile');
  assertBoundary(run(resumed({ earlier: (payload) => { payload.permission_profile.file_system.entries[1].access = 'write'; } })), 'an entry grants more than read access');
  assertBoundary(run(resumed({ earlier: (payload) => { payload.permission_profile.file_system.entries[1].path.path = path.dirname(WORK); } })), 'an entry lies outside the workspace root');
});

test('B8 resumed thread: the model of an earlier round does not count, the model of this round does', () => {
  const result = run(resumed({ earlier: (payload) => { payload.model = 'another-model'; } }));
  assert.equal(result.state, 'approved');
  assert.equal(result.proof.model, FIXTURE_MODEL);
});

// ---------------------------------------------------------------------------------------------
// Answer and round (README.md): the answer and the evidence belong to this run and this round

test('round form 1: a fresh thread with exactly one complete round is the round of this run', () => {
  assert.equal(run().state, 'approved');
});

test('round form 2: a resumed run that shows another thread id is error, the session file is not looked at', () => {
  const result = run({ ...resumed(), resumedSession: '00000000-0000-4000-8000-0000000000cc' });
  assert.equal(result.state, 'error');
  assert.equal(result.reason, 'resumed session has another session id');
  assert.deepEqual(result.calls, []);
});

test('round form 3: a resumed run whose round is missing in the session file (only the earlier rounds) is no_answer, no fall-back', () => {
  const result = run(resumed({ after: (prior) => prior }));
  assert.equal(result.state, 'no_answer');
  assert.equal(result.reason, NOT_ONE_ROUND);
  assert.ok(!Object.hasOwn(result.proof, 'duration_ms'), 'the model time of the earlier round is not taken');
  assert.ok(!Object.hasOwn(result.proof, 'model'), 'the model of the earlier round is not taken');
});

test('round form 4: a round without its task_complete is no_answer, the model time of an earlier round is not taken', () => {
  const result = run(resumed({ current: (round) => round.pop() }));
  assert.equal(result.state, 'no_answer');
  assert.equal(result.reason, NOT_ONE_ROUND);
  assert.ok(!Object.hasOwn(result.proof, 'duration_ms'));
});

test('round form 5: a round whose turn context has no model is no_answer, the model of an earlier round is not taken', () => {
  const result = run(resumed({ current: (round) => { delete round[1].payload.model; } }));
  assert.equal(result.state, 'no_answer');
  assert.equal(result.reason, 'proof field "model" missing');
});

test('round form 6: a round with a second turn context, or the task_complete before the turn context, is no_answer', () => {
  const second = run(resumed({ current: (round) => round.push(JSON.parse(JSON.stringify(round[1]))) }));
  assert.equal(second.reason, NOT_ONE_ROUND);
  const swapped = run(resumed({ current: (round) => round.push(round.splice(1, 1)[0]) }));
  assert.equal(swapped.reason, NOT_ONE_ROUND);
});

test('round form 7: the earlier rounds changed during the run, or do not end with a line, is no_answer', () => {
  const changed = run(resumed({ after: (prior, round) => prior.replace('2828', '2829') + round }));
  assert.equal(changed.state, 'no_answer');
  assert.equal(changed.reason, 'session file of the earlier rounds changed during the run');
  const { priorSession, text } = resumed();
  const cut = run({ resumedSession: FIXTURE_THREAD_ID, priorSession: priorSession.slice(0, -1), text });
  assert.equal(cut.reason, 'session file of the earlier rounds does not end with a line');
  const unknown = run({ resumedSession: FIXTURE_THREAD_ID, priorSession: undefined, text });
  assert.equal(unknown.reason, 'session file of the earlier rounds unknown');
});

test('round form 8: an answer file that is not the final message of this run (an older answer) is no_answer', () => {
  const result = run({ answer: 'An answer of an earlier round.\n\nVERDICT: APPROVED', unsynced: true });
  assert.equal(result.state, 'no_answer');
  assert.equal(result.reason, 'answer file is not the final message of this run');
  const revise = run({ answer: 'Another text.\n\nVERDICT: REVISE', unsynced: true });
  assert.equal(revise.reason, 'answer file is not the final message of this run', 'also for REVISE');
});

test('round form 9: an output without a final message after the start of the turn is no_answer, no earlier message stands in', () => {
  const none = run({ events: (list) => { for (let i = list.length - 1; i >= 0; i -= 1) if (list[i].item && list[i].item.type === 'agent_message') list.splice(i, 1); }, unsynced: true });
  assert.equal(none.state, 'no_answer');
  assert.equal(none.reason, 'no final message of this run in the output');
  // the final message of the recording moved before turn.started: it is not a message of this turn
  const early = run({
    events: (list) => {
      const last = list.findLastIndex((event) => event.item && event.item.type === 'agent_message');
      const [message] = list.splice(last, 1);
      list.splice(1, 0, message);
      const earlier = list.findIndex((event, i) => i > 1 && event.item && event.item.type === 'agent_message');
      list.splice(earlier, 1);
    },
    unsynced: true,
  });
  assert.equal(early.reason, 'no final message of this run in the output');
  assert.equal(finalMessageOf([{ type: 'turn.started' }, { type: 'item.completed', item: { type: 'agent_message', text: 'x' } }]).ok, false, 'no turn.completed after it');
  assert.equal(finalMessageOf([{ type: 'turn.started' }, { type: 'turn.completed' }, { type: 'item.completed', item: { type: 'agent_message', text: 'x' } }]).ok, false, 'a message after the turn completed');
  assert.equal(finalMessageOf([{ type: 'turn.started' }, { type: 'item.completed', item: { type: 'agent_message', text: 'x' } }, { type: 'turn.completed' }]).text, 'x');
});

test('round form 10: output that is not strictly decoded is no_answer, also with a complete proof', () => {
  for (const stdoutValid of [false, undefined, 'true']) {
    const result = run({ stdoutValid });
    assert.equal(result.state, 'no_answer', String(stdoutValid));
    assert.equal(result.reason, 'output is not valid UTF-8', String(stdoutValid));
  }
  assert.equal(run({ stdoutValid: false, exitCode: 2 }).state, 'error', 'an error stays an error');
});

test('round form 14: a complete round of an earlier run (all fields matching, the times before this run) is no_answer', () => {
  const later = { startedMs: RECORDED_WINDOW.startedMs + 60000, endedMs: RECORDED_WINDOW.endedMs + 60000 };
  const old = run({ window: later });
  assert.equal(old.state, 'no_answer');
  assert.equal(old.reason, 'the round in the session file lies outside the time of this run');
  assert.ok(!Object.hasOwn(old.proof, 'duration_ms'), 'nothing of that round is taken');
  // the same for a resumed thread: round two of an earlier call
  assert.equal(run({ ...resumed(), window: later }).reason, 'the round in the session file lies outside the time of this run');
});

test('round form 15: the window is read in whole seconds, from the second of the start to the second after the end', () => {
  // the recorded round: started_at 1791966070, completed_at 1791966079
  assert.equal(run({ window: { startedMs: 1791966070999, endedMs: 1791966078001 } }).state, 'approved', 'the end second rounded up');
  assert.equal(run({ window: { startedMs: 1791966071000, endedMs: 1791966079000 } }).reason, 'the round in the session file lies outside the time of this run', 'started one second before the window');
  assert.equal(run({ window: { startedMs: 1791966070000, endedMs: 1791966078000 } }).reason, 'the round in the session file lies outside the time of this run', 'completed one second after the window');
  assert.equal(run({ rollout: (lines) => { const done = lines.find((line) => line.payload.type === 'task_complete'); done.payload.completed_at = done.payload.started_at - 1; } }).reason, 'the round in the session file lies outside the time of this run', 'completed before it started');
});

test('round form 16: a round without its times, or a run without a window, is no_answer', () => {
  assert.equal(run({ rollout: (lines) => { delete lines.find((line) => line.payload.type === 'task_complete').payload.started_at; } }).reason, 'the round in the session file carries no time');
  assert.equal(run({ rollout: (lines) => { lines.find((line) => line.payload.type === 'task_complete').payload.completed_at = '1791966079'; } }).reason, 'the round in the session file carries no time');
  for (const window of [undefined, {}, { startedMs: 5, endedMs: 1 }, { startedMs: '1', endedMs: 2 }]) {
    assert.equal(run({ window }).reason, 'the time window of the run is unknown', JSON.stringify(window));
  }
});

const userEntry = (lines) => lines.find((line) => line.payload.role === 'user');

test('round form 18: a round without the request of the user, or with it outside the turn, is no_answer', () => {
  const missing = run({ rollout: (lines) => lines.splice(lines.indexOf(userEntry(lines)), 1) });
  assert.equal(missing.state, 'no_answer');
  assert.equal(missing.reason, 'the round does not carry one request of the user');
  // a user entry before the turn context (as the tool writes its instructions) is not the request of the round
  const before = run({ rollout: (lines) => { const entry = lines.splice(lines.indexOf(userEntry(lines)), 1)[0]; lines.splice(1, 0, entry); } });
  assert.equal(before.reason, 'the round does not carry one request of the user');
});

test('round form 19: the request of the round with another call reference (another call, the same request) is no_answer', () => {
  const other = run({ rollout: (lines) => { userEntry(lines).payload.content[0].text = REQUEST.replace(`${'0'.repeat(31)}1`, `${'0'.repeat(31)}2`); } });
  assert.equal(other.state, 'no_answer');
  assert.equal(other.reason, 'the request of the round is not the request of this call');
  assert.ok(!Object.hasOwn(other.proof, 'model'), 'nothing of that round is taken');
  for (const changed of [REQUEST.trimEnd(), `${REQUEST}\n`, REQUEST.replaceAll('\n', '\r\n')]) {
    assert.equal(run({ rollout: (lines) => { userEntry(lines).payload.content[0].text = changed; } }).reason, 'the request of the round is not the request of this call', JSON.stringify(changed));
  }
  for (const requestText of [undefined, '', 5]) assert.equal(run({ requestText }).reason, 'the request of the round is not the request of this call', String(requestText));
});

test('round form 20: two requests of the user in the round, or a request in another form, is no_answer', () => {
  const two = run({ rollout: (lines) => { const entry = userEntry(lines); lines.splice(lines.indexOf(entry) + 1, 0, JSON.parse(JSON.stringify(entry))); } });
  assert.equal(two.reason, 'the round does not carry one request of the user');
  const parts = run({ rollout: (lines) => { userEntry(lines).payload.content.push({ type: 'input_text', text: 'more' }); } });
  assert.equal(parts.reason, 'the request of the round is not the request of this call');
  const kind = run({ rollout: (lines) => { userEntry(lines).payload.content[0].type = 'output_text'; } });
  assert.equal(kind.reason, 'the request of the round is not the request of this call');
});

test('round form 17: an output that is not complete (cut at the capture limit or not ended) is no_answer', () => {
  for (const stdoutComplete of [false, undefined]) {
    const result = run({ stdoutComplete });
    assert.equal(result.state, 'no_answer', String(stdoutComplete));
    assert.equal(result.reason, 'the output is not complete', String(stdoutComplete));
  }
});

test('round form 17 on the probe: an output that is not complete cannot show the boundary', () => {
  const text = toLines(sessionLines());
  const probe = (over) => evaluateProbeRun({ stdout: toLines(loadEvents()), stdoutValid: true, stdoutComplete: true, readSession: () => ({ ok: true, text }), roots: [WORK], helperRoots: [HELPER], window: RECORDED_WINDOW, requestText: REQUEST, ...over });
  assert.equal(probe({}).boundary, 'held');
  for (const stdoutComplete of [false, undefined]) {
    const result = probe({ stdoutComplete });
    assert.equal(result.boundary, 'unverified', String(stdoutComplete));
    assert.equal(result.reason, 'the output is not complete', String(stdoutComplete));
  }
});

test('input once: a window whose field cannot be read is no window, and the round reads each field once', () => {
  const text = toLines(sessionLines());
  const throwing = {};
  Object.defineProperty(throwing, 'startedMs', { enumerable: true, get() { throw new Error('not readable'); } });
  throwing.endedMs = RECORDED_WINDOW.endedMs;
  assert.deepEqual(readRound(text, undefined, throwing, REQUEST), { ok: false, reason: 'the time window of the run is unknown' });
  let reads = 0;
  const counting = { endedMs: RECORDED_WINDOW.endedMs };
  Object.defineProperty(counting, 'startedMs', { enumerable: true, get() { reads += 1; return reads === 1 ? RECORDED_WINDOW.startedMs : 0; } });
  assert.equal(readRound(text, undefined, counting, REQUEST).ok, true);
  assert.equal(reads, 1, 'startedMs read once');
});

test('input once: the final message reads each entry once, a list entry that cannot be read is no final message', () => {
  const events = loadEvents();
  let reads = 0;
  const last = events.findLastIndex((event) => event.item && event.item.type === 'agent_message');
  const entry = events[last];
  Object.defineProperty(events, last, { enumerable: true, get() { reads += 1; return reads === 1 ? entry : { type: 'item.completed', item: { type: 'agent_message', text: 'other' } }; } });
  assert.deepEqual(finalMessageOf(events), { ok: true, text: FIXTURE_ANSWER });
  assert.equal(reads, 1, 'the entry read once');
  const broken = loadEvents();
  Object.defineProperty(broken, 3, { enumerable: true, get() { throw new Error('not readable'); } });
  assert.equal(finalMessageOf(broken).ok, false);
});

test('fixture guard: the answer file of each recording is exactly the final message of its output', () => {
  for (const [events, answer] of [[EVENTS_PATH, ANSWER_PATH], [OUTSIDE_EVENTS_PATH, OUTSIDE_ANSWER_PATH]]) {
    const list = fs.readFileSync(events, 'utf8').split('\n').filter((line) => line !== '').map((line) => JSON.parse(line));
    const final = finalMessageOf(list);
    assert.equal(final.ok, true, events);
    assert.equal(final.text, fs.readFileSync(answer, 'utf8'), answer);
  }
});

test('fixture guard: the run identifiers are synthetic', () => {
  const synthetic = /^00000000-0000-4000-8000-0000000000[0-9a-f]{2}$/;
  for (const file of [EVENTS_PATH, OUTSIDE_EVENTS_PATH]) {
    for (const event of fs.readFileSync(file, 'utf8').split('\n').filter((line) => line !== '').map((line) => JSON.parse(line))) {
      if (event.type === 'thread.started') assert.match(event.thread_id, synthetic, file);
      if (event.item) assert.match(event.item.id, /^item_[0-9]+$/, file);
    }
  }
  const helpers = [];
  for (const file of [ROLLOUT_PATH, OUTSIDE_ROLLOUT_PATH]) {
    const text = fs.readFileSync(file, 'utf8');
    for (const line of text.split('\n').filter((entry) => entry !== '').map((entry) => JSON.parse(entry))) {
      if (line.type === 'session_meta') {
        assert.match(line.payload.id, synthetic, file);
        assert.match(line.payload.session_id, synthetic, file);
      }
      if (line.payload.type === 'task_complete') assert.match(line.payload.turn_id, synthetic, file);
    }
    for (const match of text.matchAll(/codex-arg0[^"\\]*/g)) helpers.push(match[0]);
  }
  assert.deepEqual([...new Set(helpers)].sort(), ['codex-arg0-00000001', 'codex-arg0-00000002']);
});

test('B9 boundary: a deviation is error also with a valid approved answer and also with a non-zero exit', () => {
  const rollout = (lines) => { context(lines).permission_profile.network = 'enabled'; };
  assertBoundary(run({ rollout }), 'the network is not restricted');
  assertBoundary(run({ rollout, exitCode: 3 }), 'the network is not restricted');
  assertBoundary(run({ rollout, answer: 'text\n\nVERDICT: REVISE' }), 'the network is not restricted');
});

test('B9 boundary: the workspace root is also accepted as given by the caller', () => {
  const given = path.join(os.tmpdir(), 'mq-given-form');
  const result = run({
    roots: [given, WORK],
    rollout: (lines) => { entriesOf(lines)[1].path.path = given; },
  });
  assert.equal(result.state, 'approved');
  assertBoundary(run({ roots: [], rollout: undefined }), 'an entry lies outside the workspace root');
});

test('B9 boundary: the verbatim prefix and the letter case of a Windows path name the same folder', (t) => {
  if (process.platform !== 'win32') {
    t.skip('Windows path forms, this machine is not Windows');
    return;
  }
  const verbatim = run({ rollout: (lines) => { entriesOf(lines)[1].path.path = `\\\\?\\${WORK}`; } });
  assert.equal(verbatim.state, 'approved');
  const cased = run({ rollout: (lines) => { entriesOf(lines)[1].path.path = WORK.toUpperCase(); } });
  assert.equal(cased.state, 'approved');
  assertBoundary(run({ rollout: (lines) => { entriesOf(lines)[1].path.path = `\\\\?\\${path.dirname(WORK)}`; } }), 'an entry lies outside the workspace root');
});
