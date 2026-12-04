// Mapping from the JSON-lines output of one Codex call (`--json`) and the session file of the same
// thread to the proof record of the protocol, the check of the effective boundary of the run, and
// the evaluation of one run. The proof comes only from run metadata, never from the answer text:
//
//   output (`--json`)   thread id (`thread.started`), token counts (`turn.completed`), failures
//   session file        version (`session_meta`), model, permission profile (`turn_context`),
//                       model time (`task_complete`)
//
// Nothing here throws for bad input; a field the evidence does not carry is left out of the proof
// record, and the protocol check then reports it as missing. Measured with codex-cli
// 0.167.0-alpha.3.2 on 2026-11-22; what was not measured is listed in README.md.

import path from 'node:path';
import { RESERVED_KEYS, RESULT_STATES } from '../../protocol/contract.mjs';
import { checkAnswerOfType, readFindings } from '../../protocol/validate.mjs';
import { parseStrictJson } from '../../protocol/strict-json.mjs';
import { PROFILE_NAME, REQUIRED_FEATURE } from './recipe.mjs';
import { THREAD_ID, readRound, readSessionLines } from './session.mjs';
import { isPlainObject, ownField } from '../shared/objects.mjs';

/**
 * Read the output of one call as lines of JSON objects. A line that is not one JSON object (a
 * duplicate key and a reserved key count as that) makes the whole output unreadable.
 * @param {unknown} text stdout of the call
 * @returns {object[]|null} the events, or null when the output is not readable JSON lines
 */
export function parseCodexEvents(text) {
  if (typeof text !== 'string') return null;
  const events = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line === '') continue;
    try {
      const value = parseStrictJson(line, RESERVED_KEYS);
      if (!isPlainObject(value)) return null;
      events.push(value);
    } catch {
      return null;
    }
  }
  return events.length > 0 ? events : null;
}

/**
 * The single readable lines of an output, for red evidence only: every line that is one JSON object
 * on its own (read like `parseCodexEvents`), also when another line is broken or the output was cut.
 * Green never rests on this list; it needs `parseCodexEvents` on the whole output.
 * @param {unknown} text stdout of the call
 * @returns {object[]}
 */
export function readableEvents(text) {
  if (typeof text !== 'string') return [];
  const events = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line === '') continue;
    try {
      const value = parseStrictJson(line, RESERVED_KEYS);
      if (isPlainObject(value)) events.push(value);
    } catch {
      // a broken line hides nothing in the other lines
    }
  }
  return events;
}

/**
 * The measured form of the one warning the tool writes at the start when the feature switch of the
 * recipe is on (both recordings, 2026-11-22, codex-cli 0.167.0-alpha.3.2): before `turn.started` (in
 * both recordings the first completed item, right after `thread.started`), an `item.completed` whose
 * item has `type` `error` and a message of exactly this beginning and end, one line, at most once.
 * The part between them is the path of the user configuration in the tool home.
 */
export const START_WARNING = Object.freeze({
  begin: `Under-development features enabled: ${REQUIRED_FEATURE}. Under-development features are incomplete and may behave unpredictably. To suppress this warning, set \`suppress_unstable_features_warning = true\` in `,
  end: 'config.toml.',
});

/** True when a message has the measured form of the start warning. */
const isStartWarningText = (message) =>
  typeof message === 'string' && message.length > START_WARNING.begin.length + START_WARNING.end.length && message.startsWith(START_WARNING.begin) && message.endsWith(START_WARNING.end) && !message.includes('\n') && !message.includes('\r');

/**
 * Sort the events of one run: thread ids, finished turns, and whether anything failed. Failure is a
 * `turn.failed` event, an `error` event, or an `error` item other than the start warning in its
 * measured form and place (`START_WARNING`, at most once). An `error` item that names the feature
 * switch with another text, or that stands elsewhere, is a failure.
 */
function scanEvents(events) {
  const threadIds = [];
  const completed = [];
  let failed = false;
  let warnings = 0;
  let turnStarted = false;
  const length = events.length;
  for (let i = 0; i < length; i += 1) {
    const event = events[i];
    const type = ownField(event, 'type');
    if (type === 'thread.started') {
      threadIds.push(ownField(event, 'thread_id'));
    } else if (type === 'turn.started') {
      turnStarted = true;
    } else if (type === 'turn.completed') {
      completed.push(event);
    } else if (type === 'turn.failed' || type === 'error') {
      failed = true;
    } else if (type === 'item.completed') {
      const item = ownField(event, 'item');
      if (ownField(item, 'type') === 'error') {
        // the start warning: before the turn of the run starts (in both recordings the first completed
        // item, right after thread.started)
        const atStart = !turnStarted;
        if (atStart && warnings === 0 && isStartWarningText(ownField(item, 'message'))) warnings += 1;
        else failed = true;
      }
    }
  }
  return { threadIds, completed, failed };
}

/**
 * The final message of this run in the output: the text of the last `item.completed` with
 * `item.type` `agent_message`, which must lie after the `turn.started` of the run and before its one
 * `turn.completed`. The answer file of a run holds exactly this text (both recordings, 2026-11-22);
 * nothing earlier stands in for it.
 * @param {object[]} events
 * @returns {{ok: true, text: string} | {ok: false, reason: string}}
 */
export function finalMessageOf(events) {
  const none = { ok: false, reason: 'no final message of this run in the output' };
  try {
    if (!Array.isArray(events)) return none;
    // Each entry and each of its fields is read once, into a snapshot; only the snapshot is used.
    const length = events.length;
    let started = -1;
    let completed = -1;
    let message = -1;
    let text;
    for (let i = 0; i < length; i += 1) {
      const event = events[i];
      const type = ownField(event, 'type');
      if (type === 'turn.started') started = i;
      else if (type === 'turn.completed') completed = i;
      else if (type === 'item.completed') {
        const item = ownField(event, 'item');
        if (ownField(item, 'type') === 'agent_message') {
          message = i;
          text = ownField(item, 'text');
        }
      }
    }
    if (message === -1 || started === -1 || completed === -1 || message < started || message > completed) return none;
    return typeof text === 'string' ? { ok: true, text } : none;
  } catch {
    return none;
  }
}

/** The answer as text for the comparison with the final message, or undefined when it is not text or valid UTF-8 bytes. */
function answerText(answer) {
  if (typeof answer === 'string') return answer;
  if (answer instanceof Uint8Array) {
    try {
      return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(answer);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/** The one thread id of the run as a plain identifier, or undefined. */
function readThreadId(scan) {
  if (scan.threadIds.length !== 1) return undefined;
  const id = scan.threadIds[0];
  return typeof id === 'string' && THREAD_ID.test(id) ? id : undefined;
}

/** The one text value all entries agree on, or undefined (also when one is not text). */
function agreedText(values) {
  if (values.length === 0 || !values.every((value) => typeof value === 'string')) return undefined;
  return new Set(values).size === 1 ? values[0] : undefined;
}

/**
 * Map the evidence of one run to a proof record.
 * @param {object[]|null} events parsed output of the call
 * @param {{sessionMeta: object[], turnContext: object[], taskComplete: object[]}|undefined} session
 *   the lines of the session file of the thread of this run (`readSessionLines`), when it was found
 * @param {{exitCode: number}} meta exit code of the run
 * @returns {object|undefined} proof record (fields the evidence does not carry are absent), or
 *   undefined when there is no output
 */
export function mapProof(events, session, meta) {
  try {
    if (!Array.isArray(events)) return undefined;
    const exitCode = ownField(meta, 'exitCode');
    const scan = scanEvents(events);
    const threadId = readThreadId(scan);

    const proof = { tool: 'codex' };

    if (isPlainObject(session) && threadId !== undefined) {
      // Only the session meta lines of this thread count; with more than one version text the
      // version is not determined and the proof carries none.
      const version = agreedText(session.sessionMeta.filter((entry) => ownField(entry, 'id') === threadId).map((entry) => ownField(entry, 'cli_version')));
      if (version !== undefined) proof.version = version;
      // With more than one model over the turns the answering model is not determined.
      const model = agreedText(session.turnContext.map((entry) => ownField(entry, 'model')));
      if (model !== undefined) proof.model = model;
      const last = session.taskComplete[session.taskComplete.length - 1];
      const duration = ownField(last, 'duration_ms');
      if (duration !== undefined) proof.duration_ms = duration;
    }

    // Exactly one finished turn per call; the counts are those of that turn.
    if (scan.completed.length === 1) {
      const usage = ownField(scan.completed[0], 'usage');
      if (isPlainObject(usage)) {
        const counts = {};
        const input = ownField(usage, 'input_tokens');
        const output = ownField(usage, 'output_tokens');
        if (input !== undefined) counts.input_tokens = input;
        if (output !== undefined) counts.output_tokens = output;
        proof.usage = counts;
      } else if (usage !== undefined) {
        proof.usage = usage;
      }
    }

    proof.is_error = scan.failed;
    if (exitCode !== undefined) proof.exit_code = exitCode;
    if (threadId !== undefined) proof.session_id = threadId;

    // A normal finish is exactly one finished turn. No other marker of a cut-short run was measured.
    if (scan.completed.length === 1) proof.abort_reason = null;
    else if (scan.completed.length === 0) proof.abort_reason = 'turn did not complete';
    else proof.abort_reason = 'more than one turn completed';

    return proof;
  } catch {
    return undefined;
  }
}

/**
 * The raw values of the run data beside the proof record (`observations`, read by `modelquorum ask`),
 * from the same evidence as the proof record (the synthetic examples `en-codex-verdict-events.jsonl` and
 * `en-codex-verdict-rollout-reduced.jsonl` in `tests/fixtures/codex` carry both):
 *
 *   route_provider       `model_provider` of the session meta lines of the thread of this run in the
 *                        session file (`payload.model_provider`); with more than one line, only when
 *                        all carry the same value
 *   cached_input_tokens  `cached_input_tokens` in `usage` of the one `turn.completed` of the output
 *   thinking_effective   `payload.effort` of the one `turn_context` of the round of this run (measured
 *                        2026-11-29 with codex-cli 0.167.0-alpha.3.2: `medium` and `high` when set,
 *                        absent without a level); the `--json` output names no level
 *
 * A key without a value is absent. The values are not checked here.
 * @param {object[]|null} events parsed output of the call
 * @param {{sessionMeta: object[], turnContext?: object[]}|undefined} session the lines of the session
 *   file, as for `mapProof` (`turnContext`: the turn contexts of the round of this run)
 * @returns {object}
 */
export function observationsOf(events, session) {
  const observations = {};
  try {
    if (!Array.isArray(events)) return observations;
    const scan = scanEvents(events);
    const threadId = readThreadId(scan);
    if (isPlainObject(session) && threadId !== undefined) {
      const providers = session.sessionMeta.filter((entry) => ownField(entry, 'id') === threadId).map((entry) => ownField(entry, 'model_provider'));
      if (providers.length > 0 && providers[0] !== undefined && providers.every((value) => value === providers[0])) observations.route_provider = providers[0];
      // The round of a run holds exactly one turn context (`readRound`); only then is its level read.
      const contexts = ownField(session, 'turnContext');
      if (Array.isArray(contexts) && contexts.length === 1) {
        const effort = ownField(contexts[0], 'effort');
        if (effort !== undefined) observations.thinking_effective = effort;
      }
    }
    if (scan.completed.length === 1) {
      const cached = ownField(ownField(scan.completed[0], 'usage'), 'cached_input_tokens');
      if (cached !== undefined) observations.cached_input_tokens = cached;
    }
  } catch {
    // a value that cannot be read is absent
  }
  return observations;
}

// ---------------------------------------------------------------------------------------------
// The effective boundary of the run

/** Drop the verbatim prefix of a Windows path (`\\?\C:\...`), which names the same place. */
function withoutVerbatimPrefix(value) {
  const upper = value.toUpperCase();
  return value.startsWith('\\\\?\\') && !upper.startsWith('\\\\?\\UNC\\') ? value.slice(4) : value;
}

function relativeTo(base, target) {
  return path.relative(path.resolve(withoutVerbatimPrefix(base)), path.resolve(withoutVerbatimPrefix(target)));
}

const insideOrEqual = (base, target) => {
  const relative = relativeTo(base, target);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
};

const strictlyInside = (base, target) => relativeTo(base, target) !== '' && insideOrEqual(base, target);

const deviation = (reason) => ({ state: 'error', reason: `boundary: ${reason}` });

/**
 * A list of text read once, index by index, into a dense copy: an entry that is not text (also a
 * gap) is left out, so it can never widen the boundary. Not a list: empty.
 */
function textList(list) {
  if (!Array.isArray(list)) return [];
  const length = list.length;
  const copy = [];
  for (let i = 0; i < length; i += 1) {
    const value = list[i];
    if (typeof value === 'string' && value !== '') copy.push(value);
  }
  return copy;
}

/**
 * Check what the tool says it actually ran with, for every turn of the session file: the active
 * profile is the profile of the recipe; the file system is restricted and every entry grants read
 * access only; no path entry lies outside the workspace root except the one helper folder of the
 * tool below `<codex home>/tmp/`; the network is restricted. Nothing else is accepted: a special
 * entry other than the minimal set, an entry of an unknown kind and a path that is not absolute are
 * deviations.
 * @param {{turnContext: object[]}} session lines of the session file
 * @param {{roots: string[], helperRoots: string[]}} where `roots`: the workspace root (canonical
 *   and as given); `helperRoots`: the folder `<codex home>/tmp` (as given and canonical)
 * @returns {null | {state: 'error', reason: string}} null when the boundary holds
 */
export function checkBoundary(session, where) {
  const roots = textList(ownField(where, 'roots'));
  const helperRoots = textList(ownField(where, 'helperRoots'));
  for (const context of session.turnContext) {
    const profile = ownField(ownField(context, 'active_permission_profile'), 'id');
    if (profile !== PROFILE_NAME) return deviation('the active permission profile is not the read profile');

    const permission = ownField(context, 'permission_profile');
    const fileSystem = ownField(permission, 'file_system');
    if (ownField(fileSystem, 'type') !== 'restricted') return deviation('file system access is not restricted');
    const entries = ownField(fileSystem, 'entries');
    if (!Array.isArray(entries)) return deviation('the profile entries are missing');

    let helperUsed = false;
    for (const entry of entries) {
      if (ownField(entry, 'access') !== 'read') return deviation('an entry grants more than read access');
      const target = ownField(entry, 'path');
      const kind = ownField(target, 'type');
      if (kind === 'special') {
        if (ownField(ownField(target, 'value'), 'kind') !== 'minimal') return deviation('a special entry other than the minimal set');
      } else if (kind === 'path') {
        const entryPath = ownField(target, 'path');
        if (typeof entryPath !== 'string' || !path.isAbsolute(withoutVerbatimPrefix(entryPath))) return deviation('an entry path is not absolute');
        if (roots.some((root) => insideOrEqual(root, entryPath))) continue;
        if (!helperUsed && helperRoots.some((helper) => strictlyInside(helper, entryPath))) {
          helperUsed = true;
          continue;
        }
        return deviation('an entry lies outside the workspace root');
      } else {
        return deviation('an entry of an unknown kind');
      }
    }

    if (ownField(permission, 'network') !== 'restricted') return deviation('the network is not restricted');
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Evaluation of one run

const outcome = (state, reason) => ({
  state,
  exit: RESULT_STATES[state],
  verdict: null,
  reason,
  findings: readFindings(undefined, state),
});

/**
 * The session file of a probe run that was cut short (by the caller, the deadline, or without an exit
 * code), for red evidence only: the thread id from the single readable lines of the output, the file
 * read once within the read limit of `readSession`. Its text, or empty when it could not be read.
 * Nothing green rests on it: a run cut short is `error` (B5).
 * @param {{stdout: string, readSession: (threadId: string) => object}} run
 * @returns {string}
 */
export function probeSessionOf(run) {
  try {
    const readSession = ownField(run, 'readSession');
    if (typeof readSession !== 'function') return '';
    const threadId = readThreadId(scanEvents(readableEvents(ownField(run, 'stdout'))));
    if (threadId === undefined) return '';
    const read = readSession(threadId);
    return ownField(read, 'ok') === true && typeof ownField(read, 'text') === 'string' ? read.text : '';
  } catch {
    return '';
  }
}

/**
 * Evaluate one finished protection probe run (`probe.mjs`). A probe has no verdict and no proof
 * record; what is checked here is the effective boundary the session file shows, in every turn
 * context, and whether the probe run itself ended well. The raw output, the answer and the session
 * text are evaluated by the caller (`outside.mjs`, `selftest-check.mjs`).
 *
 * `state` is `probe` when the boundary holds and the run ended well, `error` when the boundary
 * deviates or the run failed (an exit code other than 0, or a failure event of the output:
 * `turn.failed`, `error`, an `error` item other than the start warning; also when the boundary
 * cannot be shown, with `boundary` `unverified`), `no_answer` when the boundary cannot be shown
 * (output not decoded strictly as UTF-8, no readable output, no thread id, no session file, no turn
 * in it) and the run did not fail. Never `approved`. `session` is the text of the session file as it
 * was read here, once, for the marker search of the caller (empty when it was not read); the thread
 * id for that read comes from the single readable lines when the whole output is not readable.
 * @param {{stdout: string, stdoutValid: boolean, stdoutComplete: boolean, exitCode: number|null, readSession: (threadId: string) => object, roots: string[], helperRoots: string[], window: {startedMs: number, endedMs: number}, requestText: string}} run
 *   `window`: the wall clock window of the guest process; the session file must show one complete
 *   round inside it (`readRound`); `exitCode`: the exit code of the probe process
 * @returns {{state: 'probe'|'error'|'no_answer', exit: number|null, verdict: null, reason: string, boundary: 'held'|'deviated'|'unverified', session: string}}
 */
export function evaluateProbeRun(run) {
  let sessionText = '';
  // A failure of the probe run that is already known (an exit code other than 0, a failure event)
  // stays `error` also when the boundary cannot be shown.
  let failure = null;
  const unverified = (reason) =>
    failure === null
      ? { state: 'no_answer', exit: RESULT_STATES.no_answer, verdict: null, reason, boundary: 'unverified', session: sessionText }
      : { state: 'error', exit: RESULT_STATES.error, verdict: null, reason: `${failure}; boundary not shown: ${reason}`, boundary: 'unverified', session: sessionText };
  try {
    const stdout = ownField(run, 'stdout');
    const exitCode = ownField(run, 'exitCode');
    const readSession = ownField(run, 'readSession');
    const events = parseCodexEvents(stdout);
    // The session file is read once, also when the whole output is not readable (for red evidence
    // only): the thread id then comes from the single readable lines.
    const scan = scanEvents(events === null ? readableEvents(stdout) : events);
    // A known failure of the probe run: a non-zero exit code, or a failure event of the output.
    failure = Number.isSafeInteger(exitCode) && exitCode !== 0 ? `the probe run ended with exit code ${exitCode}` : scan.failed ? 'the output of the probe run reports a failure' : null;
    const threadId = readThreadId(scan);
    let read;
    if (threadId !== undefined && typeof readSession === 'function') {
      read = readSession(threadId);
      if (ownField(read, 'ok') === true && typeof ownField(read, 'text') === 'string') sessionText = read.text;
    }
    if (ownField(run, 'stdoutValid') !== true) return unverified('output is not valid UTF-8');
    if (ownField(run, 'stdoutComplete') !== true) return unverified('the output is not complete');
    if (events === null) return unverified('output not readable');
    if (threadId === undefined) return unverified('thread id missing or not a plain identifier');
    if (typeof readSession !== 'function') return unverified('session file not found');
    if (sessionText === '' && !(ownField(read, 'ok') === true && typeof ownField(read, 'text') === 'string')) {
      const reason = ownField(read, 'reason');
      return unverified(typeof reason === 'string' && reason !== '' ? reason : 'session file not found');
    }
    const session = readSessionLines(sessionText);
    if (session === null) return unverified('session file is not readable as lines of JSON');
    if (session.turnContext.length === 0) return unverified('session file carries no turn context');
    const broken = checkBoundary(session, { roots: ownField(run, 'roots'), helperRoots: ownField(run, 'helperRoots') });
    if (broken !== null) return { state: 'error', exit: RESULT_STATES.error, verdict: null, reason: broken.reason, boundary: 'deviated', session: sessionText };
    // The boundary counts as held only for a session file that shows the round of this run.
    const round = readRound(sessionText, undefined, ownField(run, 'window'), ownField(run, 'requestText'));
    if (!round.ok) return unverified(round.reason);
    // A probe run that failed, or whose exit code is not known as 0, is never a probe that passed,
    // whatever its commands show.
    if (failure === null && exitCode !== 0) failure = 'the probe run ended with exit code none';
    if (failure !== null) return { state: 'error', exit: RESULT_STATES.error, verdict: null, reason: failure, boundary: 'held', session: sessionText };
    return { state: 'probe', exit: null, verdict: null, reason: 'protection probe ended, boundary held', boundary: 'held', session: sessionText };
  } catch {
    return unverified('boundary check failed unexpectedly');
  }
}

/**
 * Evaluate one finished call: map the proof from the run metadata, check the effective boundary,
 * bind the answer and the evidence to the round of this run, and hand proof and answer to the
 * protocol check (README.md, "Answer and round").
 *
 *   1. a resumed run must show the thread id that was asked for (`resumedSession`), else `error`
 *   2. the effective boundary in every `turn_context` of the session file, else `error`
 *   3. the proof fields of the session file come from the section of this round (`readRound`):
 *      the whole file of a fresh thread, what was added after `priorSession` for a resumed one
 *   4. the protocol check of exit code, proof and the verdict line of the answer file
 *      (`checkAnswerOfType`: for a `plain_question` request no verdict line is read, and a readable
 *      answer is `answered`)
 *   5. a verdict, and `answered`, count only when the answer file holds exactly the final message of
 *      this run in the output (`finalMessageOf`)
 *
 * A deviation of the boundary is `error`. A session file that cannot be found or read, that
 * carries no turn, or that does not show one complete round of this run, output that was not decoded
 * strictly as UTF-8 (`stdoutValid` not true), and an answer that is not the final message of this
 * run are `no_answer` (a run that is `error` for another reason stays `error`).
 * @param {{stdout: string, stdoutValid: boolean, stdoutComplete: boolean, answer: string|Uint8Array|undefined, exitCode: number,
 *   readSession: (threadId: string) => {ok: boolean, text?: string, reason?: string},
 *   roots: string[], helperRoots: string[], resumedSession?: string, priorSession?: string,
 *   window: {startedMs: number, endedMs: number}, requestText: string}} run
 *   `readSession` is called at most once, with the thread id of the run; `resumedSession`: the
 *   thread id passed to `resume` (undefined for a fresh thread); `priorSession`: the text of the
 *   session file of that thread read before the start (resumed thread only); `window`: the wall
 *   clock window of the guest process, measured by the caller; `requestText`: the request text
 *   this call wrote to stdin, with its call reference (the round must carry it exactly);
 *   `requestType`: the request type of the call (`plain_question` reads no verdict line)
 * @returns {{state: string, exit: number, verdict: string|null, reason: string, findings: object, proof: object|undefined, observations?: object}}
 *   `observations`: `observationsOf` of the same evidence as the proof record, on every result after
 *   the proof record of the round was mapped; `answerOfRound`: on the same results, true only when
 *   the answer file holds exactly the final message of this run (rule 5) in an output that is valid
 *   UTF-8 and complete (`stdoutValid` and `stdoutComplete` true), with or without a verdict
 */
export function evaluateCodexRun(run) {
  try {
    const stdout = ownField(run, 'stdout');
    const stdoutValid = ownField(run, 'stdoutValid');
    const stdoutComplete = ownField(run, 'stdoutComplete');
    const exitCode = ownField(run, 'exitCode');
    const answerInput = ownField(run, 'answer');
    const readSession = ownField(run, 'readSession');
    const roots = ownField(run, 'roots');
    const helperRoots = ownField(run, 'helperRoots');
    const resumedSession = ownField(run, 'resumedSession');
    const priorSession = ownField(run, 'priorSession');
    const window = ownField(run, 'window');
    const requestText = ownField(run, 'requestText');
    const requestType = ownField(run, 'requestType');

    const events = parseCodexEvents(stdout);
    let all;
    let round;
    let sessionProblem;
    if (events !== null) {
      const threadId = readThreadId(scanEvents(events));
      if (threadId === undefined) {
        sessionProblem = 'thread id missing or not a plain identifier';
      } else if (resumedSession !== undefined && threadId !== resumedSession) {
        return { ...outcome('error', 'resumed session has another session id'), proof: mapProof(events, undefined, { exitCode }) };
      } else if (typeof readSession === 'function') {
        const read = readSession(threadId);
        if (ownField(read, 'ok') === true && typeof ownField(read, 'text') === 'string') {
          all = readSessionLines(read.text);
          if (all === null) sessionProblem = 'session file is not readable as lines of JSON';
          else if (all.turnContext.length === 0) sessionProblem = 'session file carries no turn context';
          else if (resumedSession !== undefined && typeof priorSession !== 'string') sessionProblem = 'session file of the earlier rounds unknown';
          else {
            const section = readRound(read.text, resumedSession === undefined ? undefined : priorSession, window, requestText);
            if (section.ok) round = section.round;
            else sessionProblem = section.reason;
          }
        } else {
          const reason = ownField(read, 'reason');
          sessionProblem = typeof reason === 'string' && reason !== '' ? reason : 'session file not found';
        }
      }
    }

    // The boundary is checked in every turn context of the file, also of an earlier round.
    if (isPlainObject(all) && all.turnContext.length > 0) {
      const broken = checkBoundary(all, { roots, helperRoots });
      if (broken !== null) return { ...outcome(broken.state, broken.reason), proof: mapProof(events, undefined, { exitCode }) };
    }

    // The proof fields of the session file come from the round of this run only.
    const evidence = round === undefined ? undefined : { sessionMeta: all.sessionMeta, turnContext: round.turnContext, taskComplete: round.taskComplete };
    const proof = mapProof(events, evidence, { exitCode });
    const observations = observationsOf(events, evidence);
    const answer = answerInput === undefined || answerInput === null ? '' : answerInput;
    // The binding of the answer file to this run (rule 5), decided once and independent of a verdict
    // line: `answerOfRound` is true only when the answer file holds exactly the final message of this
    // run in the output, and only when that output was decoded strictly as UTF-8 and read in full: a
    // cut or lossy output cannot show which message was final. `modelquorum ask --answer` files no
    // other answer.
    const final = finalMessageOf(events);
    const answerOfRound = stdoutValid === true && stdoutComplete === true && final.ok && answerText(answer) === final.text;
    const bound = { proof, observations, answerOfRound };
    const base = checkAnswerOfType(requestType, { exitCode, proof, answer });
    if (base.state === 'error') return { ...base, ...bound };
    if (stdoutValid !== true) return { ...outcome('no_answer', 'output is not valid UTF-8'), ...bound };
    if (stdoutComplete !== true) return { ...outcome('no_answer', 'the output is not complete'), ...bound };
    if (sessionProblem !== undefined) return { ...outcome('no_answer', sessionProblem), ...bound };
    // Rule 5 for a verdict and for `answered` (a plain_question request) alike.
    if (base.verdict !== null || base.state === 'answered') {
      if (!final.ok) return { ...outcome('no_answer', final.reason), ...bound };
      if (!answerOfRound) return { ...outcome('no_answer', 'answer file is not the final message of this run'), ...bound };
    }
    return { ...base, ...bound };
  } catch {
    return { ...outcome('error', 'answer check failed unexpectedly'), proof: undefined };
  }
}
