// C9: the findings list never changes the verdict. For each variant the same raw answer goes once
// through the existing answer check and once with findings reading.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkAnswer, checkAnswerWithFindings, readFindings } from '../protocol/validate.mjs';
import { validProof, APPROVED_LINE, REVISE_LINE } from './helpers.mjs';

const F1 = 'FINDING: F1 | MUST | src/main.mjs | line:12 | Missing null check';
const F2 = 'FINDING: F2 | SHOULD | README.md | section:Usage | Example is outdated';
const F3 = 'FINDING: F3 | MAY | src/util.mjs | line:3-9 | Could be simplified';

function both(answer, proof = validProof()) {
  const base = checkAnswer({ exitCode: 0, proof, answer });
  const withFindings = checkAnswerWithFindings({ exitCode: 0, proof, answer });
  assert.equal(withFindings.state, base.state, 'state must equal the existing check');
  assert.equal(withFindings.exit, base.exit);
  assert.equal(withFindings.verdict, base.verdict);
  return { base, withFindings };
}

test('C9: valid list before the verdict line is read, verdict unchanged', () => {
  const answer = `Review done.\n${F1}\n${F2}\n${F3}\n${REVISE_LINE}`;
  const { base, withFindings } = both(answer);
  assert.equal(base.state, 'revise');
  assert.equal(withFindings.findings.status, 'ok');
  assert.equal(withFindings.findings.items.length, 3);
  assert.deepEqual(withFindings.findings.items[0], {
    id: 'F1',
    level: 'MUST',
    file: 'src/main.mjs',
    line: { from: 12, to: 12 },
    section: null,
    text: 'Missing null check',
    class: null,
  });
  assert.equal(withFindings.findings.items[1].section, 'Usage');
  assert.equal(withFindings.findings.items[1].line, null);
  assert.deepEqual(withFindings.findings.items[2].line, { from: 3, to: 9 });
  assert.deepEqual(withFindings.findings.notes, []);
});

test('C9: valid list with an APPROVED verdict stays approved', () => {
  const { base, withFindings } = both(`${F3}\n${APPROVED_LINE}`);
  assert.equal(base.state, 'approved');
  assert.equal(withFindings.findings.items.length, 1);
});

test('C9: missing list is noted as not evaluable and the verdict stays valid', () => {
  const { base, withFindings } = both(`All good.\n${APPROVED_LINE}`);
  assert.equal(base.state, 'approved');
  assert.equal(withFindings.findings.status, 'not_evaluable');
  assert.deepEqual(withFindings.findings.items, []);
  assert.ok(withFindings.findings.notes.includes('findings_not_evaluable'));
});

test('C9: line with an unknown level is discarded and noted, verdict unchanged', () => {
  const bad = 'FINDING: F9 | BLOCKER | src/a.mjs | line:1 | Unknown level';
  const { base, withFindings } = both(`${F1}\n${bad}\n${REVISE_LINE}`);
  assert.equal(base.state, 'revise');
  assert.equal(withFindings.findings.items.length, 1);
  assert.equal(withFindings.findings.items[0].id, 'F1');
  assert.equal(withFindings.findings.discarded.length, 1);
  assert.equal(withFindings.findings.discarded[0].line, 2);
  assert.ok(withFindings.findings.notes.includes('finding_discarded'));
});

test('C9: REVISE without a MUST finding is noted as a contradiction, not reinterpreted', () => {
  const { base, withFindings } = both(`${F2}\n${F3}\n${REVISE_LINE}`);
  assert.equal(base.state, 'revise');
  assert.ok(withFindings.findings.notes.includes('revise_without_must'));
  const noList = both(`Please fix things.\n${REVISE_LINE}`);
  assert.equal(noList.base.state, 'revise');
  assert.ok(noList.withFindings.findings.notes.includes('revise_without_must'));
});

test('C9: REVISE with a MUST finding has no contradiction note', () => {
  const { withFindings } = both(`${F1}\n${REVISE_LINE}`);
  assert.ok(!withFindings.findings.notes.includes('revise_without_must'));
});

test('C9: finding line after the verdict line: the one verdict line holds, trailing finding not counted', () => {
  const late = 'FINDING: F9 | MUST | src/late.mjs | line:1 | Added after the verdict';
  const answer = `${F2}\n${APPROVED_LINE}\n${late}`;
  const { base, withFindings } = both(answer);
  assert.equal(base.state, 'approved');
  assert.equal(withFindings.state, 'approved');
  assert.deepEqual(withFindings.findings.items.map((item) => item.id), ['F2']);
  assert.ok(withFindings.findings.notes.includes('finding_after_verdict'));
});

test('finding id has no maximum length, only a character rule', () => {
  const long = 'i'.repeat(500);
  const result = readFindings(`FINDING: ${long} | MUST | a.mjs | line:1 | text\n${REVISE_LINE}`, 'revise');
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].id, long);
  assert.equal(readFindings(`FINDING: a b | MUST | a.mjs | line:1 | text\n${REVISE_LINE}`, 'revise').items.length, 0);
});

test('same order for both entry points: missing proof and a throwing answer getter', () => {
  const makeRun = () => {
    const run = { exitCode: 0 };
    Object.defineProperty(run, 'answer', {
      enumerable: true,
      get() {
        throw new Error('answer must not be touched before the proof is checked');
      },
    });
    return run;
  };
  const plain = checkAnswer(makeRun());
  const wrapped = checkAnswerWithFindings(makeRun());
  assert.equal(plain.state, 'no_answer');
  assert.equal(wrapped.state, plain.state);
  assert.equal(wrapped.exit, plain.exit);
  assert.equal(wrapped.reason, plain.reason);
});

test('verdict and findings are read from the same decoded text even if a proof getter mutates the bytes', () => {
  const first = `FINDING: F1 | MUST | a.mjs | line:1 | aaa\n${REVISE_LINE}`;
  const second = `FINDING: F2 | MUST | a.mjs | line:1 | a\n${APPROVED_LINE}`;
  assert.equal(Buffer.byteLength(first), Buffer.byteLength(second));
  const bytes = new Uint8Array(Buffer.from(first));
  const proof = validProof();
  Object.defineProperty(proof, 'version', {
    enumerable: true,
    get() {
      bytes.set(Buffer.from(second));
      return '0.0.0-test';
    },
  });
  const result = checkAnswerWithFindings({ exitCode: 0, proof, answer: bytes });
  // The answer is read after the proof, so both come from the text written by the getter.
  assert.equal(result.state, 'approved');
  assert.deepEqual(result.findings.items.map((item) => item.id), ['F2']);
});

test('property: checkAnswerWithFindings equals checkAnswer on an equivalent fresh run', () => {
  const answers = [
    `${F1}\n${REVISE_LINE}`,
    `${F1}\n${APPROVED_LINE}`,
    `${APPROVED_LINE}\n${APPROVED_LINE}`,
    `\`\`\`\n${APPROVED_LINE}`,
    `${F1}\n${APPROVED_LINE}\n${F2}`,
    '',
    '   ',
    'no verdict here',
    Buffer.from(`${F1}\n${APPROVED_LINE}`),
    Buffer.from([0xff, 0xfe]),
    42,
    undefined,
  ];
  const proofs = [validProof(), undefined, validProof({ model: '' }), validProof({ is_error: true }), validProof({ abort_reason: 'x' })];
  const exits = [0, 1, undefined];
  for (const answer of answers) {
    for (const proof of proofs) {
      for (const exitCode of exits) {
        const fresh = () => ({ exitCode, proof: proof === undefined ? undefined : { ...proof }, answer });
        const base = checkAnswer(fresh());
        const wrapped = checkAnswerWithFindings(fresh());
        const label = JSON.stringify([String(answer), proof && proof.model, exitCode]);
        assert.equal(wrapped.state, base.state, label);
        assert.equal(wrapped.exit, base.exit, label);
        assert.equal(wrapped.verdict, base.verdict, label);
        assert.equal(wrapped.reason, base.reason, label);
      }
    }
  }
});

test('C9: findings reading does not make an invalid answer valid', () => {
  const answers = [
    `${F1}\n`,
    `${F1}\n\`\`\`\n${APPROVED_LINE}`,
    `${APPROVED_LINE}\n${APPROVED_LINE}`,
    `${F1}\n**${APPROVED_LINE}`,
    `${F1}\n${APPROVED_LINE}\nmore\n${REVISE_LINE}`,
  ];
  for (const answer of answers) {
    const { base } = both(answer);
    assert.notEqual(base.state, 'approved', JSON.stringify(answer));
  }
});

test('C9: findings reading follows the verdict and never the other way round (non-zero exit)', () => {
  const result = checkAnswerWithFindings({ exitCode: 2, proof: validProof(), answer: `${F1}\n${APPROVED_LINE}` });
  assert.equal(result.state, 'error');
});

test('finding lines inside a code block are quotes and are not read', () => {
  const answer = `\`\`\`\n${F1}\n\`\`\`\n${F2}\n${REVISE_LINE}`;
  const findings = readFindings(answer, 'revise');
  assert.deepEqual(findings.items.map((item) => item.id), ['F2']);
});

test('finding line format: text may contain the separator, bad locations are discarded', () => {
  const withBar = 'FINDING: F1 | MUST | a.mjs | line:5 | uses a | b pattern';
  const answer = [
    withBar,
    'FINDING: F2 | MUST | a.mjs | line:0 | zero line',
    'FINDING: F3 | MUST | a.mjs | line:9-3 | reversed range',
    'FINDING: F4 | MUST | a.mjs | line:abc | not a number',
    'FINDING: F5 | MUST | a.mjs | somewhere | no location kind',
    'FINDING: F6 | MUST | a.mjs | line:1',
    'FINDING: | MUST | a.mjs | line:1 | empty id',
    'FINDING: F8 | MUST | | line:1 | empty file',
    'FINDING: F9 | MUST | a.mjs | line:1 | ',
    'FINDING: F10 | must | a.mjs | line:1 | lowercase level',
    REVISE_LINE,
  ].join('\n');
  const findings = readFindings(answer, 'revise');
  assert.equal(findings.items.length, 1);
  assert.equal(findings.items[0].text, 'uses a | b pattern');
  assert.equal(findings.discarded.length, 9);
});
