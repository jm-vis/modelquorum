// The review rubric as a fixed text of the protocol, its id, and the place where
// the building blocks join it to the question (the text for the guest). No guest is started here; the
// rows through `modelquorum ask` with the stand-ins are in `tests/ask-entry.test.mjs`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as contract from '../protocol/contract.mjs';
import { MAX_QUESTION_LENGTH, REVIEW_CRITERIA, REVIEW_FORM, REVIEW_RUBRIC } from '../protocol/contract.mjs';
import { validateRequest } from '../protocol/validate.mjs';
import { FORMAT_VERSION, RUBRIC_ID } from '../scripts/ask.mjs';
import { buildCall as buildClaudeCall } from '../tools/claude/recipe.mjs';
import { buildCall as buildCodexCall } from '../tools/codex/recipe.mjs';
import { guestQuestion, requestFields } from '../tools/shared/recipe.mjs';
import { buildCall as buildVibeCall } from '../tools/vibe/recipe.mjs';
import { makeWorkspace, validRequest } from './helpers.mjs';

const sha256 = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex');

/** The precedence sentence of the form section. */
const PRECEDENCE = 'This form overrides any other form the question asks for.';

/** The remedy sentence of the form section, directly before the precedence sentence. */
const REMEDY = 'Each MUST text ends with the smallest fix as literal replacement text.';

/** The verdict sentence, written out (the contract exports it as `VERDICT_INSTRUCTION`). */
const VERDICT_INSTRUCTION = 'End your answer with exactly one of these lines: `VERDICT: APPROVED` or `VERDICT: REVISE`.';

/** The number of times `part` occurs in `text`. */
const occurrences = (text, part) => text.split(part).length - 1;

test('rubric: the block is the criteria section, one line feed and the form section, without a final line feed; 1597 UTF-16 code units, at most 1600', () => {
  assert.ok(REVIEW_RUBRIC === `${REVIEW_CRITERIA}\n${REVIEW_FORM}`, 'the block is the two sections joined by one line feed');
  assert.equal(REVIEW_RUBRIC.length, 1597);
  assert.ok(REVIEW_RUBRIC.length <= 1600, 'the limit for the whole block');
  assert.equal(REVIEW_RUBRIC.endsWith('\n'), false);
  assert.equal(REVIEW_RUBRIC.includes('\r'), false);
  assert.equal(REVIEW_CRITERIA.split('\n').length, 9, 'the criteria section has nine lines');
  assert.equal(REVIEW_FORM.includes('\n'), false, 'the form section is one line');
  assert.ok([...REVIEW_RUBRIC].every((char) => char === '\n' || (char >= ' ' && char <= '~')), 'printable ASCII and line feeds only');
});

test('rubric: each section with a final line feed has the SHA-256 of its source file', () => {
  assert.equal(sha256(`${REVIEW_CRITERIA}\n`), 'bdb92b8a3387e65b0e3875819c962f751fb7a7248aec3700596347fbe9cae4dc');
  // the form section (verdict sentence last)
  assert.equal(sha256(`${REVIEW_FORM}\n`), '84a07ce4a2d0205fc3db926fd56cb26e79a19c784ba91345dbfec8cf983f866e');
});

test('rubric: the rubric id is sha256: and the 64 lower-case hexadecimal digits of SHA-256 over the UTF-8 bytes of the block; the format version is 7', () => {
  assert.equal(RUBRIC_ID, `sha256:${sha256(REVIEW_RUBRIC)}`);
  assert.equal(RUBRIC_ID, 'sha256:65797bab661f587913c1a5618d4644ce98044fb39d633eafb9192b09b5e1517b');
  assert.ok(/^sha256:[0-9a-f]{64}$/.test(RUBRIC_ID));
  assert.equal(FORMAT_VERSION, 7);
});

test('rubric: the form section holds the precedence sentence once and names the three line kinds and both verdict lines', () => {
  assert.equal(occurrences(REVIEW_RUBRIC, PRECEDENCE), 1);
  assert.ok(REVIEW_FORM.endsWith(`${PRECEDENCE} ${VERDICT_INSTRUCTION}`));
  for (const part of ['`FINDING: <id> | <level> | <file> | <location> | <text>`', '`CLASS: <finding id> | <class id>`', '`OPEN: <id> | <file> | <location> | <text>`', '`VERDICT: APPROVED`', '`VERDICT: REVISE`']) {
    assert.equal(occurrences(REVIEW_FORM, part), 1, part);
  }
});

test('rubric: the form section holds the remedy sentence once, with one space before it, then the precedence sentence, then the verdict sentence last', () => {
  // the end of the sentence before the remedy sentence (the OPEN line), so a second space before it fails
  const tail = `<text>\`. ${REMEDY} ${PRECEDENCE} ${VERDICT_INSTRUCTION}`;
  assert.equal(occurrences(REVIEW_RUBRIC, REMEDY), 1);
  assert.equal(occurrences(REVIEW_FORM, tail), 1, 'one space between each of the last four sentences');
  assert.ok(REVIEW_FORM.endsWith(tail), 'the verdict sentence is last');
});

test('rubric: the verdict sentence is the last sentence of the question as the guest gets it, with both verdict lines written out', () => {
  assert.equal(contract.VERDICT_INSTRUCTION, VERDICT_INSTRUCTION);
  assert.equal(occurrences(REVIEW_RUBRIC, VERDICT_INSTRUCTION), 1);
  assert.ok(REVIEW_RUBRIC.endsWith(VERDICT_INSTRUCTION));
  assert.ok(guestQuestion('Is it right?').endsWith(VERDICT_INSTRUCTION));
});

test('rubric: each recipe (claude, codex, vibe) ends the text for the guest with the verdict sentence as last non-empty line', () => {
  const ws = makeWorkspace();
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-recipe-'));
  try {
    const root = fs.realpathSync.native(ws.root);
    const validated = (tool) => {
      const checked = validateRequest(JSON.stringify(validRequest({ tool, question: 'Is it right?' })), ws.root);
      assert.equal(checked.ok, true, tool);
      return checked.request;
    };
    const texts = {
      claude: buildClaudeCall({ root, maxTurns: 5, request: validated('claude') }).stdin,
      codex: buildCodexCall({ root, answerFile: path.join(scratch, 'answer.txt'), request: validated('codex') }).stdin,
      vibe: buildVibeCall({ root, maxTurns: 5, model: 'test-model', requestFile: path.join(scratch, 'request.txt'), outputDir: path.join(scratch, 'out'), request: validated('vibe') }).promptText,
    };
    for (const [tool, text] of Object.entries(texts)) {
      const lines = text.split('\n').filter((line) => line.trim() !== '');
      assert.equal(lines.at(-1), VERDICT_INSTRUCTION, tool);
      assert.equal(occurrences(text, 'with nothing after it'), 0, `no second verdict wording, ${tool}`);
    }
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
    ws.cleanup();
  }
});

test('rubric: requestFields gives the question of the request, an empty line and the block; the validated request keeps its question', () => {
  const ws = makeWorkspace();
  try {
    const checked = validateRequest(JSON.stringify(validRequest({ question: 'Is it right?' })), ws.root);
    assert.equal(checked.ok, true);
    const fields = requestFields(checked.request);
    assert.ok(fields.question === `Is it right?\n\n${REVIEW_RUBRIC}`, 'the question as the guest gets it');
    assert.ok(guestQuestion('Is it right?') === fields.question, 'one rule for the joined text');
    assert.equal(checked.request.question, 'Is it right?', 'the request is not changed');
  } finally {
    ws.cleanup();
  }
});

test('rubric: each recipe (claude, codex, vibe) puts the block once into the text for the guest, directly after the question, for a question of MAX_QUESTION_LENGTH UTF-16 code units', () => {
  const ws = makeWorkspace();
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-recipe-'));
  try {
    const root = fs.realpathSync.native(ws.root);
    const question = 'q'.repeat(MAX_QUESTION_LENGTH);
    const validated = (tool) => {
      const checked = validateRequest(JSON.stringify(validRequest({ tool, question })), ws.root);
      assert.equal(checked.ok, true, tool);
      return checked.request;
    };
    const texts = {
      claude: buildClaudeCall({ root, maxTurns: 5, request: validated('claude') }).stdin,
      codex: buildCodexCall({ root, answerFile: path.join(scratch, 'answer.txt'), request: validated('codex') }).stdin,
      vibe: buildVibeCall({ root, maxTurns: 5, model: 'test-model', requestFile: path.join(scratch, 'request.txt'), outputDir: path.join(scratch, 'out'), request: validated('vibe') }).promptText,
    };
    for (const [tool, text] of Object.entries(texts)) {
      assert.equal(typeof text, 'string', tool);
      assert.equal(occurrences(text, REVIEW_RUBRIC), 1, `the block once, ${tool}`);
      assert.equal(occurrences(text, `Question:\n${question}\n\n${REVIEW_RUBRIC}\n`), 1, `the block directly after the question, ${tool}`);
      assert.equal(occurrences(text, PRECEDENCE), 1, `the precedence sentence once, ${tool}`);
    }
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
    ws.cleanup();
  }
});
