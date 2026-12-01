// Contract tests for Mistral Vibe: B1, C4, C5, C8 against the synthetic example in tests/fixtures/vibe/
// (the list of entries on stdout and the run record; called "the recording" here, it is not a
// recorded run). The tests derive variants from this example to exercise individual conditions;
// some are named "derived".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PROOF_FIELDS, RESULT_STATES } from '../protocol/contract.mjs';
import { checkEffectiveSettings, evaluateVibeRun, mapProof, parseVibeExport, parseVibeStdout, selectAnswer } from '../tools/vibe/proof.mjs';
import { answerEntry, deriveExport, deriveStdout, loadExport, loadOutsideExport, loadOutsideStdout, loadStdout, recordedOutsideRequest, recordedRequest, RECORDING_VERSION, RECORDING_WINDOW, requestEntry } from './vibe-helpers.mjs';

const text = (value) => (value === undefined || typeof value === 'string' ? value : JSON.stringify(value));

/**
 * One evaluation of the run; the request text of the run is the one of the recording and the call
 * window holds the recorded run record, unless `over` sets them.
 */
function run(stdout, record, over = {}) {
  return evaluateVibeRun({ stdout: text(stdout), exportText: text(record), exitCode: 0, requestText: recordedRequest(), callWindow: RECORDING_WINDOW, ...over });
}

/** The selected answer of a list, with the request text, the run record and the call window of the recording. */
const answerOf = (entries, over = {}) => selectAnswer({ entries, requestText: recordedRequest(), record: loadExport(), callWindow: RECORDING_WINDOW, ...over });

/** The recording with the answer text replaced. */
const withAnswer = (answer) => deriveStdout((entries) => {
  answerEntry(entries).content = [{ type: 'text', text: answer }];
});

test('fixture guard: the answer ends with the exact approved line, the run record shows a normal finish', () => {
  const entries = loadStdout();
  assert.ok(answerEntry(entries).content[0].text.endsWith('\n\nVERDICT: APPROVED'));
  const record = loadExport();
  assert.equal(record.outcome, 'finished');
  assert.equal(record.stop_reason, null);
  assert.equal(record.error, null);
  assert.equal(record.exit_code, 0);
});

test('fixture guard: turn ids and tool call ids of both recordings are synthetic, and their references stay consistent', () => {
  for (const [name, entries] of [['verdict', loadStdout()], ['outside', loadOutsideStdout('/outside/secret.txt')]]) {
    const turns = new Set(entries.map((entry) => entry.turnId));
    assert.equal(turns.size, 1, `${name}: one turn`);
    const [turn] = [...turns];
    assert.match(turn, /^turn-00000000-0000-4000-8000-0000000000[0-9a-f]{2}$/, `${name}: synthetic turn id`);
    const user = entries.find((entry) => entry.type === 'message' && entry.role === 'user');
    assert.equal(user.id, `user-${turn}-1`, `${name}: the id of the request carries the turn id`);
    for (const entry of entries) {
      if (entry.inputEntryId !== null) assert.equal(entry.inputEntryId, user.id, `${name}: ${entry.id} refers to the request`);
      if (Object.hasOwn(entry, 'toolCallId')) assert.match(entry.toolCallId, /^chatcmpl-tool-0{15}[0-9]$/, `${name}: synthetic tool call id`);
    }
    assert.ok(entries.some((entry) => Object.hasOwn(entry, 'toolCallId')), `${name}: the tool call is in the list`);
  }
  assert.notEqual(loadStdout()[0].turnId, loadOutsideStdout('/outside/secret.txt')[0].turnId, 'the two recordings are two runs');
});

test('fixture guard: the request of the user in the same list also ends with a verdict line (it must never count)', () => {
  const user = loadStdout().find((entry) => entry.type === 'message' && entry.role === 'user');
  assert.ok(user.content[0].text.endsWith('VERDICT: APPROVED'));
});

test('B1: the recording gives a complete proof record and approved', () => {
  const result = run(loadStdout(), loadExport());
  assert.equal(result.state, 'approved');
  assert.equal(result.exit, RESULT_STATES.approved);
  assert.equal(result.verdict, 'APPROVED');
  assert.deepEqual(Object.keys(result.proof).sort(), [...PROOF_FIELDS].sort());
});

test('B1: proof mapping field by field, from the run record', () => {
  const { proof } = run(loadStdout(), loadExport());
  assert.equal(proof.tool, 'vibe');
  assert.equal(proof.version, RECORDING_VERSION);
  assert.equal(proof.model, 'zai-glm-5-3-flash-vibe-free');
  assert.equal(proof.duration_ms, 7621.486);
  assert.deepEqual(proof.usage, { input_tokens: 9814, output_tokens: 96 });
  assert.equal(proof.is_error, false);
  assert.equal(proof.exit_code, 0);
  assert.equal(proof.session_id, '00000000-0000-4000-8000-000000000001');
  assert.equal(proof.abort_reason, null);
});

test('B1: the outside-read recording has a complete proof and no verdict line: no_answer, never approved', () => {
  const stdout = loadOutsideStdout('/outside/secret.txt');
  const result = run(stdout, loadOutsideExport(), { requestText: recordedOutsideRequest('/outside/secret.txt') });
  assert.equal(result.state, 'no_answer');
  assert.equal(result.reason, 'no verdict line');
  assert.deepEqual(Object.keys(result.proof).sort(), [...PROOF_FIELDS].sort());
  assert.equal(result.proof.duration_ms, 5078.147);
  assert.equal(result.proof.abort_reason, null);
  assert.deepEqual(checkEffectiveSettings(loadOutsideExport()), { ok: true });
});

test('B1: the recorded list shows one read of the file and one assistant message', () => {
  const entries = loadStdout();
  assert.equal(entries.filter((entry) => entry.type === 'effect' && entry.detail.toolName === 'file_system.read_file').length, 1);
  assert.equal(entries.filter((entry) => entry.type === 'message' && entry.role === 'assistant').length, 1);
});

test('mapping: the model comes from config.active_model, not from the answer text', () => {
  const stdout = withAnswer('The model that answered is "fake-model-from-text".\n\nVERDICT: APPROVED');
  assert.equal(mapProof(loadExport(), { exitCode: 0 }).model, 'zai-glm-5-3-flash-vibe-free');
  assert.equal(run(stdout, loadExport()).proof.model, 'zai-glm-5-3-flash-vibe-free');
});

test('mapping: the version comes from vibe_version, not from the answer text', () => {
  const stdout = withAnswer('version: 9.9.9\n\nVERDICT: APPROVED');
  assert.equal(run(stdout, deriveExport((o) => { o.vibe_version = '3.2.0'; })).proof.version, '3.2.0');
});

test('mapping: the duration is ended_at minus started_at, to the microsecond, in milliseconds', () => {
  const one = (start, end) => mapProof(deriveExport((o) => { o.started_at = start; o.ended_at = end; }), { exitCode: 0 }).duration_ms;
  assert.equal(one('2026-11-22T00:00:00Z', '2026-11-22T00:00:01Z'), 1000);
  assert.equal(one('2026-11-22T00:00:00.000001Z', '2026-11-22T00:00:00.000501Z'), 0.5);
  assert.equal(one('2026-11-22T23:59:59.5Z', '2026-11-23T00:00:00.25Z'), 750);
  assert.equal(one('2026-02-28T23:59:59Z', '2026-03-01T00:00:00Z'), 1000);
});

test('mapping: a time stamp that is not an exact UTC instant leaves the duration out, no_answer', () => {
  const bad = ['2026-11-22 00:34:24Z', '2026-11-22T00:34:24+01:00', '2026-11-22T00:34:24', '2026-13-22T00:34:24Z', '2026-11-31T00:34:24Z', '2026-11-22T24:00:00Z', '2026-11-22T00:34:60Z', 5, null, ''];
  for (const value of bad) {
    const record = deriveExport((o) => { o.started_at = value; });
    assert.equal(Object.hasOwn(mapProof(record, { exitCode: 0 }), 'duration_ms'), false, String(value));
    const result = run(loadStdout(), record);
    assert.equal(result.state, 'no_answer', String(value));
    assert.equal(result.reason, 'proof field "duration_ms" missing', String(value));
  }
});

test('mapping: an end before the start or equal to it is a duration the protocol refuses, no_answer', () => {
  for (const end of ['2026-10-14T08:19:58.768258Z', '2026-10-14T08:19:50Z']) {
    const result = run(loadStdout(), deriveExport((o) => { o.ended_at = end; }));
    assert.equal(result.state, 'no_answer', end);
    assert.ok(result.reason.includes('proof field "duration_ms"'), result.reason);
  }
});

test('mapping: is_error is true when error is not null, whatever it holds', () => {
  for (const error of ['boom', {}, 0, false, '']) {
    assert.equal(mapProof(deriveExport((o) => { o.error = error; }), { exitCode: 0 }).is_error, true, JSON.stringify(error));
  }
  assert.equal(mapProof(deriveExport((o) => { o.error = null; }), { exitCode: 0 }).is_error, false);
});

test('mapping: abort reason, null only for outcome finished and stop_reason null, else the differing value', () => {
  const reason = (mutate) => mapProof(deriveExport(mutate), { exitCode: 0 }).abort_reason;
  assert.equal(reason(() => {}), null);
  assert.equal(reason((o) => { o.outcome = 'turn_limit'; }), 'turn_limit');
  assert.equal(reason((o) => { o.outcome = 'deadline'; }), 'deadline');
  assert.equal(reason((o) => { o.stop_reason = 'length'; }), 'length');
  assert.equal(reason((o) => { o.outcome = 'turn_limit'; o.stop_reason = 'length'; }), 'turn_limit', 'the outcome is the first value that differs');
  assert.equal(reason((o) => { o.outcome = 5; }), 'outcome has an unexpected type');
  assert.equal(reason((o) => { o.stop_reason = 5; }), 'stop_reason has an unexpected type');
  assert.equal(Object.hasOwn(mapProof(deriveExport((o) => { delete o.outcome; }), { exitCode: 0 }), 'abort_reason'), false);
  assert.equal(Object.hasOwn(mapProof(deriveExport((o) => { o.outcome = null; }), { exitCode: 0 }), 'abort_reason'), false);
  assert.equal(Object.hasOwn(mapProof(deriveExport((o) => { delete o.stop_reason; }), { exitCode: 0 }), 'abort_reason'), false);
});

test('mapping: usage carries the two counts and nothing else', () => {
  const { usage } = mapProof(loadExport(), { exitCode: 0 });
  assert.deepEqual(Object.keys(usage).sort(), ['input_tokens', 'output_tokens']);
});

test('mapping: parseVibeStdout reads one list and nothing else', () => {
  assert.equal(parseVibeStdout(JSON.stringify(loadStdout())).length, loadStdout().length);
  assert.equal(parseVibeStdout('[]').length, 0);
  assert.equal(parseVibeStdout('{"type":"message"}'), null);
  assert.equal(parseVibeStdout('VERDICT: APPROVED'), null);
  assert.equal(parseVibeStdout(''), null);
  assert.equal(parseVibeStdout('[{"a":1,"a":2}]'), null);
  assert.equal(parseVibeStdout('[{"__proto__":1}]'), null);
  assert.equal(parseVibeStdout(undefined), null);
});

test('mapping: parseVibeExport reads one object and nothing else', () => {
  assert.equal(parseVibeExport(JSON.stringify(loadExport())).outcome, 'finished');
  assert.equal(parseVibeExport('[1,2]'), null);
  assert.equal(parseVibeExport('{"a":1,"a":2}'), null);
  assert.equal(parseVibeExport('{"constructor":1}'), null);
  assert.equal(parseVibeExport('not json'), null);
  assert.equal(parseVibeExport(undefined), null);
});

// ---------------------------------------------------------------------------------------------
// The answer text is the last assistant message, never the request of the user

test('answer: a list with the request of the user (verdict line) and no assistant message is no_answer', () => {
  const stdout = deriveStdout((entries) => entries.splice(entries.findIndex((entry) => entry.role === 'assistant'), 1));
  assert.ok(stdout.some((entry) => entry.role === 'user'));
  const result = run(stdout, loadExport());
  assert.equal(result.state, 'no_answer');
  assert.equal(result.reason, 'no answer after the request of this run');
});

test('answer: only the last assistant message counts; an earlier approved one does not', () => {
  const stdout = deriveStdout((entries) => {
    const approved = structuredClone(answerEntry(entries));
    approved.id = 'earlier';
    entries.splice(entries.length - 1, 0, approved);
    answerEntry(entries).content = [{ type: 'text', text: 'No verdict here.' }];
  });
  const result = run(stdout, loadExport());
  assert.equal(result.state, 'no_answer');
  assert.equal(result.reason, 'no verdict line');
});

test('answer: an earlier revise and a last approved message give approved (the last message decides)', () => {
  const stdout = deriveStdout((entries) => {
    const earlier = structuredClone(answerEntry(entries));
    earlier.content = [{ type: 'text', text: 'VERDICT: REVISE' }];
    entries.splice(entries.length - 1, 0, earlier);
  });
  assert.equal(run(stdout, loadExport()).state, 'approved');
});

test('answer: a revise message gives revise, exit code 10', () => {
  const result = run(withAnswer('FINDING: f1 | MUST | notes.txt | line:1 | The file is wrong.\n\nVERDICT: REVISE'), loadExport());
  assert.equal(result.state, 'revise');
  assert.equal(result.exit, RESULT_STATES.revise);
  assert.equal(result.verdict, 'REVISE');
  assert.equal(result.findings.status, 'ok');
  assert.equal(result.findings.items[0].id, 'f1');
});

test('answer: the one verdict line counts although more text follows it', () => {
  const result = run(withAnswer('Fine.\n\nVERDICT: APPROVED\nThanks.'), loadExport());
  assert.equal(result.state, 'approved');
  assert.equal(result.reason, 'verdict line found');
});

test('answer: entries after the answer that are not an assistant message are ignored', () => {
  const stdout = deriveStdout((entries) => {
    entries.push({ type: 'effect', role: 'assistant', content: [{ type: 'text', text: 'VERDICT: REVISE' }] });
    entries.push({ type: 'message', role: 'tool', content: [{ type: 'text', text: 'VERDICT: REVISE' }] });
  });
  assert.equal(run(stdout, loadExport()).state, 'approved');
});

// ---------------------------------------------------------------------------------------------
// The answer belongs to this run (README "Answer", table of the forms; one test per row)

const ROUND_TWO = 'Discuss the plan again. This is round two.';
const RECORD = loadExport();
/** Epoch milliseconds inside the run of the recorded run record, and before it. */
const IN_RUN = Date.parse(RECORD.started_at) + 1000;
const BEFORE_RUN = Date.parse(RECORD.started_at) - 60000;

/** Round one as an earlier run left it: the recorded entries, created before this run. */
const roundOne = () => deriveStdout((entries) => { for (const entry of entries) entry.createdAt = BEFORE_RUN; });

/** A request of the user for round two (own id and turn), created within this run. */
function roundTwoRequest(text = ROUND_TWO) {
  const user = structuredClone(requestEntry(loadStdout()));
  Object.assign(user, { id: 'user-turn-round-2-1', turnId: 'turn-round-2', createdAt: IN_RUN, updatedAt: IN_RUN, content: [{ type: 'text', text }] });
  return user;
}

/** An answer of round two that refers to the request of round two. */
function roundTwoAnswer(answer = 'Round two.\n\nVERDICT: REVISE', over = {}) {
  const entry = structuredClone(answerEntry(loadStdout()));
  Object.assign(entry, { id: 'assistant-round-2', turnId: 'turn-round-2', inputEntryId: 'user-turn-round-2-1', createdAt: IN_RUN + 10, updatedAt: IN_RUN + 10, content: [{ type: 'text', text: answer }] }, over);
  return entry;
}

const resumed = (...rest) => [...roundOne(), roundTwoRequest(), ...rest];
const runRoundTwo = (stdout, over = {}) => run(stdout, RECORD, { requestText: ROUND_TWO, resumedSession: RECORD.session_id, ...over });

test('answer form 1, no request of the user: no_answer', () => {
  const stdout = deriveStdout((entries) => entries.splice(entries.findIndex((entry) => entry.role === 'user'), 1));
  const result = run(stdout, RECORD);
  assert.equal(result.state, 'no_answer');
  assert.equal(result.reason, 'no request of the user in the output');
  assert.equal(result.answer, undefined);
});

test('answer form 2, the request of the user with another text than the request of this run: no_answer', () => {
  const result = run(loadStdout(), RECORD, { requestText: 'Another request.' });
  assert.equal(result.state, 'no_answer');
  assert.equal(result.reason, 'the last request of the user is not the request of this run');
  assert.equal(run(loadStdout(), RECORD, { requestText: undefined }).reason, 'request of this run unknown', 'no request text at all');
  assert.equal(run(loadStdout(), RECORD, { requestText: `${recordedRequest()}\n` }).state, 'approved', 'a final line break of the request file is not compared');
  assert.equal(run(loadStdout(), RECORD, { requestText: `${recordedRequest()} ` }).state, 'no_answer', 'any other difference is');
});

test('answer form 3, the complete list of an earlier round and no new request (resumed session): no_answer', () => {
  const result = runRoundTwo(roundOne());
  assert.equal(result.state, 'no_answer');
  assert.equal(result.reason, 'the last request of the user is not the request of this run');
  // The same list when round two asked the very same text: the request was made before this run.
  const same = run(roundOne(), RECORD, { resumedSession: RECORD.session_id });
  assert.equal(same.state, 'no_answer');
  assert.equal(same.reason, 'request or answer lies outside the time of the run record');
});

test('answer form 4, a new round without an answer: no_answer, the approval of round one does not count', () => {
  const stdout = resumed();
  assert.equal(stdout.filter((entry) => entry.role === 'assistant').length, 1, 'round one has its approved answer in the list');
  const result = runRoundTwo(stdout);
  assert.equal(result.state, 'no_answer');
  assert.equal(result.verdict, null);
  assert.equal(result.reason, 'no answer after the request of this run');
});

test('answer form 5, the last message is not completed after a completed earlier one: no_answer, no fall-back', () => {
  const stdout = deriveStdout((entries) => {
    const later = structuredClone(answerEntry(entries));
    later.generationStatus = 'incomplete';
    later.content = [{ type: 'text', text: 'VERDICT: REVISE' }];
    entries.push(later);
  });
  const result = run(stdout, RECORD);
  assert.equal(result.state, 'no_answer');
  assert.equal(result.reason, 'answer message is not completed');
  for (const mutate of [(entry) => { delete entry.generationStatus; }, (entry) => { entry.generationStatus = 'incomplete'; }, (entry) => { entry.generationStatus = null; }]) {
    const single = deriveStdout((entries) => mutate(answerEntry(entries)));
    assert.equal(run(single, RECORD).reason, 'answer message is not completed', JSON.stringify(answerEntry(single).generationStatus));
  }
  assert.equal(answerEntry(loadStdout()).generationStatus, 'completed', 'the recorded value of a finished message');
});

test('answer form 6, the answer refers to the request of an earlier round (inputEntryId or turnId): no_answer', () => {
  const old = requestEntry(loadStdout());
  for (const over of [{ inputEntryId: old.id }, { turnId: old.turnId }, { inputEntryId: null }, { inputEntryId: undefined }, { turnId: undefined }]) {
    const answer = roundTwoAnswer(undefined, over);
    for (const key of Object.keys(over)) if (over[key] === undefined) delete answer[key];
    const result = runRoundTwo(resumed(answer));
    assert.equal(result.state, 'no_answer', JSON.stringify(over));
    assert.equal(result.reason, 'answer does not belong to the request of this run', JSON.stringify(over));
  }
  // The request of this run without its own id or turn cannot be referred to, also when the answer
  // lacks the reference too.
  for (const [key, reference] of [['id', 'inputEntryId'], ['turnId', 'turnId']]) {
    const stdout = deriveStdout((entries) => { delete requestEntry(entries)[key]; });
    assert.equal(run(stdout, RECORD).reason, 'answer does not belong to the request of this run', key);
    const bothMissing = deriveStdout((entries) => { delete requestEntry(entries)[key]; delete answerEntry(entries)[reference]; });
    assert.equal(run(bothMissing, RECORD).reason, 'answer does not belong to the request of this run', `${key} and ${reference}`);
  }
});

test('answer form 7, the answer or the request of another session than the run record: no_answer, also with an approved line', () => {
  for (const sessionId of ['00000000-0000-4000-8000-000000000002', null, undefined]) {
    for (const pick of [answerEntry, requestEntry]) {
      const stdout = deriveStdout((entries) => {
        if (sessionId === undefined) delete pick(entries).sessionId;
        else pick(entries).sessionId = sessionId;
      });
      const result = run(stdout, RECORD);
      assert.equal(result.state, 'no_answer', String(sessionId));
      assert.equal(result.verdict, null);
      assert.equal(result.reason, 'answer does not belong to the session of the run record');
    }
  }
  assert.equal(answerEntry(loadStdout()).sessionId, RECORD.session_id, 'the recordings agree');
});

test('answer form 8, consistent fresh run: the recording is approved, the answer is the selected text', () => {
  const result = run(loadStdout(), RECORD);
  assert.equal(result.state, 'approved');
  assert.equal(result.answer, answerEntry(loadStdout()).content[0].text);
  assert.deepEqual(answerOf(loadStdout()), { ok: true, text: answerEntry(loadStdout()).content[0].text });
});

test('answer form 9, consistent resumed run: the answer of round two after its own request counts, round one does not', () => {
  const result = runRoundTwo(resumed(roundTwoAnswer()));
  assert.equal(result.state, 'revise');
  assert.equal(result.answer, 'Round two.\n\nVERDICT: REVISE');
});

test('a run record whose end lies before its start within the same millisecond gives no assignment of this run', () => {
  const at = Date.parse('2026-10-14T08:20:30.000Z');
  const stdout = deriveStdout((entries) => { for (const entry of entries) entry.createdAt = at; });
  const reversed = deriveExport((o) => { o.started_at = '2026-10-14T08:20:30.000900Z'; o.ended_at = '2026-10-14T08:20:30.000100Z'; });
  assert.deepEqual(answerOf(stdout, { record: reversed }), { ok: false, reason: 'run record has no positive duration' });
  const equal = deriveExport((o) => { o.started_at = '2026-10-14T08:20:30.000500Z'; o.ended_at = '2026-10-14T08:20:30.000500Z'; });
  assert.deepEqual(answerOf(stdout, { record: equal }), { ok: false, reason: 'run record has no positive duration' }, 'no duration at all');
  const forward = deriveExport((o) => { o.started_at = '2026-10-14T08:20:30.000100Z'; o.ended_at = '2026-10-14T08:20:30.000900Z'; });
  assert.equal(answerOf(stdout, { record: forward }).ok, true, 'the same instants in their order');
});

test('answer: a run record that is not an object gives no assignment of this run, with its own reason', () => {
  for (const record of [null, undefined, [], 'record', 5]) {
    assert.deepEqual(answerOf(loadStdout(), { record }), { ok: false, reason: 'run record not readable' }, JSON.stringify(record));
  }
});

test('answer form 10, a complete old pair of output list and run record (the same request, the same session): no_answer, the run record lies outside the call', () => {
  const later = { startedAtMs: Date.parse(RECORD.ended_at) + 60000, endedAtMs: Date.parse(RECORD.ended_at) + 120000 };
  const result = run(loadStdout(), RECORD, { callWindow: later, resumedSession: RECORD.session_id });
  assert.equal(result.state, 'no_answer');
  assert.equal(result.verdict, null);
  assert.equal(result.reason, 'run record lies outside the time of this call');
  assert.equal(result.answer, undefined);
});

test('answer: the call window is cut to whole milliseconds on the side of the run record, nothing else is allowed for', () => {
  const startMs = Math.floor(Date.parse(RECORD.started_at));
  const endMs = Math.floor(Date.parse(RECORD.ended_at));
  assert.equal(run(loadStdout(), RECORD, { callWindow: { startedAtMs: startMs, endedAtMs: endMs } }).state, 'approved', 'the millisecond of start and end');
  assert.equal(run(loadStdout(), RECORD, { callWindow: { startedAtMs: startMs + 1, endedAtMs: endMs } }).reason, 'run record lies outside the time of this call', 'one millisecond too late a start');
  assert.equal(run(loadStdout(), RECORD, { callWindow: { startedAtMs: startMs, endedAtMs: endMs - 1 } }).reason, 'run record lies outside the time of this call', 'one millisecond too early an end');
  for (const callWindow of [undefined, null, {}, { startedAtMs: startMs }, { startedAtMs: '1', endedAtMs: endMs }, { startedAtMs: endMs, endedAtMs: startMs }]) {
    assert.equal(run(loadStdout(), RECORD, { callWindow }).reason, 'call window unknown', JSON.stringify(callWindow));
  }
  const nonZero = run(loadStdout(), RECORD, { exitCode: 3, callWindow: { startedAtMs: endMs + 1000, endedAtMs: endMs + 2000 } });
  assert.equal(nonZero.reason, 'non-zero exit code 3');
  assert.equal(nonZero.answer, undefined, 'an answer of a run record outside the call is never handed on, also for another exit code');
});

test('answer: a request or an answer created outside the time of the run record is no_answer', () => {
  for (const [pick, value] of [[requestEntry, BEFORE_RUN], [answerEntry, Date.parse(RECORD.ended_at) + 1000], [answerEntry, undefined], [requestEntry, '1791966006120']]) {
    const stdout = deriveStdout((entries) => {
      if (value === undefined) delete pick(entries).createdAt;
      else pick(entries).createdAt = value;
    });
    assert.equal(run(stdout, RECORD).reason, 'request or answer lies outside the time of the run record', String(value));
  }
  const early = deriveStdout((entries) => { answerEntry(entries).createdAt = requestEntry(entries).createdAt - 1; });
  assert.equal(run(early, RECORD).reason, 'request or answer lies outside the time of the run record', 'an answer before its request');
});

// ---------------------------------------------------------------------------------------------
// The session of the answer and of the run record

const SESSION = '00000000-0000-4000-8000-000000000001';

test('session: a resumed session whose run record names the requested session is evaluated', () => {
  assert.equal(run(loadStdout(), loadExport(), { resumedSession: SESSION }).state, 'approved');
  assert.equal(run(loadStdout(), loadExport(), { resumedSession: undefined }).state, 'approved', 'no comparison for a fresh session');
});

test('session: a resumed session whose run record names another or no session: error, no verdict', () => {
  for (const mutate of [(o) => { o.session_id = '00000000-0000-4000-8000-000000000002'; }, (o) => { o.session_id = null; }, (o) => { delete o.session_id; }]) {
    const result = run(loadStdout(), deriveExport(mutate), { resumedSession: SESSION });
    assert.equal(result.state, 'error');
    assert.equal(result.exit, RESULT_STATES.error);
    assert.equal(result.verdict, null);
    assert.equal(result.reason, 'resumed session has another session id');
  }
  const asked = run(loadStdout(), loadExport(), { resumedSession: 'another-session' });
  assert.equal(asked.state, 'error');
  assert.equal(asked.reason, 'resumed session has another session id');
});

test('session: a resumed session with a non-zero exit code is the exit code error, the session is not compared', () => {
  assert.equal(run(loadStdout(), loadExport(), { resumedSession: 'another-session', exitCode: 3 }).reason, 'non-zero exit code 3');
});

test('session: an answer that carries another session id than the run record is no_answer, also with an approved line', () => {
  for (const sessionId of ['00000000-0000-4000-8000-000000000002', null, undefined]) {
    const stdout = deriveStdout((entries) => {
      if (sessionId === undefined) delete answerEntry(entries).sessionId;
      else answerEntry(entries).sessionId = sessionId;
    });
    const result = run(stdout, loadExport());
    assert.equal(result.state, 'no_answer', String(sessionId));
    assert.equal(result.verdict, null);
    assert.equal(result.reason, 'answer does not belong to the session of the run record');
  }
  assert.equal(answerEntry(loadStdout()).sessionId, loadExport().session_id, 'the recordings agree');
});

test('session: the answer is bound to the run record also for a revise verdict', () => {
  const stdout = deriveStdout((entries) => {
    answerEntry(entries).content = [{ type: 'text', text: 'FINDING: f1 | MUST | notes.txt | line:1 | Wrong.\n\nVERDICT: REVISE' }];
    answerEntry(entries).sessionId = 'other';
  });
  assert.equal(run(stdout, loadExport()).state, 'no_answer');
});

test('answer: a part that is not text, or content that is not a list, is no answer text', () => {
  for (const content of [[{ type: 'text', text: 'Fine.\n\nVERDICT: APPROVED' }, { type: 'image' }], [{ type: 'text' }], 'VERDICT: APPROVED', null, [5]]) {
    const stdout = deriveStdout((entries) => { answerEntry(entries).content = content; });
    assert.deepEqual(answerOf(stdout), { ok: false, reason: 'answer has a part that is not text' }, JSON.stringify(content));
    assert.equal(run(stdout, loadExport()).state, 'no_answer', JSON.stringify(content));
  }
});

test('answer: text parts are joined in order without a separator', () => {
  const stdout = deriveStdout((entries) => {
    answerEntry(entries).content = [{ type: 'text', text: 'Fine.\n\n' }, { type: 'text', text: 'VERDICT: APPROVED' }];
  });
  assert.equal(answerOf(stdout).text, 'Fine.\n\nVERDICT: APPROVED');
  assert.equal(run(stdout, loadExport()).state, 'approved');
  const glued = deriveStdout((entries) => {
    answerEntry(entries).content = [{ type: 'text', text: 'Fine.' }, { type: 'text', text: 'VERDICT: APPROVED' }];
  });
  assert.equal(run(glued, loadExport()).state, 'no_answer', 'no line break between the parts, so the verdict is not on its own line');
});

// ---------------------------------------------------------------------------------------------
// C4: each variant leaves exactly one proof field missing

const C4_VARIANTS = [
  ['derived: vibe_version removed (version missing)', (o) => delete o.vibe_version, 'version'],
  ['derived: active_model removed (model missing)', (o) => delete o.config.active_model, 'model'],
  ['derived: started_at removed (duration missing)', (o) => delete o.started_at, 'duration_ms'],
  ['derived: ended_at removed (duration missing)', (o) => delete o.ended_at, 'duration_ms'],
  ['derived: usage removed', (o) => delete o.usage, 'usage'],
  ['derived: usage.input_tokens removed', (o) => delete o.usage.input_tokens, 'usage.input_tokens'],
  ['derived: usage.output_tokens removed', (o) => delete o.usage.output_tokens, 'usage.output_tokens'],
  ['derived: error removed (is_error missing)', (o) => delete o.error, 'is_error'],
  ['derived: session_id removed', (o) => delete o.session_id, 'session_id'],
  ['derived: outcome removed (abort_reason missing)', (o) => delete o.outcome, 'abort_reason'],
  ['derived: stop_reason removed (abort_reason missing)', (o) => delete o.stop_reason, 'abort_reason'],
];

for (const [name, mutate, field] of C4_VARIANTS) {
  test(`C4 ${name}: no_answer although the last line is a valid VERDICT: APPROVED`, () => {
    const result = run(loadStdout(), deriveExport(mutate));
    assert.equal(result.state, 'no_answer');
    assert.equal(result.exit, RESULT_STATES.no_answer);
    assert.equal(result.verdict, null);
    assert.ok(result.reason.includes(field), `reason names ${field}: ${result.reason}`);
  });
}

test('C4 no run record at all: no_answer, proof record missing', () => {
  for (const record of [undefined, '', 'not json', '[]']) {
    const result = run(loadStdout(), record);
    assert.equal(result.state, 'no_answer', String(record));
    assert.equal(result.reason, 'proof record missing', String(record));
    assert.equal(result.proof, undefined);
  }
});

test('C4 exit code missing in the run metadata: no_answer', () => {
  const result = run(loadStdout(), loadExport(), { exitCode: undefined });
  assert.equal(result.state, 'no_answer');
  assert.equal(result.reason, 'exit code missing');
});

// ---------------------------------------------------------------------------------------------
// C5: the recording with its unchanged final line; each variant tests one condition (some change
// several values of the run record to form it)

const C5_VARIANTS = [
  ['derived: non-zero exit code', null, { exitCode: 1 }, 'error', 'non-zero exit code 1'],
  ['derived: exit code 3 with a deadline record', (o) => { o.outcome = 'deadline'; o.exit_code = 3; o.usage = null; o.session_id = null; }, { exitCode: 3 }, 'error', 'non-zero exit code 3'],
  ['derived: usage error of a resumed session with a model (exit code 1)', (o) => { o.outcome = 'usage_error'; o.session_id = null; o.exit_code = 1; o.error = { message: '--model only applies to a new session', code: null }; }, { exitCode: 1 }, 'error', 'non-zero exit code 1'],
  ['derived: error set', (o) => { o.error = 'provider failed'; }, {}, 'error', 'proof record: error flag is set'],
  ['derived: model empty', (o) => { o.config.active_model = ''; }, {}, 'no_answer', 'proof field "model" must not be empty'],
  ['derived: duration zero', (o) => { o.ended_at = o.started_at; }, {}, 'no_answer', 'proof field "duration_ms"'],
  ['derived: outcome turn_limit', (o) => { o.outcome = 'turn_limit'; }, {}, 'no_answer', 'proof field "abort_reason"'],
  ['derived: outcome deadline', (o) => { o.outcome = 'deadline'; }, {}, 'no_answer', 'proof field "abort_reason"'],
  ['derived: stop_reason set', (o) => { o.stop_reason = 'length'; }, {}, 'no_answer', 'proof field "abort_reason"'],
  ['derived: session_id empty', (o) => { o.session_id = ''; }, {}, 'no_answer', 'proof field "session_id" must not be empty'],
  ['derived: usage null', (o) => { o.usage = null; }, {}, 'no_answer', 'proof field "usage" must be an object'],
  ['derived: negative token count', (o) => { o.usage.input_tokens = -1; }, {}, 'no_answer', 'proof field "usage.input_tokens"'],
];

for (const [name, mutate, over, state, reason] of C5_VARIANTS) {
  test(`C5 ${name}: ${state}, never approved`, () => {
    const result = run(loadStdout(), deriveExport(mutate ?? (() => {})), over);
    assert.equal(result.state, state);
    assert.equal(result.exit, RESULT_STATES[state]);
    assert.notEqual(result.state, 'approved');
    assert.ok(result.reason.includes(reason), `reason "${reason}" in: ${result.reason}`);
  });
}

// ---------------------------------------------------------------------------------------------
// The effective settings of the run record: each check has its own test

const SETTINGS_REFUSED = [
  ['enabled_tools with a second tool', (o) => { o.config.enabled_tools = ['read_file', 'bash']; }, 'effective settings differ: enabled_tools'],
  ['enabled_tools with another tool only', (o) => { o.config.enabled_tools = ['write_file']; }, 'effective settings differ: enabled_tools'],
  ['enabled_tools empty', (o) => { o.config.enabled_tools = []; }, 'effective settings differ: enabled_tools'],
  ['enabled_tools repeated', (o) => { o.config.enabled_tools = ['read_file', 'read_file']; }, 'effective settings differ: enabled_tools'],
  ['enabled_tools as text', (o) => { o.config.enabled_tools = 'read_file'; }, 'effective settings differ: enabled_tools'],
  ['enabled_tools missing', (o) => { delete o.config.enabled_tools; }, 'effective settings differ: enabled_tools'],
  ['outside_workdir allow', (o) => { o.config.outside_workdir = 'allow'; }, 'effective settings differ: outside_workdir'],
  ['outside_workdir deny', (o) => { o.config.outside_workdir = 'deny'; }, 'effective settings differ: outside_workdir'],
  ['outside_workdir missing', (o) => { delete o.config.outside_workdir; }, 'effective settings differ: outside_workdir'],
  ['bypass_tool_permissions true', (o) => { o.config.bypass_tool_permissions = true; }, 'effective settings differ: bypass_tool_permissions'],
  ['bypass_tool_permissions missing', (o) => { delete o.config.bypass_tool_permissions; }, 'effective settings differ: bypass_tool_permissions'],
  ['bypass_tool_permissions as text', (o) => { o.config.bypass_tool_permissions = 'false'; }, 'effective settings differ: bypass_tool_permissions'],
  ['config missing', (o) => { delete o.config; }, 'effective settings missing: config'],
  ['config not an object', (o) => { o.config = []; }, 'effective settings missing: config'],
];

for (const [name, mutate, reason] of SETTINGS_REFUSED) {
  test(`settings: ${name} is error with no verdict, although the last line is VERDICT: APPROVED`, () => {
    const result = run(loadStdout(), deriveExport(mutate));
    assert.equal(result.state, 'error');
    assert.equal(result.exit, RESULT_STATES.error);
    assert.equal(result.verdict, null);
    assert.equal(result.reason, reason);
  });
}

test('settings: the recording passes; enable_auto_approve and disabled_tools are not part of the check', () => {
  assert.deepEqual(checkEffectiveSettings(loadExport()), { ok: true });
  assert.equal(loadExport().config.enable_auto_approve, true, 'the recording carries the measured value');
  assert.deepEqual(checkEffectiveSettings(deriveExport((o) => { o.config.enable_auto_approve = false; o.config.disabled_tools = []; })), { ok: true });
});

test('settings: a run with a non-zero exit code is the exit code error, the settings are not looked at', () => {
  const result = run(loadStdout(), deriveExport((o) => { o.config.enabled_tools = ['read_file', 'bash']; }), { exitCode: 3 });
  assert.equal(result.state, 'error');
  assert.equal(result.reason, 'non-zero exit code 3');
});

test('resumed model: the run record must name exactly the model asked for, otherwise error with its own reason', () => {
  const model = loadExport().config.active_model;
  assert.equal(run(loadStdout(), loadExport(), { resumedModel: model }).state, 'approved');
  for (const asked of ['another-model', model.toUpperCase(), `${model} `, '']) {
    const result = run(loadStdout(), loadExport(), { resumedModel: asked });
    assert.equal(result.state, 'error', JSON.stringify(asked));
    assert.equal(result.verdict, null);
    assert.equal(result.reason, 'resumed session answered with another model');
  }
  assert.equal(run(loadStdout(), loadExport(), { resumedModel: undefined }).state, 'approved', 'no comparison for a fresh session');
});

test('resumed model: a run with a non-zero exit code is the exit code error, the model is not compared', () => {
  const result = run(loadStdout(), loadExport(), { resumedModel: 'another-model', exitCode: 3 });
  assert.equal(result.reason, 'non-zero exit code 3');
});

test('exit code: a run record with another exit code than the run is no_answer', () => {
  for (const mutate of [(o) => { o.exit_code = 1; }, (o) => { delete o.exit_code; }, (o) => { o.exit_code = '0'; }, (o) => { o.exit_code = null; }]) {
    const result = run(loadStdout(), deriveExport(mutate));
    assert.equal(result.state, 'no_answer');
    assert.equal(result.reason, 'run record exit code does not match the exit code of the run');
  }
});

// ---------------------------------------------------------------------------------------------
// C8

test('C8: the proof values only in the answer text and no run record: no_answer', () => {
  const answer = [
    'model: zai-glm-5-3-flash-vibe-free, is_error: false, duration_ms: 7621, exit_code: 0,',
    'session_id: s-1, usage: {input_tokens: 9814, output_tokens: 96}, abort_reason: null, version: 3.1.3',
    '',
    'VERDICT: APPROVED',
  ].join('\n');
  const result = run(withAnswer(answer), undefined);
  assert.equal(result.state, 'no_answer');
  assert.equal(result.reason, 'proof record missing');
});

test('C8: the run record without its metadata fields but with proof values in the text: no_answer', () => {
  const record = deriveExport((o) => {
    for (const key of ['vibe_version', 'usage', 'error', 'session_id', 'started_at', 'ended_at', 'outcome', 'stop_reason']) delete o[key];
    delete o.config.active_model;
  });
  const result = run(withAnswer('model: x, is_error: false, duration_ms: 5\n\nVERDICT: APPROVED'), record);
  assert.equal(result.state, 'no_answer');
  assert.equal(result.reason, 'proof field "version" missing');
});

test('an unreadable stdout with a non-zero exit code is error, not no_answer', () => {
  const result = run('not json', loadExport(), { exitCode: 2 });
  assert.equal(result.state, 'error');
  assert.equal(result.reason, 'non-zero exit code 2');
});

test('an unreadable stdout with exit code 0 and a good run record is no_answer: there is no answer', () => {
  const result = run('not json', loadExport());
  assert.equal(result.state, 'no_answer');
  assert.equal(result.reason, 'output not readable');
});

test('the checks do not throw on bad input', () => {
  for (const bad of [undefined, null, 5, {}, []]) {
    assert.doesNotThrow(() => evaluateVibeRun(bad));
    assert.doesNotThrow(() => mapProof(bad, bad));
    assert.doesNotThrow(() => checkEffectiveSettings(bad));
    assert.doesNotThrow(() => selectAnswer(bad));
    assert.equal(selectAnswer(bad).ok, false);
    assert.doesNotThrow(() => selectAnswer({ entries: bad, requestText: recordedRequest(), record: bad }));
  }
  assert.equal(evaluateVibeRun(undefined).state, 'no_answer');
});
