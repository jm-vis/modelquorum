// The shared call path for Codex as a guest, as a factory. The public module `call.mjs` binds it to
// the real resolver; the tests bind a local stand-in program. The steps run in the one binding order
// of README.md ("Call path"), the nine steps of `tools/claude/` with step 8 omitted, and a last step
// for the answer folder:
//
//   1. read every option once (names over all own keys, values not read for the name check);
//      copy the environment once
//   2. one deadline for the whole call; an already aborted signal ends the call here
//   3. the root must be a path of the caller (`isCallerPath`); the link rule on every request path
//      (`request-links.mjs`), then validate the request file
//   4. resolve the program (never from the reviewed workspace)
//   5. prepare the answer file outside the workspace root and build the argument list; for a
//      resumed thread read its session file as it is before the start; the start check on the
//      effective list runs at the start boundary of step 6, before any process of the tool starts
//   6. start the guest (guest start counter), time limit = remaining time
//   7. a run ended by the caller, the deadline or a failed spawn is `error`
//   8. omitted: the version comes from the session file of the thread, so the tool is started
//      once per call
//   9. with time left: evaluate (proof from the output and the session file of the round of this
//      run, effective boundary, answer from the answer file, protocol check)
//   10. remove the answer folder; only then is the result final: a folder that cannot be removed is
//       `error`, and immediately before the return the same deadline and the abort signal are
//       checked once more
//
// Every step that can refuse before step 6 does so without starting anything. The result carries
// the state and exit code of the protocol, the guest's raw output, stderr (capped), the answer text,
// whether each source was read completely, and whether a guest process was started. Nothing here
// throws for bad input.
//
// The path is one runner with two specs. `createCallPath` is the public call (the request text of
// the recipe on stdin, a verdict). `createProbePath` (see `probe.mjs`) is the protection probe of
// the self-test: the same steps up to the start, a fixed probe text on stdin, and no verdict; its
// spec supplies the options, the fixed request, the checks of its two inputs and the evaluation.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RESULT_STATES } from '../../protocol/contract.mjs';
import { validateRequest } from '../../protocol/validate.mjs';
import { buildCall } from './recipe.mjs';
import { copyEnvironment, runGuest } from './run.mjs';
import { isCallerPath } from './input.mjs';
import { evaluateCodexRun } from './proof.mjs';
import { requestLinkRefusal } from './request-links.mjs';
import { ANSWER_FILE_LIMIT, OVER_LIMIT_REASON, SESSION_FILE_LIMIT, codexHomeOf, decodeStrict, readBoundedFile, readSessionFile } from './session.mjs';
import { readFindings } from '../../protocol/validate.mjs';
import { isPlainObject, ownField } from '../shared/objects.mjs';
import { canonicalPath, isGone, isInside, removeFolder } from '../shared/paths.mjs';
import { MAX_TIME_LIMIT_MS } from '../shared/process.mjs';

/** The options of a call. Any other option is refused. */
export const CALL_OPTIONS = Object.freeze(['requestText', 'root', 'model', 'thinking', 'sessionId', 'timeoutMs', 'signal', 'env']);

/** The completeness marks of a result without a guest run: nothing was read, so nothing is complete. */
const NOTHING_READ = Object.freeze({ stdoutValid: false, stdoutComplete: false, stderrComplete: false, answerValid: false });

/** The completeness marks of a result: each one true only when that source was read completely. */
const marksOf = (value) => ({
  stdoutValid: ownField(value, 'stdoutValid') === true,
  stdoutComplete: ownField(value, 'stdoutComplete') === true,
  stderrComplete: ownField(value, 'stderrComplete') === true,
  answerValid: ownField(value, 'answerValid') === true,
});

/**
 * An `error` result. `answerOfRound` is true only when the evaluation of step 9 bound the answer file
 * to this run (`evaluateCodexRun`); a later failure keeps that binding (`keptBinding`), a failure
 * before the evaluation has none.
 */
const fail = (reason, started = false, stdout = '', stderr = '', answer = '', marks = NOTHING_READ, answerOfRound = false) => ({
  state: 'error',
  exit: RESULT_STATES.error,
  verdict: null,
  reason,
  started,
  stdout,
  stderr,
  answer,
  ...marks,
  answerOfRound,
});

/** The binding of the answer of an earlier result to this run, for a failure after the evaluation. */
const keptBinding = (earlier) => ownField(earlier, 'answerOfRound') === true;

const ENDED_REASON = Object.freeze({
  caller: 'guest ended by the caller, no verdict',
  time_limit: 'time limit reached, no verdict',
  spawn_failed: 'guest process could not be started',
});

const CLEANUP_REASON = 'answer folder could not be removed';

/** A later failure keeps the session text an earlier result carried (the probe), for red evidence. */
const withSession = (failed, earlier) => (typeof ownField(earlier, 'session') === 'string' ? { ...failed, session: earlier.session } : failed);

/**
 * The answer file after the run: `{bytes, valid, over}`. A missing file is an empty answer (nothing
 * was lost); anything at the path that is not a regular file (a link, a folder) is an empty answer
 * that was not read (`valid` false). A file above the read limit is not read: an empty answer,
 * `valid` false, `over` true. The bytes are decoded strictly once, for the mark.
 */
function readAnswerFile(file, limit) {
  let stat;
  try {
    stat = fs.lstatSync(file);
  } catch {
    return { bytes: Buffer.alloc(0), valid: true, over: false };
  }
  if (!stat.isFile()) return { bytes: Buffer.alloc(0), valid: false, over: false };
  const read = readBoundedFile(file, limit);
  if (!read.ok) return { bytes: Buffer.alloc(0), valid: false, over: read.over };
  return { bytes: read.bytes, valid: decodeStrict(read.bytes).valid, over: false };
}

/** A search path entry with its own root: on Windows a drive with a separator or a share. */
const FULLY_QUALIFIED = process.platform === 'win32' ? /^(?:[A-Za-z]:[\\/]|[\\/]{2})/ : /^\//;

/** True when a search path entry may stay in the search path of the guest: fully qualified, existing, and outside the canonical root once resolved. */
function keptEntry(entry, root) {
  const raw = entry.trim().replace(/^"(.*)"$/, '$1');
  if (!FULLY_QUALIFIED.test(raw)) return false;
  const real = canonicalPath(raw);
  return real !== null && !isInside(root, real);
}

/**
 * The environment of the guest process: the copy of the caller's environment with its search path
 * (`PATH`, in any letter case on Windows) reduced to fully qualified entries whose canonical path lies
 * outside the canonical workspace root. An empty, relative, drive-relative or missing entry and one
 * that leads into the reviewed workspace are left out. That is what is checked: the entries of the search path,
 * not where the tool finds a program it starts by name. Every other entry stays as it is.
 */
export function childEnvironment(env, root) {
  const copy = { ...env };
  const windows = process.platform === 'win32';
  for (const key of Object.keys(copy)) {
    if (windows ? key.toUpperCase() !== 'PATH' : key !== 'PATH') continue;
    copy[key] = copy[key].split(path.delimiter).filter((entry) => keptEntry(entry, root)).join(path.delimiter);
  }
  return copy;
}

/** The spec of the public call. */
const CALL_SPEC = Object.freeze({
  optionNames: CALL_OPTIONS,
  /** The request file, the root and the recipe options, from the options read. */
  request: (read) => ({ requestText: read.requestText, root: read.root, model: read.model, thinking: read.thinking, sessionId: read.sessionId }),
  check: () => null,
  evaluate: ({ run, answer, answerOver, readSession, roots, helperRoots, resumedSession, priorSession, requestText, requestType }) => {
    const evaluated = evaluateCodexRun({ stdout: run.stdout, stdoutValid: run.stdoutValid, stdoutComplete: run.stdoutComplete, answer, exitCode: run.exitCode, readSession, roots, helperRoots, resumedSession, priorSession, window: run.window, requestText, requestType });
    // An answer file above the read limit was not read: no verdict, the source is incomplete
    // (`answerValid` false); a result that is `error` for another reason stays `error`.
    if (!answerOver || evaluated.state === 'error') return evaluated;
    return { ...evaluated, state: 'no_answer', exit: RESULT_STATES.no_answer, verdict: null, reason: OVER_LIMIT_REASON.answer, findings: readFindings(undefined, 'no_answer') };
  },
});

/**
 * @param {{resolve: Function, build?: Function, readSession?: Function, now?: Function, remove?: Function, readLimit?: number, wallClock?: Function}} bindings
 *   `resolve({env, root})`: the program to start, `{ok, command, leadingArgs}` or a `skipped`
 *   result; `build`: the recipe (default: the real one; tests replace it to show the start check);
 *   `readSession({codexHome, threadId})`: the session file of the thread (default: the real
 *   reader); `now`: the monotonic clock of the deadline (default and in the public module:
 *   `performance.now`); `remove`: the removal of the answer folder (default: `fs.rmSync`);
 *   `readLimit`: one read limit for both the session file and the answer file (default: their own
 *   limits, `SESSION_FILE_LIMIT` and `ANSWER_FILE_LIMIT`); `wallClock`: the wall clock of the window
 *   of the run (default `Date.now`). A test may bind its own clocks, reader, removal or limit here;
 *   none of them is a call option.
 * @param {{optionNames: readonly string[], request: Function, check: Function, evaluate: Function}} spec
 *   `request(read)`: `{requestText, root, model, thinking?, sessionId, stdin?}` from the options read (a
 *   `stdin`, a text or a function of the canonical working folder, replaces the request text of the
 *   recipe on stdin); `salvage({run, readSession})` (optional): the session text of a run cut short,
 *   for red evidence; `check(read, root)`: a refusal
 *   reason, or null, with the canonical root; `evaluate(context)`: the result of step 9
 * @returns {(options: object) => Promise<object>} the call
 */
export function createRunner({ resolve, build = buildCall, readSession = readSessionFile, now = () => performance.now(), remove = removeFolder, readLimit, wallClock }, spec) {
  const optionNames = spec.optionNames;

  /** Steps 1 to 9. `state` collects what the last step needs: the answer folder, the deadline, the signal. */
  async function runCall(options, startedAt, state) {
    // Step 1: option names over all own keys (also non-enumerable and symbol keys), without
    // reading a value; then each value once.
    if (isPlainObject(options) && Reflect.ownKeys(options).some((key) => !optionNames.includes(key))) return fail('unknown option');

    const read = {};
    for (const name of optionNames) read[name] = ownField(options, name);
    // The fresh call reference of this call: random bytes of the caller, a line of its own in the
    // request text; the round of this call must carry exactly that text (README.md, "Answer and round").
    const callReference = crypto.randomBytes(16).toString('hex');
    const { requestText, root, model, thinking, sessionId, stdin } = spec.request(read, callReference);
    const { timeoutMs, signal, env: envInput } = read;

    // One copy of the environment, one read per key; the search path, the session folder and the
    // guest all use it.
    const env = copyEnvironment(envInput === undefined ? process.env : envInput);
    if (env === null) return fail('environment invalid');

    // Step 2: one deadline for the whole call, measured from `startedAt`.
    if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > MAX_TIME_LIMIT_MS) {
      return fail('time limit missing or invalid');
    }
    if (signal !== undefined && !(signal instanceof AbortSignal)) return fail('abort signal invalid');
    if (signal !== undefined && signal.aborted) return fail(ENDED_REASON.caller);
    const remaining = () => timeoutMs - (now() - startedAt);
    state.remaining = remaining;
    state.signal = signal;

    // Step 3: the request file. The root is a path of the caller (`isCallerPath`). The link rule
    // (`request-links.mjs`) walks every request path from the canonical root before the shared check
    // resolves it; then the shared check.
    if (typeof root === 'string' && root.trim() !== '' && !isCallerPath(root)) return fail('request refused: root: workspace root must be an absolute path in normal form');
    const rootReal = typeof root === 'string' && root.trim() !== '' ? canonicalPath(root) : null;
    const linked = rootReal === null ? null : requestLinkRefusal(requestText, rootReal, root);
    if (linked !== null) return fail(`request refused: ${linked.field}: ${linked.reason}`);
    const checked = validateRequest(requestText, root);
    if (!checked.ok) return fail(`request refused: ${checked.field}: ${checked.reason}`);

    const cwd = canonicalPath(root);
    if (cwd === null) return fail('workspace root not readable');

    // The checks of the inputs of a spec that need the canonical root (the probe).
    const refusal = spec.check(read, cwd);
    if (refusal !== null) return fail(refusal);

    // Step 4: the program, never from the reviewed workspace.
    const resolved = resolve({ env, root: cwd });
    if (!resolved.ok) return { state: 'skipped', exit: RESULT_STATES.skipped, verdict: null, reason: resolved.reason, started: false, stdout: '', stderr: '', answer: '', ...NOTHING_READ, answerOfRound: false };

    // Step 5: the answer file lies outside the workspace root, in a folder of its own that this
    // call creates; from the moment it exists it is removed on every way out (step 10). Then the
    // argument list. The start check on the effective list (leading program arguments and
    // arguments) runs in `runGuest` immediately before the spawn; nothing of the tool has started
    // before it.
    let answerFolder;
    try {
      answerFolder = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-codex-answer-'));
    } catch {
      return fail('answer file location could not be prepared');
    }
    state.answerFolder = answerFolder;
    const answerFolderReal = canonicalPath(answerFolder);
    if (answerFolderReal === null) return fail('answer file location could not be prepared');
    if (isInside(cwd, answerFolderReal)) return fail('answer file location is inside the workspace root');
    const answerFile = path.join(answerFolderReal, 'answer.txt');

    const call = build({ request: checked.request, root: cwd, answerFile, model, sessionId, callReference, ...(thinking === undefined ? {} : { thinking }) });
    if (!call.ok) return fail(call.reason);

    // A resumed thread: the session file of the thread as it is before the start. The round of this
    // run is what the guest adds to it (README.md, "Answer and round").
    const home = codexHomeOf(env);
    const resumedSession = call.resumed === true ? sessionId : undefined;
    let priorSession;
    if (resumedSession !== undefined) {
      const prior = home === null ? { ok: false, reason: 'codex home not determined' } : readSession({ codexHome: home, threadId: resumedSession, limit: readLimit ?? SESSION_FILE_LIMIT });
      if (ownField(prior, 'ok') !== true || typeof ownField(prior, 'text') !== 'string') {
        const why = ownField(prior, 'reason');
        return fail(`resumed session: ${typeof why === 'string' && why !== '' ? why : 'session file not found'} before the start`);
      }
      priorSession = prior.text;
    }

    // Step 6: the guest, with the remaining time of the deadline.
    const guestTime = remaining();
    if (guestTime <= 0) return fail(ENDED_REASON.time_limit);
    // The text that is actually sent, made once: the UTF-8 form of the request (a lone surrogate
    // becomes the replacement character). The same value goes to stdin and to the comparison with
    // the round (README.md, "Answer and round").
    const given = stdin === undefined ? call.stdin : typeof stdin === 'function' ? stdin(cwd) : stdin;
    const written = typeof given === 'string' ? Buffer.from(given, 'utf8').toString('utf8') : given;
    const run = await runGuest({ command: resolved.command, leadingArgs: resolved.leadingArgs, args: call.args, stdin: written, cwd, env: childEnvironment(env, cwd), timeoutMs: guestTime, signal, ...(wallClock === undefined ? {} : { wallClock }) });

    // The session file of the thread, read within the read limit (step 9 and the salvage of a run cut short).
    const readThread = (threadId) => (home === null ? { ok: false, reason: 'codex home not determined' } : readSession({ codexHome: home, threadId, limit: readLimit ?? SESSION_FILE_LIMIT }));
    // A run cut short (steps 7 and 9) is `error`; a spec that evaluates red evidence (the probe) still
    // gets the session file the thread already wrote, for red evidence only (`salvage`).
    const cutShort = (failed) => (typeof spec.salvage === 'function' && run.started ? { ...failed, session: spec.salvage({ run, readSession: readThread }) } : failed);

    // Step 7: a run that did not end by itself gives no verdict.
    if (run.ended === 'refused') return fail(run.reason);
    const answerRead = run.started ? readAnswerFile(answerFile, readLimit ?? ANSWER_FILE_LIMIT) : { bytes: Buffer.alloc(0), valid: false, over: false };
    const answerText = answerRead.bytes.toString('utf8');
    const marks = marksOf({ stdoutValid: run.stdoutValid, stdoutComplete: run.stdoutComplete, stderrComplete: run.stderrComplete, answerValid: answerRead.valid });
    if (run.ended !== 'exit') return cutShort(fail(ENDED_REASON[run.ended], run.started, run.stdout, run.stderr, answerText, marks));
    if (run.exitCode === null) return cutShort(fail('guest ended without an exit code', true, run.stdout, run.stderr, answerText, marks));

    // Step 9: with no time left the evaluation does not run. Proof from the output and the session
    // file of the round of this run, the effective boundary, the answer from the answer file,
    // protocol check. Without a session file the result is `no_answer`.
    if (remaining() <= 0) return cutShort(fail(ENDED_REASON.time_limit, true, run.stdout, run.stderr, answerText, marks));
    const helperFolder = home === null ? null : path.join(home, 'tmp');
    const helperReal = helperFolder === null ? null : canonicalPath(helperFolder);
    const evaluated = spec.evaluate({
      run,
      answer: answerRead.bytes,
      answerOver: answerRead.over,
      readSession: readThread,
      roots: [...new Set([cwd, path.resolve(root)])],
      helperRoots: [helperFolder, helperReal].filter((entry) => entry !== null),
      resumedSession,
      priorSession,
      requestText: written,
      requestType: checked.request.type,
    });
    state.evaluated = true;
    return { ...evaluated, started: true, stdout: run.stdout, stderr: run.stderr, answer: answerText, ...marks, answerOfRound: ownField(evaluated, 'answerOfRound') === true };
  }

  return async function callPath(options) {
    // The one monotonic start time of the deadline (step 2), taken once at entry.
    const startedAt = now();
    const state = { answerFolder: undefined, remaining: undefined, signal: undefined, evaluated: false };
    let result;
    try {
      result = await runCall(options, startedAt, state);
    } catch {
      result = fail('call failed unexpectedly');
    }

    // Step 10: the answer folder is removed before the result is final. A folder left behind is
    // reported whatever the result was before; an earlier error stays in the reason as its first cause.
    if (state.answerFolder !== undefined) {
      let removed;
      try {
        remove(state.answerFolder);
        removed = isGone(state.answerFolder);
      } catch {
        removed = false;
      }
      if (!removed) {
        const reason = result.state === 'error' ? `${CLEANUP_REASON}; first cause: ${result.reason}` : CLEANUP_REASON;
        result = withSession(fail(reason, result.started === true, result.stdout, result.stderr, result.answer, marksOf(result), keptBinding(result)), result);
      }
    }

    // The last checks, immediately before the return: a result after the deadline, or after an
    // abort, carries no verdict. The sources stay in the result, so that red evidence in them is
    // still seen (also the session file the probe read).
    if (state.evaluated && result.state !== 'error') {
      if (state.remaining() <= 0) result = withSession(fail(ENDED_REASON.time_limit, true, result.stdout, result.stderr, result.answer, marksOf(result), keptBinding(result)), result);
      else if (state.signal !== undefined && state.signal.aborted) result = withSession(fail(ENDED_REASON.caller, true, result.stdout, result.stderr, result.answer, marksOf(result), keptBinding(result)), result);
    }
    return result;
  };
}

/** The public call path: see `createRunner`. */
export function createCallPath(bindings) {
  return createRunner(bindings, CALL_SPEC);
}
