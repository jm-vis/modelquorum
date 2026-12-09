// The shared contract between a host and a guest, independent of any single tool.
// Constants only. The checks live in `validate.mjs`.

/**
 * The version of this contract, reported by `modelquorum --version --json` together with the limits,
 * request types and tools below, so a caller reads them instead of keeping its own copy. Raised on a
 * change a caller must notice (a field, a limit, a request type or a tool removed or narrowed).
 */
export const PROTOCOL_VERSION = '1';

/**
 * Request types, a fixed list. `plain_question` is no review: the guest gets the question of the
 * request unchanged, without the review rubric, and its answer never gives a verdict.
 */
export const REQUEST_TYPES = Object.freeze(['review', 'plan_discussion', 'second_opinion', 'plain_question']);

/** Request types that must name at least one path. A second opinion may be a bare question. */
export const TYPES_REQUIRING_PATHS = Object.freeze(['review', 'plan_discussion']);

/** Tool names, a fixed list. A folder of the same name in the workspace has no effect. */
export const TOOLS = Object.freeze(['claude', 'codex', 'vibe']);

/**
 * Request file: fixed field list, all required. Every other key, including `root`, is an unknown
 * field. A single request has no number field.
 */
export const REQUEST_REQUIRED_FIELDS = Object.freeze(['type', 'tool', 'question', 'paths']);

/** Keys that are rejected wherever they appear in a request file. */
export const RESERVED_KEYS = Object.freeze(['__proto__', 'constructor', 'prototype']);

/**
 * Limits. Set for the protocol contract on 2026-11-20, not derived
 * from a tool measurement.
 * Lengths of text are counted in UTF-16 code units (`String.length`).
 * MAX_PATHS counts distinct resolved paths.
 */
export const MAX_REQUEST_BYTES = 262144;
export const MAX_PATHS = 50;
export const MAX_QUESTION_LENGTH = 100000;
export const MAX_ANSWER_LENGTH = 200000;

/** Verdict line: exact spellings, compared as strings. */
export const VERDICT_APPROVED = 'VERDICT: APPROVED';
export const VERDICT_REVISE = 'VERDICT: REVISE';

/**
 * Proof record fields. The proof comes from the run metadata of the same call, never from the
 * answer text. Fields not listed here are ignored.
 *
 * - tool: one of TOOLS
 * - version: version text of the tool
 * - model: name of the model that answered (not empty)
 * - duration_ms: a duration from the run data of the tool (its meaning differs per tool), finite,
 *   greater than zero, at most Number.MAX_SAFE_INTEGER (a bound of the number format, not a chosen
 *   limit)
 * - usage: { input_tokens, output_tokens }, non-negative whole numbers
 * - is_error: boolean error flag, must be false
 * - exit_code: whole number, equal to the exit code of the run
 * - session_id: session reference (not empty)
 * - abort_reason: null for a normal finish, text when the run was cut short
 */
export const PROOF_FIELDS = Object.freeze([
  'tool',
  'version',
  'model',
  'duration_ms',
  'usage',
  'is_error',
  'exit_code',
  'session_id',
  'abort_reason',
]);
export const USAGE_FIELDS = Object.freeze(['input_tokens', 'output_tokens']);

/**
 * The result states of the three request types that ask for a verdict (`review`, `plan_discussion`,
 * `second_opinion`), each with its exit code. `crosscheck`, `versions` and the self-tests know only
 * these five.
 */
export const VERDICT_REQUEST_STATES = Object.freeze({
  approved: 0,
  revise: 10,
  no_answer: 11,
  error: 12,
  skipped: 13,
});

/**
 * Result states, each with exactly one exit code of the calling script. Codes start at 10 so a
 * crashed script (exit 1) is never read as a state. `answered` (16) is the state of a
 * `plain_question` request whose answer was read; a `plain_question` request never gives `approved`
 * or `revise`, and the three other request types never give `answered` (14 and 15 are states of
 * `panel`, 20 belongs to `versions`).
 */
export const RESULT_STATES = Object.freeze({
  ...VERDICT_REQUEST_STATES,
  answered: 16,
});

/**
 * Findings list: one line per finding, before the verdict line:
 *
 *   FINDING: <id> | <level> | <file> | <location> | <text>
 *
 * - id: letters, digits, `.`, `_`, `-`; not empty, no maximum length
 * - level: one of FINDING_LEVELS
 * - file: path as the guest names it, not empty, never contains ` | `
 * - location: `line:<n>`, `line:<from>-<to>` (1 <= from <= to) or `section:<name>`
 * - text: not empty; may itself contain ` | `
 */
export const FINDING_PREFIX = 'FINDING: ';
export const FINDING_SEPARATOR = ' | ';
export const FINDING_LEVELS = Object.freeze(['MUST', 'SHOULD', 'MAY']);

/**
 * Two optional line kinds before the verdict line, read by the same rules as a finding line
 * (`protocol/README.md`, "Open points and classes"); neither is a finding and neither changes the state:
 *
 *   OPEN: <id> | <file> | <location> | <text>       a question the guest could not answer
 *   CLASS: <finding id> | <class id>                  a class for the one finding with that id
 *
 * The fields of `OPEN` follow the rules of a finding line without `level`; `<finding id>` and
 * `<class id>` have the form of a finding `id`.
 */
export const OPEN_PREFIX = 'OPEN: ';
export const CLASS_PREFIX = 'CLASS: ';

/**
 * The review rubric: the criteria section (levels, questions, duty of proof, scope) and the form
 * section (the answer form of this protocol). The building blocks join the rubric to the question of
 * every request of the types `review`, `plan_discussion` and `second_opinion` (never of a
 * `plain_question` request), after the request check, when they build the text for the guest
 * (`tools/shared/recipe.mjs`, `requestFields`). The one text of the rubric is `REVIEW_RUBRIC`: the
 * criteria section, one line feed, the form section, without a final line feed (1597 UTF-16 code
 * units). The form section ends with the verdict sentence (`VERDICT_INSTRUCTION`), so the question
 * as the guest gets it ends with it; it is the last sentence of the recipe prompt of these three
 * types (`review`, `plan_discussion`, `second_opinion`) too (Vibe appends
 * its call reference when writing the request file). Only the
 * verdict line is binding; the rest of the answer is free text. Human-readable form:
 * `docs/review-levels.md`.
 */
export const VERDICT_INSTRUCTION = `End your answer with exactly one of these lines: \`${VERDICT_APPROVED}\` or \`${VERDICT_REVISE}\`.`;
export const REVIEW_CRITERIA = [
  'Use one level per finding. MUST at the first yes in 1-5 supported by a location plus one of: concrete input, two readings, conflicting source location, or missing required proof\'s name.',
  'In scope: reachable with available rights in the documented input and operating range, however rare.',
  '1. A promise, protection or acceptance condition is broken or weakened. If remaining proof fully covers the condition, losing a duplicate counts here only if duplication was promised or required.',
  '2. An in-scope input gives a wrong favourable result.',
  '3. An in-scope case acts beyond an allowed boundary.',
  '4. A required proof is missing or passes despite violation of the condition it should prove.',
  '5. Any reviewed text, including a status field or comment, misstates the state, is ambiguous or exceeds its evidence.',
  'Otherwise SHOULD for extra proof of a condition that holds, an error message or diagnostic that locates a proven error more precisely, or hardening for an out-of-scope case. Otherwise MAY.',
  'Omit confirmations. Mark a question open if the material supplied cannot answer it. Missing proof: apply first match. Acceptance leaves severity intact. Report REVISE for any MUST, else APPROVED.',
].join('\n');
export const REVIEW_FORM = 'Answer form: one line per finding, `FINDING: <id> | <level> | <file> | <location> | <text>`; optional lines `CLASS: <finding id> | <class id>` and `OPEN: <id> | <file> | <location> | <text>`. Each MUST text ends with the smallest fix as literal replacement text. This form overrides any other form the question asks for. ' + VERDICT_INSTRUCTION;
export const REVIEW_RUBRIC = `${REVIEW_CRITERIA}\n${REVIEW_FORM}`;
