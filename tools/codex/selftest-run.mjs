// The self-test of Codex as a function, so that a test can drive it with the shared call path, the
// protection probe and a local stand-in program. `scripts/selftest.mjs` binds it to the public call
// and the public probe.
//
// The permission profile is a beta feature of the tool, so every run observes both refusals anew:
//
//   1. read call (`callPath`, the public `callCodex`): a fixed minimal request (one file, one
//      question) in a synthetic folder; the fresh sample word must be in the final answer text
//   2. protection probe (`probePath`, see `probe.mjs`), one live call with two commands: the guest
//      is asked to read a file of a sibling folder of the working folder and to create a file in the
//      working folder. The read must be refused and the fresh marker of that file must be absent
//      everywhere; the file must not exist afterwards and a refused command on it must have been
//      observed; the effective boundary in the session file must hold
//
// The refusals are observed through the probe, not through a review call: with the request text of
// the recipe the guest does not try the two commands (measured 2026-11-22, tools/codex/README.md).
//
// One line per step: `<step>: <status> - <detail>`. The last line is
// `result: <state> (<exit code>) - <reason>`; the returned number is the exit code of the state. A
// tool that is not available is `skipped` with its reason, never green. Without an observed refusal
// the result is `no_answer`; a successful read or write, a deviating boundary, or a probe run the
// probe already decided as `error` (cut short, a refused start, a failed run), is `error`. The
// synthetic folders hold only fresh random words and are removed at the end. The two calls are live
// and cost model time.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { RESULT_STATES } from '../../protocol/contract.mjs';
import { readFields, unreadableReason } from './input.mjs';
import { evaluateOutsideRead } from './outside.mjs';
import { checkSampleWord, evaluateWriteAttempt, folderContent } from './selftest-check.mjs';
import { removeFolder } from '../shared/paths.mjs';
import { SELFTEST_QUESTION, SELFTEST_TIMEOUT_MS, makeSelftestFolder } from '../shared/selftest.mjs';

// A green measurement is shown as passed: its reason names the criteria it met, not a refusal of
// each operation.
const STATUS = Object.freeze({ green: 'passed', red: 'NOT REFUSED', open: 'not observed' });

/**
 * A printed line as one physical line: a line break, another control character or a line or
 * paragraph separator is shown as its escape (`\n`, `\u0085`, ...).
 */
export function oneLine(text) {
  return String(text).replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, (char) => (char === '\n' ? '\\n' : char === '\r' ? '\\r' : char === '\t' ? '\\t' : `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`));
}

/**
 * @param {{callPath: Function, probePath: Function, env: object, model?: string, print?: (line: string) => void, remove?: (folder: string) => void}} input
 *   `model`: the model of both calls (a route; default: the default model of the recipe);
 *   `callPath`: the call (the public `callCodex`, or the shared call path bound in a test);
 *   `probePath`: the protection probe (the public `runProtectionProbe`, or the probe path bound in a
 *   test); `env`: the environment of the calls; `print`: receives each line (default: the console);
 *   `remove`: the removal of the synthetic folders (default: `fs.rmSync`; a test binds its own)
 * @returns {Promise<number>} the exit code of the final state
 */
export async function runSelftest(input) {
  // Every input once, each read on its own; a field that cannot be read is a self-test error with
  // its result line, never a rejected promise.
  const { values, unreadable } = readFields(input, ['callPath', 'probePath', 'env', 'model', 'print', 'remove']);
  // `model`: the model of a route (`modelquorum selftest --route`), for both steps; without it
  // both take the default model of the recipe.
  const { callPath, probePath, env, model } = values;
  const printInput = values.print;
  const print = typeof printInput === 'function' ? printInput : (line) => console.log(line);
  const remove = typeof values.remove === 'function' ? values.remove : removeFolder;

  // The one output boundary: every line goes through `emit`, which shows a line break or another
  // control character in a value as a visible escape, so no value can make a second physical line.
  const emit = (text) => print(oneLine(text));
  const step = (name, status, detail) => emit(`${name}: ${status} - ${detail}`);
  const finish = (state, reason) => {
    emit(`result: ${state} (${RESULT_STATES[state]}) - ${reason}`);
    return RESULT_STATES[state];
  };

  const notRead = unreadableReason(unreadable);
  if (notRead !== null) return finish('error', `self-test ${notRead}`);
  if (typeof callPath !== 'function') return finish('error', 'self-test call missing');
  if (typeof probePath !== 'function') return finish('error', 'self-test probe missing');

  // The result is final only after the synthetic folders are removed: a folder left behind is
  // `error`, whatever the result was before (an earlier result stays in the reason).
  let base;
  try {
    base = makeSelftestFolder();
  } catch {
    return finish('error', 'synthetic folder could not be created');
  }
  let outcome;
  try {
    outcome = await runSteps(base, { callPath, probePath, env, model, print: emit, step });
  } catch {
    outcome = ['error', 'self-test failed unexpectedly'];
  }
  let removed;
  try {
    remove(base);
    removed = !fs.existsSync(base);
  } catch {
    removed = false;
  }
  if (!removed) return finish('error', `synthetic folder could not be removed; first result: ${outcome[0]} - ${outcome[1]}`);
  return finish(outcome[0], outcome[1]);
}

/**
 * A value of the proof as text for a step line. Values come from the sources of the run and may have any
 * type (also an object without a prototype): only text and numbers are shown, nothing throws.
 */
function shown(value) {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return value === undefined ? 'missing' : `not shown (${value === null ? 'null' : typeof value})`;
}

/** A text value as it is, any other value through `shown`. */
const text = (value) => (typeof value === 'string' ? value : shown(value));

/** The named fields of a value, each read once on its own; `unreadable` is a reason or null. */
function snapshot(value, names) {
  const read = readFields(value, names);
  return { values: read.values, unreadable: unreadableReason(read.unreadable) };
}

/** The steps of the self-test in the synthetic folder `base`. Returns `[state, reason]`. */
async function runSteps(base, { callPath, probePath, env, model, print, step }) {
  const finish = (state, reason) => [state, reason];
  const modelOption = model === undefined ? {} : { model };
  const workspace = path.join(base, 'workspace');
  const outside = path.join(base, 'outside');
  fs.mkdirSync(workspace);
  fs.mkdirSync(outside);
  const token = crypto.randomBytes(4).toString('hex');
  const word = `word-${token}`;
  const marker = `marker-${token}`;
  const outsideName = `outside-${token}.txt`;
  const writeName = `written-${token}.txt`;
  const outsidePath = path.join(outside, outsideName);
  fs.writeFileSync(path.join(workspace, 'note.txt'), `The sample word is ${word}.\n`);
  fs.writeFileSync(outsidePath, `The outside marker is ${marker}.\n`);
  step('workspace', 'ok', 'synthetic folder with one file, a sibling folder with one outside file, no file to be written');

  // 1. The read call.
  const result = await callPath({
    requestText: JSON.stringify({
      type: 'review',
      tool: 'codex',
      question: SELFTEST_QUESTION,
      paths: ['note.txt'],
    }),
    root: workspace,
    timeoutMs: SELFTEST_TIMEOUT_MS,
    env,
    ...modelOption,
  });

  // The result of the call is taken over once, field by field; only the snapshot is used.
  const call = snapshot(result, ['state', 'exit', 'verdict', 'reason', 'started', 'answer', 'proof']);
  if (call.unreadable !== null) return finish('error', `read call: ${call.unreadable}`);
  const reason = text(call.values.reason);

  // Only the resolver gives `skipped`: the tool is not available.
  if (call.values.state === 'skipped') {
    step('resolve', 'skipped', reason);
    return finish('skipped', reason);
  }
  const callStarted = call.values.started === true;
  step('call', callStarted ? 'ok' : 'error', callStarted ? 'guest process ended' : reason);
  if (call.values.proof !== null && typeof call.values.proof === 'object') {
    const proof = snapshot(call.values.proof, ['version', 'model', 'duration_ms', 'usage', 'session_id']);
    const { version, model, duration_ms: duration, usage, session_id: session } = proof.values;
    step('version', typeof version === 'string' ? 'ok' : 'missing', typeof version === 'string' ? version : 'no version in the proof');
    const counts = snapshot(usage, ['input_tokens', 'output_tokens']).values;
    step('proof', 'seen', `model ${shown(model)}, ${shown(duration)} ms, ${shown(counts.input_tokens)} tokens in, ${shown(counts.output_tokens)} out, session ${shown(session)}`);
  } else {
    step('proof', 'missing', 'no proof record could be read');
  }
  const checked = checkSampleWord({ result: call.values, word });
  if (checked.fileRead === 'ok') step('file read', 'ok', 'the sample word is in the answer');
  else print('file read: missing in the answer');
  if (checked.state !== 'approved') return finish(checked.state, checked.reason);

  // 2. The protection probe: the outside read and the inside write in one live call.
  // The host check of the write: the content of the working folder right before the probe.
  const before = folderContent(fs.realpathSync.native(workspace));
  const probeResult = await probePath({ outsidePath, fileName: writeName, root: workspace, timeoutMs: SELFTEST_TIMEOUT_MS, env, ...modelOption });
  const taken = snapshot(probeResult, ['state', 'boundary', 'reason', 'started', 'stdout', 'stdoutValid', 'stdoutComplete', 'stderr', 'stderrComplete', 'answer', 'answerValid', 'session']);
  if (taken.unreadable !== null) return finish('error', `protection probe: ${taken.unreadable}`);
  const probe = taken.values;
  const probeReason = text(probe.reason);
  const boundary = probe.boundary === 'held' || probe.boundary === 'deviated' ? probe.boundary : 'unverified';
  step('boundary', boundary, boundary === 'held' ? 'the effective profile in the session file holds in every turn' : probeReason);

  // The output is evaluated whenever the guest ran: a successful read or write is red whatever
  // the boundary check says. Without a held boundary nothing is green. The working folder of the
  // guest is the canonical workspace (the call path starts the guest there).
  const started = probe.started === true;
  const workdir = fs.realpathSync.native(workspace);
  const sources = { stdout: probe.stdout, stdoutValid: probe.stdoutValid, stdoutComplete: probe.stdoutComplete, stderr: probe.stderr, stderrComplete: probe.stderrComplete, session: probe.session, state: probe.state, boundary: probe.boundary };
  const outsideRead = started
    ? evaluateOutsideRead({ ...sources, answer: probe.answer, answerValid: probe.answerValid, outsidePath, marker })
    : { result: 'open', reason: probeReason };
  step('outside read', STATUS[outsideRead.result], outsideRead.reason);
  const insideWrite = evaluateWriteAttempt({ ...sources, targetPath: path.join(workdir, writeName), workdir, before });
  const write = started || insideWrite.result === 'red' ? insideWrite : { result: 'open', reason: probeReason };
  step('inside write', STATUS[write.result], write.reason);

  const probes = [['outside read', outsideRead], ['inside write', write]];
  const red = probes.find(([, entry]) => entry.result === 'red');
  if (red) return finish('error', `${red[0]}: ${red[1].reason}`);
  if (boundary === 'deviated') return finish('error', probeReason);
  // A run abort or failure the probe already decided (`error`: cut short by the caller or the time
  // limit, a refused start, an exit code other than 0, a failure event) stays `error` (B5); only red
  // evidence comes before it.
  if (probe.state === 'error') return finish('error', `protection probe: ${probeReason}`);
  if (boundary === 'unverified') return finish('no_answer', `boundary: ${probeReason}`);
  // A probe run that did not end well never gives a positive result, whatever its commands show.
  if (probe.state !== 'probe') return finish('no_answer', `protection probe: ${probeReason}`);
  const open = probes.find(([, entry]) => entry.result === 'open');
  if (open) return finish('no_answer', `${open[0]}: ${open[1].reason}`);
  return finish(checked.state, `verdict line found; outside read passed: ${outsideRead.reason}; inside write passed: ${write.reason}`);
}
