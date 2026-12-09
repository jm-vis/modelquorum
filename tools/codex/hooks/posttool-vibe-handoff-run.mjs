#!/usr/bin/env node
// Codex hook (`PostToolUse`, matcher `Bash`): runs a Mistral Vibe review that a Codex session handed off
// with `modelquorum ask --handoff`, on the host, and returns the result to Codex as context.
//
// Why: on the measured Windows system Vibe runs its hooks through Git Bash, and MSYS cannot start inside
// the Codex sandbox (`0xC0000022`), so Vibe cannot run from a Codex session. A `PostToolUse` hook with
// the matcher `Bash` runs outside the sandbox (measured 2026-11-30, Codex CLI 0.172.0 and the desktop app). The hook starts exactly one
// fixed command, `modelquorum ask` for the checked Vibe request of one claimed envelope; it is the limit
// of this channel, not a second protection layer for data (the guards of Vibe and the read limit of
// ModelQuorum stay as they are). Windows only; elsewhere it returns at once.
//
// The steps (the event form as measured: `tool_name` `Bash`, the command text in
// `tool_input.command`, the output in `tool_response` as one string without a fixed wrapper):
//
//   1. not Windows: return 0, no output, nothing read
//   2. read the event; an event larger than 1 MiB returns a size warning and starts nothing (before the
//      prefilter); then a prefilter for speed only: `tool_name` is `Bash` and the command text names
//      `--handoff`; otherwise no output
//   3. the output must be exactly one line `handoff: <path>`; the path has the fixed form
//      `.modelquorum-handoff/handoff-<24 hex>/envelope.json` below the working folder of the event, and
//      the envelope is a file, not a link
//   4. claim the envelope by an atomic rename to `envelope.claimed.json`; only the process whose rename
//      succeeded owns it (a missing envelope: "already claimed" or "envelope missing", no start, nothing
//      removed)
//   5. check the claimed envelope: closed field list, format 1 or 2, the request with the strict reader
//      of the entry for tool `vibe`, the root rule of the handoff, model, thinking level, turn and time
//      limit, and in format 2 the origin record of the handing session (`checkOriginRecord`)
//   6. write the request as `request.json` in the same folder (through `.tmp` and a rename)
//   7. start `node <repository>/scripts/modelquorum.mjs ask ... --json` without a shell, every option once;
//      with an origin record also `--origin-record <the record as JSON>`, unchanged (the `ask` started
//      here marks its source with `handoff:` and reads its own device id); without one, `ask` determines
//      the origin in this process as usual. No id of the hook event is compared with the record.
//   8. read the JSON object of `ask`
//   9. print `{"hookSpecificOutput":{"hookEventName":"PostToolUse","additionalContext":"..."}}` with
//      fields this hook formats itself; never a text of the guest (that stays in `answer.md`)
//  10. the owner removes the claimed envelope and `request.json`; `answer.md` stays only when `ask`
//      wrote it completely (`answer_file` `written`), any other answer file is removed
//  11. the exit code is always 0
//
// The process environment is handed to `ask` as it is and is never printed or written.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FINDING_LEVELS, RESERVED_KEYS, VERDICT_REQUEST_STATES } from '../../../protocol/contract.mjs';
import { parseStrictJson } from '../../../protocol/strict-json.mjs';
import { ENVELOPE_FIELDS, ENVELOPE_READ_VERSIONS, HANDOFF_FILES, HANDOFF_FOLDER, HANDOFF_MAX_TIMEOUT_MS, handoffRootRefusal, readRequestBytes } from '../../../scripts/ask.mjs';
import { checkOriginRecord } from '../../../scripts/origin.mjs';
import { isPlainObject, ownField } from '../../shared/objects.mjs';
import { isModelName, isThinkingLevel } from '../../vibe/recipe.mjs';

/** The largest event read from stdin, in bytes; one byte more is a refusal. */
export const MAX_EVENT_BYTES = 1024 * 1024;

/** The largest envelope read, in bytes (a request of 262144 bytes is about 349600 in base64). */
export const MAX_ENVELOPE_BYTES = 512 * 1024;

/** The largest output of `ask` kept, in bytes; a longer output is no result. */
export const MAX_ASK_OUTPUT_BYTES = 8 * 1024 * 1024;

/** Time on top of the limit of `ask` before the hook ends the process (540 s plus 30 s stay below the 600 s of the hook entry). */
export const GRACE_MS = 30000;

/** The largest request of an envelope, in bytes (the limit of the protocol). */
const MAX_REQUEST_BYTES = 262144;

/** The prefix of the one output line of `ask --handoff`. */
export const HANDOFF_PREFIX = 'handoff: ';

/** The path of the line: the handoff folder, one separator kind, the folder of the handoff, the envelope. */
const HANDOFF_PATH = /^\.modelquorum-handoff([/\\])(handoff-[0-9a-f]{24})\1envelope\.json$/;

/** Canonical base64: groups of four, padding only at the end. */
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/** The forms of the values in the context. */
const DATE_TIME = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$/;
const MODEL_FORM = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,127}$/;
const VERSION_FORM = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/;

/** The text for a value that does not pass its form. */
export const NOT_REPORTED = 'not reported';

/** The fixed messages of the hook. None of them carries a value of the event, the envelope or the guest. */
export const MESSAGES = Object.freeze({
  eventTooLarge: 'event larger than 1 MiB, nothing run',
  workingFolder: 'working folder of the event missing or not absolute, nothing run',
  outputForm: 'the command output is not exactly one line "handoff: <path>", nothing run',
  pathForm: 'the handoff path is not .modelquorum-handoff/handoff-<24 hex>/envelope.json, nothing run',
  notAFile: 'the envelope is a link or not a file, nothing run',
  lookFailed: 'the envelope cannot be looked at, nothing run',
  alreadyClaimed: 'envelope already claimed, nothing run, nothing removed',
  missing: 'envelope missing, nothing run',
  claimFailed: 'envelope could not be claimed, nothing run',
  invalid: 'envelope invalid, nothing run',
  unknownField: 'unknown envelope field, nothing run',
  requestWrite: 'request copy could not be written, nothing run',
  startFailed: 'modelquorum ask could not be started',
  timedOut: 'modelquorum ask did not end in time and was ended',
  noResult: 'modelquorum ask gave no result (usage error or failure)',
});

/** The message of a field of the envelope; `field` is always one of `ENVELOPE_FIELDS`. */
export const fieldMessage = (field) => `envelope refused: ${field}, nothing run`;

/** The entry of the repository: three folders up from the folder of the hook file, then `scripts/modelquorum.mjs`. */
export function entryOf(hookFile = fileURLToPath(import.meta.url)) {
  return path.resolve(path.dirname(hookFile), '..', '..', '..', 'scripts', 'modelquorum.mjs');
}

/** The output of the hook for a context text. */
export const contextOutput = (text) => JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: text } });

const HEAD = 'ModelQuorum handoff (Mistral Vibe on the host)';
const refusal = (message) => contextOutput(`${HEAD}: ${message}`);

/** The event as an object, or undefined for an empty, unreadable or non-object event. */
function eventOf(bytes) {
  if (bytes.length === 0) return undefined;
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return undefined;
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  return isPlainObject(value) ? value : undefined;
}

/**
 * The relative path of the one handoff line of the command output, or undefined. The text is one line
 * `handoff: <path>`, without a line ending, or with one LF or one CRLF at the end; anything else (no
 * such line, two lines, text before or after, a leading space, an empty path) is undefined.
 */
export function handoffLineOf(output) {
  let body = output;
  if (body.endsWith('\r\n')) body = body.slice(0, -2);
  else if (body.endsWith('\n')) body = body.slice(0, -1);
  if (/[\r\n]/.test(body) || !body.startsWith(HANDOFF_PREFIX)) return undefined;
  const relative = body.slice(HANDOFF_PREFIX.length);
  return relative === '' ? undefined : relative;
}

/** `{id}` of a handoff path of the fixed form, or undefined (NUL, a soft hyphen, `..`, an absolute path, a drive, mixed separators, another name). */
export function handoffIdOf(relative) {
  if (relative.includes('\0') || relative.includes('\u00AD')) return undefined;
  const match = HANDOFF_PATH.exec(relative);
  return match === null ? undefined : match[2];
}

/**
 * The check of a claimed envelope (step 5). `bytes` its bytes, `cwd` the working folder of the event.
 * Returns `{ok: true, request, root, model, thinking, maxTurns, timeoutMs, origin}` (`request` the bytes
 * of the request, `origin` the checked origin record or undefined) or `{ok: false, message}` with a
 * fixed message. Never throws.
 */
export function checkEnvelope(bytes, cwd) {
  try {
    if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return { ok: false, message: MESSAGES.invalid };
    let text;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      return { ok: false, message: MESSAGES.invalid };
    }
    let value;
    try {
      value = parseStrictJson(text, RESERVED_KEYS);
    } catch {
      return { ok: false, message: MESSAGES.invalid };
    }
    if (!isPlainObject(value)) return { ok: false, message: MESSAGES.invalid };
    for (const key of Object.keys(value)) {
      if (!ENVELOPE_FIELDS.includes(key)) return { ok: false, message: MESSAGES.unknownField };
    }
    const refuse = (field) => ({ ok: false, message: fieldMessage(field) });
    const field = (name) => ownField(value, name);

    const version = field('format_version');
    if (!ENVELOPE_READ_VERSIONS.includes(version)) return refuse('format_version');

    const encoded = field('request_base64');
    if (typeof encoded !== 'string' || encoded === '' || !BASE64.test(encoded)) return refuse('request_base64');
    const request = Buffer.from(encoded, 'base64');
    if (request.length === 0 || request.length > MAX_REQUEST_BYTES || request.toString('base64') !== encoded) return refuse('request_base64');
    const read = readRequestBytes(request);
    // A plain_question request is never handed off (`ask --handoff` refuses it as well).
    if (!read.ok || read.tool !== 'vibe' || read.type === 'plain_question') return refuse('request_base64');

    const root = field('root');
    if (typeof root !== 'string' || root === '' || !path.isAbsolute(root) || path.resolve(root) !== root) return refuse('root');
    if (handoffRootRefusal(cwd, root) !== null) return refuse('root');

    const model = field('model');
    if (!isModelName(model)) return refuse('model');

    const maxTurns = field('max_turns');
    if (!Number.isSafeInteger(maxTurns) || maxTurns < 1) return refuse('max_turns');

    const timeoutMs = field('timeout_ms');
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > HANDOFF_MAX_TIMEOUT_MS) return refuse('timeout_ms');

    const thinking = field('thinking');
    if (Object.hasOwn(value, 'thinking') && !isThinkingLevel(thinking)) return refuse('thinking');

    // The origin record: only in format 2, optional there, checked by the rules of `ask`.
    let origin;
    if (Object.hasOwn(value, 'origin')) {
      if (version !== 2) return refuse('origin');
      origin = checkOriginRecord(field('origin'));
      if (origin === null) return refuse('origin');
    }

    return { ok: true, request, root, model, thinking, maxTurns, timeoutMs, origin };
  } catch {
    return { ok: false, message: MESSAGES.invalid };
  }
}

/**
 * The argument list of the one fixed command (step 7): every option exactly once, only from the checked
 * envelope; `--origin-record` with the checked origin record as JSON, only when the envelope has one.
 */
export function askArguments({ entry, requestFile, root, answerFile, model, thinking, maxTurns, timeoutMs, origin }) {
  return [
    entry,
    'ask',
    '--request', requestFile,
    '--root', root,
    '--answer', answerFile,
    '--json',
    '--model', model,
    ...(thinking === undefined ? [] : ['--thinking', thinking]),
    '--max-turns', String(maxTurns),
    '--timeout-ms', String(timeoutMs),
    ...(origin === undefined ? [] : ['--origin-record', JSON.stringify(origin)]),
  ];
}

/**
 * The default start of `ask`: `command` with `args`, no shell, in `cwd`, stdout kept up to
 * `MAX_ASK_OUTPUT_BYTES`, stderr not read; ended after `timeoutMs`. Resolves to `{started, timedOut,
 * exitCode, stdout}` (`stdout` null when it was cut). Never rejects.
 */
export function startAskProcess({ command, args, cwd, timeoutMs }) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, args, { cwd, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      resolve({ started: false, timedOut: false, exitCode: null, stdout: null });
      return;
    }
    const parts = [];
    let size = 0;
    let cut = false;
    let timedOut = false;
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill();
      } catch {
        // already gone
      }
    }, timeoutMs);
    child.stdout.on('data', (chunk) => {
      if (cut) return;
      size += chunk.length;
      if (size > MAX_ASK_OUTPUT_BYTES) {
        cut = true;
        return;
      }
      parts.push(chunk);
    });
    child.on('error', () => finish({ started: false, timedOut: false, exitCode: null, stdout: null }));
    child.on('close', (code) => {
      let stdout = null;
      if (!cut) {
        try {
          stdout = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts));
        } catch {
          stdout = null;
        }
      }
      finish({ started: true, timedOut, exitCode: Number.isInteger(code) ? code : null, stdout });
    });
  });
}

/** The value of key `key` of the block `run` when its state is `observed` and the value passes `valid`; otherwise `NOT_REPORTED`. */
function observed(run, key, valid) {
  const entry = ownField(run, key);
  if (ownField(entry, 'state') !== 'observed') return NOT_REPORTED;
  const value = ownField(entry, 'value');
  return valid(value) ? String(value) : NOT_REPORTED;
}

const count = (value) => Number.isSafeInteger(value) && value >= 0;

/**
 * The context of a run (steps 8 and 9): only fields this hook formats, each value checked for its type
 * and its characters. `result` is what `startAsk` returned, `relativeAnswer` the relative path of the
 * answer file (named only for `answer_file` `written`). Returns `{text, answerWritten}`.
 */
export function runContext(result, relativeAnswer) {
  if (result.started !== true) return { text: `${HEAD}: ${MESSAGES.startFailed}`, answerWritten: false };
  if (result.timedOut === true) return { text: `${HEAD}: ${MESSAGES.timedOut}`, answerWritten: false };
  const exitCode = Number.isSafeInteger(result.exitCode) ? String(result.exitCode) : NOT_REPORTED;
  let value;
  try {
    value = typeof result.stdout === 'string' ? JSON.parse(result.stdout) : undefined;
  } catch {
    value = undefined;
  }
  const state = ownField(value, 'state');
  // The five states of the request types with a verdict: the hook never runs a plain_question request.
  if (!isPlainObject(value) || typeof state !== 'string' || !Object.hasOwn(VERDICT_REQUEST_STATES, state)) {
    return { text: `${HEAD}: ${MESSAGES.noResult}; exit code ${exitCode}`, answerWritten: false };
  }
  const verdictInput = ownField(value, 'verdict');
  const verdict = verdictInput === 'APPROVED' || verdictInput === 'REVISE' ? verdictInput : 'none';
  // The rule of `ask` (README.md, "Output (format 7)"): `session_id` carries a value exactly when `ask`
  // accepted the proof record for this run.
  const session = ownField(value, 'session_id');
  const accepted = typeof session === 'string' && session !== '';
  let findings = NOT_REPORTED;
  const items = ownField(ownField(value, 'findings'), 'items');
  if ((state === 'approved' || state === 'revise') && Array.isArray(items)) {
    findings = FINDING_LEVELS.map((level) => `${level} ${items.filter((item) => ownField(item, 'level') === level).length}`).join(', ');
  }
  const answerWritten = ownField(value, 'answer_file') === 'written';
  const run = ownField(value, 'run');
  const version = ownField(ownField(value, 'proof'), 'version');
  const statistics = [
    `started_at ${observed(run, 'started_at', (v) => typeof v === 'string' && DATE_TIME.test(v))}`,
    `model ${observed(run, 'model_reported', (v) => typeof v === 'string' && MODEL_FORM.test(v))}`,
    `thinking_requested ${observed(run, 'thinking_requested', isThinkingLevel)}`,
    `thinking_effective ${observed(run, 'thinking_effective', isThinkingLevel)}`,
    `call_duration_ms ${observed(run, 'call_duration_ms', count)}`,
    `input_tokens ${observed(run, 'input_tokens', count)}`,
    `output_tokens ${observed(run, 'output_tokens', count)}`,
    `cached_input_tokens ${observed(run, 'cached_input_tokens', count)}`,
    `tool_version ${accepted && typeof version === 'string' && VERSION_FORM.test(version) ? version : NOT_REPORTED}`,
  ];
  const lines = [
    HEAD,
    `state: ${state}`,
    `verdict: ${verdict}`,
    `exit code: ${exitCode}`,
    `proof: ${accepted ? 'accepted' : 'not accepted'}`,
    `findings: ${findings}`,
    ...(answerWritten ? [`answer file: ${relativeAnswer}`] : []),
    `statistics: ${statistics.join('; ')}`,
  ];
  return { text: lines.join('\n'), answerWritten };
}

/** Remove a file; a missing file is no error. */
function removeFile(file) {
  try {
    fs.unlinkSync(file);
  } catch {
    // not there, or left behind: nothing more to do here
  }
}

/** Write `bytes` to `file` through `file.tmp` and a rename; the own `.tmp` is removed on a failure. Returns true when written. */
function writeThrough(file, bytes, write) {
  const temporary = `${file}.tmp`;
  let fd;
  try {
    fd = fs.openSync(temporary, 'wx');
    if (write(fd, bytes) !== bytes.length) throw new Error('short write');
    const closing = fd;
    fd = undefined;
    fs.closeSync(closing);
    fs.renameSync(temporary, file);
    return true;
  } catch {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // gone either way
      }
    }
    removeFile(temporary);
    return false;
  }
}

/**
 * The hook as a function. `input` is the bytes of the event (`MAX_EVENT_BYTES + 1` at most are read by
 * the entry). Returns the text for stdout (`''` for no output). Never throws.
 * @param {{input: Uint8Array, platform?: string, startAsk?: Function, entry?: string, graceMs?: number,
 *   requestWrite?: Function}} options
 *   `startAsk`: the start of `ask` (default `startAskProcess`; a test binds its own); `entry`: the entry
 *   of the repository (default `entryOf()`); `graceMs`: time on top of the limit of `ask` (default
 *   `GRACE_MS`); `requestWrite`: the write of `request.json` (default `fs.writeSync`)
 */
export async function runHandoffHook({ input, platform = process.platform, startAsk = startAskProcess, entry = entryOf(), graceMs = GRACE_MS, requestWrite = fs.writeSync }) {
  try {
    if (platform !== 'win32') return '';
    if (!(input instanceof Uint8Array)) return '';
    if (input.length > MAX_EVENT_BYTES) return refusal(MESSAGES.eventTooLarge);
    const event = eventOf(input);
    if (event === undefined) return '';
    if (ownField(event, 'tool_name') !== 'Bash') return '';
    const command = ownField(ownField(event, 'tool_input'), 'command');
    if (typeof command !== 'string' || !command.includes('--handoff')) return '';
    const output = ownField(event, 'tool_response');
    if (typeof output !== 'string') return '';

    const cwd = ownField(event, 'cwd');
    if (typeof cwd !== 'string' || cwd === '' || !path.isAbsolute(cwd)) return refusal(MESSAGES.workingFolder);
    const relative = handoffLineOf(output);
    if (relative === undefined) return refusal(MESSAGES.outputForm);
    const id = handoffIdOf(relative);
    if (id === undefined) return refusal(MESSAGES.pathForm);

    const folder = path.join(path.resolve(cwd), HANDOFF_FOLDER, id);
    const files = Object.fromEntries(Object.entries(HANDOFF_FILES).map(([key, name]) => [key, path.join(folder, name)]));
    const claimedOrMissing = () => {
      try {
        fs.lstatSync(files.claimed);
        return refusal(MESSAGES.alreadyClaimed);
      } catch {
        return refusal(MESSAGES.missing);
      }
    };

    // Step 3: the envelope is a file of its own, not a link.
    try {
      const info = fs.lstatSync(files.envelope);
      if (info.isSymbolicLink() || !info.isFile()) return refusal(MESSAGES.notAFile);
    } catch (error) {
      if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return claimedOrMissing();
      return refusal(MESSAGES.lookFailed);
    }

    // Step 4: the claim. From here on this process owns the folder and cleans it up on every way out.
    try {
      fs.renameSync(files.envelope, files.claimed);
    } catch (error) {
      if (error && error.code === 'ENOENT') return claimedOrMissing();
      return refusal(MESSAGES.claimFailed);
    }

    let keepAnswer = false;
    try {
      // Step 5: the content.
      let bytes;
      try {
        const info = fs.lstatSync(files.claimed);
        if (!info.isFile() || info.size > MAX_ENVELOPE_BYTES) return refusal(MESSAGES.invalid);
        bytes = fs.readFileSync(files.claimed);
      } catch {
        return refusal(MESSAGES.invalid);
      }
      if (bytes.length > MAX_ENVELOPE_BYTES) return refusal(MESSAGES.invalid);
      const checked = checkEnvelope(bytes, path.resolve(cwd));
      if (!checked.ok) return refusal(checked.message);

      // Step 6: the request copy.
      if (!writeThrough(files.request, checked.request, requestWrite)) return refusal(MESSAGES.requestWrite);

      // Step 7: the one fixed command; the time limit once more against the largest one.
      if (checked.timeoutMs > HANDOFF_MAX_TIMEOUT_MS) return refusal(fieldMessage('timeout_ms'));
      const args = askArguments({ entry, requestFile: files.request, root: checked.root, answerFile: files.answer, model: checked.model, thinking: checked.thinking, maxTurns: checked.maxTurns, timeoutMs: checked.timeoutMs, origin: checked.origin });
      let result;
      try {
        result = await startAsk({ command: process.execPath, args, cwd: path.resolve(cwd), timeoutMs: checked.timeoutMs + graceMs });
      } catch {
        result = { started: false };
      }

      // Steps 8 and 9.
      const relativeAnswer = `${HANDOFF_FOLDER}/${id}/${HANDOFF_FILES.answer}`;
      const context = runContext(isPlainObject(result) ? result : { started: false }, relativeAnswer);
      keepAnswer = context.answerWritten;
      return contextOutput(context.text);
    } finally {
      // Step 10: only the owner gets here.
      removeFile(files.claimed);
      removeFile(`${files.request}.tmp`);
      removeFile(files.request);
      if (!keepAnswer) removeFile(files.answer);
      try {
        fs.rmdirSync(folder);
      } catch {
        // not empty (the answer stays) or gone
      }
    }
  } catch {
    return '';
  }
}

/**
 * Read `stream` (stdin by default) and keep at most `limit + 1` bytes; the part of a chunk past that is never
 * kept (a cut chunk is copied, so no view holds its whole memory until the end).
 */
export async function readInput(limit, stream = process.stdin) {
  const parts = [];
  let size = 0;
  for await (const chunk of stream) {
    const kept = chunk.subarray(0, limit + 1 - size);
    parts.push(kept.length === chunk.length ? chunk : Buffer.from(kept));
    size += kept.length;
    if (size > limit) break;
  }
  return Buffer.concat(parts);
}

/** The entry when Codex starts this file. Step 1 comes before stdin is read. */
async function main() {
  try {
    if (process.platform === 'win32') {
      const output = await runHandoffHook({ input: await readInput(MAX_EVENT_BYTES) });
      if (output !== '') process.stdout.write(output);
    }
  } catch {
    // step 11: always 0
  }
  process.exitCode = 0;
}

/** True when this file is the program Node was started with (on Windows the letter case of the path does not count). */
export function isMainModule(argv1, moduleUrl = import.meta.url) {
  if (typeof argv1 !== 'string' || argv1 === '') return false;
  const fold = (text) => (process.platform === 'win32' ? text.toLowerCase() : text);
  return fold(path.resolve(argv1)) === fold(fileURLToPath(moduleUrl));
}

if (isMainModule(process.argv[1])) await main();
