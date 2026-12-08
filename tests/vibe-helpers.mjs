// Helpers for the Mistral Vibe building block tests. Not a test file: no `*.test.mjs` suffix.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCallPath } from '../tools/vibe/call-path.mjs';
import { guestStartCounter } from '../tools/vibe/run.mjs';
import { validRequest, withoutOriginVariables } from './helpers.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

// The synthetic example outputs of Mistral Vibe (tests/fixtures/vibe/README.md). The tests call them
// "recordings" and their values "recorded"; none of them is a recorded run.
export const STDOUT_PATH = path.join(here, 'fixtures', 'vibe', 'en-vibe-verdict-stdout.json');
export const EXPORT_PATH = path.join(here, 'fixtures', 'vibe', 'en-vibe-verdict-export.json');
export const OUTSIDE_STDOUT_PATH = path.join(here, 'fixtures', 'vibe', 'en-vibe-outside-stdout.json');
export const OUTSIDE_EXPORT_PATH = path.join(here, 'fixtures', 'vibe', 'en-vibe-outside-export.json');
/** The placeholder of the outside path in the outside-read recording, and its marker (not in the recording). */
export const OUTSIDE_PLACEHOLDER = '<OUTSIDE>\\secret.txt';
export const OUTSIDE_RECORDING_MARKER = 'MQ-000000000000';
/** Tool version of the example run records (see tests/fixtures/vibe/README.md). */
export const RECORDING_VERSION = '3.1.3';
/** The session id of the recordings (a synthetic value, equal in the output list and the run record). */
export const RECORDING_SESSION_ID = '00000000-0000-4000-8000-000000000001';
export const STAND_IN_PATH = path.join(here, 'stand-in-vibe.mjs');
/** A model name for the tests; the stand-in ignores it. */
export const TEST_MODEL = 'model-under-test';

/** The recorded stdout list, parsed. Each call returns a fresh value. */
export function loadStdout() {
  return JSON.parse(fs.readFileSync(STDOUT_PATH, 'utf8'));
}

/** The recorded run record (reduced), parsed. Each call returns a fresh value. */
export function loadExport() {
  return JSON.parse(fs.readFileSync(EXPORT_PATH, 'utf8'));
}

/**
 * The recorded outside-read list (a refused read of a file outside the working folder), parsed,
 * with the placeholder of the outside path replaced by `outsidePath`.
 */
export function loadOutsideStdout(outsidePath) {
  const walk = (value) => {
    if (typeof value === 'string') return value.split(OUTSIDE_PLACEHOLDER).join(outsidePath);
    if (Array.isArray(value)) return value.map(walk);
    if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, walk(item)]));
    return value;
  };
  return walk(JSON.parse(fs.readFileSync(OUTSIDE_STDOUT_PATH, 'utf8')));
}

/** The recorded run record of the outside-read run, parsed. */
export function loadOutsideExport() {
  return JSON.parse(fs.readFileSync(OUTSIDE_EXPORT_PATH, 'utf8'));
}

/** A derived variant of the stdout list: a copy with the change applied by `mutate`. */
export function deriveStdout(mutate) {
  const copy = loadStdout();
  mutate(copy);
  return copy;
}

/** A derived variant of the run record: a copy with the change applied by `mutate`. */
export function deriveExport(mutate) {
  const copy = loadExport();
  mutate(copy);
  return copy;
}

/** The last entry of the recorded list that is the assistant message (the answer). */
export function answerEntry(entries) {
  return entries.findLast((entry) => entry.type === 'message' && entry.role === 'assistant');
}

/** The last entry of a list that is the request of the user. */
export function requestEntry(entries) {
  return entries.findLast((entry) => entry.type === 'message' && entry.role === 'user');
}

/** The request text of the verdict recording, as the entry of the user carries it. */
export function recordedRequest() {
  return requestEntry(loadStdout()).content[0].text;
}

/** The request text of the outside-read recording, with the placeholder of the outside path replaced. */
export function recordedOutsideRequest(outsidePath) {
  return requestEntry(loadOutsideStdout(outsidePath)).content[0].text;
}

/** The text the stand-in replaces with the text of the request file it was started with. */
export const REQUEST_PLACEHOLDER = '@REQUEST@';

/**
 * The fields of a call result that the B9 and B3 evaluations take besides their own inputs: the
 * sources, their completeness marks and the binding of the run.
 */
export const sourcesOf = (result) => ({
  stdout: result.stdout,
  exportText: result.exportText,
  stderr: result.stderr,
  stdoutValid: result.stdoutValid,
  stdoutComplete: result.stdoutComplete,
  exportValid: result.exportValid,
  exportCut: result.exportCut,
  stderrComplete: result.stderrComplete,
  hostEnded: result.hostEnded,
  ...(Object.hasOwn(result, 'requestText') ? { requestText: result.requestText } : {}),
  ...(Object.hasOwn(result, 'callWindow') ? { callWindow: result.callWindow } : {}),
  ...(Object.hasOwn(result, 'answer') ? { answer: result.answer } : {}),
});

/**
 * A call window (wall clock, milliseconds) that holds the run records of both examples
 * (2026-10-14, between 08:20:05 and 08:20:19 UTC), as if the call had been made then.
 */
export const RECORDING_WINDOW = Object.freeze({ startedAtMs: Date.parse('2026-10-14T08:20:00Z'), endedAtMs: Date.parse('2026-10-14T08:21:00Z') });

/** A wall clock for a call path that gives the start and the end of `RECORDING_WINDOW` in turn. */
export function recordingClock() {
  let reads = 0;
  return () => {
    reads += 1;
    return reads % 2 === 1 ? RECORDING_WINDOW.startedAtMs : RECORDING_WINDOW.endedAtMs;
  };
}

/** The placeholders the stand-in replaces with the times of its own run (`stamp`). */
export const STAMP = Object.freeze({ started: '@STARTED_AT@', ended: '@ENDED_AT@', created: '@CREATED_AT@' });

/** A request text for a Vibe request; override single fields per test. */
export const vibeRequestText = (over = {}) => JSON.stringify(validRequest({ tool: 'vibe', ...over }));

/** The program record that starts the stand-in through the running Node binary. */
export function standInProgram() {
  return { command: process.execPath, leadingArgs: [STAND_IN_PATH] };
}

/**
 * The shared call path with the stand-in program bound as the resolved tool. `build`, `now`,
 * `tmpDir`, `remove`, `evaluate` and `wallNow` can be replaced per test. The wall clock is
 * `recordingClock()` unless a test binds another (the stand-in writes the recorded run record, so
 * the call happens, for the clock, when the recording was made); `wallNow: 'real'` keeps the real
 * clock of the call path.
 */
export function standInCallPath({ build, now, tmpDir, remove, evaluate, wallNow, stdoutLimit, exportLimit, readBytes } = {}) {
  return createCallPath({
    resolve: () => ({ ok: true, ...standInProgram(), via: 'stand-in' }),
    ...(build ? { build } : {}),
    ...(now ? { now } : {}),
    ...(tmpDir ? { tmpDir } : {}),
    ...(remove ? { remove } : {}),
    ...(evaluate ? { evaluate } : {}),
    ...(stdoutLimit === undefined ? {} : { stdoutLimit }),
    ...(exportLimit === undefined ? {} : { exportLimit }),
    ...(readBytes === undefined ? {} : { readBytes }),
    ...(wallNow === 'real' ? {} : { wallNow: wallNow ?? recordingClock() }),
  });
}

/** The object with its field `key` replaced by a getter that throws (an unreadable input field). */
export function withThrowingField(object, key) {
  Object.defineProperty(object, key, { enumerable: true, configurable: true, get() { throw new Error(`${key} cannot be read`); } });
  return object;
}

/** Snapshot of the start counter. `delta()` gives the guest starts since the snapshot. */
export function startCounters() {
  const guest = guestStartCounter.count;
  return { delta: () => ({ guest: guestStartCounter.count - guest }) };
}

/** A temp folder with the files the stand-in reads and writes. */
export function makeStandIn() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-standin-'));
  const files = {
    stdout: path.join(dir, 'stdout.txt'),
    record: path.join(dir, 'record.json'),
    log: path.join(dir, 'log.json'),
    starts: path.join(dir, 'starts.txt'),
    ready: path.join(dir, 'ready.txt'),
    term: path.join(dir, 'term.txt'),
    go: path.join(dir, 'go.txt'),
  };
  const write = (file, value) => fs.writeFileSync(file, typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value));
  return {
    dir,
    files,
    /**
     * Environment for one stand-in run. `stdout` and `record` are objects (written as JSON) or
     * texts or buffers (raw bytes); the defaults are the recorded list and the recorded run record.
     * A list keeps its entries, except that the text of its last request of the user becomes the
     * request text of the run (as the tool writes it), unless `echoRequest` is false; a text or a
     * buffer is written as it is. `record: null` writes no run record. `create`: a path the stand-in
     * creates. `stderr`: text for its stderr; `stderrAfter`: text for its stderr after `stderrBytes`
     * bytes.
     */
    env({ mode = 'answer', stdout = loadStdout(), record = loadExport(), exit = 0, delayMs = 0, read = '', create = '', stderr = '', stderrBytes = 0, stderrAfter = '', echoRequest = true, stamp = false, clockMs } = {}) {
      let output = stdout;
      if (Array.isArray(stdout) && echoRequest) {
        output = structuredClone(stdout);
        const request = requestEntry(output);
        if (request !== undefined) request.content = [{ type: 'text', text: REQUEST_PLACEHOLDER }];
      }
      let written = record;
      if (stamp) {
        // The run record and the entries of the last round get the times of the stand-in run.
        output = structuredClone(output);
        const from = output.lastIndexOf(requestEntry(output));
        for (const entry of output.slice(from)) entry.createdAt = STAMP.created;
        written = { ...structuredClone(record), started_at: STAMP.started, ended_at: STAMP.ended };
      }
      write(files.stdout, output);
      if (record !== null) write(files.record, written);
      return {
        ...withoutOriginVariables(process.env),
        MQ_VIBE_MODE: mode,
        MQ_VIBE_STDOUT: files.stdout,
        MQ_VIBE_EXPORT: record === null ? '' : files.record,
        MQ_VIBE_EXIT: String(exit),
        MQ_VIBE_DELAY_MS: String(delayMs),
        MQ_VIBE_READ: read,
        MQ_VIBE_CREATE: create,
        MQ_VIBE_STDERR: stderr,
        ...(stderrBytes > 0 ? { MQ_VIBE_STDERR_BYTES: String(stderrBytes) } : {}),
        MQ_VIBE_STDERR_AFTER: stderrAfter,
        MQ_VIBE_STAMP: stamp ? '1' : '',
        MQ_VIBE_CLOCK_MS: clockMs === undefined ? '' : String(clockMs),
        MQ_VIBE_GO: files.go,
        MQ_VIBE_LOG: files.log,
        MQ_VIBE_STARTS: files.starts,
        MQ_VIBE_READY: files.ready,
        MQ_VIBE_TERM: files.term,
      };
    },
    readLog() {
      return JSON.parse(fs.readFileSync(files.log, 'utf8'));
    },
    /** One entry (the argument list) per start of the stand-in. */
    readStarts() {
      if (!fs.existsSync(files.starts)) return [];
      return fs.readFileSync(files.starts, 'utf8').split('\n').filter((line) => line !== '').map((line) => JSON.parse(line));
    },
    cleanup() {
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** The value after a flag in an argument list. */
export const valueAfter = (args, flag) => args[args.indexOf(flag) + 1];

/** Wait until a file exists (readiness of a child process), with a deadline. */
export async function waitForFile(file, deadlineMs = 15000) {
  // A monotonic clock for the deadline, not the wall clock of the computer.
  const end = performance.now() + deadlineMs;
  while (performance.now() < end) {
    if (fs.existsSync(file)) {
      const text = fs.readFileSync(file, 'utf8');
      if (text !== '') return text;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`file did not appear: ${path.basename(file)}`);
}

const EXPIRED = Symbol('expired');

/**
 * Wait for a call that must end by itself, but give it a control limit: when it does not end within
 * `limitMs`, the stand-in process named in the ready file is ended by the test, and the test fails
 * at once with a clear message (instead of waiting minutes for the time limit of the call, or
 * forever). Returns the value of `pending` when it ends in time.
 */
export async function within(pending, limitMs, { ready, label = 'the call' } = {}) {
  let timer;
  const expired = new Promise((resolve) => {
    timer = setTimeout(() => resolve(EXPIRED), limitMs);
  });
  try {
    const outcome = await Promise.race([pending, expired]);
    if (outcome !== EXPIRED) return outcome;
    try {
      process.kill(Number(fs.readFileSync(ready, 'utf8')), 'SIGKILL');
    } catch {
      // no process id known, or the process is already gone
    }
    await Promise.race([pending.catch(() => {}), new Promise((resolve) => setTimeout(resolve, 5000))]);
    throw new assert.AssertionError({ message: `${label} did not end within ${limitMs} ms (the stand-in process was ended by the test)` });
  } finally {
    clearTimeout(timer);
  }
}

/** True while a process with this id exists. */
export function processExists(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
