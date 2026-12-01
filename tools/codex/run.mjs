// Starting the process of the tool: the guest run (`runGuest`, step 6 of the call path in
// README.md) through the one start boundary below. The program is started directly with an argument
// list, never through a shell, and the request text goes to stdin. The caller sets the time limit
// (the remaining time of its deadline) and may end the run through an abort signal; a run ended
// either way is reported as such, whatever output exists.
//
// There is no version start: the version of the tool is read from its session file (see
// `session.mjs` and README.md), so the tool is started once per call and only here.
//
// Every list and object handed in is copied exactly once (one read per entry) before anything is
// checked, and the check and the start use that copy.
//
// stdout is collected as bytes and decoded strictly as UTF-8 (`stdoutValid` false when a byte is not
// valid UTF-8; the text is then lossy). stderr is always read, so that a guest that fills the pipe is
// never blocked; its first `STDERR_CAPTURE_LIMIT` bytes are kept as text for the marker search of the
// outside-file evaluation, the rest is read and dropped, and `stderrComplete` is false once the
// limit is reached or when stderr did not end.
//
// The abort signal is heard by an ordinary listener and, because an earlier listener of the same
// signal can stop the event from reaching it, also by reading `signal.aborted` every
// `ABORT_POLL_MS` while the guest runs. The abort helper of `node:events` is not used: it is missing
// in Node 20.0 to 20.4, which the engine setting of the repository allows.
//
// Nothing here rejects or throws for bad input: a refusal is a result with a fixed reason text.

import { checkStartArguments } from './recipe.mjs';
import { decodeStrict } from './session.mjs';
import { copyEnvironment, copyStrings, ownField } from '../shared/objects.mjs';
import { ABORT_POLL_MS, KILL_GRACE_MS, MAX_TIME_LIMIT_MS, spawnGuest, terminateGuest } from '../shared/process.mjs';

export { ABORT_POLL_MS, copyEnvironment, decodeStrict, KILL_GRACE_MS };

/** Counts guest starts (step 6); raised only by `runGuest`. Read by the tests. */
export const guestStartCounter = { count: 0 };

/** Most bytes of stderr that are kept (the rest is read and dropped). A caller-side setting. */
export const STDERR_CAPTURE_LIMIT = 262144;

/**
 * Most bytes of stdout that are kept (every byte after them is read and dropped, and the output
 * counts as not complete, so it carries no verdict). Set from a measurement of the heap a single call
 * needed for the tested forms of a valid output at this limit (README.md, "Amount limits"), not of
 * every possible output, of calls in parallel or of the memory of the process. A caller-side setting.
 */
export const STDOUT_CAPTURE_LIMIT = 2 * 1024 * 1024;

/** The marks of a result in which no stream was read: nothing was read, so nothing is complete. */
const NOTHING_READ = Object.freeze({ stdoutValid: false, stdoutComplete: false, stderr: '', stderrComplete: false, window: null });

const refused = (reason) => ({ started: false, ended: 'refused', exitCode: null, stdout: '', ...NOTHING_READ, reason });

/** Read the fields the start needs, once each. Returns { spec } or { refusal }. */
function readSpec(options) {
  const command = ownField(options, 'command');
  const leadingArgs = ownField(options, 'leadingArgs');
  const cwd = ownField(options, 'cwd');
  const envInput = ownField(options, 'env');
  const timeoutMs = ownField(options, 'timeoutMs');
  const signal = ownField(options, 'signal');
  const stdin = ownField(options, 'stdin');
  const stdoutLimitInput = ownField(options, 'stdoutLimit');
  const wallClockInput = ownField(options, 'wallClock');

  if (typeof command !== 'string' || command === '') return { refusal: refused('program missing') };
  const stdoutLimit = stdoutLimitInput === undefined ? STDOUT_CAPTURE_LIMIT : stdoutLimitInput;
  if (!Number.isSafeInteger(stdoutLimit) || stdoutLimit < 1 || stdoutLimit > STDOUT_CAPTURE_LIMIT) return { refusal: refused('output limit invalid') };
  // The wall clock of the window of the run: `Date.now`, or a clock a test binds (internal).
  const wallClock = wallClockInput === undefined ? Date.now : wallClockInput;
  if (typeof wallClock !== 'function') return { refusal: refused('wall clock invalid') };
  const leading = copyStrings(leadingArgs === undefined ? [] : leadingArgs);
  if (leading === null) return { refusal: refused('program arguments invalid') };
  // At most one leading argument: the script path of a program started through an interpreter,
  // never a flag. The start check then covers the whole effective list.
  if (leading.length > 1) return { refusal: refused('start refused: more than one leading program argument') };
  if (leading.some((entry) => entry.startsWith('-'))) {
    return { refusal: refused('start refused: program argument must be a script path, not a flag') };
  }
  if (typeof cwd !== 'string' || cwd === '') return { refusal: refused('working directory missing') };
  const env = copyEnvironment(envInput === undefined ? process.env : envInput);
  if (env === null) return { refusal: refused('environment invalid') };
  if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > MAX_TIME_LIMIT_MS) {
    return { refusal: refused('time limit missing or invalid') };
  }
  if (signal !== undefined && !(signal instanceof AbortSignal)) return { refusal: refused('abort signal invalid') };
  if (typeof stdin !== 'string') return { refusal: refused('request text must be text') };
  // The request text becomes UTF-8 bytes once, here; exactly these bytes go to stdin.
  return { spec: { command, leadingArgs: leading, cwd, env, timeoutMs, signal, stdin: Buffer.from(stdin, 'utf8'), stdoutLimit, wallClock } };
}

/**
 * The start boundary. Raises the counter, spawns without a shell, feeds stdin, collects stdout and
 * stderr and ends the process when the time limit is reached or the signal is aborted. A process
 * that does not end after the first termination attempt is forced down after `KILL_GRACE_MS`, and
 * the result is settled as ended by the time limit or the caller regardless.
 */
function startProcess(spec, args, counter) {
  return new Promise((resolve) => {
    let settled = false;
    let exited = false;
    let ended = 'exit';
    let timer;
    let graceTimer;
    let pollTimer;
    let child;
    const chunks = [];
    const errorChunks = [];
    let errorBytes = 0;
    let errorEnded = false;
    let outputEnded = false;
    let outputBytes = 0;
    let startedWall;

    /**
     * The result of a start: the streams as they are at this moment. Forming it never throws: a
     * failure gives a result with nothing read, still ended the way the run ended, and no verdict.
     */
    const outcome = (endedBy, exitCode) => {
      try {
        const out = decodeStrict(Buffer.concat(chunks));
        return {
          started: true,
          ended: endedBy,
          exitCode,
          stdout: out.text,
          stdoutValid: out.valid,
          stdoutComplete: outputEnded && outputBytes <= spec.stdoutLimit,
          stderr: Buffer.concat(errorChunks).toString('utf8'),
          stderrComplete: errorEnded && errorBytes < STDERR_CAPTURE_LIMIT,
          window: { startedMs: startedWall, endedMs: spec.wallClock() },
          reason: '',
        };
      } catch {
        return { ...refused('the output of the guest could not be read'), started: true, ended: endedBy, exitCode };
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
    const spawnFailed = () => ({ ...refused(''), started: true, ended: 'spawn_failed' });

    counter.count += 1;
    // The wall clock of the caller around the process: the session file of the run must show its
    // round inside this window (README.md, "Answer and round"), whatever the session file says.
    startedWall = spec.wallClock();
    try {
      child = spawnGuest(spec, args);
    } catch {
      finish(spawnFailed());
      return;
    }

    // stdout is always read; only the first `stdoutLimit` bytes are kept.
    child.stdout.on('data', (chunk) => {
      const room = spec.stdoutLimit - outputBytes;
      if (room > 0) chunks.push(chunk.length > room ? chunk.subarray(0, room) : chunk);
      outputBytes += chunk.length;
    });
    child.stdout.on('end', () => {
      outputEnded = true;
    });
    child.stderr.on('data', (chunk) => {
      if (errorBytes >= STDERR_CAPTURE_LIMIT) {
        errorBytes += chunk.length;
        return;
      }
      const room = STDERR_CAPTURE_LIMIT - errorBytes;
      const part = chunk.length > room ? chunk.subarray(0, room) : chunk;
      errorChunks.push(part);
      errorBytes += chunk.length;
    });
    child.stderr.on('end', () => {
      errorEnded = true;
    });
    child.stdin.on('error', () => {});
    child.on('error', () => finish(spawnFailed()));
    child.on('close', (code) => {
      exited = true;
      finish(outcome(ended, code));
    });

    timer = setTimeout(() => stop('time_limit'), spec.timeoutMs);
    if (spec.signal) {
      spec.signal.addEventListener('abort', onAbort, { once: true });
      // An earlier listener of the same signal can stop the event before it reaches the listener
      // above, and an abort that arrived while the process was starting came before the listener:
      // the state of the signal is also read at a short fixed interval, so neither is lost.
      pollTimer = setInterval(() => {
        if (spec.signal.aborted) stop('caller');
      }, ABORT_POLL_MS);
    }
    child.stdin.end(spec.stdin);
  });
}

/**
 * Start the guest for one call (step 6). The start check runs on the effective argument list
 * (leading program arguments in `readSpec`, then the arguments, with the working directory as the
 * workspace root) immediately before the process starts; a refusal starts nothing. Raises
 * `guestStartCounter`, and only this function does.
 * @param {{command: string, leadingArgs?: string[], args: string[], stdin: string, cwd: string,
 *   env?: object, timeoutMs: number, signal?: AbortSignal}} options
 * @returns {Promise<{started: boolean, ended: 'exit'|'caller'|'time_limit'|'spawn_failed'|'refused',
 *   exitCode: number|null, stdout: string, stdoutValid: boolean, stdoutComplete: boolean,
 *   stderr: string, stderrComplete: boolean, window: {startedMs: number, endedMs: number}|null,
 *   reason: string}>} `window`: the wall clock (ms) right before the spawn and when the result was
 *   settled
 */
export async function runGuest(options) {
  try {
    const read = readSpec(options);
    if (read.refusal) return read.refusal;
    const args = copyStrings(ownField(options, 'args'));
    if (read.spec.signal && read.spec.signal.aborted) {
      return { ...refused(''), ended: 'caller' };
    }
    const check = checkStartArguments(args === null ? undefined : args, { root: read.spec.cwd });
    if (!check.ok) return refused(check.reason);
    return await startProcess(read.spec, args, guestStartCounter);
  } catch {
    return refused('guest could not be started');
  }
}
