// The shared call path for Claude Code as a guest, as a factory. The public module `call.mjs`
// binds it to the real resolver and the real version reader; the tests bind a local stand-in
// program. The steps run in the one binding order of README.md ("Call path"):
//
//   1. read every option once (names over all own keys, values not read for the name check);
//      copy the environment once
//   2. one deadline for the whole call; an already aborted signal ends the call here
//   3. the root must be a path of the caller (`isCallerPath`); the link rule on every request path
//      (`request-links.mjs`), then validate the request file
//   4. resolve the program (never from the reviewed workspace)
//   5. build the argument list; the start check on the effective list runs at the start boundary
//      of step 6, before any process of the tool starts
//   6. start the guest (guest start counter), time limit = remaining time
//   7. a run ended by the caller, the deadline, a failed spawn or without an exit code is `error`; so
//      is an output that is not valid UTF-8 or was cut at the capture limit (stderr that is not valid
//      UTF-8 changes no state: it is not a source of the verdict, only of the outside-file evaluation)
//   8. only after a normal end: read the version from the same program (version start counter),
//      remaining time, same signal
//   9. evaluate; immediately before the return the same deadline and the abort signal are checked
//      once more
//
// Every step that can refuse before step 6 does so without starting anything. The result carries
// the state and exit code of the protocol, the guest's raw output, stderr (capped), whether each
// stream was read validly and completely, how the guest run ended as the call observed it
// (`ended`), and whether a guest process was started. Nothing here throws for bad input.

import fs from 'node:fs';
import { RESULT_STATES } from '../../protocol/contract.mjs';
import { validateRequest } from '../../protocol/validate.mjs';
import { buildCall, EFFORT_VARIABLE } from './recipe.mjs';
import { copyEnvironment, runGuest } from './run.mjs';
import { evaluateClaudeRun } from './proof.mjs';
import { isCallerPath, requestLinkRefusal } from './request-links.mjs';
import { isPlainObject, ownField } from '../shared/objects.mjs';
import { canonicalPath } from '../shared/paths.mjs';
import { MAX_TIME_LIMIT_MS } from '../shared/process.mjs';

/** The options of a call. Any other option is refused. */
export const CALL_OPTIONS = Object.freeze(['requestText', 'root', 'model', 'sessionId', 'timeoutMs', 'maxTurns', 'signal', 'env', 'thinking']);

/** Upper case for the ASCII letters a-z only (the rule of the quiet switches). */
const asciiUpper = (text) => text.replace(/[a-z]/g, (c) => c.toUpperCase());

/**
 * The environment of the guest of one call: the given copy as it is, or, when the argument list
 * carries a level (`--effort`), a new copy without every key that names `EFFORT_VARIABLE` in any ASCII
 * letter case, so the variable cannot override the requested level. The input is not changed.
 */
function guestEnvironment(env, args) {
  if (!Array.isArray(args) || !args.includes('--effort')) return env;
  const copy = Object.create(null);
  for (const key of Object.keys(env)) if (asciiUpper(key) !== EFFORT_VARIABLE) copy[key] = env[key];
  return copy;
}

/** The marks of a result without a guest run: nothing was read, so nothing is complete, and no end was observed. */
const NOTHING_READ = Object.freeze({ stderr: '', stdoutValid: false, stdoutComplete: false, stderrValid: false, stderrComplete: false, ended: null });

/**
 * The marks of a guest run for the result. `ended` is how the call observed the end of the run:
 * `exit` only when the guest ended by itself and the call did not end afterwards by the deadline or
 * the caller (`endedBy` then names that end).
 */
const marksOf = (run, endedBy = run.ended) => ({
  stderr: typeof run.stderr === 'string' ? run.stderr : '',
  stdoutValid: run.stdoutValid === true,
  stdoutComplete: run.stdoutComplete === true,
  stderrValid: run.stderrValid === true,
  stderrComplete: run.stderrComplete === true,
  ended: endedBy,
});

const fail = (reason, started = false, stdout = '', marks = NOTHING_READ) => ({
  state: 'error',
  exit: RESULT_STATES.error,
  verdict: null,
  reason,
  started,
  stdout,
  ...marks,
});

const ENDED_REASON = Object.freeze({
  caller: 'guest ended by the caller, no verdict',
  time_limit: 'time limit reached, no verdict',
  spawn_failed: 'guest process could not be started',
  no_exit_code: 'guest ended without an exit code',
});

/**
 * @param {{resolve: Function, readVersion: Function, build?: Function}} bindings
 *   `resolve({env, root})`: the program to start, `{ok, command, leadingArgs}` or a `skipped`
 *   result; `readVersion(spec)`: the version of that very program, `{ok, version}` or
 *   `{ok: false, ended, reason}`; `build`: the recipe (default: the real one; tests replace it to
 *   show the start check); `now`: the monotonic clock of the deadline (default and in the public
 *   module: `performance.now`; a test may bind its own clock here, it is never a call option).
 * @returns {(options: object) => Promise<object>} the call
 */
export function createCallPath({ resolve, readVersion, build = buildCall, now = () => performance.now() }) {
  return async function callPath(options) {
    // The one monotonic start time of the deadline (step 2), taken once at entry.
    const startedAt = now();
    try {
      // Step 1: option names over all own keys (also non-enumerable and symbol keys), without
      // reading a value; then each value once.
      if (isPlainObject(options) && Reflect.ownKeys(options).some((key) => !CALL_OPTIONS.includes(key))) return fail('unknown option');

      const requestText = ownField(options, 'requestText');
      const root = ownField(options, 'root');
      const model = ownField(options, 'model');
      const sessionId = ownField(options, 'sessionId');
      const timeoutMs = ownField(options, 'timeoutMs');
      const maxTurns = ownField(options, 'maxTurns');
      const signal = ownField(options, 'signal');
      const envInput = ownField(options, 'env');
      const thinking = ownField(options, 'thinking');

      // One snapshot of the environment, one read per key; the search path uses it, each child receives a copy with QUIET_SWITCHES applied.
      const env = copyEnvironment(envInput === undefined ? process.env : envInput);
      if (env === null) return fail('environment invalid');

      // Step 2: one deadline for the whole call, measured from `startedAt`.
      if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > MAX_TIME_LIMIT_MS) {
        return fail('time limit missing or invalid');
      }
      if (signal !== undefined && !(signal instanceof AbortSignal)) return fail('abort signal invalid');
      if (signal !== undefined && signal.aborted) return fail(ENDED_REASON.caller);
      const remaining = () => timeoutMs - (now() - startedAt);

      // Step 3: the request file. The root is a path of the caller (`isCallerPath`). The link rule
      // walks every request path from the canonical root before the shared check resolves it.
      if (typeof root === 'string' && root.trim() !== '' && !isCallerPath(root)) return fail('request refused: root: workspace root must be an absolute path in normal form');
      const rootReal = typeof root === 'string' && root.trim() !== '' ? canonicalPath(root) : null;
      const linked = rootReal === null ? null : requestLinkRefusal(requestText, rootReal, root);
      if (linked !== null) return fail(`request refused: ${linked.field}: ${linked.reason}`);
      const checked = validateRequest(requestText, root);
      if (!checked.ok) return fail(`request refused: ${checked.field}: ${checked.reason}`);

      let cwd;
      try {
        cwd = fs.realpathSync.native(root);
      } catch {
        return fail('workspace root not readable');
      }

      // Step 4: the program, never from the reviewed workspace.
      const resolved = resolve({ env, root: cwd });
      if (!resolved.ok) return { state: 'skipped', exit: RESULT_STATES.skipped, verdict: null, reason: resolved.reason, started: false, stdout: '', ...NOTHING_READ };

      // Step 5: the argument list. The start check on the effective list (leading program
      // arguments and arguments) runs in `runGuest` immediately before the spawn; nothing of the
      // tool has started before it.
      const call = build({ request: checked.request, root: cwd, maxTurns, model, sessionId, thinking });
      if (!call.ok) return fail(call.reason);

      // Step 6: the guest, with the remaining time of the deadline. With a level in the argument list
      // its environment copy carries no `EFFORT_VARIABLE`.
      const guestTime = remaining();
      if (guestTime <= 0) return fail(ENDED_REASON.time_limit);
      const run = await runGuest({ command: resolved.command, leadingArgs: resolved.leadingArgs, args: call.args, stdin: call.stdin, cwd, env: guestEnvironment(env, call.args), timeoutMs: guestTime, signal });

      // Step 7: a run that did not end by itself gives no verdict, nor does an output that is not
      // valid UTF-8 or that was cut at the capture limit.
      if (run.ended === 'refused') return fail(run.reason);
      const marks = marksOf(run);
      if (run.ended !== 'exit') return fail(ENDED_REASON[run.ended], run.started, run.stdout, marks);
      if (run.exitCode === null) return fail('guest ended without an exit code', true, run.stdout, marks);
      if (!marks.stdoutValid) return fail('output is not valid UTF-8', true, run.stdout, marks);
      if (!marks.stdoutComplete) return fail('the output is not complete', true, run.stdout, marks);

      // Step 8: the version of the same program, with what is left of the deadline.
      const versionTime = remaining();
      if (versionTime <= 0) return fail(ENDED_REASON.time_limit, true, run.stdout, marksOf(run, 'time_limit'));
      const version = await readVersion({ command: resolved.command, leadingArgs: resolved.leadingArgs, cwd, env, timeoutMs: versionTime, signal });
      const versionEnded = ownField(version, 'ended');
      if (versionEnded === 'caller' || versionEnded === 'time_limit') return fail(ENDED_REASON[versionEnded], true, run.stdout, marksOf(run, versionEnded));
      const versionText = ownField(version, 'ok') === true ? ownField(version, 'version') : undefined;

      // Step 9: proof from the run metadata, answer from `result`, protocol check. Without a
      // version the proof carries none and the check reports `no_answer`.
      const evaluated = evaluateClaudeRun({ stdout: run.stdout, exitCode: run.exitCode, version: versionText, requestType: checked.request.type });

      // The same deadline and the abort signal once more, immediately before the return: a result
      // after the deadline or after an abort carries no verdict, but keeps the answer text that the
      // evaluation read for this run (`modelquorum ask --answer`).
      const evaluatedAnswer = ownField(evaluated, 'answer');
      const kept = typeof evaluatedAnswer === 'string' ? { answer: evaluatedAnswer } : {};
      if (remaining() <= 0) return { ...fail(ENDED_REASON.time_limit, true, run.stdout, marksOf(run, 'time_limit')), ...kept };
      if (signal !== undefined && signal.aborted) return { ...fail(ENDED_REASON.caller, true, run.stdout, marksOf(run, 'caller')), ...kept };
      return { ...evaluated, started: true, stdout: run.stdout, ...marks };
    } catch {
      return fail('call failed unexpectedly');
    }
  };
}
