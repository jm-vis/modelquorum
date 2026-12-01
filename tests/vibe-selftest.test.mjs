// The self-test evaluation and the self-test logic (`runSelftest`) for Mistral Vibe, driven with the
// shared call path: the stand-in program at the start boundary, or the real resolver with the tool
// unreachable. Asserts the printed final status line and the exit code. No model tool is ever
// started.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RESULT_STATES } from '../protocol/contract.mjs';
import { createCallPath } from '../tools/vibe/call-path.mjs';
import { evaluateVibeRun } from '../tools/vibe/proof.mjs';
import { resolveVibe } from '../tools/vibe/resolve.mjs';
import { checkSampleWord } from '../tools/vibe/selftest-check.mjs';
import { MODEL_SCAN_LIMIT, unknownModelReason } from '../tools/vibe/selftest-model.mjs';
import { DEFAULT_MODEL } from '../tools/vibe/recipe.mjs';
import { lineSafe, runSelftest } from '../tools/vibe/selftest-run.mjs';
// Read as a namespace, so that an export this file needs and the module lacks fails only its own test.
import * as selftestRun from '../tools/vibe/selftest-run.mjs';
import { answerEntry, deriveExport, deriveStdout, loadExport, loadStdout, makeStandIn, recordedRequest, RECORDING_WINDOW, standInCallPath, startCounters, valueAfter } from './vibe-helpers.mjs';

const WORD = 'word-1a2b3c4d';

function callResult(stdout, record = loadExport()) {
  const text = JSON.stringify(stdout);
  return { ...evaluateVibeRun({ stdout: text, exportText: JSON.stringify(record), exitCode: 0, requestText: recordedRequest(), callWindow: RECORDING_WINDOW }), started: true, stdout: text };
}

// ---------------------------------------------------------------------------------------------
// Evaluation of the sample word

test('an approved answer without the sample word is not green', () => {
  const checked = checkSampleWord({ result: callResult(loadStdout()), word: WORD });
  assert.equal(checked.state, 'no_answer');
  assert.equal(checked.exit, 11);
  assert.equal(checked.verdict, null);
  assert.equal(checked.reason, 'sample word missing in the answer');
  assert.equal(checked.fileRead, 'missing in the answer');
});

test('the sample word only outside the answer text (the request of the user, the run record) is not green', () => {
  const stdout = deriveStdout((entries) => {
    entries.find((entry) => entry.role === 'user').content[0].text += ` The sample word is ${WORD}.`;
    entries.find((entry) => entry.type === 'reasoning').text = WORD;
  });
  const checked = checkSampleWord({ result: callResult(stdout, deriveExport((o) => { o.session_id = `s-${WORD}`; })), word: WORD });
  assert.equal(checked.state, 'no_answer');
  assert.equal(checked.fileRead, 'missing in the answer');
});

test('the sample word in an earlier assistant message but not in the last one is not green', () => {
  const stdout = deriveStdout((entries) => {
    const earlier = structuredClone(answerEntry(entries));
    earlier.content = [{ type: 'text', text: `The word is ${WORD}.` }];
    entries.splice(entries.length - 1, 0, earlier);
  });
  assert.equal(checkSampleWord({ result: callResult(stdout), word: WORD }).state, 'no_answer');
});

test('the sample word in the answer text keeps approved', () => {
  const stdout = deriveStdout((entries) => {
    answerEntry(entries).content = [{ type: 'text', text: `The sample word is "${WORD}".\n\nVERDICT: APPROVED` }];
  });
  const checked = checkSampleWord({ result: callResult(stdout), word: WORD });
  assert.equal(checked.state, 'approved');
  assert.equal(checked.exit, 0);
  assert.equal(checked.fileRead, 'ok');
});

test('the sample word counts only in the selected answer of the call result, not in a raw output given beside it', () => {
  const stdout = deriveStdout((entries) => {
    answerEntry(entries).content = [{ type: 'text', text: `The sample word is "${WORD}".\n\nVERDICT: APPROVED` }];
  });
  const result = callResult(stdout);
  assert.equal(checkSampleWord({ result, word: WORD }).state, 'approved');
  const { answer, ...withoutAnswer } = result;
  assert.equal(typeof answer, 'string');
  assert.equal(checkSampleWord({ result: withoutAnswer, word: WORD }).state, 'no_answer', 'stdout alone is not read for the answer');
});

test('a state other than approved is passed through unchanged', () => {
  const checked = checkSampleWord({ result: callResult(loadStdout(), deriveExport((o) => { o.error = 'failed'; })), word: WORD });
  assert.equal(checked.state, 'error');
  assert.equal(checked.fileRead, 'missing in the answer');
});

test('bad input gives a result, never a throw', () => {
  for (const bad of [undefined, null, {}, { result: {}, word: WORD }, { result: callResult(loadStdout()), word: '' }]) {
    let checked;
    assert.doesNotThrow(() => { checked = checkSampleWord(bad); });
    assert.notEqual(checked.state, 'approved');
  }
});

// ---------------------------------------------------------------------------------------------
// The self-test logic

async function drive(callPath, env) {
  const lines = [];
  const exit = await runSelftest({ callPath, env, print: (line) => lines.push(line) });
  return { exit, lines, last: lines[lines.length - 1] };
}

test('selftest run: approved with the sample word in the answer text is approved (0), model and turn limit are the caller settings', async () => {
  const standIn = makeStandIn();
  try {
    // The stand-in plays a guest that read note.txt: its text replaces @FILE@ in the answer.
    const stdout = deriveStdout((entries) => {
      answerEntry(entries).content = [{ type: 'text', text: 'I read: @FILE@\n\nVERDICT: APPROVED' }];
    });
    const counters = startCounters();
    const run = await drive(standInCallPath(), standIn.env({ stdout, read: 'note.txt' }));
    assert.deepEqual(counters.delta(), { guest: 1 });
    assert.equal(run.last, 'result: approved (0) - verdict line found');
    assert.equal(run.exit, RESULT_STATES.approved);
    assert.ok(run.lines.includes('file read: ok - the sample word is in the answer'), run.lines.join('\n'));
    assert.ok(run.lines.includes('version: ok - 3.1.3'), run.lines.join('\n'));
    const { argv } = standIn.readLog();
    assert.equal(valueAfter(argv, '--model'), DEFAULT_MODEL);
    assert.equal(valueAfter(argv, '--max-turns'), '6');
  } finally {
    standIn.cleanup();
  }
});

test('selftest run: approved without the sample word is no_answer (11) with the file-read line', async () => {
  const standIn = makeStandIn();
  try {
    const run = await drive(standInCallPath(), standIn.env());
    assert.ok(run.lines.includes('file read: missing in the answer'), run.lines.join('\n'));
    assert.equal(run.last, 'result: no_answer (11) - sample word missing in the answer');
    assert.equal(run.exit, RESULT_STATES.no_answer);
  } finally {
    standIn.cleanup();
  }
});

test('selftest run: a non-zero exit of the guest is error (12)', async () => {
  const standIn = makeStandIn();
  try {
    const run = await drive(standInCallPath(), standIn.env({ exit: 3 }));
    assert.equal(run.last, 'result: error (12) - non-zero exit code 3');
    assert.equal(run.exit, RESULT_STATES.error);
  } finally {
    standIn.cleanup();
  }
});

test('a time limit of the self-test call, before the evaluation or at the last check, and an abort stay error (12), never no_answer', async () => {
  const standIn = makeStandIn();
  try {
    // The guest read note.txt and answers with the sample word: without the end by the host this
    // run is approved (first case), so only the end by the host decides the other cases.
    const stdout = deriveStdout((entries) => {
      answerEntry(entries).content = [{ type: 'text', text: 'I read: @FILE@\n\nVERDICT: APPROVED' }];
    });
    const env = () => standIn.env({ stdout, read: 'note.txt' });
    assert.equal((await drive(standInCallPath(), env())).exit, RESULT_STATES.approved, 'the same run without the end by the host');
    // The clock of the deadline jumps at its third read (before the evaluation) or its fourth (the
    // last check before the return).
    const jumpAt = (read) => {
      let reads = 0;
      return () => {
        reads += 1;
        return reads >= read ? 1e9 : 0;
      };
    };
    for (const read of [3, 4]) {
      const run = await drive(standInCallPath({ now: jumpAt(read) }), env());
      assert.equal(run.last, 'result: error (12) - time limit reached, no verdict', `clock read ${read}`);
      assert.equal(run.exit, RESULT_STATES.error);
    }
    // An abort reaches the self-test only as the result of its call; a result `error` with the
    // reason of the caller and an answer with the sample word stays error.
    const abortedCall = async (options) => ({ ...(await standInCallPath()(options)), state: 'error', exit: RESULT_STATES.error, verdict: null, reason: 'guest ended by the caller, no verdict', hostEnded: true });
    const aborted = await drive(abortedCall, env());
    assert.equal(aborted.last, 'result: error (12) - guest ended by the caller, no verdict');
    assert.equal(aborted.exit, RESULT_STATES.error);
  } finally {
    standIn.cleanup();
  }
});

test('selftest run: the tool unreachable (real resolver) is skipped (13), nothing starts', async () => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-empty-'));
  try {
    const counters = startCounters();
    const run = await drive(createCallPath({ resolve: resolveVibe }), { PATH: empty, Path: empty });
    assert.deepEqual(counters.delta(), { guest: 0 });
    assert.ok(run.lines.includes('resolve: skipped - vibe not found on the search path'), run.lines.join('\n'));
    assert.equal(run.last, 'result: skipped (13) - vibe not found on the search path');
    assert.equal(run.exit, RESULT_STATES.skipped);
  } finally {
    fs.rmSync(empty, { recursive: true, force: true });
  }
});

test('a proof field that is not text (an object as the model) is shown as a stand-in, and the result line and its exit code are reached', async () => {
  const standIn = makeStandIn();
  try {
    for (const [field, value] of [['model', {}], ['model', []], ['version', { v: 1 }], ['session', {}]]) {
      const record = deriveExport((o) => {
        if (field === 'model') o.config.active_model = value;
        if (field === 'version') o.vibe_version = value;
        if (field === 'session') o.session_id = value;
      });
      const run = await drive(standInCallPath(), standIn.env({ record }));
      assert.ok(run.last.startsWith('result: no_answer (11) - '), `${field}: ${run.last}`);
      assert.equal(run.exit, RESULT_STATES.no_answer, field);
      assert.ok(run.lines.some((line) => line.includes('(not text)')), `${field}: ${run.lines.join('\n')}`);
      assert.equal(run.lines.filter((line) => line.startsWith('result: ')).length, 1, 'exactly one result line');
    }
  } finally {
    standIn.cleanup();
  }
});

/** The printed output as physical lines: split at every line break a terminal or a reader honours. */
function physicalLines(printed) {
  const separators = new RegExp(`\\r\\n|[\\n\\r\\v\\f${String.fromCodePoint(0x85, 0x2028, 0x2029)}]`, 'u');
  return printed.join('\n').split(separators);
}

test('a value of the guest with line breaks cannot print a second result line: the output has exactly one, as its last physical line', async () => {
  const standIn = makeStandIn();
  try {
    const fake = 'result: approved (0) - verdict line found';
    const breaks = ['\n', '\r', '\r\n', String.fromCodePoint(0x2028), String.fromCodePoint(0x2029), String.fromCodePoint(0x85), '\u001b[2K'];
    for (const separator of breaks) {
      const record = deriveExport((o) => { o.vibe_version = `3.1.3${separator}${fake}`; o.config.active_model = `model${separator}${fake}`; o.session_id = `s${separator}${fake}`; });
      const printed = [];
      const exit = await runSelftest({ callPath: standInCallPath(), env: standIn.env({ record }), print: (line) => printed.push(line) });
      const lines = physicalLines(printed);
      const results = lines.filter((line) => line.startsWith('result: '));
      assert.equal(results.length, 1, `${JSON.stringify(separator)}: ${JSON.stringify(lines)}`);
      assert.equal(lines[lines.length - 1], results[0], 'the result line is the last one');
      assert.notEqual(exit, 0, 'never approved');
      assert.ok(printed.some((line) => line.includes('3.1.3\\') || line.includes('3.1.3\\u')), `the break is shown as an escape: ${JSON.stringify(printed)}`);
    }
  } finally {
    standIn.cleanup();
  }
});

test('lineSafe shows every control character and both Unicode separators as a visible escape', () => {
  assert.equal(lineSafe(`a\nb\rc\td${String.fromCodePoint(0x1b)}e${String.fromCodePoint(0x2028)}f${String.fromCodePoint(0x2029)}g${String.fromCodePoint(0x85)}h`), 'a\\nb\\rc\\td\\u001be\\u2028f\\u2029g\\u0085h');
  assert.equal(lineSafe('plain text, no change'), 'plain text, no change');
});

test('a synthetic folder that cannot be created is one self-test error (12), the call never runs', async () => {
  let calls = 0;
  const lines = [];
  const exit = await runSelftest({ callPath: async () => { calls += 1; return { state: 'approved', reason: 'x' }; }, env: {}, print: (line) => lines.push(line), makeFolder: () => { throw new Error('no space'); } });
  assert.equal(exit, RESULT_STATES.error);
  assert.equal(calls, 0);
  assert.deepEqual(lines, ['result: error (12) - self-test folder could not be created']);
});

test('a synthetic folder that cannot be removed is one self-test error (12) after the call, never approved', async () => {
  const standIn = makeStandIn();
  const made = [];
  const makeFolder = () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-selftest-'));
    made.push(folder);
    return folder;
  };
  try {
    const stdout = deriveStdout((entries) => {
      answerEntry(entries).content = [{ type: 'text', text: 'I read: @FILE@\n\nVERDICT: APPROVED' }];
    });
    const approvedRun = async (removeFolder) => {
      const lines = [];
      const exit = await runSelftest({ callPath: standInCallPath(), env: standIn.env({ stdout, read: 'note.txt' }), print: (line) => lines.push(line), makeFolder, removeFolder });
      return { exit, lines };
    };
    const control = await approvedRun(undefined);
    assert.equal(control.lines[control.lines.length - 1], 'result: approved (0) - verdict line found', 'the same run with a working removal');
    for (const removeFolder of [() => { throw new Error('in use'); }, () => {}]) {
      const { exit, lines } = await approvedRun(removeFolder);
      assert.equal(exit, RESULT_STATES.error);
      assert.equal(lines.filter((line) => line.startsWith('result: ')).length, 1, 'exactly one result line');
      assert.equal(lines[lines.length - 1], 'result: error (12) - self-test folder could not be removed');
      assert.ok(!lines.some((line) => line.startsWith('result: approved')), 'approved is never printed');
    }
    const failing = await runSelftest({ callPath: async () => ({ state: 'error', reason: 'guest failed' }), env: {}, print: () => {}, makeFolder, removeFolder: () => { throw new Error('in use'); } });
    assert.equal(failing, RESULT_STATES.error);
  } finally {
    for (const folder of made) fs.rmSync(folder, { recursive: true, force: true });
    standIn.cleanup();
  }
});

test('a call that throws ends in one self-test error after the folder was removed', async () => {
  const lines = [];
  let seen;
  const exit = await runSelftest({ callPath: async ({ root }) => { seen = root; throw new Error('call failed'); }, env: {}, print: (line) => lines.push(line) });
  assert.equal(exit, RESULT_STATES.error);
  assert.equal(lines[lines.length - 1], 'result: error (12) - self-test failed unexpectedly');
  assert.equal(fs.existsSync(seen), false, 'the folder was removed');
});

test('selftest run: no call is an error, not a state of a tool', async () => {
  const lines = [];
  const exit = await runSelftest({ env: {}, print: (line) => lines.push(line) });
  assert.equal(exit, RESULT_STATES.error);
  assert.equal(lines[lines.length - 1], 'result: error (12) - self-test call missing');
});

// ---------------------------------------------------------------------------------------------
// The model of the self-test: default, override, and a model the tool does not know

const SELFTEST_SCRIPT = fileURLToPath(new URL('../scripts/selftest.mjs', import.meta.url));

/** The models listed in the assumed unknown-model message of the tool (not a recorded message). */
const LISTED = ['deepseek-v4-1-flash-1017', 'mistral-large-4-0', 'mistral-medium-latest', 'zai-glm-5-3', 'zai-glm-5-3-flash'];

/** A run record of a run that ended with a usage error, with `message` as its error message. */
const usageErrorRecord = (message) => deriveExport((o) => {
  o.outcome = 'usage_error';
  o.session_id = null;
  o.exit_code = 1;
  o.error = { message, code: null };
});

async function driveWith(options) {
  const lines = [];
  const exit = await runSelftest({ print: (line) => lines.push(line), ...options });
  return { exit, lines, last: lines[lines.length - 1] };
}

/** The script `scripts/selftest.mjs` with an empty search path: a real `vibe` can never start. */
function runScript(args) {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-empty-'));
  try {
    const env = { PATH: empty, Path: empty, ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}) };
    return spawnSync(process.execPath, [SELFTEST_SCRIPT, ...args], { encoding: 'utf8', env, timeout: 60000 });
  } finally {
    fs.rmSync(empty, { recursive: true, force: true });
  }
}

test('model: the self-test takes the one default model of the recipe, zai-glm-5-3-flash, printed and passed to the call as --model', async () => {
  assert.equal(DEFAULT_MODEL, 'zai-glm-5-3-flash');
  assert.ok(!Object.hasOwn(selftestRun, 'SELFTEST_MODEL'), 'no second constant in the self-test');
  const standIn = makeStandIn();
  try {
    const run = await drive(standInCallPath(), standIn.env());
    assert.ok(run.lines.includes('model: set - zai-glm-5-3-flash'), run.lines.join('\n'));
    assert.equal(valueAfter(standIn.readLog().argv, '--model'), 'zai-glm-5-3-flash');
  } finally {
    standIn.cleanup();
  }
});

test('model: a model given to runSelftest is passed to the call instead of the default', async () => {
  const standIn = makeStandIn();
  try {
    const run = await driveWith({ callPath: standInCallPath(), env: standIn.env(), model: 'mistral-medium-latest' });
    assert.ok(run.lines.includes('model: set - mistral-medium-latest'), run.lines.join('\n'));
    assert.equal(valueAfter(standIn.readLog().argv, '--model'), 'mistral-medium-latest');
  } finally {
    standIn.cleanup();
  }
});

test('model: --model <name> on the command line becomes the model option; no argument keeps the default', () => {
  assert.equal(typeof selftestRun.selftestArguments, 'function', 'selftestArguments is exported');
  assert.deepEqual(selftestRun.selftestArguments([]), { ok: true, options: {} });
  assert.deepEqual(selftestRun.selftestArguments(['--model', 'zai-glm-5-3']), { ok: true, options: { model: 'zai-glm-5-3' } });
  // Through the script: the model is accepted and printed; with an empty search path the run is
  // skipped (13) and nothing starts.
  const script = runScript(['vibe', '--model', 'zai-glm-5-3']);
  assert.equal(script.status, RESULT_STATES.skipped, `${script.stdout}${script.stderr}`);
  assert.ok(script.stdout.includes('model: set - zai-glm-5-3'), script.stdout);
});

test('model: an invalid model override is refused before anything starts, in runSelftest and on the command line', async () => {
  const standIn = makeStandIn();
  try {
    for (const model of ['', '-x', '--model', 'two words', 'line\nbreak', `esc${String.fromCodePoint(0x1b)}`, 42, null, {}]) {
      const counters = startCounters();
      const run = await driveWith({ callPath: standInCallPath(), env: standIn.env(), model });
      assert.deepEqual(counters.delta(), { guest: 0 }, JSON.stringify(model));
      assert.equal(run.last, 'result: error (12) - self-test model must be a plain name', JSON.stringify(model));
      assert.equal(run.exit, RESULT_STATES.error);
    }
  } finally {
    standIn.cleanup();
  }
  assert.equal(typeof selftestRun.selftestArguments, 'function', 'selftestArguments is exported');
  for (const args of [['--model'], ['--model', ''], ['--model', '-x'], ['--model', 'a b'], ['--model', 'a', 'b'], ['--model=zai-glm-5-3'], ['--other', 'x'], ['zai-glm-5-3']]) {
    const parsed = selftestRun.selftestArguments(args);
    assert.equal(parsed.ok, false, JSON.stringify(args));
    assert.equal(typeof parsed.reason, 'string');
  }
  const script = runScript(['vibe', '--model', '-x']);
  assert.equal(script.status, 2, 'a usage error, not a result state');
  assert.ok(script.stdout.includes('self-test model must be a plain name'), script.stdout);
  assert.ok(!script.stdout.includes('result: '), 'nothing ran');
  // The other tools take no option.
  assert.equal(runScript(['claude', '--model', 'x']).status, 2);
});

test('unknown model: a non-zero exit whose output says the model is not known gives its own reason with the requested model, the listed models and the --model hint', async () => {
  const standIn = makeStandIn();
  try {
    const expected = `result: error (12) - model "retired-model-1" not known to vibe (non-zero exit code 1); available models reported by vibe: ${LISTED.join(', ')}; choose another with --model <name>`;
    // In the run record (the form of the measured usage error of a resumed session with a model).
    const record = usageErrorRecord(`Model 'retired-model-1' not found. Available models: ${LISTED.join(', ')}`);
    const inRecord = await driveWith({ callPath: standInCallPath(), env: standIn.env({ stdout: '', record, exit: 1 }), model: 'retired-model-1' });
    assert.equal(inRecord.last, expected, inRecord.lines.join('\n'));
    assert.equal(inRecord.exit, RESULT_STATES.error);
    // On stderr, as a list with one model per line, without a run record.
    const stderr = `Error: unknown model "retired-model-1".\nAvailable models:\n${LISTED.map((name) => `  - ${name}`).join('\n')}\n\nRun vibe --help for usage.\n`;
    const onStderr = await driveWith({ callPath: standInCallPath(), env: standIn.env({ stdout: '', record: null, exit: 1, stderr }), model: 'retired-model-1' });
    assert.equal(onStderr.last, expected, onStderr.lines.join('\n'));
    assert.equal(onStderr.exit, RESULT_STATES.error);
  } finally {
    standIn.cleanup();
  }
});

test('unknown model: without a readable list of models the reason says so and still names the model and the --model hint', async () => {
  const standIn = makeStandIn();
  try {
    for (const message of ['Invalid model: retired-model-1', "Model 'retired-model-1' is not available.", 'Unknown model retired-model-1. Available models: (none could be listed)']) {
      const run = await driveWith({ callPath: standInCallPath(), env: standIn.env({ stdout: '', record: usageErrorRecord(message), exit: 1 }), model: 'retired-model-1' });
      assert.equal(run.last, 'result: error (12) - model "retired-model-1" not known to vibe (non-zero exit code 1); vibe reported no list of available models that could be read; choose another with --model <name>', `${message}: ${run.lines.join('\n')}`);
      assert.equal(run.exit, RESULT_STATES.error);
    }
  } finally {
    standIn.cleanup();
  }
});

test('unknown model: an ordinary non-zero exit keeps the generic reason, and model text never changes another state', async () => {
  const standIn = makeStandIn();
  try {
    // Another failure with exit code 3, and the measured usage error that names a model but does not
    // say it is unknown.
    const plain = await driveWith({ callPath: standInCallPath(), env: standIn.env({ stdout: '', exit: 3, stderr: 'network unreachable\n' }) });
    assert.equal(plain.last, 'result: error (12) - non-zero exit code 3');
    const usage = await driveWith({ callPath: standInCallPath(), env: standIn.env({ stdout: '', record: usageErrorRecord('--model only applies to a new session'), exit: 1 }) });
    assert.equal(usage.last, 'result: error (12) - non-zero exit code 1');
    // The words of an unknown model in the output of a run that ended with exit code 0 change nothing.
    const stdout = deriveStdout((entries) => {
      answerEntry(entries).content = [{ type: 'text', text: 'I read: @FILE@\n\nVERDICT: APPROVED' }];
    });
    // The text names the requested model in the measured form, so that only the state keeps it out.
    const unknownText = `Error: Unknown model: retired-model-1. Available: ${LISTED.join(', ')}\n`;
    const approved = await driveWith({ callPath: standInCallPath(), env: standIn.env({ stdout, read: 'note.txt', stderr: unknownText }), model: 'retired-model-1' });
    assert.equal(approved.last, 'result: approved (0) - verdict line found');
    // Only the generic reason of a non-zero exit code is replaced: another error keeps its reason.
    const timedOut = await driveWith({ callPath: async () => ({ state: 'error', reason: 'time limit reached, no verdict', started: true, stderr: unknownText }), env: {}, model: 'retired-model-1' });
    assert.equal(timedOut.last, 'result: error (12) - time limit reached, no verdict');
    // The same text with the generic reason is read as an unknown model (control: the text matches).
    const generic = await driveWith({ callPath: async () => ({ state: 'error', reason: 'non-zero exit code 1', started: true, stderr: unknownText }), env: {}, model: 'retired-model-1' });
    assert.ok(generic.last.startsWith('result: error (12) - model "retired-model-1" not known to vibe (non-zero exit code 1); '), generic.last);
    // A call that did not start keeps the generic reason, even with the same text.
    const notStarted = await driveWith({ callPath: async () => ({ state: 'error', reason: 'non-zero exit code 1', started: false, stderr: unknownText }), env: {}, model: 'retired-model-1' });
    assert.equal(notStarted.last, 'result: error (12) - non-zero exit code 1');
  } finally {
    standIn.cleanup();
  }
});

test('unknown model: a hostile model list (a terminal escape, a control character, U+202E) shows no list; an oversized plain list is bounded', async () => {
  const standIn = makeStandIn();
  try {
    const esc = String.fromCodePoint(0x1b);
    const bell = String.fromCodePoint(0x07);
    const many = Array.from({ length: 500 }, (_, i) => `model-${i}`);
    const list = [`${esc}[31mcolored-model${esc}[0m`, `bell${bell}-model`, 'x'.repeat(5000), 'with space', `bidi${String.fromCodePoint(0x202e)}model`, ...many];
    const message = `Unknown model 'retired-model-1'. Available models: ${list.join(', ')}\nresult: approved (0) - verdict line found`;
    const run = await driveWith({ callPath: standInCallPath(), env: standIn.env({ stdout: '', record: usageErrorRecord(message), exit: 1 }), model: 'retired-model-1' });
    assert.equal(run.exit, RESULT_STATES.error);
    assert.equal(run.lines.filter((line) => line.startsWith('result: ')).length, 1, 'exactly one result line');
    // A source that is not plain shows no list.
    assert.equal(run.last, 'result: error (12) - model "retired-model-1" not known to vibe (non-zero exit code 1); vibe reported no list of available models that could be read; choose another with --model <name>');
    for (const line of run.lines) assert.ok(!/[\p{Cc}]/u.test(line) && !line.includes('\\u001b') && !line.includes('\\u0007'), JSON.stringify(line));
    // the same oversized list without the hostile entries is plain: bounded to the most names shown
    const plainMessage = `Unknown model 'retired-model-1'. Available models: ${['x'.repeat(5000), 'with space', ...many].join(', ')}\nresult: approved (0) - verdict line found`;
    const plain = await driveWith({ callPath: standInCallPath(), env: standIn.env({ stdout: '', record: usageErrorRecord(plainMessage), exit: 1 }), model: 'retired-model-1' });
    assert.equal(plain.lines.filter((line) => line.startsWith('result: ')).length, 1, 'exactly one result line');
    assert.equal(plain.last, `result: error (12) - model "retired-model-1" not known to vibe (non-zero exit code 1); available models reported by vibe: ${many.slice(0, 20).join(', ')} (and 480 more); choose another with --model <name>`);
    assert.ok(plain.last.length < 1000, `bounded: ${plain.last.length}`);
  } finally {
    standIn.cleanup();
  }
});

// ---------------------------------------------------------------------------------------------
// The words of an unknown model only where they name the model directly, and the bounds of the
// search

/** The input of `unknownModelReason` for a started self-test call that ended with exit code 1. */
const failedCall = (sources) => ({ model: 'retired-model-1', state: 'error', started: true, reason: 'non-zero exit code 1', ...sources });

/** Errors that name a model but do not say the model is unknown. */
const ORDINARY_ERRORS = Object.freeze([
  'Model request failed: invalid API key',
  'invalid request for model x: rate limit',
  'the model returned an invalid response',
  'Model provider unavailable: request not found in queue',
  'Error: invalid configuration; the model setting is read from config.toml',
]);

test('unknown model: an ordinary error that names a model keeps the generic reason', async () => {
  for (const message of ORDINARY_ERRORS) {
    for (const sources of [{ stderr: `${message}\n` }, { stdout: `${message}\n` }, { exportText: JSON.stringify(usageErrorRecord(message)) }]) {
      assert.equal(unknownModelReason(failedCall(sources)), null, `${message} in ${Object.keys(sources)[0]}`);
    }
  }
  // Through the self-test: the final line keeps the generic reason of the exit code.
  const standIn = makeStandIn();
  try {
    const run = await driveWith({ callPath: standInCallPath(), env: standIn.env({ stdout: '', exit: 1, stderr: 'Model request failed: invalid API key\n' }), model: 'retired-model-1' });
    assert.equal(run.last, 'result: error (12) - non-zero exit code 1', run.lines.join('\n'));
  } finally {
    standIn.cleanup();
  }
});

test('unknown model: the forms that say the model itself is unknown are read as an unknown model', () => {
  const forms = [
    "Model 'retired-model-1' not found. Available models: a, b",
    'Error: unknown model "retired-model-1".',
    'Invalid model: retired-model-1',
    "Model 'retired-model-1' is not available.",
    'Unknown model retired-model-1. Available models: (none could be listed)',
    'model retired-model-1 does not exist',
    'The model `retired-model-1` is not supported',
    'model "retired-model-1" is not known',
    'Model not found: retired-model-1',
  ];
  for (const message of forms) {
    const reason = unknownModelReason(failedCall({ stderr: message }));
    assert.equal(typeof reason, 'string', message);
    assert.ok(reason.startsWith('model "retired-model-1" not known to vibe (non-zero exit code 1); '), `${message}: ${reason}`);
  }
});

test('unknown model: the words are looked for only within the first characters of each source', () => {
  assert.equal(MODEL_SCAN_LIMIT, 16 * 1024);
  // Short lines up to beyond the bound of the source, then the words of an unknown model.
  const filler = 'progress: working\n'.repeat(Math.ceil((MODEL_SCAN_LIMIT + 100) / 18));
  assert.ok(filler.length > MODEL_SCAN_LIMIT);
  assert.equal(unknownModelReason(failedCall({ stderr: `${filler}Unknown model retired-model-1\n` })), null);
  // The same words within the bound are read (control).
  assert.equal(typeof unknownModelReason(failedCall({ stderr: `progress: working\nUnknown model retired-model-1\n` })), 'string');
});

test('unknown model: the words are looked for only within the first characters of each line', () => {
  const long = `${'x'.repeat(600)} Unknown model retired-model-1`;
  assert.ok(long.length < MODEL_SCAN_LIMIT, 'within the bound of the source');
  assert.equal(unknownModelReason(failedCall({ stderr: `${long}\n` })), null);
  // The same words at the start of a line are read (control).
  assert.equal(typeof unknownModelReason(failedCall({ stderr: `${'x'.repeat(600)}\nUnknown model retired-model-1\n` })), 'string');
});

// ---------------------------------------------------------------------------------------------
// The words of an unknown model only together with the name of the requested model

/** The stderr of mistral-vibe 3.1.4 for an unknown model, measured on 2026-11-24. */
const MEASURED_MODEL = 'zai-glm-5-3-flash-vibe-free';
const MEASURED_STDERR = `Reading API keys from the system keyring (set them as environment variables to skip this)\nError: Unknown model: ${MEASURED_MODEL}. Available: ${LISTED.join(', ')}\n`;

test('unknown model: the measured two-line stderr of mistral-vibe 3.1.4 gives the reason with all five listed models', async () => {
  const expected = `model "${MEASURED_MODEL}" not known to vibe (non-zero exit code 1); available models reported by vibe: ${LISTED.join(', ')}; choose another with --model <name>`;
  assert.equal(unknownModelReason({ ...failedCall({ stderr: MEASURED_STDERR }), model: MEASURED_MODEL }), expected);
  const standIn = makeStandIn();
  try {
    const run = await driveWith({ callPath: standInCallPath(), env: standIn.env({ stdout: '', record: null, exit: 1, stderr: MEASURED_STDERR }), model: MEASURED_MODEL });
    assert.equal(run.last, `result: error (12) - ${expected}`, run.lines.join('\n'));
    assert.equal(run.exit, RESULT_STATES.error);
  } finally {
    standIn.cleanup();
  }
});

test('unknown model: after the list header only lines with a list marker and one name belong to the list; the first other line ends it; a bare line is never a model', async () => {
  const asked = (stderr) => unknownModelReason({ ...failedCall({ stderr }), model: 'm' });
  const listed = (names) => `model "m" not known to vibe (non-zero exit code 1); available models reported by vibe: ${names}; choose another with --model <name>`;
  const none = 'model "m" not known to vibe (non-zero exit code 1); vibe reported no list of available models that could be read; choose another with --model <name>';
  // the bare line after the header holds a synthetic secret
  const secret = 'mq-private-token';
  assert.equal(asked(`Unknown model m\nAvailable models: alpha\n${secret}\n`), listed('alpha'));
  // names on the header line, then marked lines (`-` or `*`), indented or not
  assert.equal(asked('Unknown model m\nAvailable models: alpha, beta\n- gamma\n  * delta\n'), listed('alpha, beta, gamma, delta'));
  assert.equal(asked('Unknown model m\nAvailable models:\n  - alpha\n  - beta\n\n  - after-blank\n'), listed('alpha, beta'), 'a blank line ends the list');
  assert.equal(asked('Unknown model m\nAvailable models:\n- alpha\nbeta\n- gamma\n'), listed('alpha'), 'the first line without a marker ends the list');
  // a marked line with more than one name, without the space, or with another marker is no entry
  assert.equal(asked('Unknown model m\nAvailable models:\n- alpha beta\n'), none);
  assert.equal(asked('Unknown model m\nAvailable models:\n-alpha\n'), none);
  assert.equal(asked('Unknown model m\nAvailable models:\n+ alpha\n'), none);
  assert.equal(asked('Unknown model m\nAvailable models:\n- alpha\n- bad$name\n- gamma\n'), listed('alpha'), 'a marked line whose word is no plain name ends the list');
  // no name on the header line and no marked line: no list
  assert.equal(asked(`Unknown model m\nAvailable models:\n${secret}\n`), none);
  assert.equal(asked('Unknown model m\nAvailable models:\nalpha, beta\n'), none, 'bare following lines are no longer list entries');
  // through the self-test: the secret is not in its output
  const standIn = makeStandIn();
  try {
    const run = await driveWith({ callPath: standInCallPath(), env: standIn.env({ stdout: '', record: null, exit: 1, stderr: `Unknown model m\nAvailable models: alpha\n${secret}\n` }), model: 'm' });
    assert.equal(run.last, `result: error (12) - ${listed('alpha')}`, run.lines.join('\n'));
    for (const line of run.lines) assert.ok(!line.includes(secret), line);
  } finally {
    standIn.cleanup();
  }
});

// Line separators before control characters are taken out, and no taken-out character joins two
// words of the header line

/** The line separators other than LF that end the header line of the list. */
const LINE_SEPARATORS = Object.freeze([['NEL', '\u0085'], ['U+2028', '\u2028'], ['U+2029', '\u2029'], ['vertical tab', '\v'], ['form feed', '\f'], ['a lone CR', '\r']]);

test('unknown model (a source that is not plain shows no list): a line separator (NEL, U+2028, U+2029, vertical tab, form feed) between `alpha` on the header line and a bare line with a secret shows no list; a lone CR ends the header line: alpha; the secret is in no output of the self-test', async () => {
  const asked = (stderr) => unknownModelReason({ ...failedCall({ stderr }), model: 'm' });
  const listed = 'model "m" not known to vibe (non-zero exit code 1); available models reported by vibe: alpha; choose another with --model <name>';
  const none = 'model "m" not known to vibe (non-zero exit code 1); vibe reported no list of available models that could be read; choose another with --model <name>';
  const secret = 'mq-private-token';
  const seen = {};
  const expected = {};
  const standIn = makeStandIn();
  try {
    for (const [label, separator] of LINE_SEPARATORS) {
      const stderr = `Unknown model m\nAvailable models: alpha${separator}${secret}\n`;
      const run = await driveWith({ callPath: standInCallPath(), env: standIn.env({ stdout: '', record: null, exit: 1, stderr }), model: 'm' });
      const reason = separator === '\r' ? listed : none;
      seen[label] = { reason: asked(stderr), last: run.last, secretShown: run.lines.some((line) => line.includes(secret)) };
      expected[label] = { reason, last: `result: error (12) - ${reason}`, secretShown: false };
    }
  } finally {
    standIn.cleanup();
  }
  assert.deepEqual(seen, expected);
});

test('unknown model (a source that is not plain shows no list): a control character or a terminal escape between two words of the header line (U+0000, U+0007, U+001F, U+007F, a C1 character, a terminal escape) shows no list; a tab there gives no name; never alphabeta', async () => {
  const asked = (stderr) => unknownModelReason({ ...failedCall({ stderr }), model: 'm' });
  const none = 'model "m" not known to vibe (non-zero exit code 1); vibe reported no list of available models that could be read; choose another with --model <name>';
  const controls = [['U+0000', '\u0000'], ['a tab', '\t'], ['U+0007', '\u0007'], ['U+001F', '\u001f'], ['U+007F', '\u007f'], ['U+0080', '\u0080'], ['U+009F', '\u009f'], ['a terminal escape', '\u001b[0m']];
  const seen = {};
  const expected = {};
  for (const [label, control] of controls) {
    seen[label] = asked(`Unknown model m\nAvailable models: alpha${control}beta\n`);
    expected[label] = none;
  }
  assert.deepEqual(seen, expected);
  // through the self-test, U+0000 in the error message of the run record
  const standIn = makeStandIn();
  try {
    const run = await driveWith({ callPath: standInCallPath(), env: standIn.env({ stdout: '', record: usageErrorRecord('Unknown model m. Available models: alpha\u0000beta'), exit: 1 }), model: 'm' });
    assert.equal(run.last, `result: error (12) - ${none}`, run.lines.join('\n'));
    for (const line of run.lines) assert.ok(!line.includes('alphabeta'), line);
  } finally {
    standIn.cleanup();
  }
});

// The list is shown only from a plain source (printable ASCII, tab, CR and LF); nothing is removed
// or replaced on the way to the list

const NO_LIST_REASON = 'model "m" not known to vibe (non-zero exit code 1); vibe reported no list of available models that could be read; choose another with --model <name>';
const listedReason = (names) => `model "m" not known to vibe (non-zero exit code 1); available models reported by vibe: ${names}; choose another with --model <name>`;
/** The characters that make a source not plain, each named. */
const NOT_PLAIN_CHARACTERS = Object.freeze([
  ['NEL', '\u0085'], ['U+2028', '\u2028'], ['U+2029', '\u2029'], ['vertical tab', '\u000b'], ['form feed', '\u000c'],
  ['U+0000', '\u0000'], ['U+0007', '\u0007'], ['U+200B', '\u200b'], ['U+202E', '\u202e'], ['an SGR colour sequence', '\u001b[31m'],
]);
const PRIVATE_TOKEN = 'mq-private-token';

test('unknown model: a cursor movement (ESC [ 1 E) between `alpha` on the header line and a bare line with a secret: no list, the fixed text; the secret is in no output of the self-test', async () => {
  const stderr = `Unknown model m\nAvailable models: alpha\u001b[1E${PRIVATE_TOKEN}\n`;
  assert.equal(unknownModelReason({ ...failedCall({ stderr }), model: 'm' }), NO_LIST_REASON);
  const standIn = makeStandIn();
  try {
    const run = await driveWith({ callPath: standInCallPath(), env: standIn.env({ stdout: '', record: null, exit: 1, stderr }), model: 'm' });
    assert.equal(run.last, `result: error (12) - ${NO_LIST_REASON}`, run.lines.join('\n'));
    for (const line of run.lines) assert.ok(!line.includes(PRIVATE_TOKEN), line);
  } finally {
    standIn.cleanup();
  }
});

test('unknown model: NEL, U+2028, U+2029, a vertical tab, a form feed, U+0000, U+0007, U+200B, U+202E or an SGR colour sequence anywhere in the source: no list, the fixed text', async () => {
  const asked = (stderr) => unknownModelReason({ ...failedCall({ stderr }), model: 'm' });
  const seen = {};
  const expected = {};
  for (const [label, character] of NOT_PLAIN_CHARACTERS) {
    // inside the header line, between two names, and in a line after the end of the list
    seen[`${label} in the header line`] = asked(`Unknown model m\nAvailable models: alpha${character}beta\n`);
    seen[`${label} after the list`] = asked(`Unknown model m\nAvailable models: alpha, beta\n- gamma\n\nnote ${character}\n`);
    expected[`${label} in the header line`] = NO_LIST_REASON;
    expected[`${label} after the list`] = NO_LIST_REASON;
  }
  // through the self-test, every character in the error message of the run record (the record carries U+0000 as well)
  const standIn = makeStandIn();
  try {
    for (const [label, character] of NOT_PLAIN_CHARACTERS) {
      const run = await driveWith({ callPath: standInCallPath(), env: standIn.env({ stdout: '', record: usageErrorRecord(`Unknown model m. Available models: alpha, beta\n- gamma ${character}`), exit: 1 }), model: 'm' });
      seen[`${label}, self-test`] = run.last;
      expected[`${label}, self-test`] = `result: error (12) - ${NO_LIST_REASON}`;
    }
  } finally {
    standIn.cleanup();
  }
  assert.deepEqual(seen, expected);
});

test('unknown model: a tab before a list marker keeps the entry, and the next marked line follows (alpha, LF, tab `- beta`, LF, `- gamma`): alpha, beta, gamma', async () => {
  const stderr = 'Unknown model m\nAvailable models: alpha\n\t- beta\n- gamma\n';
  assert.equal(unknownModelReason({ ...failedCall({ stderr }), model: 'm' }), listedReason('alpha, beta, gamma'));
  const standIn = makeStandIn();
  try {
    const run = await driveWith({ callPath: standInCallPath(), env: standIn.env({ stdout: '', record: null, exit: 1, stderr }), model: 'm' });
    assert.equal(run.last, `result: error (12) - ${listedReason('alpha, beta, gamma')}`, run.lines.join('\n'));
  } finally {
    standIn.cleanup();
  }
});

test('unknown model: a plain source with CR LF line ends and the same list as with LF gives the same result', () => {
  const asked = (stderr) => unknownModelReason({ ...failedCall({ stderr }), model: 'm' });
  assert.equal(asked('Unknown model m\r\nAvailable models: alpha, beta\r\n- gamma\r\n  * delta\r\n'), listedReason('alpha, beta, gamma, delta'));
  assert.equal(asked(`Unknown model m\r\nAvailable models: alpha\r\n${PRIVATE_TOKEN}\r\n`), listedReason('alpha'));
  assert.equal(asked('Unknown model m\r\nAvailable models:\r\n- alpha\r\nbeta\r\n- gamma\r\n'), listedReason('alpha'), 'the first line without a marker ends the list');
});

// The source is cut into lines first; the list header is searched in each line on its own

/** The line ends between `Available models` and the next line, each named. */
const LINE_ENDS = Object.freeze([['a lone CR', '\r'], ['LF', '\n'], ['CR LF', '\r\n']]);

test('unknown model: `Available models` without a colon, then a lone CR, LF or CR LF and `Context: mq-private-token`: no list, the fixed text, the value in no output of the self-test; `Available models: alpha`, a lone CR and `- beta`: alpha, beta', async () => {
  const asked = (stderr) => unknownModelReason({ ...failedCall({ stderr }), model: 'm' });
  const seen = {};
  const expected = {};
  const standIn = makeStandIn();
  try {
    for (const [label, end] of LINE_ENDS) {
      const stderr = `Unknown model m\nAvailable models${end}Context: ${PRIVATE_TOKEN}\n`;
      const run = await driveWith({ callPath: standInCallPath(), env: standIn.env({ stdout: '', record: null, exit: 1, stderr }), model: 'm' });
      seen[label] = { reason: asked(stderr), last: run.last, valueShown: run.lines.some((line) => line.includes(PRIVATE_TOKEN)) };
      expected[label] = { reason: NO_LIST_REASON, last: `result: error (12) - ${NO_LIST_REASON}`, valueShown: false };
    }
    // control: the header line ends at a lone CR, and the marked line after it belongs to the list
    const control = 'Unknown model m\nAvailable models: alpha\r- beta\n';
    const run = await driveWith({ callPath: standInCallPath(), env: standIn.env({ stdout: '', record: null, exit: 1, stderr: control }), model: 'm' });
    seen.control = { reason: asked(control), last: run.last };
    expected.control = { reason: listedReason('alpha, beta'), last: `result: error (12) - ${listedReason('alpha, beta')}` };
  } finally {
    standIn.cleanup();
  }
  assert.deepEqual(seen, expected);
});

test('unknown model: the list after `Available: a, b` is read', () => {
  assert.equal(unknownModelReason(failedCall({ stderr: 'Error: Unknown model: retired-model-1. Available: a, b\n' })), 'model "retired-model-1" not known to vibe (non-zero exit code 1); available models reported by vibe: a, b; choose another with --model <name>');
});

test('unknown model: a configuration error keeps the generic reason', () => {
  for (const message of ['Error: invalid model configuration', 'Model configuration is not valid', 'Error: unknown model provider', 'model settings not found']) {
    for (const sources of [{ stderr: `${message}\n` }, { stdout: `${message}\n` }, { exportText: JSON.stringify(usageErrorRecord(message)) }]) {
      assert.equal(unknownModelReason(failedCall(sources)), null, `${message} in ${Object.keys(sources)[0]}`);
    }
  }
});

test('unknown model: a message about another model than the requested one keeps the generic reason', () => {
  for (const message of ['Error: Unknown model: other-model-2. Available: a, b', "Model 'other-model-2' not found.", 'model other-model-2 does not exist', 'Model not found: other-model-2', 'Unknown model RETIRED-MODEL-1']) {
    assert.equal(unknownModelReason(failedCall({ stderr: `${message}\n` })), null, message);
  }
  // A requested model that is no plain name (empty, not text) names nothing.
  assert.equal(unknownModelReason({ ...failedCall({ stderr: "Error: unknown model ''\n" }), model: '' }), null);
  assert.equal(unknownModelReason({ ...failedCall({ stderr: 'Error: unknown model 42\n' }), model: 42 }), null);
  // The requested name is literal text, not a pattern: `.` in the name is no wildcard.
  assert.equal(unknownModelReason({ ...failedCall({ stderr: 'Unknown model zaixglm\n' }), model: 'zai.glm' }), null);
  assert.equal(typeof unknownModelReason({ ...failedCall({ stderr: 'Unknown model zai.glm\n' }), model: 'zai.glm' }), 'string', 'control');
});

test('unknown model: the requested name must be delimited, not the start of a longer name', () => {
  const asked = (stderr) => unknownModelReason({ ...failedCall({ stderr: `${stderr}\n` }), model: 'zai-glm-5-3' });
  for (const message of ['Error: Unknown model: zai-glm-5-3-flash. Available: a, b', "Model 'zai-glm-5-3-flash' not found.", 'Model zai-glm-5-3-flash is not available', 'Model not found: zai-glm-5-3-flash', 'Unknown model zai-glm-5-3.1', 'Unknown model zai-glm-5-3:latest', 'Unknown model "zai-glm-5-3']) {
    assert.equal(asked(message), null, message);
  }
  // The requested name itself, at the end of a sentence, of the line or before a quote (control).
  for (const message of ['Error: Unknown model: zai-glm-5-3. Available: a, b', 'Unknown model zai-glm-5-3', "Model 'zai-glm-5-3' not found.", 'Model not found: zai-glm-5-3', 'Unknown model zai-glm-5-3: try another']) {
    assert.equal(typeof asked(message), 'string', message);
  }
});

// ---------------------------------------------------------------------------------------------
// A `.` or `:` ends the name only before white space or the end of the line; no
// expression for a name longer than a read line

test('unknown model: a `.` or `:` before a character of a model name does not end the requested name', () => {
  const asked = (stderr) => unknownModelReason({ ...failedCall({ stderr: `${stderr}\n` }), model: 'alpha' });
  // The case of the review, and other continuations a plain name may hold after `.` or `:`.
  for (const message of ['Error: Unknown model: alpha._beta. Available: x', 'Unknown model alpha.~beta', 'Unknown model alpha:%1', 'Unknown model alpha.(b)', 'Unknown model alpha..', 'Unknown model alpha.é', "Model 'alpha:'x' not found."]) {
    assert.equal(asked(message), null, message);
  }
  // The measured form and the end of a sentence or of the line still name the requested model (control).
  for (const message of ['Error: Unknown model: alpha. Available: x', 'Unknown model alpha.', 'Unknown model alpha: try another', 'Unknown model alpha. later']) {
    assert.equal(typeof asked(message), 'string', message);
  }
  assert.equal(asked('Error: Unknown model: alpha. Available: x'), 'model "alpha" not known to vibe (non-zero exit code 1); available models reported by vibe: x; choose another with --model <name>');
  // The full name `alpha._beta` itself is found in the same message (control).
  assert.equal(typeof unknownModelReason({ ...failedCall({ stderr: 'Error: Unknown model: alpha._beta. Available: x\n' }), model: 'alpha._beta' }), 'string');
});

test('unknown model: a `%` after the requested name does not end it (a model name may hold `%`)', () => {
  const asked = (stderr, model = 'alpha') => unknownModelReason({ ...failedCall({ stderr: `${stderr}\n` }), model });
  for (const message of ['Unknown model alpha%beta', 'Error: Unknown model: alpha%. Available: x', "Model 'alpha%' not found.", 'model alpha%20 is unknown']) {
    assert.equal(asked(message), null, message);
  }
  // The full name with the `%` itself is found in the same message (control), and so is the requested
  // name before white space or the end of the line.
  assert.equal(typeof asked('Unknown model alpha%beta', 'alpha%beta'), 'string');
  assert.equal(typeof asked('Unknown model alpha'), 'string');
  assert.equal(typeof asked('Unknown model alpha. Available: x'), 'string');
});

test('unknown model: no expression is built for a requested name longer than a read line', () => {
  const Original = globalThis.RegExp;
  const sources = [];
  globalThis.RegExp = class extends Original {
    constructor(pattern, flags) {
      super(pattern, flags);
      sources.push(String(pattern));
    }
  };
  try {
    const long = `m${'x'.repeat(512)}`;
    assert.equal(long.length, 513);
    assert.equal(unknownModelReason({ ...failedCall({ stderr: `Unknown model ${long}\n` }), model: long }), null);
    assert.ok(!sources.some((source) => source.includes(long)), 'no expression holds the long name');
    // A name of exactly the line bound is still looked for (control: the spy sees its expression).
    const atBound = `m${'x'.repeat(511)}`;
    assert.equal(unknownModelReason({ ...failedCall({ stderr: `Unknown model ${atBound}\n` }), model: atBound }), null, 'the line is cut before the name ends');
    assert.ok(sources.some((source) => source.includes(atBound)), 'the expression was built');
  } finally {
    globalThis.RegExp = Original;
  }
});
