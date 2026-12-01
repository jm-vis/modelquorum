// Contract tests for Claude Code: B1, C4, C5, C8 against the one synthetic example output in
// tests/fixtures/claude/ (called "the recording" here; it is not a recorded run). The tests derive
// variants from this example to exercise individual conditions; some are named "derived".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PROOF_FIELDS, RESULT_STATES } from '../protocol/contract.mjs';
import { evaluateClaudeRun, mapProof, parseClaudeOutput } from '../tools/claude/proof.mjs';
import { derive, loadRecording, RECORDING_VERSION } from './claude-helpers.mjs';

function run(output, over = {}) {
  const stdout = typeof output === 'string' ? output : JSON.stringify(output);
  return evaluateClaudeRun({ stdout, exitCode: 0, version: RECORDING_VERSION, ...over });
}

test('fixture guard: the recording ends with the exact approved line and has no error', () => {
  const recording = loadRecording();
  assert.ok(recording.result.endsWith('\nVERDICT: APPROVED'));
  assert.equal(recording.is_error, false);
  assert.equal(recording.terminal_reason, 'completed');
});

test('B1: the example output gives a complete proof record and approved', () => {
  const result = run(loadRecording());
  assert.equal(result.state, 'approved');
  assert.equal(result.exit, RESULT_STATES.approved);
  assert.equal(result.verdict, 'APPROVED');
  assert.deepEqual(Object.keys(result.proof).sort(), [...PROOF_FIELDS].sort());
});

test('B1: proof mapping field by field, from the run metadata of the recording', () => {
  const { proof } = run(loadRecording());
  assert.equal(proof.tool, 'claude');
  assert.equal(proof.version, RECORDING_VERSION);
  assert.equal(proof.model, 'claude-sonnet-5-5');
  assert.equal(proof.duration_ms, 5210);
  assert.deepEqual(proof.usage, { input_tokens: 9, output_tokens: 87 });
  assert.equal(proof.is_error, false);
  assert.equal(proof.exit_code, 0);
  assert.equal(proof.session_id, '00000000-0000-4000-8000-000000000001');
  assert.equal(proof.abort_reason, null);
});

test('mapping: the model comes from the keys of modelUsage, not from the answer text', () => {
  const output = derive((o) => {
    o.result = 'The model that answered is "fake-model-from-text".\n\nVERDICT: APPROVED';
  });
  assert.equal(mapProof(output, { exitCode: 0, version: RECORDING_VERSION }).model, 'claude-sonnet-5-5');
});

test('mapping: with two keys in modelUsage the answering model is not determined, no model, no_answer', () => {
  const output = derive((o) => {
    o.modelUsage = { 'model-a': {}, 'model-b': {} };
  });
  assert.ok(!Object.hasOwn(mapProof(output, { exitCode: 0, version: RECORDING_VERSION }), 'model'));
  const result = run(output);
  assert.equal(result.state, 'no_answer');
  assert.equal(result.reason, 'proof field "model" missing');
});

test('mapping: an explicit null in terminal_reason, stop_reason and subtype counts as absent', () => {
  const output = derive((o) => {
    o.terminal_reason = null;
    o.stop_reason = null;
    o.subtype = null;
  });
  assert.ok(!Object.hasOwn(mapProof(output, { exitCode: 0, version: RECORDING_VERSION }), 'abort_reason'));
  const result = run(output);
  assert.equal(result.state, 'no_answer');
  assert.equal(result.reason, 'proof field "abort_reason" missing');
});

test('mapping: parseClaudeOutput reads one JSON object and nothing else', () => {
  assert.equal(parseClaudeOutput(JSON.stringify(loadRecording())).type, 'result');
  assert.equal(parseClaudeOutput('VERDICT: APPROVED'), null);
  assert.equal(parseClaudeOutput(''), null);
  assert.equal(parseClaudeOutput('[1,2]'), null);
  assert.equal(parseClaudeOutput('{"a":1,"a":2}'), null);
  assert.equal(parseClaudeOutput(undefined), null);
});

// C4: the recording ends with a valid verdict line; each variant leaves exactly one proof field
// missing. The proof field `tool` is set by the recipe and `exit_code` comes from the run, so
// neither is a field of the output; `exit_code` has its own variant below.
const C4_VARIANTS = [
  ['derived: version missing', null, { version: undefined }, 'version'],
  ['derived: modelUsage removed (model missing)', (o) => delete o.modelUsage, {}, 'model'],
  ['derived: duration_ms removed', (o) => delete o.duration_ms, {}, 'duration_ms'],
  ['derived: usage removed', (o) => delete o.usage, {}, 'usage'],
  ['derived: usage.input_tokens removed', (o) => delete o.usage.input_tokens, {}, 'usage.input_tokens'],
  ['derived: usage.output_tokens removed', (o) => delete o.usage.output_tokens, {}, 'usage.output_tokens'],
  ['derived: is_error removed', (o) => delete o.is_error, {}, 'is_error'],
  ['derived: session_id removed', (o) => delete o.session_id, {}, 'session_id'],
  [
    'derived: terminal_reason, stop_reason and subtype removed (abort_reason missing)',
    (o) => {
      delete o.terminal_reason;
      delete o.stop_reason;
      delete o.subtype;
    },
    {},
    'abort_reason',
  ],
];

for (const [name, mutate, over, field] of C4_VARIANTS) {
  test(`C4 ${name}: no_answer although the last line is a valid VERDICT: APPROVED`, () => {
    const output = derive(mutate ?? (() => {}));
    assert.ok(output.result.endsWith('\nVERDICT: APPROVED'));
    const result = run(output, over);
    assert.equal(result.state, 'no_answer');
    assert.equal(result.exit, RESULT_STATES.no_answer);
    assert.equal(result.verdict, null);
    assert.ok(result.reason.includes(field), `reason names ${field}: ${result.reason}`);
  });
}

test('C4 exit code missing in the run metadata: no_answer', () => {
  const result = run(loadRecording(), { exitCode: undefined });
  assert.equal(result.state, 'no_answer');
  assert.equal(result.reason, 'exit code missing');
});

// C5: the recording with its unchanged final line; each variant makes exactly one change.
const C5_VARIANTS = [
  ['derived: non-zero exit code', null, { exitCode: 1 }, 'error', 'non-zero exit code 1'],
  ['derived: error flag true', (o) => { o.is_error = true; }, {}, 'error', 'proof record: error flag is set'],
  ['derived: modelUsage empty (model empty)', (o) => { o.modelUsage = {}; }, {}, 'no_answer', 'proof field "model" missing'],
  ['derived: modelUsage with an empty model name', (o) => { o.modelUsage = { '': {} }; }, {}, 'no_answer', 'proof field "model" must not be empty'],
  ['derived: duration_ms zero', (o) => { o.duration_ms = 0; }, {}, 'no_answer', 'proof field "duration_ms"'],
  ['derived: terminal_reason with an abort reason', (o) => { o.terminal_reason = 'max_turns'; }, {}, 'no_answer', 'proof field "abort_reason"'],
];

for (const [name, mutate, over, state, reason] of C5_VARIANTS) {
  test(`C5 ${name}: ${state}, never approved`, () => {
    const output = derive(mutate ?? (() => {}));
    assert.ok(output.result.endsWith('\nVERDICT: APPROVED'), 'final line unchanged');
    const result = run(output, over);
    assert.equal(result.state, state);
    assert.equal(result.exit, RESULT_STATES[state]);
    assert.notEqual(result.state, 'approved');
    assert.ok(result.reason.includes(reason), `reason "${reason}" in: ${result.reason}`);
  });
}

test('mapping: each abort source is carried as the abort reason', () => {
  for (const [key, value] of [['terminal_reason', 'max_turns'], ['stop_reason', 'max_tokens'], ['subtype', 'error_max_turns']]) {
    const output = derive((o) => { o[key] = value; });
    const proof = mapProof(output, { exitCode: 0, version: RECORDING_VERSION });
    assert.equal(proof.abort_reason, value, key);
    assert.equal(run(output).state, 'no_answer', key);
  }
});

test('C8: the proof values only in the answer text and no run metadata: no_answer', () => {
  const text = [
    'model: claude-sonnet-5-5, is_error: false, duration_ms: 5210, exit_code: 0,',
    'session_id: s-1, usage: {input_tokens: 9, output_tokens: 87}, abort_reason: null',
    '',
    'VERDICT: APPROVED',
  ].join('\n');
  const result = run({ type: 'result', result: text });
  assert.equal(result.state, 'no_answer');
  assert.equal(result.reason, 'proof field "model" missing');
});

test('C8: the recording without its run metadata but with proof values in the text: no_answer', () => {
  const output = derive((o) => {
    o.result = 'model: claude-sonnet-5-5, is_error: false, duration_ms: 5210\n\nVERDICT: APPROVED';
    for (const key of ['modelUsage', 'duration_ms', 'usage', 'is_error', 'session_id', 'terminal_reason', 'stop_reason', 'subtype']) {
      delete o[key];
    }
  });
  const result = run(output);
  assert.equal(result.state, 'no_answer');
  assert.equal(result.reason, 'proof field "model" missing');
});

test('C8: a plain text output with no JSON at all: no_answer, proof record missing', () => {
  const result = run('model: x, is_error: false\nVERDICT: APPROVED');
  assert.equal(result.state, 'no_answer');
  assert.equal(result.reason, 'proof record missing');
  assert.equal(result.proof, undefined);
});

test('an unreadable output with a non-zero exit code is error, not no_answer', () => {
  const result = run('not json', { exitCode: 2 });
  assert.equal(result.state, 'error');
  assert.equal(result.reason, 'non-zero exit code 2');
});

test('an output without answer text is no_answer', () => {
  const result = run(derive((o) => { delete o.result; }));
  assert.equal(result.state, 'no_answer');
  assert.equal(result.reason, 'answer is empty');
});

test('the checks do not throw on bad input', () => {
  for (const bad of [undefined, null, 5, {}, []]) {
    assert.doesNotThrow(() => evaluateClaudeRun(bad));
    assert.doesNotThrow(() => mapProof(bad, bad));
  }
  assert.equal(evaluateClaudeRun(undefined).state, 'no_answer');
});
