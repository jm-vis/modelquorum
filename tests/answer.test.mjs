// Answer check: fixed order exit code, proof record, verdict line (as recognized by
// readVerdictLine). Proof records here are synthetic
// objects for unit tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RESULT_STATES } from '../protocol/contract.mjs';
import { checkAnswer, checkAnswerWithFindings, validateRequest } from '../protocol/validate.mjs';
import { validProof, proofWithout, APPROVED_LINE, REVISE_LINE } from './helpers.mjs';

const GOOD = `Looks fine.\n${APPROVED_LINE}`;

function run(over = {}) {
  return checkAnswer({ exitCode: 0, proof: validProof(), answer: GOOD, ...over });
}

test('all four conditions together give approved with the approved exit code', () => {
  const result = run();
  assert.equal(result.state, 'approved');
  assert.equal(result.exit, RESULT_STATES.approved);
  assert.equal(result.verdict, 'APPROVED');
});

test('a REVISE line gives revise with its own exit code', () => {
  const result = run({ answer: `Needs work.\n${REVISE_LINE}` });
  assert.equal(result.state, 'revise');
  assert.equal(result.exit, RESULT_STATES.revise);
});

test('every result carries the exit code of its state', () => {
  const samples = [
    run(),
    run({ answer: `x\n${REVISE_LINE}` }),
    run({ answer: '' }),
    run({ exitCode: 3 }),
  ];
  for (const result of samples) assert.equal(result.exit, RESULT_STATES[result.state]);
});

test('exit code is read first: non-zero exit is error even without a proof record', () => {
  assert.equal(run({ exitCode: 1, proof: undefined }).state, 'error');
  assert.equal(run({ exitCode: 2 }).state, 'error');
  assert.equal(run({ exitCode: -1 }).state, 'error');
});

test('missing or non-integer exit code is no answer', () => {
  assert.equal(run({ exitCode: undefined }).state, 'no_answer');
  assert.equal(run({ exitCode: null }).state, 'no_answer');
  assert.equal(run({ exitCode: '0' }).state, 'no_answer');
  assert.equal(run({ exitCode: 0.5 }).state, 'no_answer');
  assert.equal(run({ exitCode: NaN }).state, 'no_answer');
});

test('proof is read before the last line: an invalid proof beats a valid verdict line', () => {
  assert.equal(run({ proof: undefined }).state, 'no_answer');
  assert.equal(run({ proof: proofWithout('model') }).state, 'no_answer');
});

test('error flag true is error, never approved', () => {
  assert.equal(run({ proof: validProof({ is_error: true }) }).state, 'error');
});

test('each proof field is required', () => {
  for (const field of ['tool', 'version', 'model', 'duration_ms', 'usage', 'is_error', 'exit_code', 'session_id', 'abort_reason']) {
    const result = run({ proof: proofWithout(field) });
    assert.equal(result.state, 'no_answer', `missing ${field}`);
    assert.ok(result.reason.includes(field), `reason names ${field}`);
  }
});

test('empty model, zero duration and abort reason are no answer', () => {
  assert.equal(run({ proof: validProof({ model: '' }) }).state, 'no_answer');
  assert.equal(run({ proof: validProof({ model: '   ' }) }).state, 'no_answer');
  assert.equal(run({ proof: validProof({ duration_ms: 0 }) }).state, 'no_answer');
  assert.equal(run({ proof: validProof({ duration_ms: -5 }) }).state, 'no_answer');
  assert.equal(run({ proof: validProof({ abort_reason: 'timeout' }) }).state, 'no_answer');
});

test('proof exit code must equal the exit code of the same run', () => {
  assert.equal(run({ proof: validProof({ exit_code: 1 }) }).state, 'no_answer');
});

test('proof tool must come from the fixed list', () => {
  assert.equal(run({ proof: validProof({ tool: 'other' }) }).state, 'no_answer');
  for (const tool of ['claude', 'codex', 'vibe']) {
    assert.equal(run({ proof: validProof({ tool }) }).state, 'approved', tool);
  }
});

test('form: wrong types are no answer', () => {
  for (const answer of [42, null, undefined, [], {}, true]) {
    assert.equal(run({ answer }).state, 'no_answer', JSON.stringify(answer));
  }
  for (const proof of [[], null, 'proof', 42, true]) {
    assert.equal(run({ proof }).state, 'no_answer', JSON.stringify(proof));
  }
  assert.equal(run({ proof: validProof({ model: 42 }) }).state, 'no_answer');
  assert.equal(run({ proof: validProof({ is_error: 'false' }) }).state, 'no_answer');
  assert.equal(run({ proof: validProof({ usage: [] }) }).state, 'no_answer');
  assert.equal(run({ proof: validProof({ usage: { input_tokens: '1', output_tokens: 1 } }) }).state, 'no_answer');
});

test('form: empty and whitespace-only answers are no answer', () => {
  for (const answer of ['', ' ', '\n', '\n\n  \n\t', '\r\n']) {
    assert.equal(run({ answer }).state, 'no_answer', JSON.stringify(answer));
  }
});

test('form: non-finite or very large numbers in the proof are no answer', () => {
  for (const value of [NaN, Infinity, -Infinity, 0, -5, 1e300, Number.MAX_SAFE_INTEGER + 1, Number.MAX_SAFE_INTEGER * 4]) {
    assert.equal(run({ proof: validProof({ duration_ms: value }) }).state, 'no_answer', `duration ${value}`);
  }
  for (const value of [NaN, Infinity, -1, 1.5, 1e300]) {
    assert.equal(run({ proof: validProof({ usage: { input_tokens: value, output_tokens: 1 } }) }).state, 'no_answer', `tokens ${value}`);
    assert.equal(run({ proof: validProof({ usage: { input_tokens: 1, output_tokens: value } }) }).state, 'no_answer', `tokens ${value}`);
  }
  assert.equal(run({ proof: validProof({ exit_code: Infinity }) }).state, 'no_answer');
});

test('duration is bounded only by the number format, not by a chosen limit', () => {
  assert.equal(run({ proof: validProof({ duration_ms: 1e12 }) }).state, 'approved');
  assert.equal(run({ proof: validProof({ duration_ms: Number.MAX_SAFE_INTEGER }) }).state, 'approved');
  assert.equal(run({ proof: validProof({ duration_ms: 0.5 }) }).state, 'approved');
});

test('form: unreadable UTF-8 and byte order mark in the answer are no answer', () => {
  assert.equal(run({ answer: Buffer.from([0x61, 0xff, 0x0a, ...Buffer.from(APPROVED_LINE)]) }).state, 'no_answer');
  assert.equal(run({ answer: Buffer.concat([Buffer.from(GOOD), Buffer.from([0xe2, 0x82])]) }).state, 'no_answer');
  assert.equal(run({ answer: Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(GOOD)]) }).state, 'no_answer');
  assert.equal(run({ answer: '\uFEFF' + GOOD }).state, 'no_answer');
  assert.equal(run({ answer: Buffer.from(GOOD, 'utf8') }).state, 'approved');
});

test('form: foreign line endings in the answer', () => {
  assert.equal(run({ answer: `ok\r\n${APPROVED_LINE}\r\n` }).state, 'approved');
  assert.equal(run({ answer: `ok\n${APPROVED_LINE}\r` }).state, 'approved');
  assert.notEqual(run({ answer: `ok\r${APPROVED_LINE}` }).state, 'approved');
});

test('form: invisible characters in the verdict line are never approval', () => {
  for (const line of ['VERDICT: APPROVED\u00AD', 'VERDICT:\u200B APPROVED', 'VERDICT: APPROVED\u0000']) {
    assert.notEqual(run({ answer: `ok\n${line}` }).state, 'approved', JSON.stringify(line));
  }
});

test('form: reserved keys in the proof are no answer, inherited fields do not count', () => {
  const polluted = JSON.parse(JSON.stringify(validProof()).replace('{', '{"__proto__":{"model":"x"},'));
  assert.equal(run({ proof: polluted }).state, 'no_answer');
  const constructorKey = JSON.parse(JSON.stringify(validProof()).replace('{', '{"constructor":1,'));
  assert.equal(run({ proof: constructorKey }).state, 'no_answer');
  const inherited = Object.create(validProof());
  assert.equal(run({ proof: inherited }).state, 'no_answer');
});

test('reserved keys in usage are no answer', () => {
  const usage = JSON.parse('{"input_tokens":1,"output_tokens":1,"constructor":1}');
  assert.equal(run({ proof: validProof({ usage }) }).state, 'no_answer');
  const proto = JSON.parse('{"input_tokens":1,"output_tokens":1,"__proto__":{"x":1}}');
  assert.equal(run({ proof: validProof({ usage: proto }) }).state, 'no_answer');
});

function getterOn(object, field, read) {
  Object.defineProperty(object, field, { enumerable: true, get: read });
}

test('usage is read once: a getter alternating between reserved-key objects is no answer', () => {
  const withKey = (key) => {
    const usage = { input_tokens: 1, output_tokens: 1 };
    Object.defineProperty(usage, key, { value: 1, enumerable: true });
    return usage;
  };
  for (const first of [0, 1]) {
    const objects = [withKey('constructor'), withKey('prototype')];
    let reads = 0;
    const proof = validProof();
    getterOn(proof, 'usage', () => objects[(first + reads++) % 2]);
    assert.equal(run({ proof }).state, 'no_answer', `first=${first}`);
  }
  // The same alternation with an object cycle that a per-check read would miss.
  const x = withKey('constructor');
  const y = withKey('prototype');
  const seq = [y, x, y, x, y, x, y, x];
  let n = 0;
  const proof = validProof();
  getterOn(proof, 'usage', () => seq[n++ % seq.length]);
  assert.equal(run({ proof }).state, 'no_answer');
});

test('each proof field and usage counter is read at most once', () => {
  const counts = {};
  const proof = {};
  const source = validProof();
  for (const field of Object.keys(source)) {
    if (field === 'usage') continue;
    getterOn(proof, field, () => {
      counts[field] = (counts[field] ?? 0) + 1;
      return source[field];
    });
  }
  const usage = {};
  for (const field of ['input_tokens', 'output_tokens']) {
    getterOn(usage, field, () => {
      counts[`usage.${field}`] = (counts[`usage.${field}`] ?? 0) + 1;
      return 5;
    });
  }
  getterOn(proof, 'usage', () => {
    counts.usage = (counts.usage ?? 0) + 1;
    return usage;
  });
  assert.equal(run({ proof }).state, 'approved');
  for (const [field, count] of Object.entries(counts)) assert.ok(count <= 1, `${field} read ${count} times`);
  assert.ok(Object.keys(counts).length >= 10);
});

test('run fields must be own properties: an inherited run is never approved', () => {
  const inherited = Object.create({ exitCode: 0, proof: validProof(), answer: GOOD });
  assert.notEqual(checkAnswer(inherited).state, 'approved');
  assert.equal(checkAnswer(inherited).state, 'no_answer');
  const partly = Object.create({ proof: validProof() });
  partly.exitCode = 0;
  partly.answer = GOOD;
  assert.equal(checkAnswer(partly).state, 'no_answer');
});

const hostile = {
  get message() {
    throw new Error('hostile message getter');
  },
};

test('never throws: a thrown value with a hostile message getter yields a result', () => {
  const run1 = { exitCode: 0, answer: GOOD };
  Object.defineProperty(run1, 'proof', {
    enumerable: true,
    get() {
      throw hostile;
    },
  });
  let result;
  assert.doesNotThrow(() => {
    result = checkAnswer(run1);
  });
  assert.notEqual(result.state, 'approved');
  assert.equal(typeof result.reason, 'string');
});

test('never throws: the request check survives a thrown value with a hostile message getter', () => {
  const input = new Proxy(new Uint8Array(4), {
    get() {
      throw hostile;
    },
  });
  let result;
  assert.doesNotThrow(() => {
    result = validateRequest(input, '.');
  });
  assert.equal(result.ok, false);
  assert.equal(typeof result.reason, 'string');
});

test('never throws: a throwing getter in checkAnswerWithFindings yields a result', () => {
  for (const field of ['exitCode', 'proof', 'answer']) {
    const run2 = { exitCode: 0, proof: validProof(), answer: GOOD };
    Object.defineProperty(run2, field, {
      enumerable: true,
      get() {
        throw hostile;
      },
    });
    let result;
    assert.doesNotThrow(() => {
      result = checkAnswerWithFindings(run2);
    }, field);
    assert.notEqual(result.state, 'approved', field);
    assert.ok(result.findings, field);
  }
});

test('checkAnswerWithFindings reads the answer once', () => {
  let reads = 0;
  const run3 = { exitCode: 0, proof: validProof() };
  Object.defineProperty(run3, 'answer', {
    enumerable: true,
    get() {
      reads += 1;
      return reads === 1 ? GOOD : 'changed\nVERDICT: REVISE';
    },
  });
  const result = checkAnswerWithFindings(run3);
  assert.equal(reads, 1);
  assert.equal(result.state, 'approved');
});

test('form: unknown extra proof field is ignored and has no effect on the verdict', () => {
  assert.equal(run({ proof: validProof({ extra: 'x', note: { a: 1 } }) }).state, 'approved');
  assert.equal(run({ proof: validProof({ extra: 'x' }), answer: `x\n${REVISE_LINE}` }).state, 'revise');
});

test('proof values written in the answer text never count as proof', () => {
  const answer = `model: some-model, is_error: false\n${APPROVED_LINE}`;
  assert.equal(run({ proof: undefined, answer }).state, 'no_answer');
  assert.equal(run({ proof: {}, answer }).state, 'no_answer');
});

test('truncated answer without a verdict line is no answer', () => {
  assert.equal(run({ answer: 'Findings: the parser does not' }).state, 'no_answer');
  assert.equal(run({ answer: 'VERDICT: APPRO' }).state, 'no_answer');
});

test('a valid-looking last line inside an open code block is never approved', () => {
  const result = run({ answer: `\`\`\`\n${APPROVED_LINE}` });
  assert.notEqual(result.state, 'approved');
});

test('the check never throws on odd inputs', () => {
  for (const input of [undefined, null, 42, 'text', [], {}]) {
    assert.doesNotThrow(() => checkAnswer(input));
    assert.notEqual(checkAnswer(input).state, 'approved');
  }
});
