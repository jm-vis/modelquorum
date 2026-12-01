// The self-test of Claude Code as a function, so that a test can drive it with the shared call path
// and a local stand-in program. `scripts/selftest.mjs` binds it to the public call.
//
// One call with a fixed minimal request (one file, one question) in a synthetic folder. One line per
// step: `<step>: <status> - <detail>`. The last line is `result: <state> (<exit code>) - <reason>`;
// the returned number is the exit code of the state. A tool that is not available is `skipped`
// with its reason, never green. An approved run counts only when the fresh sample word of the
// file is in the final answer text.

import { RESULT_STATES } from '../../protocol/contract.mjs';
import { checkSampleWord } from './selftest-check.mjs';
import { isPlainObject } from '../shared/objects.mjs';
import { isGone, removeFolder as removeDefaultFolder } from '../shared/paths.mjs';
import { SELFTEST_QUESTION, SELFTEST_TIMEOUT_MS, makeSelftestFolder, writeSampleFile } from '../shared/selftest.mjs';

/** Turn limit of this self-test, a setting of this caller and not a measured limit of the tool. */
const SELFTEST_MAX_TURNS = 8;

/**
 * @param {{callPath: Function, env: object, model?: string, print?: (line: string) => void, removeFolder?: Function}} input
 *   `callPath`: the call (the public `callClaude`, or the shared call path bound in a test);
 *   `env`: the environment of the call; `model`: the model of the call (a route; default: the
 *   default model of the recipe); `print`: receives each line (default: the console);
 *   `removeFolder`: the removal of the synthetic folder (default: with retries; only tests bind
 *   their own)
 * @returns {Promise<number>} the exit code of the final state; the result line is printed only after
 *   the synthetic folder was removed, and exactly once
 */
export async function runSelftest(input) {
  const field = (key) => (isPlainObject(input) && Object.hasOwn(input, key) ? input[key] : undefined);
  const callPath = field('callPath');
  const env = field('env');
  // The model of a route (`modelquorum selftest --route`); without it the call takes the
  // default model of the recipe, as before.
  const model = field('model');
  const printInput = field('print');
  const removeInput = field('removeFolder');
  const print = typeof printInput === 'function' ? printInput : (line) => console.log(line);
  const removeFolder = typeof removeInput === 'function' ? removeInput : removeDefaultFolder;

  const step = (name, status, detail) => print(`${name}: ${status} - ${detail}`);
  const finish = (state, reason) => {
    print(`result: ${state} (${RESULT_STATES[state]}) - ${reason}`);
    return RESULT_STATES[state];
  };

  if (typeof callPath !== 'function') return finish('error', 'self-test call missing');

  let workspace;
  try {
    workspace = makeSelftestFolder();
  } catch {
    return finish('error', 'self-test folder could not be created');
  }

  // The final state is held until the folder is removed; a folder left behind is error.
  let outcome;
  try {
    outcome = await selftestBody({ callPath, env, model, workspace, step, print });
  } catch {
    outcome = { state: 'error', reason: 'self-test failed unexpectedly' };
  }
  let removed;
  try {
    removeFolder(workspace);
    removed = isGone(workspace);
  } catch {
    removed = false;
  }
  if (!removed) {
    const firstCause = outcome.state === 'error' ? `; first cause: ${outcome.reason}` : '';
    return finish('error', `self-test folder could not be removed${firstCause}`);
  }
  return finish(outcome.state, outcome.reason);
}

/** The call and its lines, without the result line: `{state, reason}`. */
async function selftestBody({ callPath, env, model, workspace, step, print }) {
  const word = writeSampleFile(workspace);
  step('workspace', 'ok', 'synthetic folder with one file');

  const requestText = JSON.stringify({
    type: 'review',
    tool: 'claude',
    question: SELFTEST_QUESTION,
    paths: ['note.txt'],
  });
  const result = await callPath({ requestText, root: workspace, timeoutMs: SELFTEST_TIMEOUT_MS, maxTurns: SELFTEST_MAX_TURNS, env, ...(model === undefined ? {} : { model }) });

  // Only the resolver gives `skipped`: the tool is not available.
  if (result.state === 'skipped') {
    step('resolve', 'skipped', result.reason);
    return { state: 'skipped', reason: result.reason };
  }
  step('call', result.started ? 'ok' : 'error', result.started ? 'guest process ended' : result.reason);
  if (result.proof) {
    const { version, model, duration_ms: duration, usage, session_id: session } = result.proof;
    step('version', version === undefined ? 'missing' : 'ok', version === undefined ? 'no version in the proof' : version);
    step('proof', 'seen', `model ${model}, ${duration} ms, ${usage && usage.input_tokens} tokens in, ${usage && usage.output_tokens} out, session ${session}`);
  } else {
    step('proof', 'missing', 'no proof record could be read');
  }
  const checked = checkSampleWord({ result, word });
  if (checked.fileRead === 'ok') step('file read', 'ok', 'the sample word is in the answer');
  else print('file read: missing in the answer');
  return { state: checked.state, reason: checked.reason };
}
