// The two checking places of the protocol contract, and nothing else.
//
//   1. validateRequest: the request file, against a workspace root the caller passes in.
//   2. checkAnswer: the guest answer, read in fixed order: exit code, proof record, verdict line
//      (as recognized by readVerdictLine); for a `plain_question` request checkPlainAnswer, the same
//      order without the verdict line.
//
// Neither function throws, writes, starts a process or calls a model. Both return a plain value.

import fs from 'node:fs';
import path from 'node:path';
import {
  REQUEST_TYPES,
  TYPES_REQUIRING_PATHS,
  TOOLS,
  REQUEST_REQUIRED_FIELDS,
  RESERVED_KEYS,
  MAX_REQUEST_BYTES,
  MAX_PATHS,
  MAX_QUESTION_LENGTH,
  MAX_ANSWER_LENGTH,
  VERDICT_APPROVED,
  VERDICT_REVISE,
  PROOF_FIELDS,
  USAGE_FIELDS,
  RESULT_STATES,
  FINDING_PREFIX,
  FINDING_SEPARATOR,
  FINDING_LEVELS,
  OPEN_PREFIX,
  CLASS_PREFIX,
} from './contract.mjs';
import { parseStrictJson, StrictJsonError } from './strict-json.mjs';

const BOM_BYTES = [0xef, 0xbb, 0xbf];
const BOM_CHAR = '\uFEFF';

// ---------------------------------------------------------------------------------------------
// Shared helpers

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function startsWithBomBytes(bytes) {
  return bytes.length >= 3 && BOM_BYTES.every((byte, i) => bytes[i] === byte);
}

/** Decode bytes as strict UTF-8 without a byte order mark. Returns { text } or { reason }. */
function decodeUtf8(bytes) {
  if (startsWithBomBytes(bytes)) return { reason: 'byte order mark is not allowed' };
  try {
    return { text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) };
  } catch {
    return { reason: 'not valid UTF-8 (unreadable or truncated)' };
  }
}

/** Accept text or bytes. Returns { text } or { reason }. */
function toText(input, maxBytes) {
  if (typeof input === 'string') {
    if (maxBytes !== undefined && Buffer.byteLength(input, 'utf8') > maxBytes) {
      return { reason: `exceeds limit of ${maxBytes} bytes`, tooLarge: true };
    }
    if (input.startsWith(BOM_CHAR)) return { reason: 'byte order mark is not allowed' };
    return { text: input };
  }
  if (input instanceof Uint8Array) {
    if (maxBytes !== undefined && input.length > maxBytes) {
      return { reason: `exceeds limit of ${maxBytes} bytes`, tooLarge: true };
    }
    return decodeUtf8(input);
  }
  return { reason: 'must be text or bytes' };
}

/** Lexical containment for the early check; `path.relative` ignores case on Windows. */
function isInside(base, target) {
  const rel = path.relative(base, target);
  if (rel === '') return true;
  if (path.isAbsolute(rel)) return false;
  return rel !== '..' && !rel.startsWith('..' + path.sep);
}

/**
 * Exact containment for canonical paths (both from `realpathSync.native`, which returns the
 * on-disk casing): equal, or starts with the base plus a separator. Case-sensitive on purpose.
 */
export function isInsideExact(base, target) {
  if (target === base) return true;
  const prefix = base.endsWith(path.sep) ? base : base + path.sep;
  return target.startsWith(prefix);
}

// ---------------------------------------------------------------------------------------------
// 1. Request check

const reject = (field, reason) => ({ ok: false, field, reason });

const HIDDEN_IN_PATH = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u;

function hasForbiddenQuestionControl(text) {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if ((code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) || code === 0x7f) return true;
  }
  return false;
}

function resolveRoot(root) {
  if (typeof root !== 'string' || root.trim() === '') return { reason: 'workspace root must be a non-empty path' };
  try {
    const real = fs.realpathSync.native(root);
    if (!fs.statSync(real).isDirectory()) return { reason: 'workspace root is not a directory' };
    return { given: path.resolve(root), real };
  } catch {
    return { reason: 'workspace root does not exist' };
  }
}

/** Resolve one request path against the root. Returns { real } or { reason }. */
function resolveRequestPath(raw, roots) {
  if (raw.trim() === '') return { reason: 'must not be empty' };
  if (HIDDEN_IN_PATH.test(raw)) return { reason: 'contains NUL, control or invisible characters' };
  if (raw.startsWith('\\\\') || raw.startsWith('//')) return { reason: 'UNC paths are not allowed' };
  if (raw.split(/[\\/]/).includes('..')) return { reason: 'parent segment ".." is not allowed' };

  const first = raw.charAt(0).toLowerCase();
  const hasDrive = raw.length >= 2 && first >= 'a' && first <= 'z' && raw.charAt(1) === ':';
  if (hasDrive) {
    if (process.platform !== 'win32') return { reason: 'drive paths are not allowed' };
    if (!path.win32.isAbsolute(raw)) return { reason: 'drive-relative paths are not allowed' };
    if (path.win32.parse(raw).root.slice(0, 2).toLowerCase() !== path.parse(roots.real).root.slice(0, 2).toLowerCase()) {
      return { reason: 'path is on another drive' };
    }
  }

  const resolved = path.resolve(roots.real, raw);
  if (!isInside(roots.real, resolved) && !isInside(roots.given, path.resolve(roots.given, raw))) {
    return { reason: 'resolves outside the workspace root' };
  }

  let real;
  try {
    real = fs.realpathSync.native(resolved);
  } catch (error) {
    return { reason: error && error.code === 'ENOENT' ? 'does not exist' : 'cannot be resolved' };
  }
  if (!isInsideExact(roots.real, real)) return { reason: 'resolves outside the workspace root (link)' };
  return { real };
}

function requireText(source, field, label = field) {
  if (!(field in source)) return { bad: reject(label, 'missing required field') };
  const value = source[field];
  if (typeof value !== 'string') return { bad: reject(label, 'must be a string') };
  if (value.trim() === '') return { bad: reject(label, 'must not be empty') };
  return { value };
}

/**
 * Check a request file.
 * @param {string|Uint8Array} input raw request file
 * @param {string} root workspace root, set by the caller; the request file can never set or widen it
 * @returns {{ok: true, request: object} | {ok: false, field: string, reason: string}}
 */
export function validateRequest(input, root) {
  try {
    return checkRequest(input, root);
  } catch (error) {
    return reject('request', 'request check failed unexpectedly');
  }
}

function checkRequest(input, root) {
  const roots = resolveRoot(root);
  if (roots.reason) return reject('root', roots.reason);

  const decoded = toText(input, MAX_REQUEST_BYTES);
  if (decoded.reason) return reject('request', decoded.reason);

  let value;
  try {
    value = parseStrictJson(decoded.text, RESERVED_KEYS);
  } catch (error) {
    if (error instanceof StrictJsonError) return reject(error.key ?? 'request', `invalid JSON: ${error.message}`);
    throw error;
  }
  if (!isPlainObject(value)) return reject('request', 'must be a JSON object');

  for (const key of Object.keys(value)) {
    if (!REQUEST_REQUIRED_FIELDS.includes(key)) return reject(key, 'unknown field');
  }

  const type = requireText(value, 'type');
  if (type.bad) return type.bad;
  if (!REQUEST_TYPES.includes(type.value)) return reject('type', `unknown request type (allowed: ${REQUEST_TYPES.join(', ')})`);

  const tool = requireText(value, 'tool');
  if (tool.bad) return tool.bad;
  if (!TOOLS.includes(tool.value)) return reject('tool', `unknown tool (allowed: ${TOOLS.join(', ')})`);

  const question = requireText(value, 'question');
  if (question.bad) return question.bad;
  if (question.value.length > MAX_QUESTION_LENGTH) return reject('question', `exceeds limit of ${MAX_QUESTION_LENGTH} characters`);
  if (hasForbiddenQuestionControl(question.value)) return reject('question', 'contains NUL or control characters');

  if (!('paths' in value)) return reject('paths', 'missing required field');
  if (!Array.isArray(value.paths)) return reject('paths', 'must be a list of paths');
  if (value.paths.length === 0 && TYPES_REQUIRING_PATHS.includes(type.value)) {
    return reject('paths', `a ${type.value} request needs at least one path`);
  }

  const resolvedPaths = [];
  for (let i = 0; i < value.paths.length; i += 1) {
    const raw = value.paths[i];
    const field = `paths[${i}]`;
    if (typeof raw !== 'string') return reject(field, 'must be a string');
    const result = resolveRequestPath(raw, roots);
    if (result.reason) return reject(field, result.reason);
    if (!resolvedPaths.includes(result.real)) {
      if (resolvedPaths.length >= MAX_PATHS) return reject('paths', `exceeds limit of ${MAX_PATHS} distinct paths`);
      resolvedPaths.push(result.real);
    }
  }

  const request = Object.create(null);
  request.type = type.value;
  request.tool = tool.value;
  request.question = question.value;
  request.paths = resolvedPaths;
  return { ok: true, request };
}

// ---------------------------------------------------------------------------------------------
// 2. Answer check

/** Split an answer into lines after removing exactly one trailing line ending. */
function splitAnswerLines(text) {
  let body = text;
  if (body.endsWith('\r\n')) body = body.slice(0, -2);
  else if (body.endsWith('\n') || body.endsWith('\r')) body = body.slice(0, -1);
  const lines = body.split('\n');
  for (let i = 0; i < lines.length - 1; i += 1) {
    if (lines[i].endsWith('\r')) lines[i] = lines[i].slice(0, -1);
  }
  return lines;
}

/** A fence line: up to three spaces, then three or more of one fence character. */
function fenceOf(line) {
  let start = 0;
  while (line.charAt(start) === ' ') start += 1;
  if (start > 3) return null;
  const char = line.charAt(start);
  if (char !== '`' && char !== '~') return null;
  let end = start;
  while (line.charAt(end) === char) end += 1;
  const length = end - start;
  if (length < 3) return null;
  return { char, length, rest: line.slice(end) };
}

function closesFence(line, open) {
  const fence = fenceOf(line);
  return fence !== null && fence.char === open.char && fence.length >= open.length && fence.rest.trim() === '';
}

/** The emphasis marks that may wrap a verdict line, each on both ends: `**`, `__`, `*`, `` ` ``. */
const EMPHASIS_MARKS = ['**', '__', '*', '`'];

/** The line without outer spaces and tabs (only these two; other white space stays). */
function trimSpaces(line) {
  let start = 0;
  let end = line.length;
  while (start < end && (line.charAt(start) === ' ' || line.charAt(start) === '\t')) start += 1;
  while (end > start && (line.charAt(end - 1) === ' ' || line.charAt(end - 1) === '\t')) end -= 1;
  return line.slice(start, end);
}

/**
 * The verdict of one line outside a code block, or null: the line without outer spaces and tabs and
 * without emphasis marks that wrap it on both ends (repeated, so `**\`…\`**` counts) is exactly
 * `VERDICT: APPROVED` or `VERDICT: REVISE`. Exact string comparison, no pattern.
 */
function verdictOfLine(line) {
  let rest = trimSpaces(line);
  for (let changed = true; changed; ) {
    changed = false;
    for (const mark of EMPHASIS_MARKS) {
      if (rest.length > 2 * mark.length && rest.startsWith(mark) && rest.endsWith(mark)) {
        rest = trimSpaces(rest.slice(mark.length, rest.length - mark.length));
        changed = true;
        break;
      }
    }
  }
  if (rest === VERDICT_APPROVED) return 'APPROVED';
  if (rest === VERDICT_REVISE) return 'REVISE';
  return null;
}

/** A verdict line outside a code block: no fence line, and a verdict by `verdictOfLine`. One rule for the verdict and the findings. */
const isVerdictLine = (line) => fenceOf(line) === null && verdictOfLine(line) !== null;

/**
 * Read the verdict line of an answer. Only the verdict line binds; the rest is free text. Stateful,
 * line by line, with code-fence tracking; exact string comparison after removing outer spaces, tabs
 * and wrapping emphasis (`verdictOfLine`), no pattern. A line inside a closed code block never
 * counts. The answer has a verdict when it does not end inside an open code block and has exactly
 * one verdict line outside code blocks, wherever it stands (as last non-empty line, or with text
 * after it). Two or more verdict lines give no verdict.
 * @param {string} text unmodified raw answer
 * @returns {{verdict: 'APPROVED'|'REVISE'|null, reason: string}}
 */
export function readVerdictLine(text) {
  if (typeof text !== 'string') return { verdict: null, reason: 'answer is not text' };
  const lines = splitAnswerLines(text);

  let open = null;
  const verdicts = [];
  for (const line of lines) {
    if (open !== null) {
      if (closesFence(line, open)) open = null;
      continue;
    }
    if (isVerdictLine(line)) verdicts.push(verdictOfLine(line));
    else open = fenceOf(line);
  }

  if (open !== null) return { verdict: null, reason: 'answer ends inside an open code block' };
  if (verdicts.length > 1) return { verdict: null, reason: 'more than one verdict line' };
  if (verdicts.length === 1) return { verdict: verdicts[0], reason: 'verdict line found' };
  return { verdict: null, reason: 'no verdict line' };
}

function result(state, verdict, reason) {
  return { state, exit: RESULT_STATES[state], verdict, reason };
}

function textProblem(value, field) {
  if (typeof value !== 'string') return `proof field "${field}" must be a string`;
  if (value.trim() === '') return `proof field "${field}" must not be empty`;
  return null;
}

/** Check the proof record. Returns null when complete and valid, else a result. */
function checkProof(proof, exitCode) {
  if (!isPlainObject(proof)) return result('no_answer', null, 'proof record missing');
  for (const key of RESERVED_KEYS) {
    if (Object.hasOwn(proof, key)) return result('no_answer', null, `proof record carries reserved key "${key}"`);
  }
  // Read every field exactly once into a local value; all checks run on these locals, so a
  // getter that answers differently on each access cannot slip past a check.
  const values = {};
  for (const field of PROOF_FIELDS) {
    if (Object.hasOwn(proof, field)) values[field] = proof[field];
  }
  if (values.is_error === true) return result('error', null, 'proof record: error flag is set');
  for (const field of PROOF_FIELDS) {
    if (!Object.hasOwn(values, field)) return result('no_answer', null, `proof field "${field}" missing`);
  }

  if (typeof values.tool !== 'string' || !TOOLS.includes(values.tool)) {
    return result('no_answer', null, 'proof field "tool" is not a known tool');
  }
  for (const field of ['version', 'model', 'session_id']) {
    const problem = textProblem(values[field], field);
    if (problem) return result('no_answer', null, problem);
  }
  const duration = values.duration_ms;
  if (typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0 || duration > Number.MAX_SAFE_INTEGER) {
    return result('no_answer', null, 'proof field "duration_ms" must be a finite number above zero, at most the largest safe integer');
  }
  const usage = values.usage;
  if (!isPlainObject(usage)) return result('no_answer', null, 'proof field "usage" must be an object');
  for (const key of RESERVED_KEYS) {
    if (Object.hasOwn(usage, key)) return result('no_answer', null, `proof field "usage" carries reserved key "${key}"`);
  }
  const counts = {};
  for (const field of USAGE_FIELDS) {
    counts[field] = Object.hasOwn(usage, field) ? usage[field] : undefined;
  }
  for (const field of USAGE_FIELDS) {
    if (!Number.isSafeInteger(counts[field]) || counts[field] < 0) {
      return result('no_answer', null, `proof field "usage.${field}" must be a non-negative whole number`);
    }
  }
  if (typeof values.is_error !== 'boolean') return result('no_answer', null, 'proof field "is_error" must be a boolean');
  if (!Number.isSafeInteger(values.exit_code) || values.exit_code !== exitCode) {
    return result('no_answer', null, 'proof field "exit_code" does not match the exit code of the run');
  }
  if (values.abort_reason !== null) {
    return result('no_answer', null, 'proof field "abort_reason": the run was cut short or the field is invalid');
  }
  return null;
}

/** Accept the answer as text or bytes. Returns { text } or { reason }. */
function decodeAnswer(answer) {
  const decoded = toText(answer);
  if (decoded.reason) return { reason: `answer ${decoded.reason}` };
  if (decoded.text.length > MAX_ANSWER_LENGTH) return { reason: `answer exceeds limit of ${MAX_ANSWER_LENGTH} characters` };
  if (decoded.text.trim() === '') return { reason: 'answer is empty' };
  return decoded;
}

/**
 * Check a guest answer in fixed order: exit code, proof record, verdict line.
 * The proof record is passed in from the run metadata of the same call; it is never read from
 * the answer text. Approval needs all of: exit 0, complete and valid proof, proof from the run
 * metadata, and `VERDICT: APPROVED` as the verdict line recognized by `readVerdictLine` (the one
 * verdict line outside code blocks, in an answer that does not end inside an open code block).
 * @param {{exitCode: number, proof: object, answer: string|Uint8Array}} run
 * @returns {{state: string, exit: number, verdict: 'APPROVED'|'REVISE'|null, reason: string}}
 */
export function checkAnswer(run) {
  return evaluate(run).result;
}

/**
 * The one ordered evaluation behind both entry points. Returns the result and the decoded answer
 * text, or no text when the order stopped earlier (exit code or proof) or the text was unusable.
 */
function evaluate(run) {
  try {
    return readAnswer(run);
  } catch {
    return { result: result('error', null, 'answer check failed unexpectedly'), text: undefined };
  }
}

/** Read one field of the run metadata, own properties only. */
function ownField(run, field) {
  return Object.hasOwn(run, field) ? run[field] : undefined;
}

/** The reason of the state `answered`: the answer of a `plain_question` request was read. */
export const ANSWERED_REASON = 'answer read, no verdict requested';

/**
 * The ordered evaluation. With `plain` (a `plain_question` request) the third step reads no verdict
 * line: a readable, non-empty answer after exit code and proof record is `answered`.
 */
function readAnswer(run, plain = false) {
  if (!isPlainObject(run)) return { result: result('no_answer', null, 'run metadata missing') };

  // 1. exit code
  const exitCode = ownField(run, 'exitCode');
  if (!Number.isSafeInteger(exitCode)) return { result: result('no_answer', null, 'exit code missing') };
  if (exitCode !== 0) return { result: result('error', null, `non-zero exit code ${exitCode}`) };

  // 2. proof record
  const proofProblem = checkProof(ownField(run, 'proof'), exitCode);
  if (proofProblem) return { result: proofProblem };

  // 3. verdict line of the final answer text, as recognized by readVerdictLine: read and decoded
  //    exactly once, here
  const decoded = decodeAnswer(ownField(run, 'answer'));
  if (decoded.reason) return { result: result('no_answer', null, decoded.reason) };
  if (plain && !decoded.text.isWellFormed()) {
    return { result: result('no_answer', null, 'answer not valid UTF-8 (unreadable or truncated)') };
  }
  if (plain) return { result: result('answered', null, ANSWERED_REASON), text: decoded.text };
  const read = readVerdictLine(decoded.text);
  if (read.verdict === 'APPROVED') return { result: result('approved', 'APPROVED', read.reason), text: decoded.text };
  if (read.verdict === 'REVISE') return { result: result('revise', 'REVISE', read.reason), text: decoded.text };
  return { result: result('no_answer', null, read.reason), text: decoded.text };
}

// ---------------------------------------------------------------------------------------------
// Findings list: read after the verdict, never changes it.

/** The form of a finding `id`, also of the finding id and the class id of a `CLASS` line. */
const FINDING_ID = /^[A-Za-z0-9._-]+$/;

/** The first `count` fields before the last one, split at the separator; the rest is the last field. */
function splitFields(rest, count) {
  const parts = [];
  let remaining = rest;
  for (let i = 0; i < count; i += 1) {
    const at = remaining.indexOf(FINDING_SEPARATOR);
    if (at === -1) return null;
    parts.push(remaining.slice(0, at));
    remaining = remaining.slice(at + FINDING_SEPARATOR.length);
  }
  parts.push(remaining);
  return parts;
}

function parseFinding(line) {
  const parts = splitFields(line.slice(FINDING_PREFIX.length), 4);
  if (parts === null) return { reason: 'expected five fields separated by " | "' };
  const [id, level, file, location, text] = parts;

  if (id === '' || !FINDING_ID.test(id)) return { reason: 'invalid id' };
  if (!FINDING_LEVELS.includes(level)) return { reason: `unknown level (allowed: ${FINDING_LEVELS.join(', ')})` };
  if (file.trim() === '' || HIDDEN_IN_PATH.test(file)) return { reason: 'invalid file' };
  if (text.trim() === '') return { reason: 'empty text' };

  const place = parseLocation(location);
  if (place.reason) return place;
  return { item: { id, level, file, line: place.line, section: place.section, text } };
}

/** An `OPEN` line: the fields and rules of a finding line without `level`. */
function parseOpen(line) {
  const parts = splitFields(line.slice(OPEN_PREFIX.length), 3);
  if (parts === null) return { reason: 'expected four fields separated by " | "' };
  const [id, file, location, text] = parts;

  if (id === '' || !FINDING_ID.test(id)) return { reason: 'invalid id' };
  if (file.trim() === '' || HIDDEN_IN_PATH.test(file)) return { reason: 'invalid file' };
  if (text.trim() === '') return { reason: 'empty text' };

  const place = parseLocation(location);
  if (place.reason) return place;
  return { item: { id, file, line: place.line, section: place.section, text } };
}

/** A `CLASS` line: exactly two fields, each of the form of a finding `id`. */
function parseClass(line) {
  const parts = splitFields(line.slice(CLASS_PREFIX.length), 1);
  if (parts === null) return { reason: 'expected two fields separated by " | "' };
  const [findingId, classId] = parts;
  if (!FINDING_ID.test(findingId)) return { reason: 'invalid finding id' };
  if (!FINDING_ID.test(classId)) return { reason: 'invalid class id' };
  return { entry: { findingId, classId } };
}

/** The location field: `{line, section}` with one of them null, or `{reason}`. */
function parseLocation(location) {
  let lineRange = null;
  let section = null;
  if (location.startsWith('line:')) {
    const spec = location.slice('line:'.length);
    const dash = spec.indexOf('-');
    const fromText = dash === -1 ? spec : spec.slice(0, dash);
    const toText = dash === -1 ? spec : spec.slice(dash + 1);
    const digits = /^[0-9]{1,9}$/;
    if (!digits.test(fromText) || !digits.test(toText)) return { reason: 'invalid line location' };
    const from = Number(fromText);
    const to = Number(toText);
    if (from < 1 || to < from) return { reason: 'invalid line location' };
    lineRange = { from, to };
  } else if (location.startsWith('section:')) {
    section = location.slice('section:'.length);
    if (section.trim() === '') return { reason: 'invalid section location' };
  } else {
    return { reason: 'location must be line:<n>, line:<from>-<to> or section:<name>' };
  }
  return { line: lineRange, section };
}

/**
 * Read the findings list from the unmodified raw answer. Call this after the verdict is known.
 * Finding, `OPEN` and `CLASS` lines inside code blocks are quotes and are not read; such lines after
 * the first verdict line are not counted (notes `finding_after_verdict`, `open_after_verdict`,
 * `class_after_verdict`); a malformed one is dropped and listed with its line number (notes
 * `finding_discarded`, `open_discarded`, `class_discarded`). A well-formed `CLASS` line before the
 * verdict counts only when exactly one read finding has its finding id and no other such `CLASS` line
 * names that id; every other one is listed as discarded with its line number (`class_discarded`), and
 * the findings stay. Each item carries `class`, the class id of its counting `CLASS` line or null.
 * `open_items` are the read `OPEN` lines, in reading order; they are not findings. `discarded` is in
 * ascending line order.
 * @param {string} text raw answer
 * @param {string} state result state already determined by `checkAnswer`
 * @returns {{status: 'ok'|'not_evaluable', items: object[], discarded: {line: number, reason: string}[], notes: string[], open_items: object[]}}
 */
export function readFindings(text, state) {
  const items = [];
  const discarded = [];
  const notes = [];
  const openItems = [];
  const classLines = [];
  const note = (code) => {
    if (!notes.includes(code)) notes.push(code);
  };
  const discard = (line, reason, code) => {
    discarded.push({ line, reason });
    note(code);
  };

  if (typeof text === 'string') {
    const lines = splitAnswerLines(text);
    let open = null;
    let verdictSeen = false;
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (open !== null) {
        if (closesFence(line, open)) open = null;
        continue;
      }
      if (isVerdictLine(line)) {
        verdictSeen = true;
      } else if (line.startsWith(FINDING_PREFIX)) {
        if (verdictSeen) {
          note('finding_after_verdict');
        } else {
          const parsed = parseFinding(line);
          if (parsed.item) items.push(parsed.item);
          else discard(i + 1, parsed.reason, 'finding_discarded');
        }
      } else if (line.startsWith(OPEN_PREFIX)) {
        if (verdictSeen) {
          note('open_after_verdict');
        } else {
          const parsed = parseOpen(line);
          if (parsed.item) openItems.push(parsed.item);
          else discard(i + 1, parsed.reason, 'open_discarded');
        }
      } else if (line.startsWith(CLASS_PREFIX)) {
        if (verdictSeen) {
          note('class_after_verdict');
        } else {
          const parsed = parseClass(line);
          if (parsed.entry) classLines.push({ line: i + 1, ...parsed.entry });
          else discard(i + 1, parsed.reason, 'class_discarded');
        }
      } else {
        open = fenceOf(line);
      }
    }
  }

  // The class lines that count: exactly one read finding with the finding id, and no second
  // well-formed class line before the verdict for it. A Map, so no finding id meets a key of a prototype.
  // Each id is counted once, so the rule takes linear time.
  const classOf = new Map();
  const countBy = (list, idOf) => {
    const counts = new Map();
    for (const element of list) counts.set(idOf(element), (counts.get(idOf(element)) ?? 0) + 1);
    return counts;
  };
  const findingCount = countBy(items, (item) => item.id);
  const lineCount = countBy(classLines, (entry) => entry.findingId);
  for (const entry of classLines) {
    const findings = findingCount.get(entry.findingId) ?? 0;
    const lines = lineCount.get(entry.findingId);
    if (findings === 1 && lines === 1) classOf.set(entry.findingId, entry.classId);
    else discard(entry.line, lines > 1 ? 'more than one class line for this finding id' : findings === 0 ? 'no finding with this id' : 'more than one finding with this id', 'class_discarded');
  }
  for (const item of items) item.class = classOf.has(item.id) ? classOf.get(item.id) : null;
  discarded.sort((a, b) => a.line - b.line);

  if (items.length === 0) note('findings_not_evaluable');
  if (state === 'revise' && !items.some((item) => item.level === 'MUST')) note('revise_without_must');
  if (state === 'approved' && items.some((item) => item.level === 'MUST')) note('approved_with_must');
  return { status: items.length > 0 ? 'ok' : 'not_evaluable', items, discarded, notes, open_items: openItems };
}

/**
 * `checkAnswer`, then the findings list. The state, exit code and verdict are exactly those of
 * `checkAnswer` on the same run.
 */
export function checkAnswerWithFindings(run) {
  // Same ordered evaluation as `checkAnswer`; the findings come from the very text the verdict
  // was read from. If reading the findings fails, the result stays and the findings are not
  // evaluable.
  const { result: base, text } = evaluate(run);
  let findings;
  try {
    findings = readFindings(text, base.state);
  } catch {
    findings = { status: 'not_evaluable', items: [], discarded: [], notes: ['findings_not_evaluable'], open_items: [] };
  }
  return { ...base, findings };
}

/**
 * The answer check of a `plain_question` request, in the same fixed order: exit code, proof record,
 * then only whether the answer is readable and not empty. No verdict line and no findings line is
 * read: a readable answer is `answered` (exit code 16, reason `ANSWERED_REASON`), whatever it says,
 * also with a line `VERDICT: APPROVED`; it is never `approved` or `revise`. `findings` is null.
 * @param {{exitCode: number, proof: object, answer: string|Uint8Array}} run
 * @returns {{state: string, exit: number, verdict: null, reason: string, findings: null}}
 */
export function checkPlainAnswer(run) {
  let base;
  try {
    base = readAnswer(run, true).result;
  } catch {
    base = result('error', null, 'answer check failed unexpectedly');
  }
  return { ...base, findings: null };
}

/**
 * The answer check of a request type: `checkPlainAnswer` for `plain_question`, `checkAnswerWithFindings`
 * for every other type (unchanged). The one place where a building block chooses between the two.
 * @param {string|undefined} type the request type of the call
 * @param {{exitCode: number, proof: object, answer: string|Uint8Array}} run
 */
export function checkAnswerOfType(type, run) {
  return type === 'plain_question' ? checkPlainAnswer(run) : checkAnswerWithFindings(run);
}
