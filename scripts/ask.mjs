// The command `modelquorum ask`, as a function: one request file, one guest call through the public
// call of the tool the request names, one result. `scripts/modelquorum.mjs` binds it to the real
// calls (`callClaude`, `callCodex`, `callVibe`) and the environment of its process; a test binds the
// shared call paths with local stand-in programs, or counting wrappers.
//
// The order, and what each step may do:
//
//   1. the option forms (`parseAskArguments`): every refusal names the option and its reason; then
//      the rule that `--log` lies outside the workspace root (`logPathRefusal`), on the resolved texts,
//      and the rules of the target of `--answer` (`answerPathRefusal`): outside the workspace root by
//      the same text rule, not the file of `--log`, and not there yet
//   2. the request file (`readRequestFile`): read once as bytes within the size limit of the
//      protocol, decoded strictly (invalid UTF-8 and a byte order mark are refused), and only the
//      field `tool` (and `type`, for the session rule) read with the strict JSON reader of the
//      protocol; no request path is resolved here
//   3. the rules of the table in README.md ("`modelquorum ask`") that depend on the tool
//   4. one call of the building block with exactly the decoded text; every further check of the
//      request (field list, paths, link rule) stays there, in its order
//   5. with `--answer`, the answer file (`answerTextOf`, `writeAnswerFile`); the lines (or one JSON
//      object) and, with `--log`, one line of the run log
//
// A call through a route (`--route` or `--fallback`, `scripts/routes.mjs`) adds to step 1 the
// two control files (`routeFiles`), after step 2 the choice of the route, its named variable and its
// record (`chooseRoute`), and after step 3 the installed version against the record
// (`installedVersion`, the version step of `versions`; one version start, no guest start); then the
// line `route:` is shown (`announce`) directly before the call of the building block. Every refusal
// there is a usage error as well.
//
// Steps 1 to 3 end with exit code 2 (a usage error, not a result state) and start nothing: no guest
// process, no version process, and no line in the run log. From step 4 on the exit code is the one
// of the result state. Nothing here throws for bad input; every refusal is a result.
//
// A usage error prints known names and fixed texts only, never a value of the caller: a known option
// name, a field of the request (`type`, `tool`, `question`, `paths`) or a fixed label (`argument`,
// `request`, `ask`), and a fixed reason (numbers of limits are constants of the repository).
//
// Of the guest, the raw output, the error output, the export text and the raw answer are never
// printed and never written to the run log as a whole text; of the answer, only what the
// protocol reader (`checkAnswerWithFindings`) returns for it is printed. The one place the answer
// text is written is the answer file of `--answer`, a file of its own; stdout and the run log only
// say whether it was created. The printed lines are described in README.md (paragraph "Output
// (format 7)").
//
// The origin of the call (`origin`, `scripts/origin.mjs`) is determined once, after step 3 and directly
// before step 4 (a usage error reads no device id), or handed in by `panel`; it goes to the outputs and
// the run log, never to the building block.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { FINDING_LEVELS, MAX_REQUEST_BYTES, PROOF_FIELDS, REQUEST_REQUIRED_FIELDS, REQUEST_TYPES, RESERVED_KEYS, RESULT_STATES, REVIEW_RUBRIC, TOOLS, USAGE_FIELDS, VERDICT_APPROVED, VERDICT_REQUEST_STATES } from '../protocol/contract.mjs';
import { parseStrictJson, StrictJsonError } from '../protocol/strict-json.mjs';
import { ANSWERED_REASON, checkAnswer } from '../protocol/validate.mjs';
import { THINKING_LEVELS as CLAUDE_LEVELS } from '../tools/claude/recipe.mjs';
import { THINKING_LEVELS as CODEX_LEVELS } from '../tools/codex/recipe.mjs';
import { decodeStrict, readBoundedFile, THREAD_ID } from '../tools/codex/session.mjs';
import { isPlainObject, ownField } from '../tools/shared/objects.mjs';
import { MAX_TIME_LIMIT_MS } from '../tools/shared/process.mjs';
import { PLAIN_TOKEN } from '../tools/shared/recipe.mjs';
import { checkCallWithoutStart } from '../tools/vibe/call-path.mjs';
import { DEFAULT_MODEL as VIBE_DEFAULT_MODEL, isThinkingLevel, MAX_THINKING_LENGTH } from '../tools/vibe/recipe.mjs';
import { lineSafe, shown } from '../tools/vibe/selftest-run.mjs';
import { NO_HOST_SOURCE, ORIGIN_OPTION_REASON, ORIGIN_RECORD_REASON, originLine, originOf, parseOriginOption, parseOriginRecord, recordOf, resolveOrigin } from './origin.mjs';
import { chooseRoute, routeFiles, routeLine } from './routes.mjs';

/** Time limit of a call when `--timeout-ms` is not given, a setting of this entry. */
export const DEFAULT_TIMEOUT_MS = 600000;

/** Turn limit of a call to Claude Code or Mistral Vibe when `--max-turns` is not given, a setting of this entry. */
export const DEFAULT_MAX_TURNS = 20;

/**
 * The value range of the two number options is the one the building blocks accept today; the entry
 * sets no limit of its own.
 * - time limit: `tools/shared/process.mjs` `MAX_TIME_LIMIT_MS` (2147483647), checked by every call
 *   path in its step 2 (`timeoutMs > MAX_TIME_LIMIT_MS` is refused);
 * - turn limit: `tools/claude/recipe.mjs` and `tools/vibe/recipe.mjs` `buildCall` accept a turn limit
 *   with `Number.isSafeInteger(maxTurns) && maxTurns >= 1`, so the largest is
 *   `Number.MAX_SAFE_INTEGER` (9007199254740991).
 */
export const NUMBER_LIMITS = Object.freeze({ '--timeout-ms': MAX_TIME_LIMIT_MS, '--max-turns': Number.MAX_SAFE_INTEGER });

/**
 * Counts the entries into the shared call path of `ask` (`askOutcome`, used by `runAsk` and by each
 * seat of `panel`), before any of its refusals; raised only by `askOutcome`. Read by the tests, apart
 * from the guest start counters of the blocks.
 */
export const askEntryCounter = { count: 0 };

/** The options of `ask` and their kind. Any other argument is an unknown option. */
export const ASK_OPTIONS = Object.freeze({
  '--request': 'text',
  '--root': 'text',
  '--model': 'text',
  '--thinking': 'text',
  '--session': 'text',
  '--timeout-ms': 'number',
  '--max-turns': 'number',
  '--json': 'flag',
  '--log': 'text',
  '--answer': 'text',
  '--handoff': 'flag',
  '--route': 'text',
  '--fallback': 'text',
  '--routes': 'text',
  '--state': 'text',
  '--origin': 'text',
  // Internal: only the Codex hook of `--handoff` passes it (the origin record of the envelope); it is
  // not in the usage line and not in the option table of README.md.
  '--origin-record': 'text',
});

export const ASK_USAGE = 'usage: modelquorum ask --request <file> --root <folder> [--model <name>] [--thinking <level>] [--session <id>] [--timeout-ms <n>] [--max-turns <n>] [--json] [--log <file>] [--answer <file>] [--handoff] [--route <id> | --fallback <name>] [--routes <file>] [--state <file>] [--origin <tool>:<id>]';
/** Exit code of a usage error; not a result state. */
export const USAGE_EXIT = 2;

/**
 * The version step of a call through a route when the caller binds none (`installedVersion` of
 * `askOutcome`): the installed version cannot be read, so the call ends before the building block.
 * The entry binds the version step of `versions` (`readInstalledVersion`, `scripts/versions.mjs`).
 */
export const NO_VERSION_STEP = async () => ({ ok: false, reason: 'no version step' });

/**
 * The version of the output of `ask` (the JSON object, the text lines and the run log entry). The
 * output before this field existed counts as version 1. Version 4: the line `route:` and the
 * JSON field `route` of a call through a route. Version 5: the JSON fields `tool`, `request_type`
 * and `abort_reason`, and the run log fields `request_type`, `session_id`, `reason` and
 * `abort_reason`; every field of version 4 is unchanged. Version 6: the request type
 * `plain_question` with the state `answered` (exit code 16); for it `rubric_id`, `verdict` and
 * `findings` are null and the text output names `rubric none` and has no findings lines; for the three
 * other request types every value is that of version 5. Version 7: the field `origin` (the session that
 * started the call, `scripts/origin.mjs`) in the JSON object and in the run log entry, each directly
 * after `session_id`, and the text line `origin:` after the line `run:`; every other value is that of
 * version 6.
 */
export const FORMAT_VERSION = 7;

/**
 * The fixed abort texts the building blocks set themselves in the field `abort_reason` of a proof
 * record: `tools/codex/proof.mjs` (no finished turn, more than one), and `<key> has an unexpected
 * type` for each key `tools/claude/proof.mjs` (`terminal_reason`, `stop_reason`, `subtype`) and
 * `tools/vibe/proof.mjs` (`outcome`, `stop_reason`) read for it. One frozen list; with
 * `ABORT_CODE` the code form of `abortReasonOf`.
 */
export const ABORT_TEXTS = Object.freeze([
  'turn did not complete',
  'more than one turn completed',
  'terminal_reason has an unexpected type',
  'stop_reason has an unexpected type',
  'subtype has an unexpected type',
  'outcome has an unexpected type',
]);

/** An abort code as Claude Code and Mistral Vibe report one (for example `max_turns`): a lower-case identifier of at most 64 characters. */
export const ABORT_CODE = /^[a-z][a-z0-9_]{0,63}$/;

/**
 * The field `abort_reason` of the output (`{state, value}`), from the field `abort_reason` of the proof
 * record the building block returned (`proof`, the copy of `proofOf`, or null). `observed` with the
 * text when it is in code form (`ABORT_CODE`, or exactly one of `ABORT_TEXTS`), also for a record that
 * is not proven: a record with an abort reason is never proven, and the code would otherwise never be
 * shown. `observed` with null when the record is proven (`proven`; its `abort_reason` is then null).
 * `not_observed` with null in every other case. So no free text reaches the output: at most an
 * identifier or a fixed text of the product. The reported code is reported, not proven.
 */
export function abortReasonOf({ proof, proven }) {
  const value = ownField(proof, 'abort_reason');
  if (typeof value === 'string' && (ABORT_CODE.test(value) || ABORT_TEXTS.includes(value))) return { state: 'observed', value };
  if (proven === true && value === null) return { state: 'observed', value: null };
  return { state: 'not_observed', value: null };
}

/** The field `request_type` of the output: the field `type` of the request when it is one of `REQUEST_TYPES`, otherwise null. */
export const requestTypeOf = (type) => (typeof type === 'string' && REQUEST_TYPES.includes(type) ? type : null);

/**
 * The result states a call result may carry for a request type (`requestTypeOf`): for `plain_question`
 * every state of `RESULT_STATES` but `approved` and `revise`, for every other value the five states of
 * `VERDICT_REQUEST_STATES` (never `answered`). A result with another state is `error`.
 */
export const stateAllowedFor = (requestType, state) => (requestType === 'plain_question' ? Object.hasOwn(RESULT_STATES, state) && state !== 'approved' && state !== 'revise' : Object.hasOwn(VERDICT_REQUEST_STATES, state));

/** The reason of a call result whose state the request type does not have (`stateAllowedFor`). */
export const OTHER_TYPE_STATE_REASON = 'call gave a result state of another request type';

/** The number of random bytes in a run id (`runIdOf`). */
export const RUN_ID_RANDOM_BYTES = 4;

/**
 * The run id of a call that reaches the call of the building block: `mq-`, the UTC time of `time` (a
 * reading of the clock of `ask`, milliseconds since the epoch) as `YYYYMMDDTHHMMSSmmmZ`, `-`, and the
 * bytes as lower-case hexadecimal digits.
 * @param {number} time
 * @param {Uint8Array} bytes
 */
export function runIdOf(time, bytes) {
  const stamp = new Date(time).toISOString().replaceAll('-', '').replaceAll(':', '').replaceAll('.', '');
  return `mq-${stamp}-${Buffer.from(bytes).toString('hex')}`;
}

/** The keys of the block `run` after `id`, in the order of its text lines. */
export const RUN_KEYS = Object.freeze([
  'started_at',
  'ended_at',
  'call_duration_ms',
  'guest_duration_ms',
  'model_requested',
  'model_reported',
  'route_provider',
  'model_provider',
  'thinking_requested',
  'thinking_effective',
  'input_tokens',
  'output_tokens',
  'cached_input_tokens',
  'cache_creation_input_tokens',
]);

/**
 * The keys of the field `observations` of a call result (the raw values a building block reads for the
 * block `run`) and the rule each value must pass: `text` (`runTextValid`) or `number` (`runCountValid`).
 */
export const OBSERVATION_RULES = Object.freeze({
  route_provider: 'text',
  thinking_effective: 'text',
  cached_input_tokens: 'number',
  cache_creation_input_tokens: 'number',
});

/**
 * Per tool, the keys of `observations` for which its building block has a source in this state of the
 * repository. Any other key of `OBSERVATION_RULES` is `not_supported` for that tool, whatever the
 * result carries.
 */
export const OBSERVATION_SOURCES = Object.freeze({
  claude: Object.freeze(['route_provider', 'cached_input_tokens', 'cache_creation_input_tokens']),
  codex: Object.freeze(['route_provider', 'thinking_effective', 'cached_input_tokens']),
  vibe: Object.freeze(['route_provider', 'cached_input_tokens']),
});

/** The longest text value of the block `run` taken from `observations`, in UTF-16 code units. */
export const MAX_RUN_TEXT_LENGTH = 200;

/**
 * The version of the review rubric the building blocks join to the question: `sha256:` and the 64
 * lower-case hexadecimal digits of SHA-256 over the UTF-8 bytes of `REVIEW_RUBRIC`. Fixed per state of
 * the repository, the same for every run.
 */
export const RUBRIC_ID = `sha256:${crypto.createHash('sha256').update(REVIEW_RUBRIC, 'utf8').digest('hex')}`;

/** The rubric id of a call by its request type (`requestTypeOf`): null for `plain_question`, which carries no rubric; `RUBRIC_ID` otherwise. */
export const rubricIdOf = (requestType) => (requestType === 'plain_question' ? null : RUBRIC_ID);

/**
 * The fields of a call result that `ask` reads; everything else of the result is never printed.
 * `observations` is read key by key into the block `run` (`runBlock`) and never printed or logged as it is.
 */
export const OUTPUT_FIELDS = Object.freeze(['state', 'exit', 'verdict', 'reason', 'proof', 'findings', 'observations']);

/** NUL, control and format characters (also U+00AD), line and paragraph separators, default-ignorable code points. */
export const HIDDEN_IN_VALUE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u;

/**
 * The text rule of the block `run`: a string of at most `MAX_RUN_TEXT_LENGTH` UTF-16 code units, not
 * empty after `trim`, without a character of `HIDDEN_IN_VALUE`.
 */
export const runTextValid = (value) => typeof value === 'string' && value.length <= MAX_RUN_TEXT_LENGTH && value.trim() !== '' && !HIDDEN_IN_VALUE.test(value);

/** The number rule of the block `run`: a safe integer, zero or above. */
export const runCountValid = (value) => Number.isSafeInteger(value) && value >= 0;

/** A positive whole number in plain decimal digits, without sign, leading zero, point or exponent. */
const WHOLE_NUMBER = /^[1-9][0-9]*$/;

export const usageError = (option, reason) => ({ ok: false, option, reason });

/**
 * The forms of the `ask` options, without the request file. Returns `{ok: true, options}` with the
 * values by option name, or `{ok: false, option, reason}`. Never throws.
 * @param {unknown} args the arguments after `ask`
 */
export function parseAskArguments(args) {
  const parsed = parseOptionForms(args, ASK_OPTIONS, 'ask');
  if (!parsed.ok) return parsed;
  for (const required of ['--request', '--root']) {
    if (!Object.hasOwn(parsed.options, required)) return usageError(required, 'missing required option');
  }
  // The level is a statement of the caller, checked for form only (the rule of the recipe,
  // `isThinkingLevel`); this entry holds no list of levels. An empty value, a value with control or
  // invisible characters and one that starts with `--` are refused above already.
  const thinking = parsed.options['--thinking'];
  if (thinking !== undefined && !isThinkingLevel(thinking)) {
    if (thinking.length > MAX_THINKING_LENGTH) return usageError('--thinking', `at most ${MAX_THINKING_LENGTH} characters`);
    if (thinking.startsWith('-')) return usageError('--thinking', 'must not start with -');
    return usageError('--thinking', 'only the characters a-z, A-Z, 0-9, -, _ and . are allowed');
  }
  // The recipe puts no level into the argument list of a resumed session, so `--thinking` with
  // `--session` is refused here.
  if (thinking !== undefined && Object.hasOwn(parsed.options, '--session')) return usageError('--thinking', 'only for a new session');
  // Routes: one route or one fallback list, never with a model of its own; the two
  // control files only with one of them.
  const has = (option) => Object.hasOwn(parsed.options, option);
  if (has('--route') && has('--fallback')) return usageError('--route', 'not with --fallback');
  const routed = has('--route') || has('--fallback');
  if (routed && has('--model')) return usageError('--model', 'not with --route or --fallback (the route names the model)');
  for (const option of ['--routes', '--state']) if (has(option) && !routed) return usageError(option, 'only with --route or --fallback');
  // The origin: a given one (`<tool>:<id>`) or the origin record of a handoff, never both.
  if (has('--origin') && has('--origin-record')) return usageError('--origin-record', 'not with --origin');
  if (has('--origin') && parseOriginOption(parsed.options['--origin']) === null) return usageError('--origin', ORIGIN_OPTION_REASON);
  if (has('--origin-record') && parseOriginRecord(parsed.options['--origin-record']) === null) return usageError('--origin-record', ORIGIN_RECORD_REASON);
  return parsed;
}

/**
 * The forms of the options of one subcommand (`ask`, `versions`), the one reading of option forms of
 * the entry: `table` names each option and its kind (`text`, `number` or `flag`); a number option has
 * its limit in `NUMBER_LIMITS`. `label` is the fixed name of the subcommand for arguments that cannot
 * be read. Returns `{ok: true, options}` with the values by option name, or `{ok: false, option,
 * reason}`. No option is required here. Never throws.
 * @param {unknown} args
 * @param {Readonly<Record<string, 'text'|'number'|'flag'>>} table
 * @param {string} label
 */
export function parseOptionForms(args, table, label) {
  try {
    if (!Array.isArray(args)) return usageError(label, 'arguments not readable');
    const list = [...args];
    const options = Object.create(null);
    for (let i = 0; i < list.length; i += 1) {
      const name = list[i];
      // A refusal never echoes an argument of the caller: it names a known option or the fixed label.
      if (typeof name !== 'string') return usageError('argument', 'unknown option');
      if (!Object.hasOwn(table, name)) {
        const equals = name.indexOf('=');
        const before = equals === -1 ? undefined : name.slice(0, equals);
        if (before !== undefined && Object.hasOwn(table, before)) return usageError(before, 'value must be given as a separate argument');
        return usageError('argument', 'unknown option');
      }
      if (Object.hasOwn(options, name)) return usageError(name, 'given more than once');
      const kind = table[name];
      if (kind === 'flag') {
        options[name] = true;
        continue;
      }
      // The next argument is the value; one that starts with `--` is the next option, not a value.
      const value = list[i + 1];
      if (typeof value !== 'string' || value.startsWith('--')) return usageError(name, 'value missing');
      i += 1;
      if (value.trim() === '') return usageError(name, 'value is empty');
      if (HIDDEN_IN_VALUE.test(value)) return usageError(name, 'value contains NUL, control or invisible characters');
      if (kind === 'number') {
        if (!WHOLE_NUMBER.test(value)) return usageError(name, 'must be a positive whole number');
        const number = Number(value);
        const limit = NUMBER_LIMITS[name];
        if (!(number <= limit)) return usageError(name, `above the limit the building block accepts (${limit})`);
        options[name] = number;
      } else {
        options[name] = value;
      }
    }
    return { ok: true, options };
  } catch {
    return usageError(label, 'arguments not readable');
  }
}

/**
 * The plain form of an extended Windows spelling of a resolved path, for both device prefixes (`\\?\`
 * and `\\.\`): `\\?\X:\...` and `\\.\X:\...` as `X:\...`, `\\?\UNC\server\share\...` and
 * `\\.\UNC\server\share\...` as `\\server\share\...` (`UNC` in any letter case; `path.resolve` keeps
 * these prefixes, and both spellings name the same file). Any other text as it is.
 */
function plainWindowsForm(file) {
  const unc = /^\\\\[?.]\\UNC\\/i.exec(file);
  if (unc !== null) return `\\\\${file.slice(unc[0].length)}`;
  const drive = /^\\\\[?.]\\([A-Za-z]:)(?:\\|$)/.exec(file);
  if (drive !== null) return `${drive[1]}\\${file.slice(drive[0].length)}`;
  return file;
}

/**
 * The one text of a place on Windows, for the comparison (`atOrBelow`): the resolved absolute path (the
 * callers resolve it before, and refuse it before when it cannot be placed) in its plain form, resolved
 * once more:
 * `path.win32.resolve(plainWindowsForm(file))`. The resolution after the mapping gives a place exactly
 * one text whichever spelling arrived (the root of a share is `\\server\share\` from `\\server\share`,
 * `\\server\share\` and `\\.\UNC\server\share` alike, and a drive root is `X:\`).
 */
const placeText = (file) => path.win32.resolve(plainWindowsForm(file));

/**
 * The text form of a resolved absolute path for the comparison with another one: on Windows its one
 * text (`placeText`), then the letters A to Z taken as a to z (as the building blocks compare caller
 * paths there). `/` and `\` need no step of their own: the resolution on Windows writes every separator
 * as `\`. On other platforms the text as it is.
 */
const comparable = (file) => (process.platform === 'win32' ? placeText(file).replace(/[A-Z]/g, (letter) => letter.toLowerCase()) : file);

/**
 * True when the resolved absolute path `file` is the resolved absolute path `root` or lies below it,
 * decided segment by segment on the two texts alone: equal, or `file` starts with `root` and a
 * separator (so `<root>-logs` is not below `<root>`). No access to the file system. No exported helper
 * of the repository fits exactly: `tools/shared/paths.mjs` `isInside` relies on `path.relative`, whose
 * case rule on Windows is wider than A to Z, `protocol/validate.mjs` `isInsideExact` compares with case,
 * and the text form of `tools/claude/outside.mjs` is not exported. The one comparison of the entry
 * for a file of the caller against a workspace root (`--log` here, the record file of `versions`).
 */
export function atOrBelow(root, file) {
  const base = comparable(root);
  const target = comparable(file);
  if (target === base) return true;
  return target.startsWith(base.endsWith(path.sep) ? base : `${base}${path.sep}`);
}

/**
 * A complete root of its own, one condition on the root as `path.win32.parse` gives it: a drive root
 * (`X:\`, the letter and the separator) or the root of a share (`\\server\share`, with or without the
 * separator at the end) whose server is neither `?` nor `.` (those two are the device prefixes `\\?\`
 * and `\\.\`). Every other root is not complete: empty, `\`, `X:` without the separator, and a device
 * prefix (`\\?\Volume{...}\`, `\\?\GLOBALROOT\`, `\\.\pipe\`, `\\?\UNC` without a server).
 */
const COMPLETE_ROOT = /^(?:[A-Za-z]:\\|\\\\(?![?.]\\)[^\\]+\\[^\\]+\\?)$/;

/** Two separators (`\` or `/`) at the start of a text: it names a root of its own, a share or a device. */
const OWN_ROOT = /^[\\/]{2}/;

/** The root of a text as `path.win32.parse` gives it, the letters A to Z taken as a to z, with the separator at the end. */
function rootKey(text) {
  const root = path.win32.parse(text).root.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
  return root.endsWith('\\') ? root : `${root}\\`;
}

/**
 * True when a path can be compared with a folder path by text (`atOrBelow`). `file` is the path as the
 * caller gave it (or already resolved); `resolve` is the resolution of the caller, against its working
 * folder (default `path.win32.resolve`, against the working folder of the process; a test injects its
 * own). On Windows a path can be placed only when the plain form of its resolution
 * (`plainWindowsForm`) carries a complete root of its own (`COMPLETE_ROOT`), and the root after the
 * second resolution (`resolve` of that plain form) is that same root, apart from the letter case and a
 * separator at the end (`rootKey`). With a complete root the second resolution takes nothing from the
 * working folder: `path.win32.resolve` reads the working folder only while the text has no drive with
 * a separator and no root of a share, and a text with a complete root is absolute and names its device,
 * so the resolution ends on that text. So `\\?\UNC\server` (whose plain form `\\server` has the root
 * `\`), a device path (`\\?\Volume{...}\`, `\\.\pipe\`) and a text that names no root of a share cannot
 * be placed, whatever the working folder is. A text that starts with two separators names its own root,
 * which its resolution must keep: `path.win32.resolve` reads `\\server` as a folder on the drive or the
 * share of the working folder, and that root is not the one of the text. The callers of `atOrBelow`
 * refuse a path that cannot be placed before anything is opened. On other platforms every text can be
 * compared as it is.
 */
export function placeable(file, resolve = (text) => path.win32.resolve(text)) {
  if (process.platform !== 'win32') return true;
  const plain = plainWindowsForm(resolve(file));
  if (!COMPLETE_ROOT.test(path.win32.parse(plain).root)) return false;
  const named = OWN_ROOT.test(file) ? plainWindowsForm(file.replaceAll('/', '\\')) : plain;
  if (rootKey(named) !== rootKey(plain)) return false;
  return rootKey(resolve(plain)) === rootKey(plain);
}

/**
 * The run log is a file of the caller: the reviewed folder (the workspace root) is content the caller
 * does not control, so a `--log` at or below it could be steered by a link prepared there (and a
 * guest could read the log in the next run). Decided on the resolved texts before anything is opened;
 * a log or a root that cannot be placed (`placeable`) is refused as well, since the rule cannot be
 * decided for it. `root` and `log` are the texts as the caller gave them (or resolved), `resolve` the
 * resolution of the caller against its working folder (default `path.resolve`, against the working
 * folder of the process). Returns null, or `{ok: false, option, reason}`.
 */
export function logPathRefusal(root, log, resolve = (text) => path.resolve(text)) {
  if (!placeable(root, resolve) || !placeable(log, resolve)) return usageError('--log', 'cannot be placed against the workspace root (a device path that is neither a drive nor a UNC path)');
  return atOrBelow(resolve(root), resolve(log)) ? usageError('--log', 'must lie outside the workspace root') : null;
}

/**
 * The target of `--answer` is a file of the caller, for the same reason as the run log: a target at or
 * below the workspace root is refused, decided by the text rule of `--log` (`placeable`, `atOrBelow`)
 * on the resolved texts; a target that is the file of `--log` (the same text by that rule) is refused,
 * so the two writers never share a file; and a target that is already there (anything `lstat` sees: a
 * file, a folder, a link, also a dangling one) is refused, so an earlier answer is never replaced. Any
 * other error of that look than "not there" refuses as well, since the rule cannot be decided. `root`,
 * `answer` and `log` (undefined without `--log`) are the texts as the caller gave them, `resolve` the
 * resolution of the caller against its working folder. Returns null, or `{ok: false, option, reason}`.
 * The look at the file system is the last step; nothing is opened or created here.
 */
export function answerPathRefusal(root, answer, log, resolve = (text) => path.resolve(text)) {
  if (!placeable(root, resolve) || !placeable(answer, resolve)) return usageError('--answer', 'cannot be placed against the workspace root (a device path that is neither a drive nor a UNC path)');
  const target = resolve(answer);
  if (atOrBelow(resolve(root), target)) return usageError('--answer', 'must lie outside the workspace root');
  if (log !== undefined && comparable(resolve(log)) === comparable(target)) return usageError('--answer', 'must not be the file of --log');
  try {
    fs.lstatSync(target);
    return usageError('--answer', 'file already exists');
  } catch (error) {
    if (error && error.code === 'ENOENT') return null;
    return usageError('--answer', 'location cannot be checked');
  }
}

/**
 * The answer text of a call result for `--answer`: the field `answer` the building block returns for
 * the run of this call, when it is a text of at least one character that the block read completely
 * and decoded strictly (a result whose `answerValid` is false carries a lossy or empty text, and Codex
 * sets it so for an answer file that is not a regular file, is above its read limit or is not valid
 * UTF-8). Claude Code and Mistral Vibe carry the field only for an answer of the run (the text of
 * `result`, the answer `selectAnswer` assigned to this run, read from a source that was valid UTF-8),
 * also when a failure after that evaluation ended the call; Codex carries the text of the answer
 * file of its own folder and says with `answerOfRound` whether its evaluation bound that text to this
 * run (the final message of this run); a Codex answer without that binding is none. A text that is
 * not lossless as UTF-8 (a lone surrogate, which would be written as U+FFFD) is none as well.
 * Otherwise undefined: there is no readable answer.
 */
export function answerTextOf(result) {
  const answer = ownField(result, 'answer');
  if (typeof answer !== 'string' || answer === '') return undefined;
  if (ownField(result, 'answerValid') === false) return undefined;
  if (ownField(result, 'answerOfRound') === false) return undefined;
  if (Buffer.from(answer, 'utf8').toString('utf8') !== answer) return undefined;
  return answer;
}

/** The fixed line of each state of the answer file, printed before the line `log:` (text mode); the error line also on stderr with `--json`. */
export const ANSWER_LINES = Object.freeze({
  written: 'answer: written - one file',
  none: 'answer: none - no readable answer of this run',
  error: 'answer: error - answer file could not be written',
});

/**
 * Create the answer file and write the answer as UTF-8, exclusively: the open fails when anything is
 * at the path (`wx`), so a file that appeared after the check of the target is never overwritten. One
 * open, one write, one close. `written` only when the write reports exactly the number of bytes of
 * the answer and the close does not throw; a shorter write leaves a partial file, which is not an
 * answer file (`error`). No retry, no repair, no removal. Returns `written` or `error`.
 */
export function writeAnswerFile(file, text, write = fs.writeSync, close = fs.closeSync) {
  let fd;
  let written = false;
  try {
    fd = fs.openSync(file, 'wx');
    const bytes = Buffer.from(text, 'utf8');
    written = write(fd, bytes) === bytes.length;
  } catch {
    written = false;
  }
  if (fd === undefined) return 'error';
  try {
    close(fd);
  } catch {
    return 'error';
  }
  return written ? 'written' : 'error';
}

const BOM = [0xef, 0xbb, 0xbf];

/**
 * The request file: read once as bytes within `MAX_REQUEST_BYTES`, decoded strictly, and the fields
 * `tool` and `type` read with the strict JSON reader. Returns `{ok: true, text, tool, type}` with the
 * decoded text (handed to the building block as it is), or `{ok: false, option, reason}`, where
 * `option` is `--request` or the field of the request. Never throws, resolves no request path.
 */
export function readRequestFile(file) {
  try {
    const read = readBoundedFile(file, MAX_REQUEST_BYTES);
    if (!read.ok) return usageError('--request', read.over ? `request file exceeds the limit of ${MAX_REQUEST_BYTES} bytes` : 'request file cannot be read');
    return readRequestBytes(read.bytes);
  } catch {
    return usageError('--request', 'request file cannot be read');
  }
}

/**
 * The bytes of a request, by the rules of `readRequestFile` (the one strict reader of the entry, also
 * for the request of a handoff envelope): at most `MAX_REQUEST_BYTES`, no byte order mark, strict UTF-8,
 * the strict JSON reader, a JSON object with a known `tool`. Returns `{ok: true, text, tool, type}` or
 * `{ok: false, option, reason}` (`option` is `request` or a field of the request). Never throws.
 * @param {Uint8Array} bytes
 */
export function readRequestBytes(bytes) {
  try {
    if (!(bytes instanceof Uint8Array)) return usageError('request', 'request cannot be read');
    if (bytes.length > MAX_REQUEST_BYTES) return usageError('request', `request exceeds the limit of ${MAX_REQUEST_BYTES} bytes`);
    if (bytes.length >= BOM.length && BOM.every((byte, i) => bytes[i] === byte)) return usageError('request', 'byte order mark is not allowed');
    const decoded = decodeStrict(bytes);
    if (!decoded.valid) return usageError('request', 'not valid UTF-8');
    let value;
    try {
      value = parseStrictJson(decoded.text, RESERVED_KEYS);
    } catch (error) {
      // Fixed reasons of the entry, never the message of the reader; a key is named only when it is a
      // field of the request (the reader checks a reserved key before a duplicate one).
      const key = error instanceof StrictJsonError && typeof error.key === 'string' ? error.key : undefined;
      if (key === undefined) return usageError('request', 'invalid JSON');
      return usageError(REQUEST_REQUIRED_FIELDS.includes(key) ? key : 'request', RESERVED_KEYS.includes(key) ? 'reserved key' : 'duplicate key');
    }
    if (!isPlainObject(value)) return usageError('request', 'must be a JSON object');
    const tool = ownField(value, 'tool');
    if (tool === undefined) return usageError('tool', 'missing required field');
    if (typeof tool !== 'string' || !TOOLS.includes(tool)) return usageError('tool', `unknown tool (allowed: ${TOOLS.join(', ')})`);
    const type = ownField(value, 'type');
    return { ok: true, text: decoded.text, tool, type: typeof type === 'string' ? type : undefined };
  } catch {
    return usageError('request', 'request cannot be read');
  }
}

/**
 * The rules of the table in README.md that depend on the tool, and the forms of model and session
 * that the building block would refuse. Returns the options of the call, or `{ok: false, option,
 * reason}`.
 */
export function callOptionsFor({ tool, type, options, text, root, env }) {
  const model = options['--model'];
  const session = options['--session'];
  const maxTurns = options['--max-turns'];
  const thinking = options['--thinking'];
  if (tool === 'codex' && maxTurns !== undefined) return usageError('--max-turns', 'not an option for codex (its building block has no turn limit)');
  // For Claude Code exactly the five levels its recipe passes (`tools/claude/recipe.mjs`
  // `THINKING_LEVELS`), and only without a route: the level is not passed over routes.
  if (tool === 'claude' && thinking !== undefined && !CLAUDE_LEVELS.includes(thinking)) return usageError('--thinking', `for claude only ${CLAUDE_LEVELS.slice(0, -1).join(', ')} or ${CLAUDE_LEVELS.at(-1)}`);
  if (tool === 'claude' && thinking !== undefined && (options['--route'] !== undefined || options['--fallback'] !== undefined)) return usageError('--thinking', 'for claude not with --route or --fallback');
  // For Codex exactly the two levels its recipe passes (`tools/codex/recipe.mjs` `THINKING_LEVELS`).
  if (tool === 'codex' && thinking !== undefined && !CODEX_LEVELS.includes(thinking)) return usageError('--thinking', `for codex only ${CODEX_LEVELS.join(' or ')}`);
  if (session !== undefined && type !== 'plan_discussion') return usageError('--session', 'only with a plan_discussion request');
  // The model and the session forms the recipes accept (`tools/<tool>/recipe.mjs`, `buildCall`).
  if (model !== undefined && !PLAIN_TOKEN.test(model)) return usageError('--model', 'must be a plain name (no white space, no leading -)');
  if (session !== undefined) {
    const plain = tool === 'codex' ? THREAD_ID.test(session) : PLAIN_TOKEN.test(session);
    if (!plain) return usageError('--session', tool === 'codex' ? 'must be a plain identifier (letters, digits, -)' : 'must be a plain token (no white space, no leading -)');
  }
  const call = { requestText: text, root, timeoutMs: options['--timeout-ms'] ?? DEFAULT_TIMEOUT_MS, env };
  if (tool !== 'codex') call.maxTurns = maxTurns ?? DEFAULT_MAX_TURNS;
  if (model !== undefined) call.model = model;
  if (thinking !== undefined) call.thinking = thinking;
  if (session !== undefined) call.sessionId = session;
  return { ok: true, call };
}

/** Copy the fields `names` of a plain object that are text, numbers, booleans or null. */
function plainFields(object, names) {
  const copy = {};
  for (const name of names) {
    const value = ownField(object, name);
    if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) copy[name] = value;
  }
  return copy;
}

/** The proof record of a result for the output: its fields of the protocol only, or null. */
export function proofOf(result) {
  const proof = ownField(result, 'proof');
  if (!isPlainObject(proof)) return null;
  const copy = plainFields(proof, PROOF_FIELDS.filter((field) => field !== 'usage'));
  const usage = ownField(proof, 'usage');
  if (isPlainObject(usage)) copy.usage = plainFields(usage, USAGE_FIELDS);
  return copy;
}

/** The finding id of the item at `position` (from 1) of a run: `<run id>-f` and at least three digits. */
export const findingIdOf = (runId, position) => `${runId}-f${String(position).padStart(3, '0')}`;

/**
 * The findings of a result for the output: the items (each with its fields of today, `class`, a text
 * or null, and `finding_id`, `findingIdOf` of its position in the list), the discarded lines, the notes
 * (with `duplicate_finding_id` once when two or more items have the same `id`) and the open points
 * (`open_items`, the fields of an item without `level`, `class` and `finding_id`), or null.
 */
function findingsOf(result, runId) {
  const findings = ownField(result, 'findings');
  if (!isPlainObject(findings)) return null;
  const list = (value) => (Array.isArray(value) ? value.filter(isPlainObject) : []);
  const placed = (entry, names) => {
    const copy = plainFields(entry, names);
    const line = ownField(entry, 'line');
    copy.line = isPlainObject(line) ? plainFields(line, ['from', 'to']) : null;
    return copy;
  };
  const items = list(ownField(findings, 'items')).map((item, index) => {
    const copy = placed(item, ['id', 'level', 'file', 'section', 'text']);
    const assigned = ownField(item, 'class');
    copy.class = typeof assigned === 'string' ? assigned : null;
    copy.finding_id = findingIdOf(runId, index + 1);
    return copy;
  });
  const discarded = list(ownField(findings, 'discarded')).map((entry) => plainFields(entry, ['line', 'reason']));
  const notesInput = ownField(findings, 'notes');
  const notes = Array.isArray(notesInput) ? notesInput.filter((note) => typeof note === 'string') : [];
  const ids = items.map((item) => item.id).filter((id) => typeof id === 'string');
  if (new Set(ids).size < ids.length && !notes.includes('duplicate_finding_id')) notes.push('duplicate_finding_id');
  const status = ownField(findings, 'status');
  const openItems = list(ownField(findings, 'open_items')).map((entry) => placed(entry, ['id', 'file', 'section', 'text']));
  return { status: typeof status === 'string' ? status : null, items, discarded, notes, open_items: openItems };
}

/**
 * The reasons of a `no_answer` result after which a proof record still counts for this call: the
 * three reasons `readVerdictLine` (protocol/validate.mjs) gives for a text answer without a verdict
 * (the answer ends inside an open code block, more than one verdict line, no verdict line outside code
 * blocks). The answer check reaches them only after the exit code and the proof record have passed and
 * the answer text was readable. Every other reason, and every other state but `approved` and
 * `revise`, is a refusal of the block: its record is not proven. Compared by exact equality.
 */
export const NO_VERDICT_REASONS = Object.freeze([
  'answer ends inside an open code block',
  'more than one verdict line',
  'no verdict line',
]);

/** True when the state carries a verdict (`approved` or `revise`); then the whole findings part is printed. */
const hasVerdict = (state) => state === 'approved' || state === 'revise';

/**
 * True when the block accepted the run of a result with this state and reason: a verdict, `answered`
 * (the readable answer of a `plain_question` request), or `no_answer` with exactly one of the reasons
 * of a readable answer without a verdict (`NO_VERDICT_REASONS`). Any other result is a refusal of the
 * block, also when its record is formally complete. The one rule of the entry (`ask` and `versions
 * --check`; `versions` takes no `answered`).
 */
export const acceptedFor = (state, reason) => hasVerdict(state) || state === 'answered' || (state === 'no_answer' && NO_VERDICT_REASONS.includes(reason));

/**
 * True when a proof record is complete and valid, decided by the answer check of the protocol
 * (`checkAnswer`, protocol/README.md "Answer check") and independent of the verdict line of the
 * guest: the check reads exit code, proof record and the verdict line (as recognized by
 * `readVerdictLine`) in this order; it gets the record with
 * exit code 0 and, as answer, exactly the approval line, so its result is `approved` exactly when the
 * exit code and the proof record pass (a record of a run with another exit code does not, because its
 * field `exit_code` must be 0 then). The answer of the guest plays no part. Never throws.
 * @param {unknown} proof
 */
export function proofComplete(proof) {
  if (proof === null || proof === undefined) return false;
  return checkAnswer({ exitCode: 0, proof, answer: VERDICT_APPROVED }).state === 'approved';
}

/**
 * The raw values of the field `observations` of a call result, one own read per key of
 * `OBSERVATION_RULES` (a key the result does not carry is undefined). The raw object stays here; only
 * `runBlock` reads these values.
 */
function observationsOf(result) {
  const observations = ownField(result, 'observations');
  const values = Object.create(null);
  for (const key of Object.keys(OBSERVATION_RULES)) values[key] = ownField(observations, key);
  return values;
}

/**
 * The values of the block `run` after `id`, one `{state, value}` per key of `RUN_KEYS`, in that order.
 * `startedAt` and `endedAt` are the two readings of the clock of `ask` around the call of the building
 * block. `model` and `thinking` are the options `--model` and `--thinking` of the call (undefined when not
 * given). A value from the guest (the proof record, `observations`) is `observed` only when `proven` is
 * true and the value passes its rule, otherwise `not_observed`; a key without a source for `tool` is
 * `not_supported`. Every state but `observed` has the value null.
 */
export function runBlock({ startedAt, endedAt, tool, model, thinking, proven, proof, observations }) {
  const observed = (value) => ({ state: 'observed', value });
  const none = (state) => ({ state, value: null });
  const fromGuest = (read, valid) => {
    if (proven !== true) return none('not_observed');
    const value = read();
    return valid(value) ? observed(value) : none('not_observed');
  };
  const usage = (field) => () => ownField(ownField(proof, 'usage'), field);
  const sources = OBSERVATION_SOURCES[tool] ?? [];
  const extra = (key) => {
    if (!sources.includes(key)) return none('not_supported');
    return fromGuest(() => ownField(observations, key), OBSERVATION_RULES[key] === 'text' ? runTextValid : runCountValid);
  };
  return {
    started_at: observed(new Date(startedAt).toISOString()),
    ended_at: observed(new Date(endedAt).toISOString()),
    call_duration_ms: observed(endedAt - startedAt),
    guest_duration_ms: fromGuest(() => ownField(proof, 'duration_ms'), (value) => typeof value === 'number' && Number.isFinite(value) && value > 0),
    model_requested: model === undefined ? none('not_requested') : observed(model),
    model_reported: fromGuest(() => ownField(proof, 'model'), (value) => typeof value === 'string' && value.trim() !== ''),
    route_provider: extra('route_provider'),
    model_provider: none('not_supported'),
    thinking_requested: tool !== 'vibe' && tool !== 'codex' && tool !== 'claude' ? none('not_supported') : thinking === undefined ? none('not_requested') : observed(thinking),
    thinking_effective: extra('thinking_effective'),
    input_tokens: fromGuest(usage('input_tokens'), runCountValid),
    output_tokens: fromGuest(usage('output_tokens'), runCountValid),
    cached_input_tokens: extra('cached_input_tokens'),
    cache_creation_input_tokens: extra('cache_creation_input_tokens'),
  };
}

/**
 * The one entry of the run log for a call: time, tool, version, model, duration, tokens, state and the
 * number of findings per level. A value the run does not prove is null, never an estimate: `proven`
 * is true only for a record that passes `proofComplete` and that the block accepted for this call
 * (see `runAsk`). The counts per level are those of the findings list the block
 * returned (null without one, or without a proven record). After these fields the two constants
 * `format_version` (`FORMAT_VERSION`) and `rubric_id` (`RUBRIC_ID`), then `run_id` (the run id) and
 * `run` (the block `run` without `id`). Directly after `run` the four fields of format 5:
 * `request_type` (`requestTypeOf`), `session_id` (the session id of a proven record, otherwise null,
 * the value of the JSON output), `reason` (the reason of the result, the text of the JSON output) and
 * `abort_reason` (`abortReasonOf`, the one field that takes a value from a record that is not proven).
 * Format 7 adds `origin` (the origin of the call, the value of the JSON output) directly after
 * `session_id`, in every entry. With `--answer`, `answer_file` (`written`, `none` or `error`,
 * see `runAsk`) stands before `format_version`; without it the key is absent. For a seat of `panel`
 * (`askOutcome` with `panel`), the field `panel` (`{id, seat, round}`) comes last; a run of `ask`
 * without `panel` has no such key. A call through a route carries the field `route` with the
 * route id after `abort_reason` (before `panel`), whatever the proof shows; without a route the key is
 * absent. No request text, no answer, and no environment value but the two of `origin`
 * (`origin.session_id` from its fixed variable and `origin.host_label`; `scripts/origin.mjs`). For a
 * `plain_question` request (`requestType`) `rubric_id` is null; `findings` is then null as well (the
 * caller hands in none).
 */
export function logEntry({ time, tool, state, proof, proven, findings, runId, run, requestType, sessionId, origin, reason, abortReason, answerFile, panel, route }) {
  const sure = proven === true && proof !== null;
  const text = (value) => (sure && typeof value === 'string' && value.trim() !== '' ? value : null);
  const count = (value) => (sure && Number.isSafeInteger(value) && value >= 0 ? value : null);
  const usage = sure && isPlainObject(proof.usage) ? proof.usage : null;
  const tokens = usage !== null && count(usage.input_tokens) !== null && count(usage.output_tokens) !== null ? { input_tokens: usage.input_tokens, output_tokens: usage.output_tokens } : null;
  const duration = sure && typeof proof.duration_ms === 'number' && Number.isFinite(proof.duration_ms) && proof.duration_ms > 0 ? proof.duration_ms : null;
  let perLevel = null;
  if (sure && findings !== null) {
    perLevel = {};
    for (const level of FINDING_LEVELS) perLevel[level] = findings.items.filter((item) => item.level === level).length;
  }
  return {
    time,
    tool,
    version: sure ? text(proof.version) : null,
    model: sure ? text(proof.model) : null,
    duration_ms: duration,
    tokens,
    state,
    findings: perLevel,
    ...(answerFile === undefined ? {} : { answer_file: answerFile }),
    format_version: FORMAT_VERSION,
    rubric_id: rubricIdOf(requestType),
    run_id: runId,
    run,
    request_type: requestType,
    session_id: sessionId,
    origin,
    reason,
    abort_reason: abortReason,
    ...(route === undefined ? {} : { route }),
    ...(panel === undefined ? {} : { panel: { id: panel.id, seat: panel.seat, round: panel.round } }),
  };
}

/**
 * Append one entry as one complete line. When the file does not end with a line ending (an append that
 * was cut short), the entry starts with a line ending, so the half line stays a line of its own that is
 * not a valid entry and this entry is readable on its own. One open, one look at the last byte, one
 * write, one close. Returns true when the line was written completely and the file was closed: the
 * write reports exactly the number of bytes of the line (fewer is a failed write), and the close does
 * not throw (a close that throws is a failed entry, also after a complete write). The look at the
 * last byte must report exactly one byte; a shorter read is a failed entry (nothing is written, the
 * file is closed once). No retry, no repair, no flush to the disk. `write` is `fs.writeSync`, `close`
 * is `fs.closeSync`, `read` is `fs.readSync`.
 */
export function appendLogLine(file, entry, write = fs.writeSync, close = fs.closeSync, read = fs.readSync) {
  let fd;
  let written = false;
  try {
    fd = fs.openSync(file, 'a+');
    const size = fs.fstatSync(fd).size;
    let prefix = '';
    if (size > 0) {
      const last = Buffer.alloc(1);
      if (read(fd, last, 0, 1, size - 1) !== 1) throw new Error('short read of the last byte');
      if (last[0] !== 0x0a) prefix = '\n';
    }
    const line = Buffer.from(`${prefix}${JSON.stringify(entry)}\n`, 'utf8');
    written = write(fd, line) === line.length;
  } catch {
    written = false;
  }
  if (fd === undefined) return false;
  try {
    close(fd);
  } catch {
    return false;
  }
  return written;
}

// ---------------------------------------------------------------------------------------------
// Handoff (`--handoff`): Mistral Vibe as guest from a Codex session on Windows
//
// Inside the Codex sandbox on Windows Vibe cannot start its hooks (README.md, "Mistral Vibe as guest
// from Codex (Windows)"). With `--handoff`, `ask` checks the call as it would before the start, writes
// one envelope into the handoff folder below the working folder and starts nothing; the Codex hook
// `tools/codex/hooks/posttool-vibe-handoff-run.mjs` reads it on the host and runs the same `ask` there.

/** The handoff folder: a fixed folder below the working folder of the caller. */
export const HANDOFF_FOLDER = '.modelquorum-handoff';

/** The name form of one handoff below the handoff folder: `handoff-` and 24 lower-case hexadecimal digits (12 random bytes). */
export const HANDOFF_ID = /^handoff-[0-9a-f]{24}$/;

/** The number of random bytes in a handoff id. */
export const HANDOFF_RANDOM_BYTES = 12;

/** The file names in one handoff folder: envelope, claimed envelope, request copy, answer. */
export const HANDOFF_FILES = Object.freeze({ envelope: 'envelope.json', claimed: 'envelope.claimed.json', request: 'request.json', answer: 'answer.md' });

/**
 * The largest time limit of a handed-off call, and its default: the hook that runs it has 600 seconds
 * in Codex (its entry sets `timeout: 600`), and the call must end before that.
 */
export const HANDOFF_MAX_TIMEOUT_MS = 540000;

/**
 * The fields of an envelope, in the order they are written; `thinking` is optional. `origin` (format 2)
 * is the origin record of the handing session (`recordOf`, without `host`): always written, optional
 * when read (an envelope of format 1 has none).
 */
export const ENVELOPE_FIELDS = Object.freeze(['format_version', 'request_base64', 'root', 'model', 'max_turns', 'timeout_ms', 'thinking', 'origin']);

/** The value of `format_version` of an envelope that `ask --handoff` writes. Format 2: the field `origin`. */
export const ENVELOPE_FORMAT_VERSION = 2;

/** The values of `format_version` the Codex hook reads; `origin` only in format 2. */
export const ENVELOPE_READ_VERSIONS = Object.freeze([1, 2]);

/** The options that cannot go with `--handoff`. */
export const HANDOFF_EXCLUDED = Object.freeze(['--session', '--json', '--answer', '--log', '--route', '--fallback', '--routes', '--state', '--origin-record']);

/** The fixed number of tries for a fresh handoff folder before `ask` gives up. */
const HANDOFF_TRIES = 5;

/**
 * The rule for the workspace root of a handoff, on two resolved absolute texts (the rule of `atOrBelow`:
 * segment by segment, on Windows A to Z without case and both separators): the root lies truly below
 * the working folder `cwd`, and the root and the handoff folder `cwd/.modelquorum-handoff` are disjoint
 * in both directions. So the envelope, the request copy and the answer lie outside the root and inside
 * the working folder. Returns null or a fixed reason. No access to the file system.
 */
export function handoffRootRefusal(cwd, root) {
  if (!placeable(cwd) || !placeable(root)) return 'cannot be placed against the working folder (a device path that is neither a drive nor a UNC path)';
  const folder = path.join(cwd, HANDOFF_FOLDER);
  if (!atOrBelow(cwd, root)) return 'must lie below the working folder';
  if (atOrBelow(root, cwd)) return 'must not be the working folder';
  if (atOrBelow(folder, root)) return 'must not lie in the handoff folder';
  if (atOrBelow(root, folder)) return 'must not contain the handoff folder';
  return null;
}

/**
 * Create one fresh handoff folder below `cwd` and write the envelope there: the handoff folder is created
 * when it is missing, the folder of this handoff exclusively (it must not exist; another random part
 * then, at most `HANDOFF_TRIES` times), the envelope first as `envelope.json.tmp` (`wx`, one write,
 * fsync, close), then renamed to `envelope.json`. On any failure the own `.tmp` file and the own empty
 * folder are removed. Returns `{ok: true, relative}` (the path of the envelope relative to `cwd`, with
 * `/`) or `{ok: false}`. Never throws.
 */
export function writeHandoffEnvelope({ cwd, envelope, randomBytes, write = fs.writeSync }) {
  const base = path.join(cwd, HANDOFF_FOLDER);
  try {
    fs.mkdirSync(base);
  } catch (error) {
    if (!error || error.code !== 'EEXIST') return { ok: false };
  }
  let id;
  let folder;
  for (let attempt = 0; attempt < HANDOFF_TRIES && folder === undefined; attempt += 1) {
    let candidate;
    try {
      candidate = `handoff-${Buffer.from(randomBytes(HANDOFF_RANDOM_BYTES)).toString('hex')}`;
    } catch {
      return { ok: false };
    }
    if (!HANDOFF_ID.test(candidate)) return { ok: false };
    try {
      fs.mkdirSync(path.join(base, candidate));
      id = candidate;
      folder = path.join(base, candidate);
    } catch (error) {
      if (!error || error.code !== 'EEXIST') return { ok: false };
    }
  }
  if (folder === undefined) return { ok: false };
  const temporary = path.join(folder, `${HANDOFF_FILES.envelope}.tmp`);
  const bytes = Buffer.from(JSON.stringify(envelope), 'utf8');
  let fd;
  try {
    fd = fs.openSync(temporary, 'wx');
    if (write(fd, bytes) !== bytes.length) throw new Error('short write');
    fs.fsyncSync(fd);
    const closing = fd;
    fd = undefined;
    fs.closeSync(closing);
    fs.renameSync(temporary, path.join(folder, HANDOFF_FILES.envelope));
    return { ok: true, relative: `${HANDOFF_FOLDER}/${id}/${HANDOFF_FILES.envelope}` };
  } catch {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // the descriptor is gone either way
      }
    }
    try {
      fs.unlinkSync(temporary);
    } catch {
      // not there: nothing to remove
    }
    try {
      fs.rmdirSync(folder);
    } catch {
      // not empty or gone: left as it is
    }
    return { ok: false };
  }
}

/**
 * `ask --handoff`, after the option forms: the refusals that end with a usage error,
 * the full check of the Vibe block without a start, and the envelope. Returns the outcome `runAsk`
 * prints: a refusal (`{refused: true, ...}`) or `{refused: false, handoff: true, exit, lines}`.
 */
function handoffOutcome({ options, env, cwd, platform, randomBytes, checkVibe, handoffWrite, refuse }) {
  if (platform !== 'win32') return refuse(usageError('--handoff', 'only on Windows'));
  for (const option of HANDOFF_EXCLUDED) {
    if (Object.hasOwn(options, option)) return refuse(usageError(option, 'not with --handoff'));
  }
  const timeoutMs = options['--timeout-ms'] ?? HANDOFF_MAX_TIMEOUT_MS;
  if (timeoutMs > HANDOFF_MAX_TIMEOUT_MS) return refuse(usageError('--timeout-ms', `at most ${HANDOFF_MAX_TIMEOUT_MS} with --handoff`));
  const at = (value) => path.resolve(cwd, value);
  const request = readRequestFile(at(options['--request']));
  if (!request.ok) return refuse(request);
  if (request.tool !== 'vibe') return refuse(usageError('--handoff', 'only for tool vibe'));
  if (request.type === 'plain_question') return refuse(usageError('--handoff', 'not available for plain_question'));
  const prepared = callOptionsFor({ tool: request.tool, type: request.type, options, text: request.text, root: at(options['--root']), env: undefined });
  if (!prepared.ok) return refuse(prepared);
  const { root, thinking, maxTurns } = prepared.call;
  // The envelope always names the model of the call (the hook runs `ask` with it as `--model`): the
  // option, or the default model of the Vibe recipe without it.
  const model = prepared.call.model ?? VIBE_DEFAULT_MODEL;
  const rootRefused = handoffRootRefusal(path.resolve(cwd), root);
  if (rootRefused !== null) return refuse(usageError('--root', rootRefused));
  const failed = (reason) => ({ refused: false, handoff: true, exit: RESULT_STATES.error, lines: [lineSafe(`result: error (${RESULT_STATES.error}) - ${shown(reason)}`)] });
  let checked;
  try {
    checked = checkVibe({ requestText: request.text, root, model, thinking, maxTurns });
  } catch {
    checked = { ok: false, reason: 'call could not be checked' };
  }
  if (!checked || checked.ok !== true) return failed(typeof checked?.reason === 'string' ? checked.reason : 'call could not be checked');
  const envelope = {
    format_version: ENVELOPE_FORMAT_VERSION,
    request_base64: Buffer.from(request.text, 'utf8').toString('base64'),
    root,
    model,
    max_turns: maxTurns,
    timeout_ms: timeoutMs,
    ...(thinking === undefined ? {} : { thinking }),
    // The origin of this session without `host`: the `ask` the hook starts on the host reads its own
    // device id. No device id is read here.
    origin: recordOf(originOf({ option: options['--origin'], env, host: null })),
  };
  const written = writeHandoffEnvelope({ cwd: path.resolve(cwd), envelope, randomBytes, write: handoffWrite });
  if (!written.ok) return failed('envelope could not be written');
  return { refused: false, handoff: true, exit: 0, lines: [lineSafe(`handoff: ${written.relative}`)] };
}

const locationOf = (item) => (item.line !== null && item.line !== undefined ? (item.line.from === item.line.to ? `line:${item.line.from}` : `line:${item.line.from}-${item.line.to}`) : `section:${shown(item.section)}`);

/**
 * @param {{args: string[], callPaths: {claude: Function, codex: Function, vibe: Function}, env: object,
 *   print?: (line: string) => void, printError?: (line: string) => void, now?: () => number,
 *   randomBytes?: (size: number) => Uint8Array, cwd?: string, logWrite?: Function, logClose?: Function,
 *   logRead?: Function}} input
 *   `args`: the arguments after `ask`; `callPaths`: the call of each tool; `env`: the environment of
 *   the call; `print`: receives each line of the output (default: the console, stdout); `printError`:
 *   receives the one line of the error output in JSON mode (default: `console.error`, stderr); `now`:
 *   the wall clock of `ask`, read directly before and directly after the call of the building block
 *   (`started_at`, the time part of the run id, `ended_at`) and once more for the time in the run log
 *   (default `Date.now`); `randomBytes`: the source of the random part of the run id, called with
 *   `RUN_ID_RANDOM_BYTES` (default `crypto.randomBytes`); `cwd`: the folder a relative
 *   `--request`, `--root` or `--log` is resolved against (default: the current folder of the
 *   process); `logWrite`: the write function of the run log (default `fs.writeSync`); `logClose`:
 *   its close function (default `fs.closeSync`); `logRead`: its read function for the last byte
 *   (default `fs.readSync`); `answerWrite` and `answerClose`: the write and the close function of the
 *   answer file (default `fs.writeSync` and `fs.closeSync`); `hostSource`: the source of the device id
 *   for `origin.host` (`scripts/origin.mjs`), called at most once (default: none, so `host` is null;
 *   the entry binds `readMachineId`)
 * @returns {Promise<number>} the exit code
 */
export async function runAsk({ args, callPaths, env, print = (line) => console.log(line), printError = (line) => console.error(line), now = () => Date.now(), randomBytes = (size) => crypto.randomBytes(size), cwd = process.cwd(), logWrite = fs.writeSync, logClose = fs.closeSync, logRead = fs.readSync, answerWrite = fs.writeSync, answerClose = fs.closeSync, platform = process.platform, checkVibe = checkCallWithoutStart, handoffWrite = fs.writeSync, installedVersion, hostSource = NO_HOST_SOURCE }) {
  // The line `route:` of a call through a route is shown before the call of the building block: on
  // stdout in text mode, on the error output with `--json` (stdout stays the one JSON object).
  const announce = (line, json) => (json ? printError(line) : print(line));
  const outcome = await askOutcome({ args, callPaths, env, now, randomBytes, cwd, logWrite, logClose, logRead, answerWrite, answerClose, platform, checkVibe, handoffWrite, installedVersion, announce, hostSource });
  if (outcome.refused) {
    for (const line of outcome.usageLines) print(line);
    return outcome.exit;
  }
  if (outcome.handoff === true) {
    for (const line of outcome.lines) print(line);
    return outcome.exit;
  }
  if (outcome.jsonRequested) {
    print(outcome.json);
    for (const line of outcome.errorLines) printError(line);
    return outcome.exit;
  }
  for (const line of outcome.textLines) print(line);
  return outcome.exit;
}

/**
 * One call of `ask` as data: the same steps as `runAsk` (which prints this outcome), with both outputs
 * built from the one result of the call. `panel` (`scripts/panel.mjs`) is the second caller; it hands
 * in `panel` (`{id, seat, round}`), which only adds the field `panel` to the line of the run log
 * (`logEntry`). Returns `{refused: true, exit, usageLines, route}` for a usage error before the building
 * block (the two lines `runAsk` prints; `route` the route the call chose, or null), or `{refused: false, exit, jsonRequested, json, errorLines,
 * textLines, summary}`: `json` is the one JSON text of `--json`, `errorLines` the lines `--json`
 * prints on the error output, `textLines` the lines of the text output (each through the output
 * boundary), `summary` the values `panel` reads (`state`, `exitCode`, `verdict`, `runId`, `findings`,
 * `answerFile`, `route`: the id of the route or null, `modelRequested`: the model the call ran with or
 * null). Prints nothing but the line `route:` of a call
 * through a route, which goes to `announce(line, json, route)` before the building block is called. Takes
 * the input of `runAsk` without `print` and `printError`; `installedVersion({tool, env})` is the
 * version step of a route (default: none, so a route call ends before its block). `origin` is the
 * origin `panel` determined once for the whole panel: a seat takes it unchanged, `host` included, and
 * reads no device id itself; without it the call determines its own (`resolveOrigin`, with `hostSource`).
 */
export async function askOutcome({ args, callPaths, env, now = () => Date.now(), randomBytes = (size) => crypto.randomBytes(size), cwd = process.cwd(), logWrite = fs.writeSync, logClose = fs.closeSync, logRead = fs.readSync, answerWrite = fs.writeSync, answerClose = fs.closeSync, panel, platform = process.platform, checkVibe = checkCallWithoutStart, handoffWrite = fs.writeSync, installedVersion = NO_VERSION_STEP, announce = () => {}, origin: handedOrigin, hostSource = NO_HOST_SOURCE }) {
  askEntryCounter.count += 1;
  // The route the call chose (steps 3 to 5 of a route); a refusal carries it for `panel` (`route`: the
  // route, or null before or without a choice).
  let chosen;
  // Every line goes through the output boundary: one physical line, control characters escaped.
  const refuse = (refusal) => ({ refused: true, exit: USAGE_EXIT, usageLines: [lineSafe(ASK_USAGE), lineSafe(`usage error: ${refusal.option}: ${refusal.reason}`)], route: chosen?.route ?? null });

  const parsed = parseAskArguments(args);
  if (!parsed.ok) return refuse(parsed);
  const { options } = parsed;
  // `--handoff` starts nothing: it checks the call and writes one envelope (`handoffOutcome`). A seat
  // of `panel` never carries it.
  if (options['--handoff'] === true) {
    if (panel !== undefined) return refuse(usageError('--handoff', 'not in a panel'));
    return handoffOutcome({ options, env, cwd, platform, randomBytes, checkVibe, handoffWrite, refuse });
  }
  const json = options['--json'] === true;
  const at = (value) => path.resolve(cwd, value);
  // Step 1, the last option rule: the run log lies outside the workspace root, decided on the two
  // resolved texts before the request file is read, so a refused `--log` never reaches the block.
  if (options['--log'] !== undefined) {
    const refusal = logPathRefusal(options['--root'], options['--log'], at);
    if (refusal !== null) return refuse(refusal);
  }
  // The target of the answer file, by the same rule and in the same step, before the request file is
  // read: a refused `--answer` starts nothing and creates nothing.
  if (options['--answer'] !== undefined) {
    const refusal = answerPathRefusal(options['--root'], options['--answer'], options['--log'], at);
    if (refusal !== null) return refuse(refusal);
  }

  // The two control files of a call through a route, in the same step.
  const routed = options['--route'] !== undefined || options['--fallback'] !== undefined;
  let files;
  if (routed) {
    files = routeFiles({ options, env, at, root: options['--root'], log: options['--log'] === undefined ? undefined : at(options['--log']) });
    if (!files.ok) return refuse(files);
  }

  const request = readRequestFile(at(options['--request']));
  if (!request.ok) return refuse(request);
  const { tool, type, text } = request;

  // Steps 3 to 5 of a route (`chooseRoute`): the route, the named variable and its record; then the
  // model of the route stands for `--model` and the copy of the environment goes to the call.
  let callOptions = options;
  let callEnv = env;
  if (routed) {
    chosen = chooseRoute({ ...files, tool, routeId: options['--route'], fallbackName: options['--fallback'], env });
    if (!chosen.ok) return refuse(chosen);
    callOptions = { ...options, '--model': chosen.route.model };
    callEnv = chosen.env;
  }
  const prepared = callOptionsFor({ tool, type, options: callOptions, text, root: at(options['--root']), env: callEnv });
  if (!prepared.ok) return refuse(prepared);

  // Step 6 of a route: the installed version by the version step of `versions`, compared with the
  // record. Not readable or another version ends the call before the building block; a fallback list
  // never moves on to its next entry.
  if (routed) {
    let installed;
    try {
      installed = await installedVersion({ tool, env: callEnv });
    } catch {
      installed = undefined;
    }
    const routeOption = options['--route'] !== undefined ? '--route' : '--fallback';
    if (ownField(installed, 'ok') !== true || typeof ownField(installed, 'version') !== 'string') return refuse(usageError(routeOption, 'the installed version cannot be read'));
    if (installed.version !== chosen.entry.version) return refuse(usageError(routeOption, 'the installed version differs from the record of the route; run modelquorum selftest --route'));
    // The line `route:` directly before the call of the building block, through the output boundary.
    announce(lineSafe(routeLine(chosen.route)), json, chosen.route);
  }

  // The origin of the call, once, after every usage error: the one handed in by `panel` unchanged, or
  // the own one (the device id read at most once). It is not part of the call of the building block.
  const origin = handedOrigin !== undefined ? { ...handedOrigin } : resolveOrigin({ option: options['--origin'], recordText: options['--origin-record'], env, hostSource });

  // Step 4: the building block. Its result is read through `OUTPUT_FIELDS` only. From here on the call is
  // a run with its own id: the clock is read directly before the attempt and directly after it, also
  // when the call throws or there is no call function.
  const random = randomBytes(RUN_ID_RANDOM_BYTES);
  const startedAt = now();
  let result;
  try {
    const callPath = ownField(callPaths, tool);
    result = typeof callPath === 'function' ? await callPath(prepared.call) : undefined;
  } catch {
    result = undefined;
  }
  const endedAt = now();
  const runId = runIdOf(startedAt, random);
  // The request type of the output (`requestTypeOf`); a plain_question request never gives a verdict
  // state, the other types never `answered` (`stateAllowedFor`): such a result is `error`.
  const requestType = requestTypeOf(type);
  const plain = requestType === 'plain_question';
  const rawState = ownField(result, 'state');
  const stated = typeof rawState === 'string' && Object.hasOwn(RESULT_STATES, rawState);
  const known = stated && stateAllowedFor(requestType, rawState);
  const state = known ? rawState : 'error';
  const exit = RESULT_STATES[state];
  const reasonInput = ownField(result, 'reason');
  const reasonOf = () => (state === 'answered' ? ANSWERED_REASON : typeof reasonInput === 'string' ? reasonInput : 'no reason given');
  const reason = known ? reasonOf() : stated ? OTHER_TYPE_STATE_REASON : 'call gave no result state';
  const verdictInput = ownField(result, 'verdict');
  const verdict = known && !plain && (verdictInput === 'APPROVED' || verdictInput === 'REVISE') ? verdictInput : null;
  const proof = known ? proofOf(result) : null;
  // A plain_question request has no findings list, in every state.
  const findings = known && !plain ? findingsOf(result, runId) : null;
  // The record is proven for this call only when the proof check of the protocol passes (the record as
  // the block returned it and the copy that is printed) and the block accepted it for this run: a
  // verdict, `answered`, or no_answer with exactly one of the reasons of a readable answer without a
  // verdict. Any other result is a refusal of the block, also when its record is formally complete.
  const formallyComplete = proof !== null && proofComplete(ownField(result, 'proof')) && proofComplete(proof);
  const accepted = acceptedFor(state, reason);
  const proven = formallyComplete && accepted;
  const sessionId = proven && typeof proof.session_id === 'string' ? proof.session_id : null;
  // The fields of format 5 (`requestTypeOf`, `abortReasonOf`), for the JSON object and the run log.
  const abortReason = abortReasonOf({ proof, proven });
  // The level the caller requested for this call, for the field `thinking_requested`, the line
  // `thinking: requested` and `run.thinking_requested`. They say nothing about a start (they are printed
  // also when no guest started) and nothing about what the model did; the level is not in the proof
  // record.
  const thinking = options['--thinking'];
  const runValues = runBlock({ startedAt, endedAt, tool, model: callOptions['--model'], thinking, proven, proof, observations: known ? observationsOf(result) : null });
  // The route of the call: its four shown fields for the JSON object, its id for the run log.
  const routeShown = chosen === undefined ? undefined : { id: chosen.route.id, tool: chosen.route.tool, model: chosen.route.model, data_class: chosen.route.data_class };

  // Step 5: the answer file, before the run log (which says whether it was created): every readable
  // answer of this run, also one without a verdict line, unchanged; without one no file. Its state
  // is `written`, `none` (no readable answer) or `error` (the file could not be created and written
  // completely); it changes no exit code.
  let answerFile;
  if (options['--answer'] !== undefined) {
    const answer = answerTextOf(known ? result : undefined);
    answerFile = answer === undefined ? 'none' : writeAnswerFile(at(options['--answer']), answer, answerWrite, answerClose);
  }

  // Then the run log, one line for this call.
  let logged;
  if (options['--log'] !== undefined) {
    const time = new Date(now()).toISOString();
    logged = appendLogLine(at(options['--log']), logEntry({ time, tool, state, proof, proven, findings, runId, run: runValues, requestType, sessionId, origin, reason, abortReason, answerFile, panel, route: routeShown?.id }), logWrite, logClose, logRead);
  }

  // Both outputs from this one result: the JSON object of `--json` with its lines on the error
  // output, and the lines of the text output.
  const jsonText = JSON.stringify({ state, exit_code: exit, verdict, reason, proof, findings, session_id: sessionId, origin, ...(thinking === undefined ? {} : { thinking_requested: thinking }), ...(answerFile === undefined ? {} : { answer_file: answerFile }), ...(routeShown === undefined ? {} : { route: routeShown }), tool, request_type: requestType, abort_reason: abortReason, format_version: FORMAT_VERSION, rubric_id: rubricIdOf(requestType), run: { id: runId, ...runValues } });
  // stdout stays the one JSON object; a failed answer file or entry is named on the error output,
  // without a path.
  const errorLines = [];
  if (answerFile === 'error') errorLines.push(ANSWER_LINES.error);
  if (logged === false) errorLines.push('log: error - run log could not be written');

  const textLines = [];
  const emit = (line) => textLines.push(lineSafe(line));
  const step = (name, status, detail) => emit(`${name}: ${status} - ${shown(detail)}`);
  step('request', 'read', `tool ${tool}`);
  // The call of the building block was reached (step 4); the line states the run id and the two
  // constants of the output, not that a guest process started (that is the line `call:`).
  step('run', 'started', `id ${runId}, format ${FORMAT_VERSION}, rubric ${rubricIdOf(requestType) ?? 'none'}`);
  // The origin of the call, directly after `run:` (`originLine`; its values pass `ORIGIN_ID`, `HOST_FORM`).
  emit(originLine(origin));
  const started = ownField(result, 'started') === true;
  if (state === 'skipped') step('resolve', 'skipped', reason);
  else step('call', started ? 'ok' : 'error', started ? 'guest process ended' : reason);
  if (proven) {
    const usage = isPlainObject(proof.usage) ? proof.usage : {};
    step('proof', 'seen', `model ${shown(proof.model)}, version ${shown(proof.version)}, ${shown(proof.duration_ms)} ms, ${shown(usage.input_tokens)} tokens in, ${shown(usage.output_tokens)} out, session ${shown(proof.session_id)}`);
  } else {
    step('proof', 'missing', 'no proof record accepted for this call');
  }
  // The requested level (see above), directly after the proof line.
  if (thinking !== undefined) step('thinking', 'requested', thinking);
  // The block `run`, one line per key in the order of `RUN_KEYS`; `none` for every state but `observed`.
  for (const key of RUN_KEYS) {
    const { state: kind, value } = runValues[key];
    step(`run ${key}`, kind, kind === 'observed' ? shown(value) : 'none');
  }
  if (findings !== null && hasVerdict(state)) {
    const counts = FINDING_LEVELS.map((level) => `${level} ${findings.items.filter((item) => item.level === level).length}`).join(', ');
    step('findings', String(findings.items.length), counts);
    for (const item of findings.items) emit(`finding: ${shown(item.id)} | ${shown(item.level)} | ${shown(item.file)} | ${locationOf(item)} | ${shown(item.text)}`);
    // The counting class lines in the order of their findings, the open points in reading order, the
    // discarded lines in the order of the list (`readFindings` gives it by ascending line number);
    // number and reason only, never the text of the line.
    for (const item of findings.items) if (item.class !== null) emit(`class: ${shown(item.id)} | ${shown(item.class)}`);
    for (const point of findings.open_items) emit(`open: ${shown(point.id)} | ${shown(point.file)} | ${locationOf(point)} | ${shown(point.text)}`);
    for (const entry of findings.discarded) step('discarded', `line ${shown(entry.line)}`, entry.reason);
    if (findings.notes.length > 0) step('findings notes', String(findings.notes.length), findings.notes.join(', '));
  } else if (findings !== null) {
    // Without a verdict (for example no_answer) no findings part, but one line per discarded line the
    // findings list holds, at the place of the findings part; number and reason only.
    for (const { line, reason: why } of findings.discarded) step('discarded', `line ${shown(line)}`, why);
  }
  if (answerFile !== undefined) emit(ANSWER_LINES[answerFile]);
  if (logged !== undefined) step('log', logged ? 'written' : 'error', logged ? 'one entry' : 'run log could not be written');
  emit(`result: ${state} (${exit}) - ${shown(reason)}`);
  return { refused: false, exit, jsonRequested: json, json: jsonText, errorLines, textLines, summary: { state, exitCode: exit, verdict, runId, findings, answerFile, route: routeShown?.id ?? null, modelRequested: callOptions['--model'] ?? null } };
}
