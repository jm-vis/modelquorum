// The line kinds OPEN and CLASS and the note approved_with_must, read by
// `readFindings` after the verdict. The state of a run never changes because of these lines.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkAnswer, checkAnswerWithFindings, readFindings } from '../protocol/validate.mjs';
import { APPROVED_LINE, REVISE_LINE, validProof } from './helpers.mjs';

const A1 = 'FINDING: a1 | MUST | README.md | line:12 | wrong exit code';
const A2 = 'FINDING: a2 | MAY | README.md | section:Intro | style';
const C1 = 'CLASS: a1 | DC-0901';
const O1 = 'OPEN: o1 | docs/plan.md | section:K3 | cannot check without the linux run';

/** The answer through both entry points; the state, exit code, verdict and reason must be equal. */
function both(answer) {
  const base = checkAnswer({ exitCode: 0, proof: validProof(), answer });
  const withFindings = checkAnswerWithFindings({ exitCode: 0, proof: validProof(), answer });
  for (const field of ['state', 'exit', 'verdict', 'reason']) assert.equal(withFindings[field], base[field], field);
  return withFindings;
}

test('the example: the finding carries its class, the open point has the fields of a finding without level, nothing is discarded', () => {
  const result = both([A1, C1, O1, REVISE_LINE].join('\n'));
  assert.equal(result.state, 'revise');
  assert.deepEqual(result.findings.items, [{ id: 'a1', level: 'MUST', file: 'README.md', line: { from: 12, to: 12 }, section: null, text: 'wrong exit code', class: 'DC-0901' }]);
  assert.deepEqual(result.findings.open_items, [{ id: 'o1', file: 'docs/plan.md', line: null, section: 'K3', text: 'cannot check without the linux run' }]);
  assert.deepEqual(result.findings.discarded, []);
  assert.deepEqual(result.findings.notes, []);
  assert.equal(result.findings.status, 'ok');
});

test('an open point is no finding: an answer with open points only is not evaluable as a findings list, its state stays', () => {
  const result = both([O1, 'OPEN: o2 | a.txt | line:3-4 | no access', APPROVED_LINE].join('\n'));
  assert.equal(result.state, 'approved');
  assert.deepEqual(result.findings.items, []);
  assert.deepEqual(result.findings.open_items.map((point) => [point.id, point.line, point.section]), [['o1', null, 'K3'], ['o2', { from: 3, to: 4 }, null]]);
  assert.deepEqual(result.findings.notes, ['findings_not_evaluable']);
  assert.equal(result.findings.status, 'not_evaluable');
});

test('an OPEN line of the wrong form is discarded with its line number and the note open_discarded, with the reasons of a finding line', () => {
  const cases = [
    ['OPEN: o1 | a.txt | line:1', 'expected four fields separated by " | "'],
    ['OPEN: o 1 | a.txt | line:1 | text', 'invalid id'],
    ['OPEN:  | a.txt | line:1 | text', 'invalid id'],
    ['OPEN: o1 |  | line:1 | text', 'invalid file'],
    ['OPEN: o1 | a.txt | line:1 | ', 'empty text'],
    ['OPEN: o1 | a.txt | line:0 | text', 'invalid line location'],
    ['OPEN: o1 | a.txt | section: | text', 'invalid section location'],
    ['OPEN: o1 | MUST | a.txt | line:1 | a level is no field of OPEN', 'location must be line:<n>, line:<from>-<to> or section:<name>'],
  ];
  for (const [line, reason] of cases) {
    const result = both([A1, line, REVISE_LINE].join('\n'));
    assert.equal(result.state, 'revise', line);
    assert.deepEqual(result.findings.open_items, [], line);
    assert.deepEqual(result.findings.discarded, [{ line: 2, reason }], line);
    assert.deepEqual(result.findings.notes, ['open_discarded'], line);
    assert.deepEqual(result.findings.items.map((item) => item.id), ['a1'], line);
  }
});

test('a CLASS line of the wrong form is discarded with its line number and the note class_discarded; the finding stays without a class', () => {
  const cases = [
    ['CLASS: a1', 'expected two fields separated by " | "'],
    ['CLASS: a 1 | DC-0901', 'invalid finding id'],
    ['CLASS:  | DC-0901', 'invalid finding id'],
    ['CLASS: a1 | ', 'invalid class id'],
    ['CLASS: a1 | DC 0901', 'invalid class id'],
    ['CLASS: a1 | DC-0901 | extra', 'invalid class id'],
  ];
  for (const [line, reason] of cases) {
    const result = both([A1, line, REVISE_LINE].join('\n'));
    assert.equal(result.state, 'revise', line);
    assert.deepEqual(result.findings.discarded, [{ line: 2, reason }], line);
    assert.deepEqual(result.findings.notes, ['class_discarded'], line);
    assert.equal(result.findings.items[0].class, null, line);
  }
});

test('OPEN and CLASS lines after the first verdict line are not counted and noted (open_after_verdict, class_after_verdict)', () => {
  const answer = [A1, REVISE_LINE, O1, C1, REVISE_LINE].join('\n');
  const result = both(answer);
  assert.equal(result.state, 'no_answer', 'two verdict lines, as today');
  const findings = readFindings(answer, 'revise');
  assert.deepEqual(findings.open_items, []);
  assert.equal(findings.items[0].class, null);
  assert.deepEqual(findings.discarded, []);
  assert.deepEqual(findings.notes, ['open_after_verdict', 'class_after_verdict']);
});

test('OPEN and CLASS lines inside a code block are quotes: not read and not noted', () => {
  const answer = [A1, '```', O1, C1, 'OPEN: bad', 'CLASS: bad', '```', REVISE_LINE].join('\n');
  const result = both(answer);
  assert.equal(result.state, 'revise');
  assert.deepEqual(result.findings.open_items, []);
  assert.equal(result.findings.items[0].class, null);
  assert.deepEqual(result.findings.discarded, []);
  assert.deepEqual(result.findings.notes, []);
});

test('a well-formed CLASS line counts only for exactly one read finding with its id and no second well-formed CLASS line for it; every other is discarded with its line number, the findings stay', () => {
  const answer = [
    'FINDING: b1 | MUST | a.txt | line:1 | first b1', //  1
    'FINDING: b1 | SHOULD | a.txt | line:2 | second b1', //  2
    'CLASS: b1 | C-B', //  3 two findings with the id
    'CLASS: z9 | C-Z', //  4 no finding with the id
    'FINDING: c1 | MUST | a.txt | line:3 | c1', //  5
    'CLASS: c1 | C-1', //  6 two well-formed lines for c1
    'CLASS: c1 | C-2', //  7
    'FINDING: d1 | MAY | a.txt | line:4 | d1', //  8
    'CLASS: d1 | C-D', //  9 counts: the next line for d1 is malformed
    'CLASS: d1 | bad class', // 10 malformed, does not count for the check
    'FINDING: e1 | BLOCKER | a.txt | line:5 | e1', // 11 discarded finding line
    'CLASS: e1 | C-E', // 12 no read finding with the id
    'CLASS: f1 | C-F', // 13 counts: the finding follows before the verdict
    'FINDING: f1 | SHOULD | a.txt | line:6 | f1', // 14
    REVISE_LINE, // 15
  ].join('\n');
  const result = both(answer);
  assert.equal(result.state, 'revise');
  assert.deepEqual(result.findings.items.map((item) => [item.id, item.class]), [['b1', null], ['b1', null], ['c1', null], ['d1', 'C-D'], ['f1', 'C-F']]);
  assert.deepEqual(result.findings.discarded, [
    { line: 3, reason: 'more than one finding with this id' },
    { line: 4, reason: 'no finding with this id' },
    { line: 6, reason: 'more than one class line for this finding id' },
    { line: 7, reason: 'more than one class line for this finding id' },
    { line: 10, reason: 'invalid class id' },
    { line: 11, reason: 'unknown level (allowed: MUST, SHOULD, MAY)' },
    { line: 12, reason: 'no finding with this id' },
  ]);
  assert.deepEqual(result.findings.notes, ['class_discarded', 'finding_discarded']);
});

test('a CLASS line after the verdict does not count for the check of the line before it', () => {
  const answer = [A1, C1, REVISE_LINE, 'CLASS: a1 | DC-0999'].join('\n');
  const findings = readFindings(answer, 'no_answer');
  assert.equal(findings.items[0].class, 'DC-0901');
  assert.deepEqual(findings.discarded, []);
  assert.deepEqual(findings.notes, ['class_after_verdict']);
});

test('a finding id of the form of a prototype key is an ordinary id', () => {
  const result = both(['FINDING: __proto__ | MUST | a.txt | line:1 | text', 'CLASS: __proto__ | constructor', 'CLASS: toString | C-1', REVISE_LINE].join('\n'));
  assert.deepEqual(result.findings.items.map((item) => [item.id, item.class]), [['__proto__', 'constructor']]);
  assert.deepEqual(result.findings.discarded, [{ line: 3, reason: 'no finding with this id' }]);
});

test('approved_with_must: APPROVED with a read MUST stays approved and gets the note; APPROVED without a MUST and REVISE with a MUST do not', () => {
  const approvedMust = both([A1, APPROVED_LINE].join('\n'));
  assert.equal(approvedMust.state, 'approved');
  assert.equal(approvedMust.exit, 0);
  assert.deepEqual(approvedMust.findings.notes, ['approved_with_must']);
  assert.deepEqual(both([A2, APPROVED_LINE].join('\n')).findings.notes, []);
  assert.deepEqual(both([A1, REVISE_LINE].join('\n')).findings.notes, []);
  // a discarded MUST line is not read, so no note
  assert.deepEqual(both(['FINDING: a1 | MUST | a.txt | line:0 | bad location', APPROVED_LINE].join('\n')).findings.notes, ['finding_discarded', 'findings_not_evaluable']);
  // a MUST after the verdict is not read either
  assert.ok(!readFindings([A2, APPROVED_LINE, A1].join('\n'), 'approved').notes.includes('approved_with_must'));
});

test('the state, exit code, verdict and reason with OPEN and CLASS lines are those of the answer check without the findings list', () => {
  const answers = [
    [A1, C1, O1, REVISE_LINE],
    [A1, C1, O1, APPROVED_LINE],
    [O1, APPROVED_LINE],
    ['CLASS: x | y', REVISE_LINE],
    [A1, REVISE_LINE, C1],
    [A1, '```', C1, REVISE_LINE],
    [O1],
    [C1, `${APPROVED_LINE} `],
  ].map((lines) => lines.join('\n'));
  for (const answer of answers) both(answer);
});

test('the reading of FINDING lines is that of today: items, reasons and notes of an answer without OPEN and CLASS lines', () => {
  const answer = [A1, 'FINDING: F2 | MUST | a.mjs | line:9-3 | reversed range', A2, REVISE_LINE].join('\n');
  const findings = readFindings(answer, 'revise');
  assert.deepEqual(findings.items, [
    { id: 'a1', level: 'MUST', file: 'README.md', line: { from: 12, to: 12 }, section: null, text: 'wrong exit code', class: null },
    { id: 'a2', level: 'MAY', file: 'README.md', line: null, section: 'Intro', text: 'style', class: null },
  ]);
  assert.deepEqual(findings.discarded, [{ line: 2, reason: 'invalid line location' }]);
  assert.deepEqual(findings.notes, ['finding_discarded']);
  assert.deepEqual(findings.open_items, []);
});
