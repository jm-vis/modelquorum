// The session file of Codex (read only). The JSON output of one call carries only the thread id and
// the token counts; the model, the version, the duration and the effective permission profile are
// in the session file that the tool writes into its own home folder:
//
//   <codex home>/sessions/<YYYY>/<MM>/<DD>/rollout-<time>-<thread id>.jsonl
//
// The folder comes from the environment passed in (`CODEX_HOME`, else the folder `.codex` in the home
// folder of that environment). The file is found only by its name in the day folders; the content of
// any other session file is never read. A file is only read, never changed or deleted. Links are not
// followed. Nothing here throws for bad input: a failure is a result with a fixed reason text.

import fs from 'node:fs';
import path from 'node:path';
import { isPlainObject, ownField } from '../shared/objects.mjs';

/**
 * A thread id as a plain identifier: letters, digits and hyphens, not starting with a hyphen. The
 * measured id is a UUID. Nothing with a path character can pass, so it can be part of a file name
 * search and of an argument.
 */
export const THREAD_ID = /^[0-9A-Za-z][0-9A-Za-z-]{0,127}$/;

/**
 * Decode bytes as UTF-8 strictly: `{text, valid}`. Bytes that are not valid UTF-8 give the lossy
 * text and `valid` false. Used for every source of this building block: the output and stderr of the
 * guest (`run.mjs`), the answer file and the session file.
 */
export function decodeStrict(bytes) {
  try {
    return { text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes), valid: true };
  } catch {
    return { text: Buffer.from(bytes).toString('utf8'), valid: false };
  }
}

/**
 * The home folder of the tool for a given environment, or null when it cannot be determined.
 * `CODEX_HOME` must be an absolute path. Without it: the folder `.codex` in the home folder of the
 * environment (`USERPROFILE` on Windows, `HOME` elsewhere).
 * @param {object} env environment whose entries are used, never the running process's
 * @param {string} [platform] `process.platform` when not given
 * @returns {string|null}
 */
export function codexHomeOf(env, platform = process.platform) {
  try {
    if (!isPlainObject(env)) return null;
    const windows = platform === 'win32';
    const get = (name) => {
      const key = Object.keys(env).find((entry) => (windows ? entry.toUpperCase() === name : entry === name));
      const value = key === undefined ? undefined : env[key];
      return typeof value === 'string' && value.trim() !== '' ? value : undefined;
    };
    const isAbsolute = windows ? path.win32.isAbsolute : path.posix.isAbsolute;
    const explicit = get('CODEX_HOME');
    if (explicit !== undefined) return isAbsolute(explicit) ? path.resolve(explicit) : null;
    const home = get(windows ? 'USERPROFILE' : 'HOME');
    if (home === undefined || !isAbsolute(home)) return null;
    return path.resolve(home, '.codex');
  } catch {
    return null;
  }
}

/** Names of the real subfolders of a folder that match the pattern (links are not followed). */
function folders(parent, pattern) {
  return fs
    .readdirSync(parent, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && pattern.test(entry.name))
    .map((entry) => entry.name);
}

/**
 * Find the session file of one thread by its file name. The thread id must be a plain identifier;
 * exactly one file may match.
 * @param {{codexHome: string, threadId: string}} input
 * @returns {{ok: true, file: string} | {ok: false, reason: string}}
 */
export function findSessionFile(input) {
  try {
    const home = ownField(input, 'codexHome');
    const threadId = ownField(input, 'threadId');
    if (typeof home !== 'string' || home === '') return { ok: false, reason: 'codex home not determined' };
    if (typeof threadId !== 'string' || !THREAD_ID.test(threadId)) return { ok: false, reason: 'thread id is not a plain identifier' };

    const prefix = 'rollout-';
    const suffix = `-${threadId}.jsonl`;
    const sessions = path.join(home, 'sessions');
    const matches = [];
    let years;
    try {
      years = folders(sessions, /^[0-9]{4}$/);
    } catch {
      return { ok: false, reason: 'session file not found' };
    }
    for (const year of years) {
      for (const month of folders(path.join(sessions, year), /^[0-9]{2}$/)) {
        for (const day of folders(path.join(sessions, year, month), /^[0-9]{2}$/)) {
          const dayFolder = path.join(sessions, year, month, day);
          for (const entry of fs.readdirSync(dayFolder, { withFileTypes: true })) {
            const name = entry.name;
            if (entry.isFile() && name.startsWith(prefix) && name.length > prefix.length + suffix.length && name.endsWith(suffix)) {
              matches.push(path.join(dayFolder, name));
            }
          }
        }
      }
    }
    if (matches.length === 0) return { ok: false, reason: 'session file not found' };
    if (matches.length > 1) return { ok: false, reason: 'more than one session file for the thread' };
    return { ok: true, file: matches[0] };
  } catch {
    return { ok: false, reason: 'session folder not readable' };
  }
}

/**
 * The read limits for the files of the run (the program of the tool writes them, with content the
 * guest model controls): the largest file that is accepted, in
 * bytes. Reading stops after at most this many bytes plus one test byte, which shows that the file is
 * larger; a larger file is not kept and not read as evidence. Set from a measurement of the heap a
 * single call needed for the tested forms of a valid file at this limit (README.md, "Amount limits"),
 * not of every possible file, of calls in parallel or of the memory of the process. The session file grows over
 * the rounds of a thread and holds the outputs of the guest's commands, so its limit is the larger
 * one; the answer file holds the final message, which the output (`STDOUT_CAPTURE_LIMIT`, 2 MiB)
 * carries as well. The call path takes one internal binding for tests (`readLimit`), never a call
 * option.
 */
export const SESSION_FILE_LIMIT = 4 * 1024 * 1024;
export const ANSWER_FILE_LIMIT = 2 * 1024 * 1024;

/** The largest limit `readBoundedFile` accepts. */
const LARGEST_READ_LIMIT = SESSION_FILE_LIMIT;

/** The size of one read of a bounded file. */
const READ_CHUNK = 1024 * 1024;

/**
 * Read a file with a limit, before anything is decoded: `{ok: true, bytes}` with at most `limit`
 * bytes; `{ok: false, over: true}` when the file holds more than `limit` bytes; `{ok: false, over:
 * false}` when it cannot be read or the limit is not a whole number from 1 to `SESSION_FILE_LIMIT`.
 * A file whose size is already above the limit is refused before any byte is read; otherwise reading
 * stops after at most `limit + 1` bytes (the one test byte), also when the file grows while it is
 * read, and nothing of a file above the limit is kept.
 * @param {string} file
 * @param {number} limit
 */
export function readBoundedFile(file, limit) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > LARGEST_READ_LIMIT) return { ok: false, over: false };
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    // A shortcut for a file that is already too large; the read below holds the limit by itself,
    // also for a file that grows while it is read.
    if (fs.fstatSync(fd).size > limit) return { ok: false, over: true };
    const chunk = Buffer.allocUnsafe(Math.min(limit + 1, READ_CHUNK));
    const chunks = [];
    let total = 0;
    for (;;) {
      const got = fs.readSync(fd, chunk, 0, Math.min(chunk.length, limit + 1 - total), null);
      if (got === 0) break;
      chunks.push(Buffer.from(chunk.subarray(0, got)));
      total += got;
      if (total > limit) return { ok: false, over: true };
    }
    return { ok: true, bytes: Buffer.concat(chunks, total) };
  } catch {
    return { ok: false, over: false };
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // nothing left to read
      }
    }
  }
}

/** The reason for a source file above the read limit. */
export const OVER_LIMIT_REASON = Object.freeze({
  session: 'session file is larger than the read limit',
  answer: 'answer file is larger than the read limit',
});

/**
 * Find and read the session file of one thread, with the read limit (`limit`, default
 * `SESSION_FILE_LIMIT`). The bytes are decoded strictly as UTF-8; a file that is not valid UTF-8, or
 * that holds more than the limit, is not read as evidence.
 * @param {{codexHome: string, threadId: string, limit?: number}} input
 * @returns {{ok: true, text: string} | {ok: false, reason: string}}
 */
export function readSessionFile(input) {
  const found = findSessionFile(input);
  if (!found.ok) return found;
  const given = ownField(input, 'limit');
  const read = readBoundedFile(found.file, given === undefined ? SESSION_FILE_LIMIT : given);
  if (!read.ok) return { ok: false, reason: read.over ? OVER_LIMIT_REASON.session : 'session file not readable' };
  const bytes = read.bytes;
  const decoded = decodeStrict(bytes);
  if (!decoded.valid) return { ok: false, reason: 'session file is not valid UTF-8' };
  return { ok: true, text: decoded.text };
}

/**
 * Walk the strings of one JSON text that `JSON.parse` has already accepted, in one linear pass and
 * without building its values: `onDuplicate()` (when given) is called for a key that its object
 * already holds (also when spelled with other escapes); `onString(text)` (when given) gets every
 * string, keys included, decoded. A callback that returns true ends the walk with true. A string
 * with an escape is decoded by `JSON.parse` in one step, not character by character.
 * @param {string} text
 * @param {{onDuplicate?: () => boolean, onString?: (value: string) => boolean}} visit
 * @returns {boolean}
 */
export function walkJsonStrings(text, { onDuplicate, onString }) {
  const stack = []; // a Set of the keys seen for an object, null for a list
  let expectKey = false;
  const length = text.length;
  let i = 0;
  while (i < length) {
    const code = text.charCodeAt(i);
    if (code === 0x22) {
      const isKey = expectKey && stack.length > 0 && stack[stack.length - 1] !== null;
      // the extent of the string: an escape skips the character after the backslash
      let escaped = false;
      let j = i + 1;
      while (j < length) {
        const c = text.charCodeAt(j);
        if (c === 0x5c) {
          escaped = true;
          j += 2;
          continue;
        }
        if (c === 0x22) break;
        j += 1;
      }
      const raw = text.slice(i + 1, j);
      i = j + 1;
      // decoded only when needed, and then by the built-in reader in one step (the text was accepted
      // by `JSON.parse` before, so the string is valid)
      const value = isKey || onString !== undefined ? (escaped ? JSON.parse(`"${raw}"`) : raw) : '';
      if (isKey) {
        expectKey = false;
        const seen = stack[stack.length - 1];
        if (seen.has(value) && onDuplicate !== undefined && onDuplicate()) return true;
        seen.add(value);
      }
      if (onString !== undefined && onString(value)) return true;
      continue;
    }
    if (code === 0x7b) {
      stack.push(new Set());
      expectKey = true;
    } else if (code === 0x5b) {
      stack.push(null);
      expectKey = false;
    } else if (code === 0x7d || code === 0x5d) {
      stack.pop();
      expectKey = false;
    } else if (code === 0x2c) {
      expectKey = stack.length > 0 && stack[stack.length - 1] !== null;
    }
    i += 1;
  }
  return false;
}

/** True when an object of the JSON text holds a key twice (also when spelled with escapes). */
export const hasDuplicateKey = (text) => walkJsonStrings(text, { onDuplicate: () => true });

/**
 * Read the lines of a session file that carry evidence. Every non-empty line must be one JSON
 * object without a duplicate key; one that is not makes the file unreadable (the evidence cannot be
 * classified, or it would be read in one of two ways: `JSON.parse` keeps the last of two values).
 * Every line is checked for duplicate keys, not only the evidence lines: a second `type` could hide
 * a line of evidence.
 * @param {string} text content of the session file
 * @returns {{sessionMeta: object[], turnContext: object[], taskComplete: object[], userInput: object[], kinds: string[]} | null}
 *   the `payload` of each line by kind, and the kinds of the evidence lines in file order
 *   (`session_meta`, `turn_context`, `task_complete`, `user_input`: a `response_item` with
 *   `payload.type` `message` and `payload.role` `user`), or null when a line is not JSON or holds a
 *   key twice
 */
export function readSessionLines(text) {
  if (typeof text !== 'string') return null;
  const lines = { sessionMeta: [], turnContext: [], taskComplete: [], userInput: [], kinds: [] };
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line === '') continue;
    let value;
    try {
      value = JSON.parse(line);
    } catch {
      return null;
    }
    if (!isPlainObject(value)) return null;
    if (hasDuplicateKey(line)) return null;
    const type = ownField(value, 'type');
    const payload = ownField(value, 'payload');
    if (!isPlainObject(payload)) continue;
    if (type === 'session_meta') {
      lines.sessionMeta.push(payload);
      lines.kinds.push('session_meta');
    } else if (type === 'turn_context') {
      lines.turnContext.push(payload);
      lines.kinds.push('turn_context');
    } else if (type === 'event_msg' && ownField(payload, 'type') === 'task_complete') {
      lines.taskComplete.push(payload);
      lines.kinds.push('task_complete');
    } else if (type === 'response_item' && ownField(payload, 'type') === 'message' && ownField(payload, 'role') === 'user') {
      lines.userInput.push(payload);
      lines.kinds.push('user_input');
    }
  }
  return lines;
}

/**
 * The section of the round of this run in the session file of its thread (README.md, "Answer and
 * round"). The tool keeps one session file per thread and writes, per round, one `turn_context` and
 * one `task_complete` (measured 2026-11-22). The round of this run is:
 *
 *   fresh thread    the whole file (`priorText` undefined)
 *   resumed thread  what was added after `priorText`, the content of the same file read before the
 *                   start: the file must begin with exactly that text, which is empty or ends with a
 *                   line break
 *
 * The section must hold exactly one `turn_context` and exactly one `task_complete` after it, and the
 * round must lie in the time of this run, as the caller measured it independently of the guest: the
 * `started_at` and `completed_at` of its `task_complete` (whole seconds since the epoch, 2026-11-22)
 * within the wall clock window of the guest process, from the second of the start to the second
 * after its end. A complete round of an earlier run is therefore never the round of this run.
 * Between its `turn_context` and its `task_complete` the round must hold exactly one user entry (a
 * `response_item` message with `role` `user`), with one `input_text` part whose text is exactly the
 * request text this call wrote to stdin (measured 2026-11-22, three live runs, also a resumed
 * round). That text carries the fresh call reference of this call, so the round of another call,
 * also one that overlaps in time with the same request, is never the round of this call. The proof
 * fields of the round come from this section only, never from an earlier round.
 * @param {string} text the session file after the run
 * @param {string|undefined} priorText the session file before the start (resumed thread only)
 * @param {{startedMs: number, endedMs: number}} window the wall clock window of the guest process
 * @param {string} requestText the request text this call wrote to stdin
 * @returns {{ok: true, round: {turnContext: object[], taskComplete: object[]}} | {ok: false, reason: string}}
 */
export function readRound(text, priorText, window, requestText) {
  try {
    // The window is taken over once, field by field, before anything is checked.
    const startedMs = ownField(window, 'startedMs');
    const endedMs = ownField(window, 'endedMs');
    return roundOf(text, priorText, startedMs, endedMs, requestText);
  } catch {
    // a window whose field cannot be read is no window
    return { ok: false, reason: 'the time window of the run is unknown' };
  }
}

/** The body of `readRound`, on the window taken over. */
function roundOf(text, priorText, startedMs, endedMs, requestText) {
  if (typeof text !== 'string') return { ok: false, reason: 'session file not found' };
  let section = text;
  if (priorText !== undefined) {
    if (typeof priorText !== 'string') return { ok: false, reason: 'session file of the earlier rounds unknown' };
    if (priorText !== '' && !priorText.endsWith('\n')) return { ok: false, reason: 'session file of the earlier rounds does not end with a line' };
    if (!text.startsWith(priorText)) return { ok: false, reason: 'session file of the earlier rounds changed during the run' };
    section = text.slice(priorText.length);
  }
  const lines = readSessionLines(section);
  if (lines === null) return { ok: false, reason: 'session file is not readable as lines of JSON' };
  const rounds = lines.kinds.filter((kind) => kind === 'turn_context' || kind === 'task_complete').join(' ');
  if (rounds !== 'turn_context task_complete') return { ok: false, reason: 'the session file does not show one complete round of this run' };
  if (!Number.isFinite(startedMs) || !Number.isFinite(endedMs) || endedMs < startedMs) return { ok: false, reason: 'the time window of the run is unknown' };
  const startedAt = ownField(lines.taskComplete[0], 'started_at');
  const completedAt = ownField(lines.taskComplete[0], 'completed_at');
  if (!Number.isSafeInteger(startedAt) || !Number.isSafeInteger(completedAt)) return { ok: false, reason: 'the round in the session file carries no time' };
  if (startedAt < Math.floor(startedMs / 1000) || completedAt > Math.ceil(endedMs / 1000) || completedAt < startedAt) {
    return { ok: false, reason: 'the round in the session file lies outside the time of this run' };
  }
  // The request of this call: the user entries between the turn context and the task_complete.
  const asked = requestsOfRound(lines);
  if (asked.length !== 1) return { ok: false, reason: 'the round does not carry one request of the user' };
  if (typeof requestText !== 'string' || requestText === '' || asked[0] !== requestText) return { ok: false, reason: 'the request of the round is not the request of this call' };
  return { ok: true, round: { turnContext: lines.turnContext, taskComplete: lines.taskComplete } };
}

/**
 * The texts of the user entries of a round that lie between its `turn_context` and its
 * `task_complete`: one entry is the text of its one `input_text` part, or null for any other form.
 */
function requestsOfRound(lines) {
  const texts = [];
  let user = 0;
  let inside = false;
  for (const kind of lines.kinds) {
    if (kind === 'turn_context') inside = true;
    else if (kind === 'task_complete') inside = false;
    else if (kind === 'user_input') {
      const entry = lines.userInput[user];
      user += 1;
      if (!inside) continue;
      const content = ownField(entry, 'content');
      const part = Array.isArray(content) && content.length === 1 ? content[0] : undefined;
      const text = ownField(part, 'text');
      texts.push(ownField(part, 'type') === 'input_text' && typeof text === 'string' ? text : null);
    }
  }
  return texts;
}
