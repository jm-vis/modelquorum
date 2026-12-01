// Self-test evaluation for Codex: the fresh sample word must be in the decoded final answer text.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkSampleWord } from '../tools/codex/selftest-check.mjs';
import { FIXTURE_ANSWER } from './codex-helpers.mjs';

const WORD = 'word-1a2b3c4d';

const callResult = (over = {}) => ({ state: 'approved', exit: 0, verdict: 'APPROVED', reason: 'verdict line found', started: true, stdout: '', answer: FIXTURE_ANSWER, ...over });

test('an approved answer without the sample word is not green', () => {
  const checked = checkSampleWord({ result: callResult(), word: WORD });
  assert.equal(checked.state, 'no_answer');
  assert.equal(checked.exit, 11);
  assert.equal(checked.verdict, null);
  assert.equal(checked.reason, 'sample word missing in the answer');
  assert.equal(checked.fileRead, 'missing in the answer');
});

test('the sample word only outside the answer text (in the output) is not green', () => {
  const checked = checkSampleWord({ result: callResult({ stdout: `{"type":"item.completed","text":"${WORD}"}` }), word: WORD });
  assert.equal(checked.state, 'no_answer');
  assert.equal(checked.fileRead, 'missing in the answer');
});

test('the sample word in the answer text keeps approved', () => {
  const checked = checkSampleWord({ result: callResult({ answer: `The sample word is "${WORD}".\n\nVERDICT: APPROVED` }), word: WORD });
  assert.equal(checked.state, 'approved');
  assert.equal(checked.exit, 0);
  assert.equal(checked.fileRead, 'ok');
});

test('a state other than approved is passed through unchanged', () => {
  const checked = checkSampleWord({ result: callResult({ state: 'error', exit: 12, verdict: null, reason: 'proof record: error flag is set' }), word: WORD });
  assert.equal(checked.state, 'error');
  assert.equal(checked.reason, 'proof record: error flag is set');
  assert.equal(checked.fileRead, 'missing in the answer');
});

test('bad input gives a result, never a throw', () => {
  for (const bad of [undefined, null, {}, { result: {}, word: WORD }, { result: callResult(), word: '' }, { result: callResult({ state: 'unknown' }), word: WORD }]) {
    let checked;
    assert.doesNotThrow(() => { checked = checkSampleWord(bad); });
    assert.notEqual(checked.state, 'approved');
  }
});
