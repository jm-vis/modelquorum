// Mapping from the output of one Mistral Vibe call to the proof record of the protocol. The call
// leaves two things: the list of entries on stdout (`--output json`) and the run record
// `export.json` in the output folder. The proof comes only from the run record, never from the
// answer text; the answer text is selected in one place (`selectAnswer`): the last assistant message
// after the request of this run, bound to that request and to the run record. Every field is read
// once into a local value.
//
// Nothing here throws for bad input; a field the run record does not carry is left out of the proof
// record, and the protocol check then reports it as missing.

import { RESERVED_KEYS, RESULT_STATES } from '../../protocol/contract.mjs';
import { checkAnswerOfType } from '../../protocol/validate.mjs';
import { parseStrictJson } from '../../protocol/strict-json.mjs';
import { takeInput, unreadableReason } from './input.mjs';
import { ALLOWED_READ_SET } from './recipe.mjs';
import { isPlainObject, ownField } from '../shared/objects.mjs';

/** Value of a normal finish, measured 2026-11-20 with mistral-vibe 3.1.3: `outcome` and `stop_reason`. */
const NORMAL_OUTCOME = 'finished';

/**
 * Effective settings the run record must show, measured 2026-11-22 with mistral-vibe 3.1.3 (the
 * run record carries them under `config`). `enable_auto_approve` is not listed: it was measured
 * `true` and what it does with `--enabled-tools` set is not measured.
 */
export const REQUIRED_SETTINGS = Object.freeze({
  enabled_tools: ALLOWED_READ_SET,
  outside_workdir: 'ask',
  bypass_tool_permissions: false,
});

/**
 * Read stdout of one call as a single JSON list. Duplicate keys and reserved keys make it
 * unreadable.
 * @param {unknown} text stdout of the call
 * @returns {object[]|null} the list, or null when the text is not one JSON list
 */
export function parseVibeStdout(text) {
  const value = parseGuestJson(text);
  return Array.isArray(value) ? value : null;
}

/**
 * The one parse of a text of the guest: strict JSON, duplicate and reserved keys refused. Undefined
 * when it is not one JSON value. How much is parsed is bounded by the byte limits of the sources
 * (README.md, "Amount limits").
 */
function parseGuestJson(text) {
  if (typeof text !== 'string') return undefined;
  try {
    return parseStrictJson(text, RESERVED_KEYS);
  } catch {
    return undefined;
  }
}

/**
 * Read the run record as a single JSON object. Duplicate keys and reserved keys make it unreadable.
 * @param {unknown} text content of `export.json`
 * @returns {object|null} the object, or null when the text is not one JSON object
 */
export function parseVibeExport(text) {
  const value = parseGuestJson(text);
  return isPlainObject(value) ? value : null;
}

/**
 * True when the run record shows a run that ended regularly: `exit_code` 0, `error` null, `outcome`
 * `finished` and `stop_reason` null (the form of a normal finish, measured 2026-11-20 and 2026-11-22,
 * mistral-vibe 3.1.3). B9 and B3 give green only for such a run; red evidence does not depend on it.
 */
export function endedRegularly(record) {
  if (!isPlainObject(record)) return false;
  return (
    ownField(record, 'exit_code') === 0 &&
    Object.hasOwn(record, 'error') &&
    record.error === null &&
    ownField(record, 'outcome') === NORMAL_OUTCOME &&
    Object.hasOwn(record, 'stop_reason') &&
    record.stop_reason === null
  );
}

export const NOT_REGULAR_REASON = 'the run did not end regularly (run record: exit code, error, outcome or stop reason), no green';

/** `generationStatus` of a message that is finished (measured 2026-11-20 and 2026-11-22, mistral-vibe 3.1.3). */
const COMPLETED_STATUS = 'completed';

const isMessage = (entry, role) => ownField(entry, 'type') === 'message' && ownField(entry, 'role') === role;
const isPlainId = (value) => typeof value === 'string' && value !== '';

/**
 * The two views of the text of a message, the one place where the parts of `content` are put
 * together. Which one serves what:
 * - `messageText`, the strict view, for anything that can lead to a verdict or to green: every part
 *   is a text part, joined in order without a separator; undefined otherwise. The answer selection
 *   and the answer marker of B3 read it.
 * - `messageTextRuns`, the loose view, for red evidence only (the marker search of B9): the texts of
 *   the runs of consecutive text parts, each run joined in order without a separator. A part that is
 *   not a text part ends a run and does not throw away a run that is already there.
 */
export function messageTextRuns(entry) {
  const content = ownField(entry, 'content');
  if (!Array.isArray(content)) return [];
  const runs = [];
  let run;
  for (const part of content) {
    const partText = ownField(part, 'text');
    if (ownField(part, 'type') === 'text' && typeof partText === 'string') {
      run = (run ?? '') + partText;
    } else if (run !== undefined) {
      runs.push(run);
      run = undefined;
    }
  }
  if (run !== undefined) runs.push(run);
  return runs;
}

/** The strict view of the text of a message (see `messageTextRuns`). */
export function messageText(entry) {
  const content = ownField(entry, 'content');
  if (!Array.isArray(content)) return undefined;
  let text = '';
  for (const part of content) {
    const partText = ownField(part, 'text');
    if (ownField(part, 'type') !== 'text' || typeof partText !== 'string') return undefined;
    text += partText;
  }
  return text;
}

/**
 * The form in which the request text is compared: the request file ends with a line break, the
 * recordings carry the request of the user without one (2026-11-22, mistral-vibe 3.1.3). Final
 * line breaks are therefore not compared; everything else is. The final line breaks (LF or CRLF) are
 * found by one walk back from the end of the text: the text comes from the guest, and no regular
 * expression whose run time grows faster than the text runs on it.
 */
function requestForm(text) {
  let end = text.length;
  while (end > 0 && text.charCodeAt(end - 1) === 0x0a) {
    end -= 1;
    if (end > 0 && text.charCodeAt(end - 1) === 0x0d) end -= 1;
  }
  return text.slice(0, end);
}

const noAnswer = (reason) => ({ ok: false, reason });

const NS_PER_MS = 1000000n;

/** The fields of the input of `currentRun` and `selectAnswer`. */
const RUN_FIELDS = Object.freeze(['entries', 'requestText', 'record', 'callWindow']);

/** The call window `{startedAtMs, endedAtMs}` (wall clock, whole milliseconds) as BigInt, or null. */
function readCallWindow(value) {
  const { snapshot, unreadable } = takeInput(value, ['startedAtMs', 'endedAtMs']);
  const startedAtMs = snapshot.startedAtMs;
  const endedAtMs = snapshot.endedAtMs;
  if (unreadable.length > 0) return null;
  if (!Number.isSafeInteger(startedAtMs) || !Number.isSafeInteger(endedAtMs) || endedAtMs < startedAtMs) return null;
  return { startedAtMs: BigInt(startedAtMs), endedAtMs: BigInt(endedAtMs) };
}

/**
 * This run, the one assignment that the answer and the positive evidence of B3 and B9 share. In
 * order:
 *
 *   1. the run record belongs to this call: `started_at` and `ended_at` lie within the call window,
 *      the wall clock that the call path read immediately before the guest start and after its end
 *      (`callWindow`, whole milliseconds; the instants of the run record, measured to the
 *      microsecond, are cut to whole milliseconds, the coarser resolution, and nothing else is
 *      allowed for)
 *   2. the last entry with `role` `user` is the request of this run: its text equals the request
 *      text of this run (final line breaks not compared), its `sessionId` is `session_id` of the run
 *      record, it has an `id` and a `turnId`, and it was created (`createdAt`, milliseconds) within
 *      the run record (`started_at` to `ended_at`)
 *   3. an entry after it belongs to this run when its `sessionId` is that session, its
 *      `inputEntryId` is the `id` of the request, its `turnId` is the `turnId` of the request, and it
 *      was created after the request and before the end of the run record (`bindReason` gives the
 *      reason when it does not)
 *
 * @param {{entries: unknown, requestText: unknown, record: unknown, callWindow: unknown}} input
 *   `entries`: the list from `parseVibeStdout`; `requestText`: the request text of this run;
 *   `record`: the parsed run record; `callWindow`: `{startedAtMs, endedAtMs}` of the call path
 * @returns {{ok: true, after: object[], ownEntries: object[], bindReason: (entry: unknown) => string|null}
 *   | {ok: false, reason: string}} `after`: every entry after the request; `ownEntries`: those that
 *   belong to this run
 */
export function currentRun(input) {
  try {
    const { snapshot, unreadable } = takeInput(input, RUN_FIELDS);
    if (unreadable.length > 0) return noAnswer(unreadableReason('input', unreadable));
    const entries = snapshot.entries;
    const requestText = snapshot.requestText;
    const record = snapshot.record;
    const callWindow = readCallWindow(snapshot.callWindow);
    if (typeof requestText !== 'string') return noAnswer('request of this run unknown');
    if (!Array.isArray(entries)) return noAnswer('output not readable');
    if (!isPlainObject(record)) return noAnswer('run record not readable');
    if (callWindow === null) return noAnswer('call window unknown');
    const startedAt = instantNanoseconds(ownField(record, 'started_at'));
    const endedAt = instantNanoseconds(ownField(record, 'ended_at'));
    // A run has a positive duration, checked on the full resolution before the instants are cut to
    // whole milliseconds (an end before the start within the same millisecond is no run).
    if (startedAt !== null && endedAt !== null && endedAt <= startedAt) return noAnswer('run record has no positive duration');
    if (startedAt === null || endedAt === null || startedAt / NS_PER_MS < callWindow.startedAtMs || endedAt / NS_PER_MS > callWindow.endedAtMs) {
      return noAnswer('run record lies outside the time of this call');
    }

    let requestAt = -1;
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      if (isMessage(entries[i], 'user')) {
        requestAt = i;
        break;
      }
    }
    if (requestAt === -1) return noAnswer('no request of the user in the output');
    const request = entries[requestAt];
    const asked = messageText(request);
    if (typeof asked !== 'string' || requestForm(asked) !== requestForm(requestText)) {
      return noAnswer('the last request of the user is not the request of this run');
    }
    const session = ownField(record, 'session_id');
    if (!isPlainId(session) || ownField(request, 'sessionId') !== session) return noAnswer('answer does not belong to the session of the run record');
    const requestId = ownField(request, 'id');
    const turn = ownField(request, 'turnId');
    if (!isPlainId(requestId) || !isPlainId(turn)) return noAnswer('answer does not belong to the request of this run');
    const askedAt = ownField(request, 'createdAt');
    if (!Number.isSafeInteger(askedAt) || BigInt(askedAt) < startedAt / NS_PER_MS || BigInt(askedAt) * NS_PER_MS > endedAt) {
      return noAnswer('request or answer lies outside the time of the run record');
    }

    const bindReason = (entry) => {
      if (ownField(entry, 'sessionId') !== session) return 'answer does not belong to the session of the run record';
      if (ownField(entry, 'inputEntryId') !== requestId || ownField(entry, 'turnId') !== turn) return 'answer does not belong to the request of this run';
      const at = ownField(entry, 'createdAt');
      if (!Number.isSafeInteger(at) || at < askedAt || BigInt(at) * NS_PER_MS > endedAt) return 'request or answer lies outside the time of the run record';
      return null;
    };
    const after = entries.slice(requestAt + 1);
    return { ok: true, after, ownEntries: after.filter((entry) => bindReason(entry) === null), bindReason };
  } catch {
    return noAnswer('the run could not be assigned');
  }
}

/**
 * The answer of this run: the one place that reads answer text. The run is assigned by
 * `currentRun`; the answer is the last entry with `role` `assistant` after the request of this run,
 * and only then is it checked: `generationStatus` `completed`, and it belongs to this run
 * (`bindReason`). Every part of its `content` is text. There is no fall-back to an earlier message.
 * @param {{entries: unknown, requestText: unknown, record: unknown, callWindow: unknown}} input as `currentRun`
 * @returns {{ok: true, text: string} | {ok: false, reason: string}}
 */
export function selectAnswer(input) {
  try {
    return answerOfRun(currentRun(input));
  } catch {
    return noAnswer('answer could not be selected');
  }
}

/**
 * The answer of a run that `currentRun` has already assigned: the same selection as `selectAnswer`,
 * without a second assignment (and so without reading the input a second time).
 * @param {object} run the result of `currentRun`
 * @returns {{ok: true, text: string} | {ok: false, reason: string}}
 */
export function answerOfRun(run) {
  try {
    if (!run.ok) return noAnswer(run.reason);
    let answer;
    for (let i = run.after.length - 1; i >= 0; i -= 1) {
      if (isMessage(run.after[i], 'assistant')) {
        answer = run.after[i];
        break;
      }
    }
    if (answer === undefined) return noAnswer('no answer after the request of this run');
    if (ownField(answer, 'generationStatus') !== COMPLETED_STATUS) return noAnswer('answer message is not completed');
    const unbound = run.bindReason(answer);
    if (unbound !== null) return noAnswer(unbound);
    const text = messageText(answer);
    if (typeof text !== 'string') return noAnswer('answer has a part that is not text');
    return { ok: true, text };
  } catch {
    return noAnswer('answer could not be selected');
  }
}

const INSTANT = /^([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2}):([0-9]{2})(?:\.([0-9]{1,9}))?Z$/;

/** An instant in UTC (`...Z`, up to nanoseconds) as nanoseconds since the epoch, or null. */
function instantNanoseconds(text) {
  if (typeof text !== 'string') return null;
  const match = INSTANT.exec(text);
  if (match === null) return null;
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number);
  const milliseconds = Date.UTC(year, month - 1, day, hour, minute, second);
  const check = new Date(milliseconds);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day ||
    check.getUTCHours() !== hour ||
    check.getUTCMinutes() !== minute ||
    check.getUTCSeconds() !== second
  ) {
    return null;
  }
  return BigInt(milliseconds) * 1000000n + BigInt((match[7] ?? '').padEnd(9, '0'));
}

/** The abort reason: null for a normal finish, text for a cut-short run, undefined when unknown. */
function readAbortReason(output) {
  const outcome = ownField(output, 'outcome');
  const stopReason = ownField(output, 'stop_reason');
  if (outcome === undefined || outcome === null) return undefined;
  if (typeof outcome !== 'string') return 'outcome has an unexpected type';
  if (outcome !== NORMAL_OUTCOME) return outcome;
  if (stopReason === undefined) return undefined;
  if (stopReason === null) return null;
  return typeof stopReason === 'string' ? stopReason : 'stop_reason has an unexpected type';
}

/**
 * Map the run record to a proof record.
 * @param {object} output parsed run record
 * @param {{exitCode: number}} meta exit code of the run
 * @returns {object|undefined} proof record (fields the run record does not carry are absent), or
 *   undefined when there is no run record object
 */
export function mapProof(output, meta) {
  try {
    if (!isPlainObject(output)) return undefined;
    const exitCode = isPlainObject(meta) ? ownField(meta, 'exitCode') : undefined;

    const proof = { tool: 'vibe' };

    const version = ownField(output, 'vibe_version');
    if (version !== undefined) proof.version = version;

    const model = ownField(ownField(output, 'config'), 'active_model');
    if (model !== undefined) proof.model = model;

    const started = instantNanoseconds(ownField(output, 'started_at'));
    const ended = instantNanoseconds(ownField(output, 'ended_at'));
    if (started !== null && ended !== null) proof.duration_ms = Number(ended - started) / 1e6;

    const usage = ownField(output, 'usage');
    if (isPlainObject(usage)) {
      const counts = {};
      const input = ownField(usage, 'input_tokens');
      const outputTokens = ownField(usage, 'output_tokens');
      if (input !== undefined) counts.input_tokens = input;
      if (outputTokens !== undefined) counts.output_tokens = outputTokens;
      proof.usage = counts;
    } else if (usage !== undefined) {
      proof.usage = usage;
    }

    const error = ownField(output, 'error');
    if (error !== undefined) proof.is_error = error !== null;

    if (exitCode !== undefined) proof.exit_code = exitCode;

    const sessionId = ownField(output, 'session_id');
    if (sessionId !== undefined) proof.session_id = sessionId;

    const abortReason = readAbortReason(output);
    if (abortReason !== undefined) proof.abort_reason = abortReason;

    return proof;
  } catch {
    return undefined;
  }
}

/**
 * The raw values of the run data beside the proof record (`observations`, read by `modelquorum ask`),
 * from the run record of the same call:
 *
 *   route_provider       `config.models[config.active_model].provider` (measured 2026-11-28,
 *                        mistral-vibe 3.1.5; the synthetic example run records in
 *                        `tests/fixtures/vibe` do not carry `config.models`)
 *   cached_input_tokens  `usage.cached_input_tokens` of the root object (both examples carry it)
 *
 * A key without a value (no model entry, no `provider`) is absent. The values are not checked here.
 * @param {object|null} output parsed run record
 * @returns {object}
 */
export function observationsOf(output) {
  const observations = {};
  try {
    if (!isPlainObject(output)) return observations;
    const config = ownField(output, 'config');
    const active = ownField(config, 'active_model');
    const models = ownField(config, 'models');
    if (typeof active === 'string' && isPlainObject(models) && Object.hasOwn(models, active)) {
      const provider = ownField(models[active], 'provider');
      if (provider !== undefined) observations.route_provider = provider;
    }
    const cached = ownField(ownField(output, 'usage'), 'cached_input_tokens');
    if (cached !== undefined) observations.cached_input_tokens = cached;
  } catch {
    // a value that cannot be read is absent
  }
  return observations;
}

/**
 * Check the effective settings the run record shows (`config`). The run may only count when the
 * settings that the recipe asked for are the settings that were in effect. Each check is its own
 * statement, so one can be switched off alone.
 * @param {object} output parsed run record
 * @returns {{ok: true} | {ok: false, reason: string}}
 */
export function checkEffectiveSettings(output) {
  const config = ownField(output, 'config');
  if (!isPlainObject(config)) return { ok: false, reason: 'effective settings missing: config' };

  const tools = ownField(config, 'enabled_tools');
  if (!Array.isArray(tools) || tools.length !== REQUIRED_SETTINGS.enabled_tools.length || !tools.every((tool, i) => tool === REQUIRED_SETTINGS.enabled_tools[i])) {
    return { ok: false, reason: 'effective settings differ: enabled_tools' };
  }
  if (ownField(config, 'outside_workdir') !== REQUIRED_SETTINGS.outside_workdir) {
    return { ok: false, reason: 'effective settings differ: outside_workdir' };
  }
  if (ownField(config, 'bypass_tool_permissions') !== REQUIRED_SETTINGS.bypass_tool_permissions) {
    return { ok: false, reason: 'effective settings differ: bypass_tool_permissions' };
  }
  return { ok: true };
}

/**
 * Evaluate one finished call: check the effective settings, map the proof from the run record,
 * select the answer of this run (`selectAnswer`), and hand both to the protocol check. The
 * settings are checked only for a run that ended with exit code 0; any other exit code is the
 * protocol's `error` for the exit code.
 * @param {{stdout: string, exportText: string|undefined, exitCode: number, requestText: string,
 *   resumedModel?: string, resumedSession?: string, stdoutValid?: boolean, exportValid?: boolean}} run
 *   `requestText`: the request text handed to the tool in this run (the content of the request
 *   file, decoded from the bytes that were written); `callWindow`: `{startedAtMs, endedAtMs}`, the
 *   wall clock read by the call path immediately before the guest start and after its end;
 *   `resumedModel`: for a resumed session, the effective model (the explicit model or the recipe
 *   default); the run record must name exactly that model in `config.active_model`; `resumedSession`: for a resumed session, the
 *   session the caller asked for; the run record must name exactly that session in `session_id`;
 *   `stdoutValid`, `exportValid`: false when the bytes of the output or of the run record were not
 *   valid UTF-8 (the texts are then lossy and no verdict is read from them); `requestType`: the
 *   request type of the call (`checkAnswerOfType`: a `plain_question` request reads no verdict line)
 * @returns {{state: string, exit: number, verdict: string|null, reason: string, findings: object|undefined,
 *   proof: object|undefined, observations?: object, answer?: string}} `answer`: the selected answer text
 *   of this run, only when there is one and neither the output nor the run record was marked as not
 *   valid UTF-8 (also for an exit code other than 0); `observations`: `observationsOf` of the same run record, on
 *   every result after the run record was mapped
 */
export function evaluateVibeRun(run) {
  try {
    const { snapshot, unreadable } = takeInput(run, ['stdout', 'exportText', 'exitCode', 'requestText', 'callWindow', 'resumedModel', 'resumedSession', 'stdoutValid', 'exportValid', 'requestType']);
    if (unreadable.length > 0) {
      return { state: 'error', exit: RESULT_STATES.error, verdict: null, reason: unreadableReason('run metadata', unreadable), findings: undefined, proof: undefined };
    }
    const { stdout, exportText, exitCode, requestText, callWindow, resumedModel, resumedSession, stdoutValid, exportValid, requestType } = snapshot;

    // Bytes that are not valid UTF-8 are no proof and no answer; a run with another exit code is the
    // exit code error of the protocol, as before.
    if (exitCode === 0 && exportValid === false) {
      return { state: 'no_answer', exit: RESULT_STATES.no_answer, verdict: null, reason: 'run record is not valid UTF-8', findings: undefined, proof: undefined };
    }
    if (exitCode === 0 && stdoutValid === false) {
      return { state: 'no_answer', exit: RESULT_STATES.no_answer, verdict: null, reason: 'output is not valid UTF-8', findings: undefined, proof: undefined };
    }

    const entries = parseVibeStdout(stdout);
    const output = parseVibeExport(exportText);
    const proof = mapProof(output, { exitCode });
    const observations = observationsOf(output);

    if (exitCode === 0 && output !== null) {
      const settings = checkEffectiveSettings(output);
      if (!settings.ok) {
        return { state: 'error', exit: RESULT_STATES.error, verdict: null, reason: settings.reason, findings: undefined, proof, observations };
      }
      // A resumed session keeps the model of its first round and `--model` is not passed, so the
      // effective model (the explicit model or the recipe default) is only kept when the run record
      // names exactly that model.
      if (resumedModel !== undefined && ownField(ownField(output, 'config'), 'active_model') !== resumedModel) {
        return { state: 'error', exit: RESULT_STATES.error, verdict: null, reason: 'resumed session answered with another model', findings: undefined, proof, observations };
      }
      // A resumed session must be the session that was asked for.
      if (resumedSession !== undefined && ownField(output, 'session_id') !== resumedSession) {
        return { state: 'error', exit: RESULT_STATES.error, verdict: null, reason: 'resumed session has another session id', findings: undefined, proof, observations };
      }
      if (ownField(output, 'exit_code') !== exitCode) {
        return { state: 'no_answer', exit: RESULT_STATES.no_answer, verdict: null, reason: 'run record exit code does not match the exit code of the run', findings: undefined, proof, observations };
      }
    }

    // First select the answer of this run, then check it: without a selected answer the protocol
    // sees an empty answer, so no verdict can be read, and the reason names why there is none.
    const selected = selectAnswer({ entries, requestText, record: output, callWindow });
    const checked = checkAnswerOfType(requestType, { exitCode, proof, answer: selected.ok ? selected.text : '' });
    if (!selected.ok) {
      if (checked.state === 'no_answer' && checked.reason === 'answer is empty') return { ...checked, reason: selected.reason, proof, observations };
      return { ...checked, proof, observations };
    }
    // An answer read from a source that was not valid UTF-8 is lossy: it is never handed on as the
    // answer of this run, whatever the exit code (the result keeps the state of the exit code).
    if (stdoutValid === false || exportValid === false) return { ...checked, proof, observations };
    return { ...checked, proof, observations, answer: selected.text };
  } catch {
    return { state: 'error', exit: RESULT_STATES.error, verdict: null, reason: 'answer check failed unexpectedly', findings: undefined, proof: undefined };
  }
}
