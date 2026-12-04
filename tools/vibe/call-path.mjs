// The shared call path for Mistral Vibe as a guest, as a factory. The public module `call.mjs`
// binds it to the real resolver; the tests bind a local stand-in program. The steps run in the one
// binding order of README.md ("Call path"):
//
//   1. read every option once (names over all own keys, values not read for the name check);
//      copy the environment once
//   2. one deadline for the whole call; an already aborted signal ends the call here
//   3. validate the request file (the paths of a parsable request text are walked first: a path
//      through a link of the reviewed folder is refused before the shared check resolves it, and
//      may be reported before another error of the request); then the canonical workspace root and
//      its project configuration of Vibe (`.vibe`, `.agents/skills`), refused for every run
//   4. resolve the program (a search path entry or program in the reviewed workspace is skipped)
//   5. build the argument list and the request text; a session that another call through this module
//      instance continues right now is refused; create the scratch folder outside the
//      workspace with the request file and the output folder; the start check on the effective
//      list runs at the start boundary of step 6, before any process of the tool starts
//   6. start the guest (guest start counter), time limit = remaining time
//   7. a run ended by the caller, the deadline or a failed spawn is `error`
//   8. read the run record (`export.json`) from the output folder as bytes, decoded strictly as
//      UTF-8; there is no version start
//   9. evaluate
//   10. remove the scratch folder; only then is the result final: a folder that cannot be removed is
//       `error`, and immediately before the return the same deadline and the abort signal are checked
//       once more
//
// Every step that can refuse before step 6 does so without starting anything. The scratch folder
// counts as the own folder to remove only after it was created, and is removed on every way out. The
// result carries the state and exit code of the protocol, the guest's raw output, the run record text,
// what the guest wrote to stderr (capped), whether each of these was read completely, the selected
// answer of the run when there is one, and whether a guest process was started. Nothing here throws
// for bad input.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RESULT_STATES } from '../../protocol/contract.mjs';
import { validateRequest } from '../../protocol/validate.mjs';
import { takeInput, unreadableReason } from './input.mjs';
import { requestLinkRefusal } from './folder-links.mjs';
import { projectConfigRefusal } from './project-config.mjs';
import { DEFAULT_MODEL, buildCall } from './recipe.mjs';
import { childEnvironment } from './resolve.mjs';
import { copyEnvironment, decodeStrict, runGuest } from './run.mjs';
import { evaluateVibeRun } from './proof.mjs';
import { isPlainObject, ownField } from '../shared/objects.mjs';
import { isGone, isInside, removeFolder } from '../shared/paths.mjs';
import { MAX_TIME_LIMIT_MS } from '../shared/process.mjs';

/** The options of a call. Any other option is refused. */
export const CALL_OPTIONS = Object.freeze(['requestText', 'root', 'model', 'thinking', 'sessionId', 'timeoutMs', 'maxTurns', 'signal', 'env']);

/** The completeness marks of a result without a guest run: nothing was read, so nothing is complete. */
const NOTHING_READ = Object.freeze({ stdoutValid: false, stdoutComplete: false, exportValid: false, exportCut: false, stderrComplete: false });

/**
 * The completeness marks of a result: each one true only when that source was read completely;
 * `exportCut` true only when the run record was cut at the read limit (its text is then the bytes
 * read, for the red search only).
 */
const sourcesOf = (value) => ({
  stdoutValid: ownField(value, 'stdoutValid') === true,
  stdoutComplete: ownField(value, 'stdoutComplete') === true,
  exportValid: ownField(value, 'exportValid') === true,
  exportCut: ownField(value, 'exportCut') === true,
  stderrComplete: ownField(value, 'stderrComplete') === true,
});

/** The binding of a result to its run (the request text and the call window), when there is one. */
function runBindingOf(value) {
  const requestText = ownField(value, 'requestText');
  const callWindow = ownField(value, 'callWindow');
  const startedAtMs = ownField(callWindow, 'startedAtMs');
  const endedAtMs = ownField(callWindow, 'endedAtMs');
  return {
    ...(typeof requestText === 'string' ? { requestText } : {}),
    ...(Number.isSafeInteger(startedAtMs) && Number.isSafeInteger(endedAtMs) ? { callWindow: { startedAtMs, endedAtMs } } : {}),
  };
}

/** An `error` result; `seen` carries the completeness marks and the run binding of what was read. */
const fail = (reason, started = false, stdout = '', exportText = '', stderr = '', seen = NOTHING_READ) => ({
  state: 'error',
  exit: RESULT_STATES.error,
  verdict: null,
  reason,
  started,
  stdout,
  exportText,
  stderr,
  ...sourcesOf(seen),
  ...runBindingOf(seen),
});

/**
 * An `error` result after an earlier result: a failure after the evaluation (a scratch folder left
 * behind, the deadline, an abort) keeps the answer that the evaluation assigned to this run.
 */
const failAfter = (reason, earlier) => {
  const failed = fail(reason, earlier.started, earlier.stdout, earlier.exportText, earlier.stderr, earlier);
  const answer = ownField(earlier, 'answer');
  return typeof answer === 'string' ? { ...failed, answer } : failed;
};

const skipped = (reason) => ({ state: 'skipped', exit: RESULT_STATES.skipped, verdict: null, reason, started: false, stdout: '', exportText: '', stderr: '', ...NOTHING_READ });

const ENDED_REASON = Object.freeze({
  caller: 'guest ended by the caller, no verdict',
  time_limit: 'time limit reached, no verdict',
  spawn_failed: 'guest process could not be started',
  unformed: 'the result of the guest could not be formed, no verdict',
});

/** The start of the last line of the request file: the fresh reference of the call. */
export const CALL_REFERENCE_PREFIX = 'Call reference (ignore this line): ';

const CLEANUP_REASON = 'scratch folder could not be removed';

/**
 * The sessions that a call through this loaded module instance continues right now. The run record
 * names its session but not the call it belongs to, so two continuations of the same session at the
 * same time could hand each other their run records. Not continuing a session twice at the same time
 * is the duty of the caller (README.md, "Threat boundary"); this set is a help for calls through the
 * same module instance only: a worker thread or another process has its own instance and is not seen.
 * The check and the mark run without a pause in between; the mark is taken away when the call has
 * ended, after the scratch folder was removed.
 */
const CONTINUED_SESSIONS = new Set();

export const SESSION_BUSY_REASON = 'another call continues this session at the same time';

/**
 * The largest run record that is accepted, in bytes (the record is written by the guest; the two
 * recorded run records are under one kilobyte), set from a measurement of the memory a full
 * evaluation needs (README.md, "Amount limits"). At most one byte more is read, to see that a record
 * is larger; a larger record is not read further and not parsed.
 */
export const EXPORT_READ_LIMIT = 256 * 1024;

/** The bytes read from the run record in one step. */
const RECORD_READ_STEP = 64 * 1024;

/**
 * The run record of the output folder (a regular file only): `{text, valid}`, `{tooLarge: true}` when
 * it holds more than `limit` bytes (at most `limit + 1` bytes are read, whatever size the file says),
 * or undefined when there is none. `readBytes` is the one read access (`fs.readSync` by default).
 */
function readRunRecord(outputDir, limit, readBytes) {
  let fd;
  try {
    const file = path.join(outputDir, 'export.json');
    if (!fs.lstatSync(file).isFile()) return undefined;
    fd = fs.openSync(file, 'r');
    const parts = [];
    let total = 0;
    while (total <= limit) {
      const part = Buffer.alloc(Math.min(RECORD_READ_STEP, limit + 1 - total));
      const read = readBytes(fd, part, 0, part.length, null);
      if (read === 0) break;
      parts.push(part.subarray(0, read));
      total += read;
    }
    // A record beyond the limit is not parsed; the bytes read (`limit + 1`) are kept as text for the
    // red search of B9 only (a marker within them is not lost), never as a complete record.
    if (total > limit) return { tooLarge: true, text: decodeStrict(Buffer.concat(parts)).text };
    return decodeStrict(Buffer.concat(parts));
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // closing a descriptor that was read cannot change the result
      }
    }
  }
}

/**
 * Step 3 of the call path, the one place for it: first the paths of a request text that is parsable
 * JSON are walked (`requestLinkRefusal`): a path through a link of the reviewed folder is refused
 * before the shared check resolves it; this may report a link before another error of the request that
 * the shared check would report first. Then the shared request check, the canonical workspace root,
 * and the project configuration of Vibe in that root (`projectConfigRefusal`), whatever the request
 * lists. Returns `{ok: true, checked, cwd}` (the validated request and the canonical root) or `{ok:
 * false, reason}`. Starts nothing.
 */
function checkRequestAndRoot(requestText, root) {
  const linked = requestLinkRefusal(requestText, root);
  if (linked !== null) return { ok: false, reason: `request refused: ${linked.field}: ${linked.reason}` };
  const checked = validateRequest(requestText, root);
  if (!checked.ok) return { ok: false, reason: `request refused: ${checked.field}: ${checked.reason}` };
  let cwd;
  try {
    cwd = fs.realpathSync.native(root);
  } catch {
    return { ok: false, reason: 'workspace root not readable' };
  }
  const configured = projectConfigRefusal(cwd);
  if (configured !== null) return { ok: false, reason: configured };
  return { ok: true, checked, cwd };
}

/**
 * The checks of a call without a guest start (the handoff of `modelquorum ask --handoff`): step 3
 * (`checkRequestAndRoot`) and the recipe of step 5 (`buildCall`: request for this tool, paths, turn
 * limit, model, thinking level), with a scratch folder that is named but never created. The time limit
 * and the environment are checked by the call that runs later. Returns `{ok: true}` or `{ok: false,
 * reason}` with the reason the call path would give. Nothing starts, nothing is created.
 * @param {{requestText: string, root: string, model?: string, thinking?: string, maxTurns: number}} input
 */
export function checkCallWithoutStart({ requestText, root, model, thinking, maxTurns }) {
  try {
    const prepared = checkRequestAndRoot(requestText, root);
    if (!prepared.ok) return prepared;
    const base = fs.realpathSync.native(os.tmpdir());
    const scratchPath = path.join(base, 'mq-vibe-check');
    if (isInside(prepared.cwd, scratchPath)) return { ok: false, reason: 'scratch folder lies inside the workspace root' };
    const call = buildCall({ request: prepared.checked.request, root: prepared.cwd, maxTurns, model, thinking, requestFile: path.join(scratchPath, 'request.txt'), outputDir: path.join(scratchPath, 'out') });
    if (!call.ok) return { ok: false, reason: call.reason };
    return { ok: true };
  } catch {
    return { ok: false, reason: 'call could not be checked' };
  }
}

/**
 * @param {{resolve: Function, build?: Function, now?: Function, tmpDir?: Function, remove?: Function}} bindings
 *   `resolve({env, root})`: the program to start, `{ok, command, leadingArgs}` or a `skipped`
 *   result; `build`: the recipe (default: the real one; tests replace it to show the start check);
 *   `now`: the monotonic clock of the deadline (default and in the public module:
 *   `performance.now`; a test may bind its own clock here, it is never a call option); `tmpDir`:
 *   the folder that holds the scratch folder (default: the system temp folder; a test binds its
 *   own here, it is never a call option); `remove`: the removal of the scratch folder (default:
 *   `fs.rmSync`; a test binds its own here, it is never a call option); `evaluate`: the evaluation
 *   of step 9 (default: `evaluateVibeRun`; a test binds a counting one here to see whether it ran,
 *   it is never a call option); `wallNow`: the wall clock in whole milliseconds read before the
 *   guest start and after its end (default: `Date.now`; a test binds its own here, it is never a
 *   call option); `stdoutLimit`: the most bytes of stdout kept (default: `STDOUT_CAPTURE_LIMIT` of
 *   `run.mjs`; a test binds a small one here, it is never a call option); `exportLimit`: the largest
 *   run record accepted, in bytes; one byte more is read to see that a record is larger (default:
 *   `EXPORT_READ_LIMIT`; a test binds a small one here, it is never a call option); `readBytes`: the
 *   read access to the run record, with the arguments of `fs.readSync` (default: `fs.readSync`; a
 *   test binds a counting one here, it is never a call option)
 * @returns {(options: object) => Promise<object>} the call
 */
export function createCallPath({ resolve, build = buildCall, now = () => performance.now(), tmpDir = () => os.tmpdir(), remove = removeFolder, evaluate = evaluateVibeRun, wallNow = () => Date.now(), stdoutLimit, exportLimit = EXPORT_READ_LIMIT, readBytes = fs.readSync }) {
  /** Steps 1 to 9. `state` collects what the last steps need: the scratch folder, the deadline, the signal. */
  async function runCall(options, startedAt, state) {
    // Step 1: option names over all own keys (also non-enumerable and symbol keys), without
    // reading a value; then each value once.
    if (isPlainObject(options) && Reflect.ownKeys(options).some((key) => !CALL_OPTIONS.includes(key))) return fail('unknown option');

    const { snapshot, unreadable } = takeInput(options, CALL_OPTIONS);
    if (unreadable.length > 0) return fail(unreadableReason('option', unreadable));
    const { requestText, root, model, thinking, sessionId, timeoutMs, maxTurns, signal, env: envInput } = snapshot;

    // One snapshot of the environment, one read per key; the search path uses it, the guest receives a copy with QUIET_SWITCHES applied.
    const env = copyEnvironment(envInput === undefined ? process.env : envInput);
    if (env === null) return fail('environment invalid');

    // Step 2: one deadline for the whole call, measured from `startedAt`.
    if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > MAX_TIME_LIMIT_MS) {
      return fail('time limit missing or invalid');
    }
    if (signal !== undefined && !(signal instanceof AbortSignal)) return fail('abort signal invalid');
    // An abort or a used-up deadline seen before the start ends the call by the host as well
    // (`hostEnded`).
    const endedByHost = (reason) => {
      state.hostEnded = true;
      return fail(reason);
    };
    if (signal !== undefined && signal.aborted) return endedByHost(ENDED_REASON.caller);
    const remaining = () => timeoutMs - (now() - startedAt);
    state.remaining = remaining;
    state.signal = signal;

    // Step 3: the request file, the workspace root and its project configuration (`checkRequestAndRoot`).
    const prepared = checkRequestAndRoot(requestText, root);
    if (!prepared.ok) return fail(prepared.reason);
    const { checked, cwd } = prepared;

    // Step 4: the program, never from the reviewed workspace.
    const resolved = resolve({ env, root: cwd });
    if (!resolved.ok) return skipped(resolved.reason);

    // Step 5: the scratch folder lies outside the workspace; its name is fresh and unpredictable.
    let base;
    try {
      base = fs.realpathSync.native(tmpDir());
    } catch {
      return fail('scratch folder not available');
    }
    const scratchPath = path.join(base, `mq-vibe-${crypto.randomBytes(12).toString('hex')}`);
    if (isInside(cwd, scratchPath)) return fail('scratch folder lies inside the workspace root');
    const requestFile = path.join(scratchPath, 'request.txt');
    const outputDir = path.join(scratchPath, 'out');

    // The argument list and the request text. The start check on the effective list (leading
    // program arguments and arguments) runs in `runGuest` immediately before the spawn; nothing
    // of the tool has started before it.
    // The model of the call: the option, or the default of the recipe without it. The same value goes
    // to the recipe and, for a resumed session, to the comparison with the run record (step 9).
    const callModel = model === undefined ? DEFAULT_MODEL : model;
    const call = build({ request: checked.request, root: cwd, maxTurns, model: callModel, thinking, sessionId, requestFile, outputDir });
    if (!call.ok) return fail(call.reason);
    // One continuation of a session at a time through this module instance, before anything starts.
    if (call.resumed === true) {
      if (CONTINUED_SESSIONS.has(sessionId)) return fail(SESSION_BUSY_REASON);
      CONTINUED_SESSIONS.add(sessionId);
      state.session = sessionId;
    }

    // The request text gets a fresh reference of this call as its last line, so that the request of
    // the user in an output list names the one call it belongs to (two calls with the same request
    // differ in it). The text becomes bytes once; exactly these bytes are written, and the text they
    // decode to is the request that the answer of this run must carry (a text that is not well
    // formed, a lone surrogate for example, is what the file holds, not what the caller passed).
    const reference = `${CALL_REFERENCE_PREFIX}${crypto.randomBytes(16).toString('hex')}`;
    const requestBytes = Buffer.from(`${call.promptText}${reference}\n`, 'utf8');
    const writtenRequest = requestBytes.toString('utf8');
    // The guest gets a search path without relative or empty entries and without entries in the
    // workspace (a property of the entries; a hardening without promise, README.md "Threat boundary").
    const childEnv = childEnvironment({ env, root: cwd });
    if (childEnv === null) return fail('environment of the guest could not be formed');

    fs.mkdirSync(scratchPath, { mode: 0o700 });
    // The folder exists now and is ours: from here on it is removed on every way out.
    state.scratch = scratchPath;
    fs.mkdirSync(outputDir);
    fs.writeFileSync(requestFile, requestBytes, { flag: 'wx' });

    // Step 6: the guest, with the remaining time of the deadline. The wall clock is read immediately
    // before the start and after the end: the run record must lie within this window.
    const guestTime = remaining();
    if (guestTime <= 0) return endedByHost(ENDED_REASON.time_limit);
    const windowStart = wallNow();
    const run = await runGuest({ command: resolved.command, leadingArgs: resolved.leadingArgs, args: call.args, cwd, env: childEnv, timeoutMs: guestTime, signal, ...(stdoutLimit === undefined ? {} : { stdoutLimit }) });
    const callWindow = { startedAtMs: windowStart, endedAtMs: wallNow() };

    // Step 7: a run that did not end by itself gives no verdict.
    if (run.ended === 'refused') return fail(run.reason);
    // The run record counts as complete only when the process and its streams were closed: after a
    // forced end a process below the guest could still be writing it.
    // A run record beyond the read limit is not read further and not parsed (`exportValid` false);
    // the bytes read are handed on as text for the red search only.
    const record = run.started ? readRunRecord(outputDir, exportLimit, readBytes) : undefined;
    const exportTooLarge = record !== undefined && record.tooLarge === true;
    const exportText = record === undefined ? '' : record.text;
    const binding = { requestText: writtenRequest, callWindow };
    const sources = {
      ...sourcesOf({ stdoutValid: run.stdoutValid, stdoutComplete: run.stdoutComplete, exportValid: record !== undefined && !exportTooLarge && record.valid && run.closed === true, exportCut: exportTooLarge, stderrComplete: run.stderrComplete }),
      ...binding,
    };
    // A run that the host ended (caller, time limit, a start that failed, a result that could not be
    // formed) is marked, so that a protection probe on this result cannot pass (`hostEnded`).
    if (run.ended !== 'exit') {
      state.hostEnded = true;
      return fail(ENDED_REASON[run.ended], run.started, run.stdout, exportText, run.stderr, sources);
    }
    if (run.exitCode === null) return fail('guest ended without an exit code', true, run.stdout, exportText, run.stderr, sources);
    if (run.stdoutCut === true) return fail('output exceeds the capture limit, no verdict', true, run.stdout, exportText, run.stderr, sources);
    if (exportTooLarge) return fail('run record exceeds the read limit, no verdict', true, run.stdout, exportText, run.stderr, sources);

    // Step 8: the run record was read above (a start of a version is not needed: the record names
    // the version). Step 9: proof from the run record, the answer of this run (bound to the request
    // text of this run and to the run record), protocol check.
    if (remaining() <= 0) {
      state.hostEnded = true;
      return fail(ENDED_REASON.time_limit, true, run.stdout, exportText, run.stderr, sources);
    }
    const evaluated = evaluate({
      stdout: run.stdout,
      exportText: exportText === '' ? undefined : exportText,
      exitCode: run.exitCode,
      ...binding,
      resumedModel: call.resumed === true ? callModel : undefined,
      resumedSession: call.resumed === true ? sessionId : undefined,
      stdoutValid: run.stdoutValid,
      exportValid: record === undefined ? undefined : record.valid,
      requestType: checked.request.type,
    });
    state.evaluated = true;
    return { ...evaluated, started: true, stdout: run.stdout, exportText, stderr: run.stderr, ...sourcesOf(sources), ...runBindingOf(sources) };
  }

  return async function callPath(options) {
    // The one monotonic start time of the deadline (step 2), taken once at entry.
    const startedAt = now();
    // `hostEnded`: the call path ended the call itself (time limit, abort, a failed start, a result
    // that could not be formed, a scratch folder left behind, an unexpected failure).
    const state = { scratch: null, remaining: undefined, signal: undefined, evaluated: false, session: undefined, hostEnded: false };
    let result;
    try {
      result = await runCall(options, startedAt, state);
    } catch {
      state.hostEnded = true;
      result = fail('call failed unexpectedly');
    }

    // Step 10: the scratch folder is removed before the result is final. A folder left behind is
    // reported whatever the result was before; an earlier error stays in the reason as its first cause.
    if (state.scratch !== null) {
      let removed = true;
      try {
        remove(state.scratch);
        removed = isGone(state.scratch);
      } catch {
        removed = false;
      }
      if (!removed) {
        state.hostEnded = true;
        const firstCause = typeof result.reason === 'string' ? result.reason : 'unknown';
        const reason = result.state === 'error' ? `${CLEANUP_REASON}; first cause: ${firstCause}` : CLEANUP_REASON;
        result = failAfter(reason, result);
      }
    }
    // The session is free again once the call has ended and its folder is gone.
    if (state.session !== undefined) CONTINUED_SESSIONS.delete(state.session);

    // The last checks, immediately before the return: a result after the deadline, or after an
    // abort, carries no verdict.
    if (state.evaluated && result.state !== 'error') {
      if (state.remaining() <= 0) result = failAfter(ENDED_REASON.time_limit, result);
      else if (state.signal !== undefined && state.signal.aborted) result = failAfter(ENDED_REASON.caller, result);
      if (result.state === 'error') state.hostEnded = true;
    }
    return { ...result, hostEnded: state.hostEnded };
  };
}
