// The command `modelquorum crosscheck`, as a function: does every tool reach every other tool as a guest,
// with proof? Three modes, one per call:
//
//   modelquorum crosscheck --new <folder> [--json]
//   modelquorum crosscheck --run <folder> --host claude|codex|vibe [--model <name>] [--json]
//   modelquorum crosscheck --report <folder> [--json]
//
// `--new` is for a new run folder with the run file `crosscheck-run.json` (the field `run_id`). `--run` is
// one host session: it processes the two guest directions and writes the result of each direction into its
// entry file `entry-<host>-<guest>.json` (a failed write is reported). The host is a statement of the
// caller; the repository does not prove from which tool the command was started.
// `--model` is optional when Vibe is a guest (without it the Vibe guest takes the default model of its
// recipe), refused with `--host vibe`, and goes to the Vibe guest.
// `--report` reads the run file and every other regular file of the run folder as an entry, starts
// nothing and writes nothing; green only when each of the six directions has the status `countable`.
//
// Exit codes. 0: `--new` created the run folder and wrote its run file; `--run`: the `status` of both
// directions `countable` and the synthetic folder of the session removed; `--report`: green.
// `CHECKS_DUE_EXIT` (20, the code of `versions` for a check that is still due): `--new`: an identifier of
// another form, the folder not created, the run file not written; `--run`: a direction whose `status` is
// not `countable` (`skipped` or `not countable`), the synthetic folder left;
// `--report`: open or red; in every mode an unexpected failure. 2: a usage error (the option forms, the
// rules of `--host` and `--model`, the location rule of the run folder; `--new`: a path that exists or
// cannot be checked; `--run`: no run folder, no run file or a refused run file; `--report`: a path that
// is not a folder itself (a link to a folder is refused too) or a folder that cannot be listed, while a
// folder without a run file is a red report, 20). With exit 2 no guest is started, no synthetic folder
// is created and nothing is written.
//
// Accepted limits: a number literal that the JSON reader rounds is validated as
// its rounded value; `--run` passes on the lines the self-test of a guest prints, each
// made safe for one output line, and these lines can include the model name given with `--model` and the
// list of models Vibe reports.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PROOF_FIELDS, RESERVED_KEYS, RESULT_STATES, TOOLS, USAGE_FIELDS, VERDICT_REQUEST_STATES } from '../protocol/contract.mjs';
import { parseStrictJson, StrictJsonError } from '../protocol/strict-json.mjs';
import { decodeStrict, readBoundedFile } from '../tools/codex/session.mjs';
import { isPlainObject, ownField } from '../tools/shared/objects.mjs';
import { isGone, removeFolder } from '../tools/shared/paths.mjs';
import { isModelName } from '../tools/vibe/recipe.mjs';
import { lineSafe } from '../tools/vibe/selftest-run.mjs';
import { HIDDEN_IN_VALUE, parseOptionForms, proofComplete, proofOf, usageError, USAGE_EXIT } from './ask.mjs';
import { RECORD_FILE_OPS, RECORD_READ_LIMIT, writeFileSequence } from './version-record.mjs';
import { capturing, CHECKS, CHECKS_DUE_EXIT, placeOutsideRuns, provenVersion, stateOfExit, tempRootTexts } from './versions.mjs';

/** The name of the run file in a run folder. */
export const RUN_FILE = 'crosscheck-run.json';

/** The fields of the run file. */
export const RUN_FIELDS = Object.freeze(['run_id']);

/** The fields of an entry file, in the order they are written. */
export const ENTRY_FIELDS = Object.freeze(['run_id', 'host', 'guest', 'state', 'verdict', 'reason', 'proof']);

/** A run identifier: 32 lowercase hexadecimal digits (16 random bytes). */
const RUN_ID_FORM = /^[0-9a-f]{32}$/;

/** A fresh run identifier from the random source of Node. */
export const newRunIdentifier = () => crypto.randomBytes(16).toString('hex');

/** The fixed name of the entry file of one direction. */
export const entryName = (host, guest) => `entry-${host}-${guest}.json`;

/** The six directed pairs in their fixed order: each host in the order of `TOOLS`, its guests in the same order. */
export const DIRECTIONS = Object.freeze(TOOLS.flatMap((host) => TOOLS.filter((guest) => guest !== host).map((guest) => Object.freeze({ host, guest }))));

/** The names of the six entry files. */
const ENTRY_NAMES = Object.freeze(DIRECTIONS.map(({ host, guest }) => entryName(host, guest)));

/** The fixed reasons of a `skipped` entry; no other reason is written or read. */
export const SKIP_REASONS = Object.freeze({
  unresolved: 'the guest program could not be resolved',
  noBinding: 'no call path for this guest',
  noFolder: 'the synthetic folder could not be created',
  selftest: 'the self-test reported the guest as not available',
});
const SKIP_REASON_LIST = Object.freeze(Object.values(SKIP_REASONS));

/** The options of `crosscheck` and their kind. Any other argument is an unknown option. */
export const CROSSCHECK_OPTIONS = Object.freeze({
  '--new': 'text',
  '--run': 'text',
  '--report': 'text',
  '--host': 'text',
  '--model': 'text',
  '--json': 'flag',
});

const MODES = Object.freeze(['--new', '--run', '--report']);

export const CROSSCHECK_USAGE = 'usage: modelquorum crosscheck --new <folder> [--json] | modelquorum crosscheck --run <folder> --host claude|codex|vibe [--model <name>] [--json] | modelquorum crosscheck --report <folder> [--json]';

/** Exit code when the run folder is not prepared, a direction is not countable or the report is not green: the code of `versions` for a check still due. */
export { CHECKS_DUE_EXIT };

/**
 * The options of `crosscheck`, or a usage error: the option forms (`parseOptionForms` of `ask.mjs`),
 * exactly one mode, `--host` and `--model` only with `--run`, and the `--model` rule. Opens nothing.
 */
export function crosscheckOptions(args) {
  const parsed = parseOptionForms(args, CROSSCHECK_OPTIONS, 'crosscheck');
  if (!parsed.ok) return parsed;
  const { options } = parsed;
  const modes = MODES.filter((mode) => Object.hasOwn(options, mode));
  if (modes.length !== 1) return usageError('crosscheck', 'exactly one of --new, --run, --report');
  const mode = modes[0];
  const host = options['--host'];
  const model = options['--model'];
  if (mode !== '--run') {
    if (host !== undefined) return usageError('--host', 'only with --run');
    if (model !== undefined) return usageError('--model', 'only with --run');
  } else {
    if (host === undefined) return usageError('--host', 'missing required option');
    if (!TOOLS.includes(host)) return usageError('--host', `unknown tool (allowed: ${TOOLS.join(', ')})`);
    if (host === 'vibe' && model !== undefined) return usageError('--model', 'not an option with --host vibe');
    if (model !== undefined && !isModelName(model)) return usageError('--model', 'must be a plain name (no white space, no leading -)');
  }
  return { ok: true, mode, value: options[mode], host, model, json: options['--json'] === true };
}

// ---------------------------------------------------------------------------------------------
// Reading the run file and the entry files

const BOM = [0xef, 0xbb, 0xbf];

const refusedAs = (field, reason) => ({ ok: false, field, reason });

/** The problem of a value that must be text, or null: not null, a string, not empty, not white space only, no hidden character. */
function textProblem(value) {
  if (value === null) return 'must not be null';
  if (typeof value !== 'string') return 'must be a string';
  if (value === '') return 'must not be empty';
  if (value.trim() === '') return 'must not be white space only';
  if (HIDDEN_IN_VALUE.test(value)) return 'contains NUL, control or invisible characters';
  return null;
}

/**
 * One small JSON file of the run folder: a regular file (`lstat`), read once within `RECORD_READ_LIMIT`,
 * strict UTF-8 without a byte order mark, the strict JSON reader of the protocol, a JSON object. `label`
 * names the whole file in a refusal; a duplicate key is named only when it is one of `known`. Returns
 * `{ok: true, value}`, `{ok: false, missing: true}` or `{ok: false, field, reason}`. Never throws.
 */
function readJsonFile(file, label, known) {
  try {
    let stat;
    try {
      stat = fs.lstatSync(file);
    } catch (error) {
      if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return { ok: false, missing: true };
      return refusedAs(label, 'cannot be read');
    }
    if (!stat.isFile()) return refusedAs(label, 'not a regular file');
    const read = readBoundedFile(file, RECORD_READ_LIMIT);
    if (!read.ok) return refusedAs(label, read.over ? 'larger than the read limit' : 'cannot be read');
    const bytes = read.bytes;
    if (bytes.length >= BOM.length && BOM.every((byte, i) => bytes[i] === byte)) return refusedAs(label, 'byte order mark is not allowed');
    const decoded = decodeStrict(bytes);
    if (!decoded.valid) return refusedAs(label, 'not valid UTF-8');
    let value;
    try {
      value = parseStrictJson(decoded.text, RESERVED_KEYS);
    } catch (error) {
      const key = error instanceof StrictJsonError && typeof error.key === 'string' ? error.key : undefined;
      if (key === undefined) return refusedAs(label, 'invalid JSON');
      if (RESERVED_KEYS.includes(key)) return refusedAs(label, 'reserved key');
      return refusedAs(known.includes(key) ? key : label, 'duplicate key');
    }
    if (!isPlainObject(value)) return refusedAs(label, 'must be a JSON object');
    return { ok: true, value };
  } catch {
    return refusedAs(label, 'cannot be read');
  }
}

/**
 * The run file of a folder. `status` is `read` (with `runId`), `missing` or `refused` (with `field` and
 * `reason`). Never throws.
 */
export function readRunFile(folder) {
  const read = readJsonFile(path.join(folder, RUN_FILE), 'run file', RUN_FIELDS);
  if (read.missing === true) return { status: 'missing' };
  if (!read.ok) return { status: 'refused', field: read.field, reason: read.reason };
  const value = read.value;
  if (Object.keys(value).some((key) => !RUN_FIELDS.includes(key))) return { status: 'refused', field: 'run file', reason: 'unknown field' };
  if (!Object.hasOwn(value, 'run_id')) return { status: 'refused', field: 'run_id', reason: 'missing required field' };
  const problem = textProblem(value.run_id) ?? (RUN_ID_FORM.test(value.run_id) ? null : 'must be a run identifier (32 lowercase hexadecimal digits)');
  if (problem !== null) return { status: 'refused', field: 'run_id', reason: problem };
  return { status: 'read', runId: value.run_id };
}

/** The form problem of a proof record in an entry of `guest`, as `{field, reason}`, or null. */
function proofProblem(proof, guest) {
  if (!isPlainObject(proof)) return { field: 'proof', reason: 'must be an object or null' };
  if (Object.keys(proof).some((key) => !PROOF_FIELDS.includes(key))) return { field: 'proof', reason: 'unknown field' };
  for (const field of PROOF_FIELDS) if (!Object.hasOwn(proof, field)) return { field: `proof.${field}`, reason: 'missing required field' };
  for (const field of ['tool', 'version', 'model', 'session_id']) {
    const problem = textProblem(proof[field]);
    if (problem !== null) return { field: `proof.${field}`, reason: problem };
  }
  if (proof.tool !== guest) return { field: 'proof.tool', reason: 'must name the guest' };
  const duration = proof.duration_ms;
  if (typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0) return { field: 'proof.duration_ms', reason: 'must be a number above zero' };
  const usage = proof.usage;
  if (!isPlainObject(usage)) return { field: 'proof.usage', reason: 'must be an object' };
  if (Object.keys(usage).some((key) => !USAGE_FIELDS.includes(key))) return { field: 'proof.usage', reason: 'unknown field' };
  for (const field of USAGE_FIELDS) {
    if (!Object.hasOwn(usage, field)) return { field: `proof.usage.${field}`, reason: 'missing required field' };
    if (!Number.isSafeInteger(usage[field]) || usage[field] < 0) return { field: `proof.usage.${field}`, reason: 'must be a non-negative whole number' };
  }
  if (typeof proof.is_error !== 'boolean') return { field: 'proof.is_error', reason: 'must be a boolean' };
  if (!Number.isSafeInteger(proof.exit_code)) return { field: 'proof.exit_code', reason: 'must be a whole number' };
  if (proof.abort_reason !== null && textProblem(proof.abort_reason) !== null) return { field: 'proof.abort_reason', reason: 'must be null or text' };
  // The proof check of the protocol decides; the checks above only name the field of a broken form. A
  // record it refuses names the known sub-field with a fixed reason (never its value), else the record.
  if (!proofComplete(proof)) {
    if (proof.is_error !== false) return { field: 'proof.is_error', reason: 'must be false (the proof check of the protocol)' };
    if (proof.exit_code !== 0) return { field: 'proof.exit_code', reason: 'must be 0 (the proof check of the protocol)' };
    if (proof.abort_reason !== null) return { field: 'proof.abort_reason', reason: 'must be null (the proof check of the protocol)' };
    return { field: 'proof', reason: 'fails the proof check of the protocol' };
  }
  return null;
}

/**
 * The form of an entry: exactly `ENTRY_FIELDS`, each by its rule. Returns `{ok: true, entry}` or
 * `{ok: false, field, reason}`. Never throws.
 */
export function checkEntry(value) {
  try {
    if (!isPlainObject(value)) return refusedAs('entry', 'must be a JSON object');
    if (Object.keys(value).some((key) => !ENTRY_FIELDS.includes(key))) return refusedAs('entry', 'unknown field');
    for (const field of ENTRY_FIELDS) if (!Object.hasOwn(value, field)) return refusedAs(field, 'missing required field');
    const runIdProblem = textProblem(value.run_id) ?? (RUN_ID_FORM.test(value.run_id) ? null : 'must be a run identifier (32 lowercase hexadecimal digits)');
    if (runIdProblem !== null) return refusedAs('run_id', runIdProblem);
    for (const field of ['host', 'guest']) {
      const problem = textProblem(value[field]) ?? (TOOLS.includes(value[field]) ? null : 'unknown tool');
      if (problem !== null) return refusedAs(field, problem);
    }
    if (value.guest === value.host) return refusedAs('guest', 'must differ from host');
    // The five states of the request types with a verdict: `answered` is no state of an entry.
    const stateProblem = textProblem(value.state) ?? (Object.hasOwn(VERDICT_REQUEST_STATES, value.state) ? null : 'unknown state');
    if (stateProblem !== null) return refusedAs('state', stateProblem);
    if (value.verdict !== null && value.verdict !== 'APPROVED' && value.verdict !== 'REVISE') return refusedAs('verdict', 'must be APPROVED, REVISE or null');
    if (value.state === 'skipped') {
      const problem = textProblem(value.reason) ?? (SKIP_REASON_LIST.includes(value.reason) ? null : 'must be one of the fixed reasons');
      if (problem !== null) return refusedAs('reason', problem);
      if (value.proof !== null) return refusedAs('proof', 'must be null for a skipped entry');
    } else if (value.reason !== null) {
      return refusedAs('reason', 'must be null unless the state is skipped');
    }
    if (value.proof !== null) {
      const problem = proofProblem(value.proof, value.guest);
      if (problem !== null) return refusedAs(problem.field, problem.reason);
    }
    const entry = {};
    for (const field of ENTRY_FIELDS) entry[field] = value[field];
    return { ok: true, entry };
  } catch {
    return refusedAs('entry', 'cannot be read');
  }
}

/** An entry file: read (`readJsonFile`) and checked (`checkEntry`). */
function readEntryFile(file) {
  const read = readJsonFile(file, 'entry', ENTRY_FIELDS);
  if (read.missing === true) return refusedAs('entry', 'cannot be read');
  return read.ok ? checkEntry(read.value) : read;
}

// ---------------------------------------------------------------------------------------------
// The one place of the reasons why a direction or a report is not green

/** The fixed reasons of the report. */
const NOT_GREEN = Object.freeze({
  pair: 'state and verdict are not a pair of the protocol',
  noProof: 'no proof record',
  missing: 'no entry of this run',
  runFileMissing: 'no run file in this folder',
  notRegular: 'not a regular file',
  notEntryName: 'not an entry name of a run folder',
  foreign: 'run identifier does not match the run file of this folder',
  nameMismatch: 'host and guest do not match the file name',
});

/**
 * Whether one entry that is valid in form and carries the run identifier of its folder is countable:
 * `{status, detail}` with `status` `countable`, `skipped` or `not countable`.
 */
export function judgeEntry(entry) {
  const { state, verdict, reason, proof } = entry;
  if (state === 'skipped') return { status: 'skipped', detail: reason };
  if (state !== 'approved' && state !== 'revise') return { status: 'not countable', detail: `state ${state}` };
  if (!((state === 'approved' && verdict === 'APPROVED') || (state === 'revise' && verdict === 'REVISE'))) return { status: 'not countable', detail: NOT_GREEN.pair };
  if (proof === null || !proofComplete(proof)) return { status: 'not countable', detail: NOT_GREEN.noProof };
  return { status: 'countable', detail: `${state}, ${verdict}, proof complete` };
}

/**
 * The report over one run folder. `runFile` is a result of `readRunFile` (or `{status: 'other'}` for a
 * run file that is not a regular file); `files` are the other directory entries, sorted by name, each
 * `{name, kind: 'other'}` or `{name, kind: 'file', read}` with the result of `readEntryFile`. Returns the
 * six directions, the file problems (`red` or `open`) and the result (`green`, `open`, `red`).
 */
export function judgeFolder({ runFile, files }) {
  const problems = [];
  if (runFile.status === 'missing') problems.push({ file: null, class: 'red', reason: NOT_GREEN.runFileMissing });
  else if (runFile.status === 'refused') problems.push({ file: RUN_FILE, class: 'red', reason: `run file refused (${runFile.field}: ${runFile.reason})` });
  const runId = runFile.status === 'read' ? runFile.runId : null;
  const found = new Map(DIRECTIONS.map(({ host, guest }) => [entryName(host, guest), []]));
  for (const file of files) {
    if (file.kind !== 'file') {
      problems.push({ file: file.name, class: 'red', reason: NOT_GREEN.notRegular });
      continue;
    }
    if (!ENTRY_NAMES.includes(file.name)) {
      problems.push({ file: file.name, class: 'red', reason: NOT_GREEN.notEntryName });
      continue;
    }
    if (!file.read.ok) {
      problems.push({ file: file.name, class: 'red', reason: `invalid in form (${file.read.field}: ${file.read.reason})` });
      continue;
    }
    const entry = file.read.entry;
    if (runId === null || entry.run_id !== runId) {
      problems.push({ file: file.name, class: 'open', reason: NOT_GREEN.foreign });
      continue;
    }
    const direction = entryName(entry.host, entry.guest);
    if (direction !== file.name) problems.push({ file: file.name, class: 'open', reason: NOT_GREEN.nameMismatch });
    found.get(direction).push({ name: file.name, entry });
  }
  const directions = DIRECTIONS.map(({ host, guest }) => {
    const list = found.get(entryName(host, guest));
    if (list.length === 0) return { host, guest, status: 'missing', detail: NOT_GREEN.missing, files: [] };
    const names = list.map((item) => item.name);
    if (list.length > 1) return { host, guest, status: 'twice', detail: `present in ${names.join(', ')}`, files: names };
    return { host, guest, ...judgeEntry(list[0].entry), files: names };
  });
  const countable = directions.filter((direction) => direction.status === 'countable').length;
  let result = 'green';
  if (problems.some((problem) => problem.class === 'red')) result = 'red';
  else if (problems.length > 0 || countable !== DIRECTIONS.length) result = 'open';
  return { directions, problems, countable, result };
}

// ---------------------------------------------------------------------------------------------
// The command

/** The tool bindings of `bindings`, or null when they are not usable. */
function toolOf(bindings, tool) {
  const entry = ownField(bindings, tool);
  return isPlainObject(entry) ? entry : null;
}

/** True when `folder` is a folder itself (not a link, not a file). */
function isFolder(folder) {
  try {
    return fs.lstatSync(folder).isDirectory();
  } catch {
    return false;
  }
}

/**
 * @param {{args: string[], bindings: {claude: object, codex: object, vibe: object}, env: object,
 *   print?: (line: string) => void, cwd?: string, fileOps?: object, tempRoots?: () => string[],
 *   newRunId?: () => string}} input
 *   `args`: the arguments after `crosscheck`; `bindings`: per tool `{resolve, callPath}` (Codex also
 *   `probePath`), the bindings of `versions`: the real resolvers and calls in the entry, stand-ins in a
 *   test; `env`: the environment of the resolvers and the calls; `print`: receives each line (default:
 *   the console); `cwd`: the folder a relative folder is resolved against (default: the current folder
 *   of the process); `fileOps`: the file functions of the write sequence (default: the real ones; tests
 *   interrupt them); `tempRoots`: the spellings of the temp folder for the location rule (default
 *   `tempRootTexts`); `newRunId`: the source of the run identifier of `--new` (default: random)
 * @returns {Promise<number>} the exit code
 */
export async function runCrosscheck({ args, bindings, env, print = (line) => console.log(line), cwd = process.cwd(), fileOps = RECORD_FILE_OPS, tempRoots = tempRootTexts, newRunId = newRunIdentifier }) {
  const emit = (line) => print(lineSafe(line));
  const refuse = (refusal) => {
    emit(CROSSCHECK_USAGE);
    emit(`usage error: ${refusal.option}: ${refusal.reason}`);
    return USAGE_EXIT;
  };
  let chosen;
  try {
    chosen = crosscheckOptions(args);
  } catch {
    chosen = usageError('crosscheck', 'arguments not readable');
  }
  if (!chosen.ok) return refuse(chosen);
  try {
    if (chosen.mode === '--new') return runNew({ ...chosen, cwd, tempRoots, fileOps, newRunId, emit, print, refuse });
    if (chosen.mode === '--run') return await runHost({ ...chosen, cwd, tempRoots, fileOps, bindings, env, emit, print, refuse });
    return runReport({ ...chosen, cwd, tempRoots, emit, print, refuse });
  } catch {
    emit('result: error - crosscheck failed unexpectedly');
    return CHECKS_DUE_EXIT;
  }
}

/** The text of a JSON file of the run folder. */
const fileText = (value) => `${JSON.stringify(value, null, 2)}\n`;

/** `--new`: the run folder and its run file. */
function runNew({ value, json, cwd, tempRoots, fileOps, newRunId, emit, print, refuse }) {
  const placed = placeOutsideRuns('--new', value, cwd, tempRoots);
  if (!placed.ok) return refuse(placed);
  const folder = placed.path;
  try {
    fs.lstatSync(folder);
    return refuse(usageError('--new', 'a file, folder or link exists at this path'));
  } catch (error) {
    if (!error || error.code !== 'ENOENT') return refuse(usageError('--new', 'the path cannot be checked'));
  }
  const lines = [];
  const finish = (state, step) => {
    const ready = state === 'ready';
    const exit = ready ? 0 : CHECKS_DUE_EXIT;
    if (json) {
      print(JSON.stringify({ mode: 'new', result: ready ? 'ready' : 'error', exit_code: exit, run_file: ready ? 'written' : 'error', step }));
    } else {
      for (const line of lines) emit(line);
      emit(ready ? 'result: ready (0) - run folder created' : `result: error (${CHECKS_DUE_EXIT}) - the run folder could not be prepared`);
    }
    return exit;
  };
  let id;
  try {
    id = newRunId();
  } catch {
    id = undefined;
  }
  if (typeof id !== 'string' || !RUN_ID_FORM.test(id)) {
    lines.push('run file: error - the run identifier is not of the fixed form');
    return finish('error', 'identifier');
  }
  try {
    fs.mkdirSync(folder);
  } catch {
    lines.push('run folder: error - the folder could not be created');
    return finish('error', 'folder');
  }
  const written = writeFileSequence(path.join(folder, RUN_FILE), () => fileText({ run_id: id }), fileOps);
  if (written.ok !== true) {
    lines.push(`run file: error - the run file could not be written (${written.step})`);
    let removed;
    try {
      fs.rmdirSync(folder);
      removed = isGone(folder);
    } catch {
      removed = false;
    }
    lines.push(removed ? 'run folder: removed - the empty folder was removed' : 'run folder: left - the folder could not be removed (a sibling file stays)');
    return finish('error', written.step);
  }
  lines.push(`run folder: created - run file ${RUN_FILE} written`);
  return finish('ready', null);
}

/** The run file of a folder for `--run`, or a usage error. Opens only the folder and its run file. */
function runFileFor(folder) {
  if (!isFolder(folder)) return usageError('--run', 'no run folder at this path');
  const runFile = readRunFile(folder);
  if (runFile.status === 'missing') return usageError('--run', 'no run file in this folder');
  if (runFile.status !== 'read') return usageError('--run', `run file refused (${runFile.field}: ${runFile.reason})`);
  return { ok: true, runId: runFile.runId };
}

/** One direction of `--run`: resolve, self-test, entry. Returns the row of the direction. */
async function runDirection({ host, guest, model, folder, runId, synthetic, bindings, env, fileOps, out }) {
  const row = { host, guest, resolve: 'not run', status: 'not countable', detail: null, entry: 'error', step: null, state: 'skipped', verdict: null, reason: null, proof_stored: false, lines: [] };
  const binding = toolOf(bindings, guest);
  let proof = null;
  if (synthetic === undefined) {
    row.reason = SKIP_REASONS.noFolder;
  } else if (binding === null || typeof binding.resolve !== 'function' || typeof binding.callPath !== 'function') {
    row.reason = SKIP_REASONS.noBinding;
  } else {
    // The real resolver of the guest, with the empty synthetic folder as the root that never supplies the program.
    let resolved;
    try {
      resolved = binding.resolve({ env, root: synthetic });
    } catch {
      resolved = { ok: false };
    }
    if (ownField(resolved, 'ok') !== true) {
      const why = ownField(resolved, 'reason');
      row.resolve = 'skipped';
      row.reason = SKIP_REASONS.unresolved;
      out(`${guest} resolve: skipped - ${typeof why === 'string' ? why : `${guest} could not be resolved`}`);
    } else {
      row.resolve = 'ok';
      out(`${guest} resolve: ok - program found`);
      // B2, the self-test of the guest through its call path, its one call kept for the proof record.
      const calls = [];
      let exit;
      try {
        exit = await CHECKS[guest].selftest({ tool: { ...binding, callPath: capturing(binding.callPath, calls) }, env, model: guest === 'vibe' ? model : undefined, print: (line) => row.lines.push(lineSafe(line)) });
      } catch {
        exit = RESULT_STATES.error;
      }
      for (const line of row.lines) out(`${guest} B2 ${line}`);
      const state = stateOfExit(exit);
      row.state = state;
      if (state === 'skipped') {
        row.reason = SKIP_REASONS.selftest;
      } else {
        const call = calls.length === 1 ? calls[0] : undefined;
        const callState = ownField(call, 'state');
        const callVerdict = ownField(call, 'verdict');
        if (state === 'approved' && callVerdict === 'APPROVED') row.verdict = 'APPROVED';
        else if (state === 'revise' && callVerdict === 'REVISE') row.verdict = 'REVISE';
        // The proof record of the one call, stored only when the block accepted it for this run (the
        // rule of `ask` and `versions`) and the self-test kept the state of the call.
        const proven = provenVersion(calls, guest, { approvedOnly: false }).version !== undefined;
        const copy = proven && callState === state ? proofOf(call) : null;
        proof = copy !== null && proofComplete(copy) ? copy : null;
        row.proof_stored = proof !== null;
      }
    }
  }
  const name = entryName(host, guest);
  const file = path.join(folder, name);
  const entry = { run_id: runId, host, guest, state: row.state, verdict: row.verdict, reason: row.reason, proof };
  const written = writeFileSequence(file, () => fileText(entry), fileOps);
  if (written.ok !== true) {
    row.step = written.step;
    row.detail = 'the entry could not be written';
    out(`entry ${name}: error - the entry could not be written (${written.step})`);
  } else {
    row.entry = 'written';
    out(`entry ${name}: written`);
    // The entry as the report reads it: read back from the run folder and judged in the one place.
    const read = readEntryFile(file);
    if (!read.ok || read.entry.run_id !== runId || read.entry.host !== host || read.entry.guest !== guest) {
      row.detail = 'the entry could not be read back';
    } else {
      const judged = judgeEntry(read.entry);
      row.status = judged.status;
      row.detail = judged.detail;
    }
  }
  out(`${host} -> ${guest}: ${row.status} - ${row.detail}`);
  return row;
}

/** `--run`: one host session, one entry per direction. */
async function runHost({ value, host, model, json, cwd, tempRoots, fileOps, bindings, env, emit, print, refuse }) {
  const placed = placeOutsideRuns('--run', value, cwd, tempRoots);
  if (!placed.ok) return refuse(placed);
  const folder = placed.path;
  const runFile = runFileFor(folder);
  if (!runFile.ok) return refuse(runFile);
  const out = json ? () => {} : emit;
  out(`run file: read - ${RUN_FILE}`);
  let synthetic;
  try {
    synthetic = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'mq-crosscheck-')));
  } catch {
    synthetic = undefined;
  }
  const rows = [];
  for (const guest of TOOLS.filter((tool) => tool !== host)) {
    rows.push(await runDirection({ host, guest, model, folder, runId: runFile.runId, synthetic, bindings, env, fileOps, out }));
  }
  let removed = synthetic === undefined;
  if (synthetic !== undefined) {
    try {
      removeFolder(synthetic);
      removed = isGone(synthetic);
    } catch {
      removed = false;
    }
  }
  if (!removed) out('folder: error - synthetic folder could not be removed');
  const countable = rows.filter((row) => row.status === 'countable').length;
  const all = removed && countable === rows.length;
  const exit = all ? 0 : CHECKS_DUE_EXIT;
  if (json) {
    print(JSON.stringify({ mode: 'run', host, result: all ? 'countable' : 'open', exit_code: exit, directions: rows, folder: removed ? 'removed' : 'left' }));
  } else {
    emit(all ? `result: countable (0) - both directions of host ${host} countable` : `result: open (${CHECKS_DUE_EXIT}) - ${countable} of 2 directions of host ${host} countable`);
  }
  return exit;
}

/** `--report`: reads the run folder, starts nothing, writes nothing. */
function runReport({ value, json, cwd, tempRoots, emit, print, refuse }) {
  const placed = placeOutsideRuns('--report', value, cwd, tempRoots);
  if (!placed.ok) return refuse(placed);
  const folder = placed.path;
  if (!isFolder(folder)) return refuse(usageError('--report', 'no run folder at this path'));
  let names;
  try {
    names = fs.readdirSync(folder).sort();
  } catch {
    return refuse(usageError('--report', 'no run folder at this path'));
  }
  let runFile = { status: 'missing' };
  const files = [];
  for (const name of names) {
    let regular;
    try {
      regular = fs.lstatSync(path.join(folder, name)).isFile();
    } catch {
      regular = false;
    }
    if (name === RUN_FILE) {
      runFile = readRunFile(folder);
      continue;
    }
    files.push(regular ? { name, kind: 'file', read: readEntryFile(path.join(folder, name)) } : { name, kind: 'other' });
  }
  const judged = judgeFolder({ runFile, files });
  const exit = judged.result === 'green' ? 0 : CHECKS_DUE_EXIT;
  if (json) {
    print(JSON.stringify({
      mode: 'report',
      result: judged.result,
      exit_code: exit,
      run_file: runFile.status,
      directions: judged.directions,
      files: judged.problems,
    }));
    return exit;
  }
  for (const direction of judged.directions) emit(`${direction.host} -> ${direction.guest}: ${direction.status} - ${direction.detail}`);
  for (const problem of judged.problems) emit(problem.file === null ? `run file: ${problem.class} - ${problem.reason}` : `file ${problem.file}: ${problem.class} - ${problem.reason}`);
  if (judged.result === 'green') emit('result: green (0) - six directions countable');
  else if (judged.result === 'open') emit(`result: open (${CHECKS_DUE_EXIT}) - ${judged.countable} of 6 directions countable`);
  else emit(`result: red (${CHECKS_DUE_EXIT}) - invalid files in the run folder; ${judged.countable} of 6 directions countable`);
  return exit;
}
