// Starting the process of the tool: the guest run (`runGuest`, step 6 of the call path in
// README.md). It is the one start boundary of this building block. The program is started directly
// with an argument list, never through a shell; the request is a file named in the arguments, so
// nothing is written to stdin. The caller sets the time limit (the remaining time of its deadline)
// and may end the run through an abort signal; a run ended either way is reported as such,
// whatever output exists.
//
// There is no version start: the tool names its version in the run record it writes. This block
// therefore starts the program at most once per call.
//
// Every list and object handed in is copied exactly once (one read per entry) before anything is
// checked, and the check and the start use that copy. The child receives a separate environment
// copy with QUIET_SWITCHES applied.
//
// stdout and stderr are decoded as UTF-8: stdout strictly (a byte that is not valid UTF-8 makes
// `stdoutValid` false, and the text is then lossy), stderr only as text for the marker search of
// the outside-file evaluation, up to `STDERR_CAPTURE_LIMIT` bytes; the rest is read and dropped, and
// `stderrComplete` is false once the limit is reached or when stderr did not end. `stdoutComplete`
// is true only when the end of stdout was observed, and `closed` only when the process and all its
// streams were closed (a result settled after the grace period may have neither).
//
// The abort signal is heard by an ordinary listener and, because an earlier listener of the same
// signal can stop the event from reaching it, also by reading `signal.aborted` every
// `ABORT_POLL_MS` while the guest runs (the abort helper of `node:events` is not used: it is missing
// in Node 20.0 to 20.4, which the engine setting of the repository allows).
//
// Nothing here rejects or throws for bad input: a refusal is a result with a fixed reason text.

import { takeInput, unreadableReason } from './input.mjs';
import { checkStartArguments } from './recipe.mjs';
import { copyEnvironment, copyStrings } from '../shared/objects.mjs';
import { ABORT_POLL_MS, KILL_GRACE_MS, MAX_TIME_LIMIT_MS, spawnGuest, terminateGuest } from '../shared/process.mjs';

export { ABORT_POLL_MS, copyEnvironment, KILL_GRACE_MS };

/** Counts guest starts (step 6); raised only by `runGuest`. Read by the tests. */
export const guestStartCounter = { count: 0 };

/** Most bytes of stderr that are kept (the rest is read and dropped). */
export const STDERR_CAPTURE_LIMIT = 262144;

/**
 * Most bytes of stdout that are kept (the rest is read and dropped, and the output is then not
 * complete). Set from a measurement of the memory a full evaluation needs (README.md, "Amount
 * limits"); the recorded outputs are under five kilobytes. The internal option `stdoutLimit` of
 * `runGuest` sets another one (tests only).
 */
export const STDOUT_CAPTURE_LIMIT = 2 * 1024 * 1024;

const refused = (reason) => ({ started: false, ended: 'refused', exitCode: null, stdout: '', stdoutValid: true, stdoutComplete: true, stdoutCut: false, stderr: '', stderrComplete: true, closed: true, reason });

/** Decode bytes as UTF-8 strictly. A byte sequence that is not valid UTF-8 gives the lossy text and `valid` false. */
export function decodeStrict(buffer) {
  try {
    return { text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer), valid: true };
  } catch {
    return { text: buffer.toString('utf8'), valid: false };
  }
}

/**
 * The switch every start of the program gets in its environment, whatever the caller set: the
 * setting of the tool for its telemetry and crash reporting.
 */
export const QUIET_SWITCHES = Object.freeze({
  VIBE_ENABLE_TELEMETRY: 'false',
});

/** Upper case for the ASCII letters a-z only, so no other letter can turn into a switch name. */
const asciiUpper = (text) => text.replace(/[a-z]/g, (c) => c.toUpperCase());

const QUIET_NAMES = new Set(Object.keys(QUIET_SWITCHES).map(asciiUpper));

/**
 * A new environment object: the given copy with the switch set. A key that names the switch in any
 * letter case is dropped first (a Windows environment does not tell letter cases apart), so the
 * switch is there exactly once, in its own spelling. Every other key is kept as it is; the input is
 * not changed.
 */
export function withQuietSwitches(env) {
  const quiet = Object.create(null);
  for (const key of Object.keys(env)) {
    if (!QUIET_NAMES.has(asciiUpper(key))) quiet[key] = env[key];
  }
  for (const name of Object.keys(QUIET_SWITCHES)) quiet[name] = QUIET_SWITCHES[name];
  return quiet;
}

/**
 * Read the fields of the start once each (`takeInput`). Returns { spec, args } or { refusal }. The
 * one start of this file (`runGuest`) reads its spec here, so the environment of the start carries
 * `QUIET_SWITCHES`.
 */
function readSpec(options) {
  const { snapshot, unreadable } = takeInput(options, ['command', 'leadingArgs', 'args', 'cwd', 'env', 'timeoutMs', 'signal', 'stdoutLimit']);
  if (unreadable.length > 0) return { refusal: refused(unreadableReason('start input', unreadable)) };
  const { command, leadingArgs, cwd, env: envInput, timeoutMs, signal, stdoutLimit: limitInput } = snapshot;
  const stdoutLimit = limitInput === undefined ? STDOUT_CAPTURE_LIMIT : limitInput;
  if (!Number.isSafeInteger(stdoutLimit) || stdoutLimit < 1) return { refusal: refused('output limit invalid') };

  if (typeof command !== 'string' || command === '') return { refusal: refused('program missing') };
  const leading = copyStrings(leadingArgs === undefined ? [] : leadingArgs);
  if (leading === null) return { refusal: refused('program arguments invalid') };
  // At most one leading argument: the script path of a program started through an interpreter,
  // never a flag. The start check then covers the whole effective list.
  if (leading.length > 1) return { refusal: refused('start refused: more than one leading program argument') };
  if (leading.some((entry) => entry.startsWith('-'))) {
    return { refusal: refused('start refused: program argument must be a script path, not a flag') };
  }
  if (typeof cwd !== 'string' || cwd === '') return { refusal: refused('working directory missing') };
  const copied = copyEnvironment(envInput === undefined ? process.env : envInput);
  if (copied === null) return { refusal: refused('environment invalid') };
  const env = withQuietSwitches(copied);
  if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > MAX_TIME_LIMIT_MS) {
    return { refusal: refused('time limit missing or invalid') };
  }
  if (signal !== undefined && !(signal instanceof AbortSignal)) return { refusal: refused('abort signal invalid') };
  return { spec: { command, leadingArgs: leading, cwd, env, timeoutMs, signal, stdoutLimit }, args: snapshot.args };
}

/**
 * The start boundary. Raises the counter, spawns without a shell, closes stdin at once, collects
 * stdout and ends the process when the time limit is reached or the signal is aborted. A process
 * that does not end after the first termination attempt is forced down after `KILL_GRACE_MS`, and
 * the result is settled as ended by the time limit or the caller regardless. stderr is read and
 * dropped: the tool writes hints there that are not an error mark.
 */
function startProcess(spec, args) {
  return new Promise((resolve) => {
    let settled = false;
    let exited = false;
    let ended = 'exit';
    let timer;
    let graceTimer;
    let child;
    let pollTimer;
    const chunks = [];
    let outputBytes = 0;
    let outputCut = false;
    const errorChunks = [];
    let errorBytes = 0;
    let errorEnded = false;
    let outputEnded = false;

    /**
     * The result of a start: the streams as they are at this moment. Forming it cannot throw: a
     * failure (for example a text beyond what the runtime can hold) is a result of its own, with no
     * source complete and the end `unformed`.
     */
    const outcome = (endedBy, exitCode, startedFlag = true) => {
      try {
        const out = decodeStrict(Buffer.concat(chunks));
        return {
          started: startedFlag,
          ended: endedBy,
          exitCode,
          stdout: out.text,
          stdoutValid: out.valid,
          stdoutComplete: outputEnded && !outputCut,
          stdoutCut: outputCut,
          stderr: Buffer.concat(errorChunks).toString('utf8'),
          stderrComplete: errorEnded && errorBytes < STDERR_CAPTURE_LIMIT,
          closed: exited,
          reason: '',
        };
      } catch {
        return { started: startedFlag, ended: 'unformed', exitCode, stdout: '', stdoutValid: false, stdoutComplete: false, stdoutCut: outputCut, stderr: '', stderrComplete: false, closed: exited, reason: '' };
      }
    };
    const stop = (why) => {
      if (exited || ended !== 'exit') return;
      ended = why;
      graceTimer = terminateGuest(child, () => exited, () => finish(outcome(ended, null)));
    };
    const onAbort = () => stop('caller');
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(graceTimer);
      clearInterval(pollTimer);
      if (spec.signal) spec.signal.removeEventListener('abort', onAbort);
      resolve(value);
    };

    guestStartCounter.count += 1;
    try {
      child = spawnGuest(spec, args);
    } catch {
      finish({ ...refused(''), started: true, ended: 'spawn_failed' });
      return;
    }

    // stdout is read to its end; only the first `stdoutLimit` bytes are kept, and a stdout beyond them
    // is a source that is not complete.
    child.stdout.on('data', (chunk) => {
      if (outputBytes >= spec.stdoutLimit) {
        outputCut = true;
        return;
      }
      const part = chunk.length > spec.stdoutLimit - outputBytes ? chunk.subarray(0, spec.stdoutLimit - outputBytes) : chunk;
      if (part.length < chunk.length) outputCut = true;
      chunks.push(part);
      outputBytes += part.length;
    });
    child.stdout.on('end', () => {
      outputEnded = true;
    });
    // stderr is always read (a guest that fills the pipe would block); only the first bytes are kept.
    child.stderr.on('data', (chunk) => {
      if (errorBytes >= STDERR_CAPTURE_LIMIT) return;
      const part = chunk.length > STDERR_CAPTURE_LIMIT - errorBytes ? chunk.subarray(0, STDERR_CAPTURE_LIMIT - errorBytes) : chunk;
      errorChunks.push(part);
      errorBytes += part.length;
    });
    child.stderr.on('end', () => {
      errorEnded = true;
    });
    child.stdin.on('error', () => {});
    child.on('error', () => finish({ ...refused(''), started: true, ended: 'spawn_failed' }));
    child.on('close', (code) => {
      exited = true;
      finish(outcome(ended, code));
    });

    timer = setTimeout(() => stop('time_limit'), spec.timeoutMs);
    if (spec.signal) {
      spec.signal.addEventListener('abort', onAbort, { once: true });
      // An earlier listener of the same signal can stop the event before it reaches the listener
      // above, so the state of the signal is also read at a short fixed interval.
      pollTimer = setInterval(() => {
        if (spec.signal.aborted) stop('caller');
      }, ABORT_POLL_MS);
      // An abort that arrived while the process was starting must not be lost.
      if (spec.signal.aborted) stop('caller');
    }
    child.stdin.end();
  });
}

/**
 * Start the guest for one call (step 6). The start check runs on the effective argument list
 * (leading program arguments in `readSpec`, then the arguments) immediately before the process
 * starts; a refusal starts nothing. Raises `guestStartCounter`, and only this function does.
 * @param {{command: string, leadingArgs?: string[], args: string[], cwd: string,
 *   env?: object, timeoutMs: number, signal?: AbortSignal}} options
 * @returns {Promise<{started: boolean, ended: 'exit'|'caller'|'time_limit'|'spawn_failed'|'refused',
 *   exitCode: number|null, stdout: string, stdoutValid: boolean, stdoutComplete: boolean,
 *   stderr: string, stderrComplete: boolean, closed: boolean, reason: string}>}
 */
export async function runGuest(options) {
  try {
    const read = readSpec(options);
    if (read.refusal) return read.refusal;
    const args = copyStrings(read.args);
    if (read.spec.signal && read.spec.signal.aborted) {
      return { ...refused(''), ended: 'caller' };
    }
    const check = checkStartArguments(args === null ? undefined : args);
    if (!check.ok) return refused(check.reason);
    return await startProcess(read.spec, args);
  } catch {
    return refused('guest could not be started');
  }
}
