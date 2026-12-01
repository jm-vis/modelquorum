// Self-test evaluation: the fresh sample word must be in the decoded final answer text.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateClaudeRun } from '../tools/claude/proof.mjs';
import { checkSampleWord } from '../tools/claude/selftest-check.mjs';
import { derive, RECORDING_VERSION } from './claude-helpers.mjs';

const WORD = 'word-1a2b3c4d';

function callResult(output) {
  const stdout = JSON.stringify(output);
  return { ...evaluateClaudeRun({ stdout, exitCode: 0, version: RECORDING_VERSION }), started: true, stdout };
}

test('an approved answer without the sample word is not green', () => {
  const checked = checkSampleWord({ result: callResult(derive(() => {})), word: WORD });
  assert.equal(checked.state, 'no_answer');
  assert.equal(checked.exit, 11);
  assert.equal(checked.verdict, null);
  assert.equal(checked.reason, 'sample word missing in the answer');
  assert.equal(checked.fileRead, 'missing in the answer');
});

test('the sample word only outside the answer text is not green', () => {
  const output = derive((o) => {
    o.modelUsage = { 'claude-sonnet-5-5': o.modelUsage['claude-sonnet-5-5'] };
    o.session_id = `s-${WORD}`;
  });
  const checked = checkSampleWord({ result: callResult(output), word: WORD });
  assert.equal(checked.state, 'no_answer');
  assert.equal(checked.fileRead, 'missing in the answer');
});

test('the sample word in the answer text keeps approved', () => {
  const output = derive((o) => {
    o.result = `The sample word is "${WORD}".\n\nVERDICT: APPROVED`;
  });
  const checked = checkSampleWord({ result: callResult(output), word: WORD });
  assert.equal(checked.state, 'approved');
  assert.equal(checked.exit, 0);
  assert.equal(checked.fileRead, 'ok');
});

test('a state other than approved is passed through unchanged', () => {
  const output = derive((o) => {
    o.is_error = true;
  });
  const checked = checkSampleWord({ result: callResult(output), word: WORD });
  assert.equal(checked.state, 'error');
  assert.equal(checked.fileRead, 'missing in the answer');
});

test('bad input gives a result, never a throw', () => {
  for (const bad of [undefined, null, {}, { result: {}, word: WORD }, { result: callResult(derive(() => {})), word: '' }]) {
    let checked;
    assert.doesNotThrow(() => { checked = checkSampleWord(bad); });
    assert.notEqual(checked.state, 'approved');
  }
});
