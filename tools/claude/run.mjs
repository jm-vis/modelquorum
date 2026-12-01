// Starting processes of the tool: the guest run (`runGuest`, step 6 of the call path in
// README.md) and the version read (`readVersion`, step 8; `readVersionAs` reads a given form of the
// version output for `modelquorum versions` and is what `readVersion` calls). Both go through the one start boundary
// below. The program is started directly with an argument list, never through a shell, and the
// request text goes to stdin. The caller sets the time limit (the remaining time of its deadline)
// and may end the run through an abort signal; a run ended either way is reported as such,
// whatever output exists.
//
// Caller entries are read once. Each child receives a separate environment copy with QUIET_SWITCHES applied.
//
// Both starts read stdout and stderr to their end and keep only the first bytes of each
// (`STDOUT_CAPTURE_LIMIT`, `STDERR_CAPTURE_LIMIT`). stdout is decoded strictly as UTF-8
// (`stdoutValid` false when a byte is not valid UTF-8; the text is then lossy) and is complete
// (`stdoutComplete`) only when its end was observed within the limit. stderr is decoded strictly in
// the same way (`stderrValid`); its text, lossy when not valid, stays for the marker search of the
// outside-file evaluation, and an invalid stderr keeps that evaluation from green, never the verdict.
// `stderrComplete` is false once the limit is reached or when stderr did not end. A process that
// closes without an exit code (ended by a signal the host did not send) has ended `no_exit_code`,
// not `exit`.
//
// The abort signal is heard by an ordinary listener and, because an earlier listener of the same
// signal can stop the event from reaching it, also by reading `signal.aborted` every
// `ABORT_POLL_MS` while a process runs.
//
// Nothing here rejects or throws for bad input: a refusal is a result with a fixed reason text.

import { checkStartArguments } from './recipe.mjs';
import { copyEnvironment, copyStrings, ownField } from '../shared/objects.mjs';
import { ABORT_POLL_MS, KILL_GRACE_MS, MAX_TIME_LIMIT_MS, spawnGuest, terminateGuest } from '../shared/process.mjs';

export { ABORT_POLL_MS, copyEnvironment, KILL_GRACE_MS };

/** Counts guest starts (step 6); raised only by `runGuest`. Read by the tests. */
export const guestStartCounter = { count: 0 };

/** Counts version starts (step 8); raised only by `readVersionAs` (which `readVersion` calls). Read by the tests. */
export const versionStartCounter = { count: 0 };

/**
 * Most bytes of stdout that are kept (the rest is read and dropped, and the output is then not
 * complete). The largest recorded output of Claude Code is far below it
 * (README.md, "Amount limits"). A caller-side setting.
 */
export const STDOUT_CAPTURE_LIMIT = 2 * 1024 * 1024;

/** Most bytes of stderr that are kept (the rest is read and dropped). A caller-side setting. */
export const STDERR_CAPTURE_LIMIT = 262144;

/** The marks of a result in which no stream was read: nothing was read, so nothing is complete. */
const NOTHING_READ = Object.freeze({ stdoutValid: false, stdoutComplete: false, stderr: '', stderrValid: false, stderrComplete: false });

const refused = (reason) => ({ started: false, ended: 'refused', exitCode: null, stdout: '', ...NOTHING_READ, reason });

/** Decode bytes strictly as UTF-8; a byte that is not valid UTF-8 gives the lossy text and `valid` false. */
function decodeStrict(buffer) {
  try {
    return { text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer), valid: true };
  } catch {
    return { text: buffer.toString('utf8'), valid: false };
  }
}

/**
 * How a run ended, at the `close` of its process: a process that closes without an exit code while
 * the host has not ended it (`exit` so far) ended by a signal it did not get from the host, which is
 * no regular end (`no_exit_code`). An end by the host keeps its name.
 */
export function endAtClose(ended, code) {
  return ended === 'exit' && code === null ? 'no_exit_code' : ended;
}

/**
 * The switches every start of the program gets in its environment, whatever the caller set. The
 * switches disable telemetry, error reporting and update checks to prevent extra requests from
 * ending a sandboxed run.
 */
export const QUIET_SWITCHES = Object.freeze({
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  DISABLE_TELEMETRY: '1',
  DISABLE_ERROR_REPORTING: '1',
  DISABLE_AUTOUPDATER: '1',
});

/** Upper case for the ASCII letters a-z only, so no other letter can turn into a switch name. */
const asciiUpper = (text) => text.replace(/[a-z]/g, (c) => c.toUpperCase());

const QUIET_NAMES = new Set(Object.keys(QUIET_SWITCHES).map(asciiUpper));

/**
 * A new environment object: the given copy with the switches set. A key that names a switch in any
 * letter case is dropped first (a Windows environment does not tell letter cases apart), so each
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
 * Read the fields every start needs, once each. Returns { spec } or { refusal }. Every start of this
 * file (`runGuest`, `readVersionAs` and through it `readVersion`) reads its spec here, so the
 * environment of every start carries `QUIET_SWITCHES`.
 */
function readSpec(options, { needStdin }) {
  const command = ownField(options, 'command');
  const leadingArgs = ownField(options, 'leadingArgs');
  const cwd = ownField(options, 'cwd');
  const envInput = ownField(options, 'env');
  const timeoutMs = ownField(options, 'timeoutMs');
  const signal = ownField(options, 'signal');
  const stdin = needStdin ? ownField(options, 'stdin') : '';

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
  if (typeof stdin !== 'string') return { refusal: refused('request text must be text') };
  return { spec: { command, leadingArgs: leading, cwd, env, timeoutMs, signal, stdin } };
}

/**
 * The start boundary. Raises the given counter, spawns without a shell, feeds stdin, collects
 * stdout and stderr within their limits and ends the process when the time limit is reached or the signal is aborted. A process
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
    let outputBytes = 0;
    let outputCut = false;
    let outputEnded = false;
    const errorChunks = [];
    let errorBytes = 0;
    let errorEnded = false;

    /** The result of a start: the streams as they are at this moment. Forming it never throws. */
    const outcome = (endedBy, exitCode) => {
      try {
        const out = decodeStrict(Buffer.concat(chunks));
        const err = decodeStrict(Buffer.concat(errorChunks));
        return {
          started: true,
          ended: endedBy,
          exitCode,
          stdout: out.text,
          stdoutValid: out.valid,
          stdoutComplete: outputEnded && !outputCut,
          stderr: err.text,
          stderrValid: err.valid,
          stderrComplete: errorEnded && errorBytes < STDERR_CAPTURE_LIMIT,
          reason: '',
        };
      } catch {
        return { ...refused(''), started: true, ended: endedBy, exitCode };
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

    counter.count += 1;
    try {
      child = spawnGuest(spec, args);
    } catch {
      finish({ ...refused(''), started: true, ended: 'spawn_failed' });
      return;
    }

    // stdout and stderr are always read to their end (a guest that fills a pipe would block); only
    // the first bytes of each are kept.
    child.stdout.on('data', (chunk) => {
      const room = STDOUT_CAPTURE_LIMIT - outputBytes;
      if (chunk.length > room) outputCut = true;
      if (room <= 0) return;
      const part = chunk.length > room ? chunk.subarray(0, room) : chunk;
      chunks.push(part);
      outputBytes += part.length;
    });
    child.stdout.on('end', () => {
      outputEnded = true;
    });
    child.stderr.on('data', (chunk) => {
      const room = STDERR_CAPTURE_LIMIT - errorBytes;
      if (room > 0) errorChunks.push(chunk.length > room ? chunk.subarray(0, room) : chunk);
      errorBytes += chunk.length;
    });
    child.stderr.on('end', () => {
      errorEnded = true;
    });
    child.stdin.on('error', () => {});
    child.on('error', () => finish({ ...refused(''), started: true, ended: 'spawn_failed' }));
    child.on('close', (code) => {
      exited = true;
      finish(outcome(endAtClose(ended, code), code));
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
    child.stdin.end(spec.stdin);
  });
}

/**
 * Start the guest for one call (step 6). The start check runs on the effective argument list
 * (leading program arguments in `readSpec`, then the arguments) immediately before the process
 * starts and before any other process of the tool; a refusal starts nothing. Raises
 * `guestStartCounter`, and only this function does.
 * @param {{command: string, leadingArgs?: string[], args: string[], stdin: string, cwd: string,
 *   env?: object, timeoutMs: number, signal?: AbortSignal}} options
 * @returns {Promise<{started: boolean, ended: 'exit'|'no_exit_code'|'caller'|'time_limit'|'spawn_failed'|'refused',
 *   exitCode: number|null, stdout: string, stdoutValid: boolean, stdoutComplete: boolean,
 *   stderr: string, stderrValid: boolean, stderrComplete: boolean, reason: string}>}
 */
export async function runGuest(options) {
  try {
    const read = readSpec(options, { needStdin: true });
    if (read.refusal) return read.refusal;
    const args = copyStrings(ownField(options, 'args'));
    if (read.spec.signal && read.spec.signal.aborted) {
      return { ...refused(''), ended: 'caller' };
    }
    const check = checkStartArguments(args === null ? undefined : args);
    if (!check.ok) return refused(check.reason);
    return await startProcess(read.spec, args, guestStartCounter);
  } catch {
    return refused('guest could not be started');
  }
}

const VERSION_NOT_READABLE = 'version not readable';

/** The pattern of a version word (the one `readVersion` has always used). */
const VERSION_WORD = /^[0-9][0-9A-Za-z.+-]*$/;

/**
 * The line separators of the one-line form (`oneLine`): CR, LF, NEL (U+0085), the line and paragraph
 * separators (U+2028, U+2029), the vertical tab and the form feed. `split(/\s+/)` takes most of them
 * as word separators, so an output with one of them inside is two lines, not two words.
 */
const LINE_SEPARATOR = /[\r\n\u0085\u2028\u2029\v\f]/;

/**
 * The form of the version output that `readVersion` reads (step 8, the present behavior): the first
 * word is the version; more words and more lines may follow.
 */
export const FIRST_WORD_VERSION = Object.freeze({ leadingWord: null, oneLine: false, exactWords: false });

/**
 * Read the version of a program in a given form of its output: a start of its own with `--version`
 * (the one start boundary of this file), no guest arguments and no model call. `form`:
 * `leadingWord` null (the first word is the version) or the exact word before the version;
 * `oneLine` true: the output (without white space at its ends) is one line of text; `exactWords`
 * true: nothing follows the version word. The version word must match `VERSION_WORD`. Any other
 * output, an invalid form (nothing is started then) and every refusal of `readVersion` give
 * `version not readable`. Raises `versionStartCounter`, and only the starts of this function do.
 * @param {object} options as for `readVersion`
 * @param {{leadingWord: string|null, oneLine: boolean, exactWords: boolean}} form
 * @returns {Promise<{ok: true, version: string} |
 *   {ok: false, ended: 'caller'|'time_limit'|'exit'|'no_exit_code'|'spawn_failed'|'refused', reason: string}>}
 */
export async function readVersionAs(options, form) {
  try {
    const leadingWord = ownField(form, 'leadingWord');
    const oneLine = ownField(form, 'oneLine');
    const exactWords = ownField(form, 'exactWords');
    const wordOk = leadingWord === null || (typeof leadingWord === 'string' && /^\S+$/.test(leadingWord));
    if (!wordOk || typeof oneLine !== 'boolean' || typeof exactWords !== 'boolean') return { ok: false, ended: 'refused', reason: VERSION_NOT_READABLE };
    const read = readSpec(options, { needStdin: false });
    if (read.refusal) return { ok: false, ended: 'refused', reason: read.refusal.reason };
    if (read.spec.signal && read.spec.signal.aborted) return { ok: false, ended: 'caller', reason: VERSION_NOT_READABLE };
    const run = await startProcess(read.spec, ['--version'], versionStartCounter);
    if (run.ended !== 'exit' || run.exitCode !== 0) return { ok: false, ended: run.ended, reason: VERSION_NOT_READABLE };
    if (!run.stdoutValid || !run.stdoutComplete) return { ok: false, ended: 'exit', reason: VERSION_NOT_READABLE };
    const text = run.stdout.trim();
    if (oneLine && LINE_SEPARATOR.test(text)) return { ok: false, ended: 'exit', reason: VERSION_NOT_READABLE };
    const words = text.split(/\s+/);
    const at = leadingWord === null ? 0 : 1;
    if (leadingWord !== null && words[0] !== leadingWord) return { ok: false, ended: 'exit', reason: VERSION_NOT_READABLE };
    const token = words[at] ?? '';
    if (!VERSION_WORD.test(token)) return { ok: false, ended: 'exit', reason: VERSION_NOT_READABLE };
    if (exactWords && words.length !== at + 1) return { ok: false, ended: 'exit', reason: VERSION_NOT_READABLE };
    return { ok: true, version: token };
  } catch {
    return { ok: false, ended: 'refused', reason: VERSION_NOT_READABLE };
  }
}

/**
 * Read the version of the tool (step 8): a start of its own with `--version`, no guest arguments
 * and no model call, under the remaining time and the same abort signal. Raises
 * `versionStartCounter` (through `readVersionAs`, with the form `FIRST_WORD_VERSION`). An already
 * aborted signal starts nothing.
 * `ended` says how the read ended: `caller` and `time_limit` are the caller's own observed end and
 * must not be read as an unreadable version. A version output that is not valid UTF-8 or was cut at
 * the capture limit is not readable.
 * @returns {Promise<{ok: true, version: string} |
 *   {ok: false, ended: 'caller'|'time_limit'|'exit'|'no_exit_code'|'spawn_failed'|'refused', reason: string}>}
 */
export async function readVersion(options) {
  return readVersionAs(options, FIRST_WORD_VERSION);
}
