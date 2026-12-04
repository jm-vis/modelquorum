// The self-test of Mistral Vibe as a function, so that a test can drive it with the shared call path
// and a local stand-in program. `scripts/selftest.mjs vibe` binds it to the public call.
//
// One call with a fixed minimal request (one file, one question) in a synthetic folder. One line per
// step: `<step>: <status> - <detail>`. The last line is `result: <state> (<exit code>) - <reason>`;
// the returned number is the exit code of the state. A tool that is not available is `skipped`
// with its reason, never green. An approved run counts only when the fresh sample word of the
// file is in the final answer text.

import { RESULT_STATES, VERDICT_REQUEST_STATES } from '../../protocol/contract.mjs';
import { takeInput, unreadableReason } from './input.mjs';
import { DEFAULT_MODEL, isModelName } from './recipe.mjs';
import { checkSampleWord } from './selftest-check.mjs';
import { unknownModelReason } from './selftest-model.mjs';
import { isPlainObject, ownField } from '../shared/objects.mjs';
import { isGone, removeFolder as removeDefaultFolder } from '../shared/paths.mjs';
import { SELFTEST_QUESTION, SELFTEST_TIMEOUT_MS, makeSelftestFolder, writeSampleFile } from '../shared/selftest.mjs';

/** Turn limit of this self-test, a setting of this caller and not a measured limit of the tool. */
const SELFTEST_MAX_TURNS = 6;

/** The reason for a model option that is not a plain name; the same rule as the recipe (`isModelName`). */
export const MODEL_REFUSED = 'self-test model must be a plain name';

/** The one option of `scripts/selftest.mjs vibe`. */
export const MODEL_FLAG = '--model';

/**
 * The arguments of `scripts/selftest.mjs vibe` after the tool name: none (the default model), or
 * exactly `--model <name>`. Any other argument, a missing value or a value that is not a plain name
 * is refused. Never throws, never asks.
 * @param {unknown} args
 * @returns {{ok: true, options: {model?: string}} | {ok: false, reason: string}}
 */
export function selftestArguments(args) {
  try {
    if (!Array.isArray(args)) return { ok: false, reason: 'arguments not readable' };
    const list = [...args];
    if (list.length === 0) return { ok: true, options: {} };
    if (list.length !== 2 || list[0] !== MODEL_FLAG) return { ok: false, reason: `unknown argument (only ${MODEL_FLAG} <name>)` };
    if (!isModelName(list[1])) return { ok: false, reason: MODEL_REFUSED };
    return { ok: true, options: { model: list[1] } };
  } catch {
    return { ok: false, reason: 'arguments not readable' };
  }
}

/**
 * A value of the run record or the result as text for a line: text and finite numbers as they are,
 * anything else (an object without a prototype from the strict reader, for example) as a fixed
 * stand-in. Never throws.
 */
export function shown(value) {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return value === undefined ? '(missing)' : '(not text)';
}

/** Characters that end or split a line where text is shown: control characters and the two Unicode separators. */
const LINE_BREAKING = new RegExp(`[\\p{Cc}${String.fromCodePoint(0x2028, 0x2029)}]`, 'gu');
const NAMED_ESCAPE = Object.freeze({ '\n': '\\n', '\r': '\\r', '\t': '\\t' });

/**
 * The output boundary of the self-test: one line exactly as it is printed. A line break or another
 * control character inside it (from a value of the guest, for example) is shown as a visible escape
 * (`\n`, `\r`, `\t`, `\u001b`), so that a printed line is always one physical line.
 */
export function lineSafe(text) {
  return String(text).replace(LINE_BREAKING, (char) => NAMED_ESCAPE[char] ?? `\\u${char.codePointAt(0).toString(16).padStart(4, '0')}`);
}

/**
 * @param {{callPath: Function, env: object, model?: string, print?: (line: string) => void,
 *   makeFolder?: Function, removeFolder?: Function}} input
 *   `callPath`: the call (the public `callVibe`, or the shared call path bound in a test);
 *   `env`: the environment of the call; `model`: the model of the call (default: `DEFAULT_MODEL` of
 *   the recipe, the default of every Vibe call; the caller chooses another with `--model <name>` of
 *   `scripts/selftest.mjs vibe`;
 *   a value that is not a plain name is an `error` before anything starts); `print`: receives each
 *   line (default: the console);
 *   `makeFolder`, `removeFolder`: the creation and removal of the synthetic folder (default: a fresh
 *   folder in the system temp folder; only tests bind their own)
 * @returns {Promise<number>} the exit code of the final state; the result line is printed only after
 *   the synthetic folder was removed, and exactly once
 */
export async function runSelftest(input) {
  // Every option is taken over once (`takeInput`); only the taken values are checked and used.
  const { snapshot, unreadable } = takeInput(input, ['callPath', 'env', 'model', 'print', 'makeFolder', 'removeFolder']);
  const { callPath, env } = snapshot;
  const model = snapshot.model === undefined ? DEFAULT_MODEL : snapshot.model;
  const rawPrint = typeof snapshot.print === 'function' ? snapshot.print : (line) => console.log(line);
  // The default synthetic folder of the self-test and its removal; a test binds its own.
  const makeFolder = typeof snapshot.makeFolder === 'function' ? snapshot.makeFolder : makeSelftestFolder;
  const removeFolder = typeof snapshot.removeFolder === 'function' ? snapshot.removeFolder : removeDefaultFolder;

  // Every line goes through the output boundary.
  const print = (line) => rawPrint(lineSafe(line));
  const step = (name, status, detail) => print(`${name}: ${status} - ${shown(detail)}`);
  const finish = (state, reason) => {
    print(`result: ${state} (${RESULT_STATES[state]}) - ${shown(reason)}`);
    return RESULT_STATES[state];
  };

  if (unreadable.length > 0) return finish('error', unreadableReason('self-test input', unreadable));
  if (typeof callPath !== 'function') return finish('error', 'self-test call missing');
  if (!isModelName(model)) return finish('error', MODEL_REFUSED);

  let workspace;
  try {
    workspace = makeFolder();
    if (typeof workspace !== 'string' || workspace === '') throw new Error('no folder');
  } catch {
    return finish('error', 'self-test folder could not be created');
  }

  // The final state is held until the folder is removed.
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
    const firstCause = outcome.state === 'error' ? `; first cause: ${shown(outcome.reason)}` : '';
    return finish('error', `self-test folder could not be removed${firstCause}`);
  }
  return finish(outcome.state, outcome.reason);
}

/** The call and its lines, without the result line: `{state, reason}`. */
async function selftestBody({ callPath, env, model, workspace, step, print }) {
  const word = writeSampleFile(workspace);
  step('workspace', 'ok', 'synthetic folder with one file');
  step('model', 'set', model);

  const requestText = JSON.stringify({
    type: 'review',
    tool: 'vibe',
    question: SELFTEST_QUESTION,
    paths: ['note.txt'],
  });
  const raw = await callPath({ requestText, root: workspace, model, timeoutMs: SELFTEST_TIMEOUT_MS, maxTurns: SELFTEST_MAX_TURNS, env });
  // The result is taken over once; the lines and the sample word check use the snapshot only.
  const { snapshot: result, unreadable } = takeInput(raw, ['state', 'reason', 'started', 'proof', 'verdict', 'answer']);
  if (unreadable.length > 0) return { state: 'error', reason: unreadableReason('self-test call result', unreadable) };
  const { state, reason } = result;
  if (typeof state !== 'string' || !Object.hasOwn(VERDICT_REQUEST_STATES, state)) return { state: 'error', reason: 'self-test call gave no result state' };

  // Only the resolver gives `skipped`: the tool is not available.
  if (state === 'skipped') {
    step('resolve', 'skipped', reason);
    return { state: 'skipped', reason };
  }
  const started = ownField(result, 'started') === true;
  step('call', started ? 'ok' : 'error', started ? 'guest process ended' : reason);
  const proof = ownField(result, 'proof');
  if (isPlainObject(proof)) {
    const version = ownField(proof, 'version');
    const usage = ownField(proof, 'usage');
    step('version', version === undefined ? 'missing' : 'ok', version === undefined ? 'no version in the proof' : version);
    step(
      'proof',
      'seen',
      `model ${shown(ownField(proof, 'model'))}, ${shown(ownField(proof, 'duration_ms'))} ms, ${shown(ownField(usage, 'input_tokens'))} tokens in, ${shown(ownField(usage, 'output_tokens'))} out, session ${shown(ownField(proof, 'session_id'))}`,
    );
  } else {
    step('proof', 'missing', 'no proof record could be read');
  }
  const checked = checkSampleWord({ result, word });
  if (checked.fileRead === 'ok') step('file read', 'ok', 'the sample word is in the answer');
  else print('file read: missing in the answer');
  // A model the tool does not know: only the reason of an error changes, for the display. The
  // outputs are taken over apart from the result above; one that cannot be read is left out.
  const { snapshot: outputs } = takeInput(raw, ['stdout', 'stderr', 'exportText']);
  const unknownModel = unknownModelReason({ model, state: checked.state, started, reason: checked.reason, ...outputs });
  if (checked.state === 'error' && unknownModel !== null) return { state: 'error', reason: unknownModel };
  return { state: checked.state, reason: checked.reason };
}
