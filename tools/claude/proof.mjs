// Mapping from the JSON output of one Claude Code call (`--output-format json`) to the proof
// record of the protocol. The proof comes only from the run metadata of the output, never from
// `result`, which is the answer text. Every field is read once into a local value.
//
// Nothing here throws for bad input; a field the output does not carry is left out of the proof
// record, and the protocol check then reports it as missing.

import { RESERVED_KEYS, RESULT_STATES } from '../../protocol/contract.mjs';
import { checkAnswerOfType } from '../../protocol/validate.mjs';
import { parseStrictJson } from '../../protocol/strict-json.mjs';
import { isPlainObject } from '../shared/objects.mjs';

/** Values of a normal finish, measured 2026-11-20 with Claude Code 2.1.319. */
const NORMAL_FINISH = Object.freeze([
  ['terminal_reason', 'completed'],
  ['stop_reason', 'end_turn'],
  ['subtype', 'success'],
]);

const ownField = (object, key) => (Object.hasOwn(object, key) ? object[key] : undefined);

/**
 * Read the output of one call as a single JSON object. Duplicate keys and reserved keys make it
 * unreadable.
 * @param {unknown} text stdout of the call
 * @returns {object|null} the object, or null when the text is not one JSON object
 */
export function parseClaudeOutput(text) {
  if (typeof text !== 'string') return null;
  try {
    const value = parseStrictJson(text, RESERVED_KEYS);
    return isPlainObject(value) ? value : null;
  } catch {
    return null;
  }
}

/** The abort reason: null for a normal finish, text for a cut-short run, undefined when unknown. */
function readAbortReason(output) {
  let known = false;
  let reason = null;
  for (const [key, normal] of NORMAL_FINISH) {
    const value = ownField(output, key);
    if (value === undefined || value === null) continue;
    known = true;
    if (value === normal || reason !== null) continue;
    reason = typeof value === 'string' ? value : `${key} has an unexpected type`;
  }
  return known ? reason : undefined;
}

/**
 * Map the parsed output to a proof record.
 * @param {object} output parsed JSON output of the call
 * @param {{exitCode: number, version: string}} meta exit code of the run and tool version
 * @returns {object|undefined} proof record (fields the output does not carry are absent), or
 *   undefined when there is no output object
 */
export function mapProof(output, meta) {
  try {
    if (!isPlainObject(output)) return undefined;
    const exitCode = isPlainObject(meta) ? ownField(meta, 'exitCode') : undefined;
    const version = isPlainObject(meta) ? ownField(meta, 'version') : undefined;

    const proof = { tool: 'claude' };
    if (version !== undefined) proof.version = version;

    const modelUsage = ownField(output, 'modelUsage');
    if (isPlainObject(modelUsage)) {
      const names = Object.keys(modelUsage);
      // With more than one key the answering model is not determined: no model in the proof.
      if (names.length === 1) proof.model = names[0];
    }

    const duration = ownField(output, 'duration_ms');
    if (duration !== undefined) proof.duration_ms = duration;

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

    const isError = ownField(output, 'is_error');
    if (isError !== undefined) proof.is_error = isError;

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
 * from the JSON output of the same call (the synthetic example `tests/fixtures/claude/claude-review-approved.json`
 * carries all three):
 *
 *   route_provider               `modelUsage.<model>.provider`, `<model>` the key equal to the model of
 *                                the proof record
 *   cached_input_tokens          `usage.cache_read_input_tokens`
 *   cache_creation_input_tokens  `usage.cache_creation_input_tokens`
 *
 * A key whose field the output does not carry is absent. The values are not checked here.
 * @param {object|null} output parsed JSON output of the call
 * @param {unknown} model the model of the proof record
 * @returns {object}
 */
export function observationsOf(output, model) {
  const observations = {};
  try {
    if (!isPlainObject(output)) return observations;
    const modelUsage = ownField(output, 'modelUsage');
    if (typeof model === 'string' && isPlainObject(modelUsage) && Object.hasOwn(modelUsage, model)) {
      const entry = modelUsage[model];
      if (isPlainObject(entry) && Object.hasOwn(entry, 'provider')) observations.route_provider = entry.provider;
    }
    const usage = ownField(output, 'usage');
    if (isPlainObject(usage)) {
      const cached = ownField(usage, 'cache_read_input_tokens');
      if (cached !== undefined) observations.cached_input_tokens = cached;
      const created = ownField(usage, 'cache_creation_input_tokens');
      if (created !== undefined) observations.cache_creation_input_tokens = created;
    }
  } catch {
    // a value that cannot be read is absent
  }
  return observations;
}

/**
 * Evaluate one finished call: map the proof from the run metadata, take the answer text from
 * `result`, and hand both to the protocol check of the request type (`checkAnswerOfType`: for a
 * `plain_question` request no verdict line is read). `observations`: `observationsOf` of the same output.
 * @param {{stdout: string, exitCode: number, version: string, requestType?: string}} run
 * @returns {{state: string, exit: number, verdict: string|null, reason: string, findings: object, proof: object|undefined, observations?: object, answer?: string}}
 *   `answer`: the text of `result` that the check read, only when `result` is a text
 */
export function evaluateClaudeRun(run) {
  try {
    const stdout = isPlainObject(run) ? ownField(run, 'stdout') : undefined;
    const exitCode = isPlainObject(run) ? ownField(run, 'exitCode') : undefined;
    const version = isPlainObject(run) ? ownField(run, 'version') : undefined;
    const requestType = isPlainObject(run) ? ownField(run, 'requestType') : undefined;

    const output = parseClaudeOutput(stdout);
    const proof = mapProof(output, { exitCode, version });
    const answerText = output === null ? undefined : ownField(output, 'result');
    const answer = typeof answerText === 'string' ? answerText : '';
    const observations = observationsOf(output, isPlainObject(proof) ? ownField(proof, 'model') : undefined);
    // `answer`: the text the check read, only when the output carries one (`modelquorum ask --answer`).
    return { ...checkAnswerOfType(requestType, { exitCode, proof, answer }), proof, observations, ...(typeof answerText === 'string' ? { answer: answerText } : {}) };
  } catch {
    return { state: 'error', exit: RESULT_STATES.error, verdict: null, reason: 'answer check failed unexpectedly', findings: undefined, proof: undefined };
  }
}
