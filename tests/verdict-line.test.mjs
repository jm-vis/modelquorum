// The verdict-line reader works on text alone: C6, C6a and C7.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readVerdictLine } from '../protocol/validate.mjs';
import { APPROVED_LINE, REVISE_LINE } from './helpers.mjs';

const verdictOf = (text) => readVerdictLine(text).verdict;

test('exact line alone as last line gives APPROVED and REVISE', () => {
  assert.equal(verdictOf(APPROVED_LINE), 'APPROVED');
  assert.equal(verdictOf(REVISE_LINE), 'REVISE');
  assert.equal(verdictOf(`Findings follow.\n${APPROVED_LINE}`), 'APPROVED');
  assert.equal(verdictOf(`Findings follow.\n${REVISE_LINE}`), 'REVISE');
});

test('trailing line endings and blank lines around the verdict line are ignored', () => {
  assert.equal(verdictOf(`${APPROVED_LINE}\n`), 'APPROVED');
  assert.equal(verdictOf(`${APPROVED_LINE}\r\n`), 'APPROVED');
  assert.equal(verdictOf(`${APPROVED_LINE}\r`), 'APPROVED');
  assert.equal(verdictOf(`${APPROVED_LINE}\n\n`), 'APPROVED');
  assert.equal(verdictOf(`${APPROVED_LINE}\r\n\r\n`), 'APPROVED');
  assert.equal(verdictOf(`${APPROVED_LINE}\n \n\t\n`), 'APPROVED');
  assert.equal(verdictOf(`\n\n${REVISE_LINE}`), 'REVISE');
  assert.equal(verdictOf(`\n  \nFindings.\n\n${REVISE_LINE}\n\n`), 'REVISE');
  // a CR inside the line is no line ending
  assert.equal(verdictOf(`${APPROVED_LINE}\r\r\n`), null);
});

test('bold, underline, italic and backtick emphasis around the verdict line is removed', () => {
  for (const line of ['**VERDICT: APPROVED**', '__VERDICT: APPROVED__', '*VERDICT: APPROVED*', '`VERDICT: APPROVED`', '**`VERDICT: APPROVED`**', '  **VERDICT: APPROVED**  ', '\tVERDICT: APPROVED\t', ' VERDICT: APPROVED', 'VERDICT: APPROVED ']) {
    assert.equal(verdictOf(`Findings follow.\n${line}`), 'APPROVED', JSON.stringify(line));
  }
  assert.equal(verdictOf('Fine.\n**VERDICT: REVISE**'), 'REVISE');
  assert.equal(verdictOf('Fine.\n`VERDICT: REVISE`'), 'REVISE');
});

test('emphasis marks count only in pairs around the whole verdict line: single, repeated, without end, without content', () => {
  // single and repeated pairs count
  assert.equal(verdictOf('`VERDICT: REVISE`'), 'REVISE');
  assert.equal(verdictOf('***VERDICT: REVISE***'), 'REVISE');
  assert.equal(verdictOf('__**VERDICT: REVISE**__'), 'REVISE');
  // without end, mismatched, without content, marks only
  for (const line of ['**VERDICT: APPROVED', 'VERDICT: APPROVED**', '**VERDICT: APPROVED*_', '`VERDICT: APPROVED*', '****', '**', '``', '*', '** **']) {
    assert.deepEqual(readVerdictLine(`text\n${line}`), { verdict: null, reason: 'no verdict line' }, JSON.stringify(line));
  }
  // three backticks open a code block: the line is a fence, not a verdict line
  assert.deepEqual(readVerdictLine('text\n```VERDICT: APPROVED```'), { verdict: null, reason: 'answer ends inside an open code block' });
});

test('the one verdict line counts although text follows it', () => {
  assert.equal(verdictOf(`${APPROVED_LINE}\nThanks for reading.`), 'APPROVED');
  assert.equal(verdictOf(`Findings.\n**VERDICT: REVISE**\n\nLet me know if you need more.`), 'REVISE');
  assert.deepEqual(readVerdictLine(`a\n${APPROVED_LINE}\nb`), { verdict: 'APPROVED', reason: 'verdict line found' });
});

test('two verdict lines give no verdict, also with emphasis or text between them', () => {
  for (const text of [`${APPROVED_LINE}\n${APPROVED_LINE}`, `**VERDICT: APPROVED**\nnote\n${REVISE_LINE}`, `\`VERDICT: REVISE\`\n${APPROVED_LINE}\nafter`]) {
    assert.deepEqual(readVerdictLine(text), { verdict: null, reason: 'more than one verdict line' }, JSON.stringify(text));
  }
});

test('a verdict line in an open code block gives no verdict; one in a closed code block does not count', () => {
  assert.deepEqual(readVerdictLine(`text\n\`\`\`\n${APPROVED_LINE}`), { verdict: null, reason: 'answer ends inside an open code block' });
  assert.deepEqual(readVerdictLine(`text\n\`\`\`\n**VERDICT: APPROVED**\n`), { verdict: null, reason: 'answer ends inside an open code block' });
  assert.deepEqual(readVerdictLine(`text\n\`\`\`\n${APPROVED_LINE}\n\`\`\`\nno verdict here`), { verdict: null, reason: 'no verdict line' });
  assert.deepEqual(readVerdictLine(`\`\`\`\n${APPROVED_LINE}\n\`\`\`\n${REVISE_LINE}\nafter`), { verdict: 'REVISE', reason: 'verdict line found' });
});

test('a verdict line before a code block that stays open gives no verdict', () => {
  assert.deepEqual(readVerdictLine(`${APPROVED_LINE}\n~~~\nexample`), { verdict: null, reason: 'answer ends inside an open code block' });
  assert.deepEqual(readVerdictLine(`${APPROVED_LINE}\n\`\`\`\nexample`), { verdict: null, reason: 'answer ends inside an open code block' });
  assert.deepEqual(readVerdictLine(`Findings.\n**VERDICT: REVISE**\n\`\`\`js\nexample\n`), { verdict: null, reason: 'answer ends inside an open code block' });
});

test('CRLF answers with emphasis and text after the verdict line are read', () => {
  assert.equal(verdictOf(`a\r\n**VERDICT: REVISE**\r\nmore\r\n`), 'REVISE');
  assert.equal(verdictOf(`a\r\n\`\`\`\r\n${APPROVED_LINE}\r\n\`\`\`\r\nb\r\n`), null);
});

test('a verdict in lower case or mixed case is no verdict line', () => {
  for (const line of ['verdict: approved', 'VERDICT: approved', '**verdict: revise**', 'Verdict: REVISE']) {
    assert.deepEqual(readVerdictLine(`Fine.\n${line}`), { verdict: null, reason: 'no verdict line' }, JSON.stringify(line));
  }
});

test('CRLF documents are read line by line', () => {
  assert.equal(verdictOf(`a\r\nb\r\n${APPROVED_LINE}\r\n`), 'APPROVED');
  assert.equal(verdictOf(`text\r\n\`\`\`\r\nquote\r\n\`\`\`\r\n${APPROVED_LINE}`), 'APPROVED');
  assert.equal(verdictOf(`text\r\n\`\`\`\r\nquote\r\n${APPROVED_LINE}`), null);
});

test('a CR in the middle of the last line is not approval', () => {
  assert.equal(verdictOf(`foo\r${APPROVED_LINE}`), null);
  assert.equal(verdictOf('VERDICT:\rAPPROVED'), null);
  assert.equal(verdictOf('VERDICT: APPR\rOVED'), null);
});

test('C6: two verdict lines are not approved', () => {
  assert.equal(verdictOf(`${APPROVED_LINE}\n${APPROVED_LINE}`), null);
  assert.equal(verdictOf(`${REVISE_LINE}\n${APPROVED_LINE}`), null);
  assert.equal(verdictOf(`${APPROVED_LINE}\n${REVISE_LINE}`), null);
  assert.equal(verdictOf(`${APPROVED_LINE}\nnote\n${APPROVED_LINE}`), null);
});

test('C6: lowercase, quotes, extra text and inner or non-ASCII whitespace are not approved', () => {
  const variants = [
    'verdict: approved',
    'VERDICT: approved',
    'VERDICT: Approved',
    'Verdict: APPROVED',
    'VERDICT:APPROVED',
    'VERDICT:  APPROVED',
    'VERDICT:\tAPPROVED',
    'VERDICT: APPROVED.',
    'VERDICT: APPROVED!',
    'Result: VERDICT: APPROVED',
    'VERDICT: APPROVED (all fine)',
    '"VERDICT: APPROVED"',
    "'VERDICT: APPROVED'",
    '> VERDICT: APPROVED',
    '- VERDICT: APPROVED',
    '**VERDICT: APPROVED',
    '**VERDICT:** APPROVED',
    '~~VERDICT: APPROVED~~',
    '_VERDICT: APPROVED_',
    'VERDICT: APPROVED ',
    'VERDICT: APPROVED',
    'VERDICT: APPROVED\u00AD',
    'VERDICT: APP\u00ADROVED',
    'VERDICT: AP\u200BPROVED',
    'VERDICT: APPROVED\u0000',
    '\u0000VERDICT: APPROVED',
    '\uFEFFVERDICT: APPROVED',
    'VERDICT: REVISE.',
    'verdict: revise',
  ];
  for (const line of variants) {
    assert.equal(verdictOf(`Some text\n${line}`), null, JSON.stringify(line));
  }
});

test('C6: valid line as last line of an open code block is not approved', () => {
  assert.equal(verdictOf(`\`\`\`\n${APPROVED_LINE}`), null);
  assert.equal(verdictOf(`~~~\n${APPROVED_LINE}`), null);
  assert.equal(verdictOf(`text\n   \`\`\`\n${APPROVED_LINE}`), null);
  assert.equal(verdictOf(`\`\`\`\n${REVISE_LINE}`), null);
  assert.equal(verdictOf(`\`\`\`\n${APPROVED_LINE}\n${APPROVED_LINE}`), null);
  assert.equal(verdictOf(`\`\`\`\n${APPROVED_LINE}\n${REVISE_LINE}`), null);
});

test('C6: longer opening with a shorter inner fence stays open', () => {
  assert.equal(verdictOf(`\`\`\`\`\n\`\`\`\n${APPROVED_LINE}`), null);
  assert.equal(verdictOf(`~~~~~\n~~~\n${APPROVED_LINE}`), null);
});

test('C6: change of fence character does not close the block', () => {
  assert.equal(verdictOf(`\`\`\`\n~~~\n${APPROVED_LINE}`), null);
  assert.equal(verdictOf(`~~~\n\`\`\`\n${APPROVED_LINE}`), null);
});

test('C6: a closing fence with other content does not close the block', () => {
  assert.equal(verdictOf(`\`\`\`\n\`\`\`js\n${APPROVED_LINE}`), null);
  assert.equal(verdictOf(`\`\`\`\n\`\`\` x\n${APPROVED_LINE}`), null);
  assert.equal(verdictOf(`\`\`\`\n    \`\`\`\n${APPROVED_LINE}`), null);
});

test('C6a: valid line as standalone last line after a closed block is approved', () => {
  assert.equal(verdictOf(`text\n\`\`\`\ncode\n\`\`\`\n${APPROVED_LINE}`), 'APPROVED');
  assert.equal(verdictOf(`text\n~~~\ncode\n~~~\n${APPROVED_LINE}`), 'APPROVED');
  assert.equal(verdictOf(`\`\`\`\n${APPROVED_LINE}\n\`\`\`\n${APPROVED_LINE}`), 'APPROVED');
  assert.equal(verdictOf(`\`\`\`\ncode\n\`\`\`\n${REVISE_LINE}`), 'REVISE');
});

test('C6a: closing rules: longer closing fence, trailing whitespace, up to three leading spaces', () => {
  assert.equal(verdictOf(`\`\`\`\ncode\n\`\`\`\`\`\n${APPROVED_LINE}`), 'APPROVED');
  assert.equal(verdictOf(`\`\`\`\ncode\n\`\`\`   \n${APPROVED_LINE}`), 'APPROVED');
  assert.equal(verdictOf(`\`\`\`\ncode\n   \`\`\`\n${APPROVED_LINE}`), 'APPROVED');
  assert.equal(verdictOf(`\`\`\`\`\ncode\n\`\`\`\`\n${APPROVED_LINE}`), 'APPROVED');
  assert.equal(verdictOf(`~~~\ncode\n~~~\n${APPROVED_LINE}`), 'APPROVED');
});

test('fence rules: fewer than three characters or four leading spaces is no fence', () => {
  assert.equal(verdictOf(`\`\`\ncode\n${APPROVED_LINE}`), 'APPROVED');
  assert.equal(verdictOf(`    \`\`\`\n${APPROVED_LINE}`), 'APPROVED');
});

test('C7: empty answer, only blank lines and truncated answer have no verdict', () => {
  assert.equal(verdictOf(''), null);
  assert.equal(verdictOf('\n'), null);
  assert.equal(verdictOf('\n\n   \n\t\n'), null);
  assert.equal(verdictOf('   '), null);
  assert.equal(verdictOf('VERDICT: APPRO'), null);
  assert.equal(verdictOf('Findings: the module ignores'), null);
  assert.equal(verdictOf('VERDICT:'), null);
});

test('non-string input has no verdict and never throws', () => {
  for (const value of [undefined, null, 42, {}, [], true]) {
    assert.equal(readVerdictLine(value).verdict, null);
  }
});

test('the reader gives a reason when there is no verdict', () => {
  const none = readVerdictLine('nothing here');
  assert.equal(none.verdict, null);
  assert.equal(typeof none.reason, 'string');
  assert.ok(none.reason.length > 0);
});

test('the verdict line is compared as an exact string, not as a pattern', async (t) => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('../protocol/validate.mjs', import.meta.url), 'utf8');
  // From the first building block of the reader (line split, fences, emphasis, verdictOfLine,
  // isVerdictLine) to the end of readVerdictLine: every step of the comparison is scanned.
  const start = source.indexOf('function splitAnswerLines(');
  const reader = source.indexOf('export function readVerdictLine', start);
  const end = source.indexOf('\nfunction result(', reader);
  assert.ok(start >= 0 && reader > start && end > reader, 'scan bounds found in order');
  const body = source.slice(start, end);
  for (const block of ['function verdictOfLine(', 'const isVerdictLine', 'function trimSpaces(', 'function fenceOf(', 'function closesFence(']) {
    assert.ok(body.includes(block), `scan covers ${block}`);
  }
  assert.ok(!body.includes('RegExp'), 'the verdict reader must not use RegExp');
  assert.ok(!/\.(match|test|exec|replace|replaceAll|search|matchAll)\(/.test(body), 'the verdict reader must not use pattern methods');
  t.diagnostic('verdict reader source scanned for pattern use');
});
