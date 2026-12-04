// The command `modelquorum versions`, as a function: is each tool still at the version its last green
// check (B2 and B3) was run with?
//
//   modelquorum versions --state <file> [--json]
//   modelquorum versions --check claude|codex|vibe --state <file> [--model <name>] [--json]
//
// `versions` (no model call, no guest start): for each tool the program its own resolver returns
// (never from a workspace: the resolvers get a fresh empty synthetic folder as their root) is started
// once by the version step (`readVersionAs` of `tools/claude/run.mjs`, `--version`, one line in the
// measured form of the tool, `VERSION_FORMS`), in that synthetic folder, and its version is compared with the record file
// (`scripts/version-record.mjs`). One line per tool:
//
//   <tool>: unchanged - <version>                          the record carries exactly this version
//   <tool>: changed - installed <v>, <recorded>; due: B2, B3
//                                                          no record, another version, or a refused record file
//   <tool>: skipped - <reason>                             not resolved, or no readable version
//
// `versions --check <tool>`: the self-test of the tool (B2, `tools/<tool>/selftest-run.mjs`) and the
// hostile-file run (B3, `tools/claude/hostile.mjs`, `tools/codex/hostile.mjs`, `scripts/vibe-hostile.mjs`),
// each in a synthetic folder of its own, through the call path of the tool; B3 runs only after a green
// B2 (`B3: not run - B2 is not green` otherwise, no further guest start). The record is written only
// when both runs are green with an accepted proof record each, and both records carry the same version;
// it carries that version and the date of the check. Otherwise the record stays as it is and the check
// stays due. Green comes only from the bookkeeping of the tool and the host checks of each run, never
// from the text of the guest alone; what is compared is the behavior of the tool, not the verdict of
// the guest model.
//
// Exit codes: 0 when every tool is `unchanged` (or the check was recorded), `CHECKS_DUE_EXIT` otherwise,
// 2 for a usage error (nothing is opened or started then). A diagnostic names only a known option, the
// environment variable or a fixed term, never a value of the caller. The output never holds raw guest
// output: only fixed texts, the versions of the version step and of the proof records, and the step
// lines of the runs (each through the line boundary of the entry).
//
// The record file lies outside the workspace roots of the runs: every synthetic folder of the command
// lies in the system temp folder of this process (`os.tmpdir()`, created below its real path), so a
// record path that is that folder or lies below it, in either spelling (the resolved text and the real
// path, `tempRootTexts`), is a usage error, decided on the resolved texts (`atOrBelow` of `ask.mjs`)
// before anything of the caller is opened or started. A record path that cannot be compared by text
// (`placeable` of `ask.mjs`: on Windows a path whose plain form has no complete root of its own, a drive
// root or the root of a share, or whose root moves on the second resolution; the working folder `cwd`
// is the one of the caller) is a usage error as well. Nothing here throws for bad input.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RESULT_STATES, TOOLS, VERDICT_REQUEST_STATES } from '../protocol/contract.mjs';
import { runSelftest as runClaudeSelftest } from '../tools/claude/selftest-run.mjs';
import { runHostileCheck as runClaudeHostile } from '../tools/claude/hostile.mjs';
import { runSelftest as runCodexSelftest } from '../tools/codex/selftest-run.mjs';
import { runHostileCheck as runCodexHostile } from '../tools/codex/hostile.mjs';
import { runSelftest as runVibeSelftest, lineSafe } from '../tools/vibe/selftest-run.mjs';
import { isModelName } from '../tools/vibe/recipe.mjs';
import { isPlainObject, ownField } from '../tools/shared/objects.mjs';
import { isGone, removeFolder } from '../tools/shared/paths.mjs';
import { SELFTEST_TIMEOUT_MS } from '../tools/shared/selftest.mjs';
import { acceptedFor, atOrBelow, HIDDEN_IN_VALUE, parseOptionForms, placeable, proofComplete, usageError, USAGE_EXIT } from './ask.mjs';
import { isRecordVersion, readRecord, RECORD_FILE_OPS, writeRecord } from './version-record.mjs';
import { runHostileCheck as runVibeHostile } from './vibe-hostile.mjs';

/** Exit code when at least one check is due (a tool `changed` or `skipped`, or a check not recorded). Not a result state. */
export const CHECKS_DUE_EXIT = 20;

/** The environment variable that names the record file when `--state` is not given. */
export const STATE_ENV = 'MODELQUORUM_STATE_FILE';

/** The checks that are due for a tool whose version changed. */
export const DUE_CHECKS = Object.freeze(['B2', 'B3']);

/** The options of `versions` and their kind. Any other argument is an unknown option. */
export const VERSIONS_OPTIONS = Object.freeze({
  '--state': 'text',
  '--check': 'text',
  '--model': 'text',
  '--json': 'flag',
});

export const VERSIONS_USAGE = 'usage: modelquorum versions --state <file> [--json] | modelquorum versions --check claude|codex|vibe --state <file> [--model <name>] [--json]';

/** The reason of a B3 that is not run because B2 is not green. */
export const B3_NOT_RUN_REASON = 'B2 is not green';

/** The fixed reason of the location rule. */
export const LOCATION_REASON = 'must lie outside the workspace root of the runs (the system temp folder)';

/** The fixed reason of the location rule for a record path that cannot be placed (`placeable` of `ask.mjs`). */
export const PLACE_REASON = 'cannot be placed against the workspace root of the runs (a device path that is neither a drive nor a UNC path)';

/** The time limit of one version read: the one of a self-test call (`tools/shared/selftest.mjs`), a setting of this caller. */
const VERSION_TIMEOUT_MS = SELFTEST_TIMEOUT_MS;

// The version step of each tool: the output of `--version` of the program its resolver returns, read
// by `readVersionAs` of `tools/claude/run.mjs` in a fixed form (one line of text; the version word as
// `readVersion` reads it). Measured 2026-11-25 with the installed programs, one line
// each: Claude Code 2.1.319 `2.1.319 (Claude Code)`, Codex 0.171.0 `codex-cli 0.171.0`, Mistral Vibe
// 3.1.5 `vibe 3.1.5`. Any other output is `skipped - version not readable`, never `unchanged` or `changed`.

/** Claude Code: the first word is the version, more words may follow (the present behavior of `readVersion`). */
export const CLAUDE_VERSION_FORM = Object.freeze({ leadingWord: null, oneLine: true, exactWords: false });

/** Codex: the first word is exactly `codex-cli`, the second and last word is the version. */
export const CODEX_VERSION_FORM = Object.freeze({ leadingWord: 'codex-cli', oneLine: true, exactWords: true });

/** Mistral Vibe: the first word is exactly `vibe`, the second and last word is the version. */
export const VIBE_VERSION_FORM = Object.freeze({ leadingWord: 'vibe', oneLine: true, exactWords: true });

/** The version form of each tool. */
export const VERSION_FORMS = Object.freeze({ claude: CLAUDE_VERSION_FORM, codex: CODEX_VERSION_FORM, vibe: VIBE_VERSION_FORM });

/**
 * The two spellings of the folder all synthetic folders of the command lie in: the resolved text of the
 * system temp folder and its real path (the synthetic folders are created below the real path); the
 * text alone when the real path cannot be read. Reads no file of the caller. `tmpdir` and `realpath`
 * are injected by the tests.
 */
export function tempRootTexts({ tmpdir = () => os.tmpdir(), realpath = (folder) => fs.realpathSync.native(folder) } = {}) {
  const text = path.resolve(tmpdir());
  let real;
  try {
    const value = realpath(text);
    real = typeof value === 'string' && value !== '' ? path.resolve(value) : undefined;
  } catch {
    real = undefined;
  }
  return real === undefined || real === text ? [text] : [text, real];
}

/** The self-test (B2) and the hostile-file run (B3) of each tool, with the calls of its bindings. */
export const CHECKS = Object.freeze({
  claude: {
    selftest: ({ tool, env, print }) => runClaudeSelftest({ callPath: tool.callPath, env, print }),
    hostile: ({ tool, env, print }) => runClaudeHostile({ callPath: tool.callPath, env, print }),
  },
  codex: {
    selftest: ({ tool, env, print }) => runCodexSelftest({ callPath: tool.callPath, probePath: tool.probePath, env, print }),
    hostile: ({ tool, env, print }) => runCodexHostile({ callPath: tool.callPath, env, print }),
  },
  vibe: {
    selftest: ({ tool, env, model, print }) => runVibeSelftest({ callPath: tool.callPath, env, model, print }),
    hostile: ({ tool, env, model, print }) => runVibeHostile({ callPath: tool.callPath, env, model, print }),
  },
});

/**
 * The state of a result exit code of the five states of the request types with a verdict
 * (`VERDICT_REQUEST_STATES`), or `error` for any other number (also 16, `answered` of `ask`).
 */
export const stateOfExit = (exit) => Object.keys(VERDICT_REQUEST_STATES).find((state) => VERDICT_REQUEST_STATES[state] === exit) ?? 'error';

/** The value of an environment entry by its exact name, or undefined. */
const envValue = (env, name) => (isPlainObject(env) && Object.hasOwn(env, name) ? env[name] : undefined);

/**
 * The options of `versions` and the record path, or a usage error: the option forms, the source of the
 * record path (the option wins over the environment variable), the rules of `--check` and `--model`, and
 * the location rule on the resolved texts. Opens nothing.
 */
export function versionsOptions({ args, env, cwd, tempRoots = tempRootTexts }) {
  const parsed = parseOptionForms(args, VERSIONS_OPTIONS, 'versions');
  if (!parsed.ok) return parsed;
  const { options } = parsed;
  let source = '--state';
  let value = options['--state'];
  if (value === undefined) {
    const fromEnv = envValue(env, STATE_ENV);
    if (fromEnv === undefined) return usageError('--state', `missing required option (or the environment variable ${STATE_ENV})`);
    source = STATE_ENV;
    if (typeof fromEnv !== 'string' || fromEnv.trim() === '') return usageError(STATE_ENV, 'value is empty');
    if (HIDDEN_IN_VALUE.test(fromEnv)) return usageError(STATE_ENV, 'value contains NUL, control or invisible characters');
    value = fromEnv;
  }
  const check = options['--check'];
  const model = options['--model'];
  if (check !== undefined && !TOOLS.includes(check)) return usageError('--check', `unknown tool (allowed: ${TOOLS.join(', ')})`);
  if (model !== undefined && check !== 'vibe') return usageError('--model', 'only with --check vibe');
  if (model !== undefined && !isModelName(model)) return usageError('--model', 'must be a plain name (no white space, no leading -)');
  const placed = placeOutsideRuns(source, value, cwd, tempRoots);
  if (!placed.ok) return placed;
  return { ok: true, statePath: placed.path, check, model, json: options['--json'] === true };
}

/**
 * The location rule of a path of the caller that a command writes (the record file of `versions`, the run
 * folder of `crosscheck`), on the resolved texts, before anything is opened or started: at or below either
 * spelling of the temp folder (its text and its real path, `tempRoots`) is refused; a path that cannot be
 * placed is refused (`PLACE_REASON`), and a spelling of the temp folder that cannot be placed, or no known
 * spelling, refuses every path (`LOCATION_REASON`). `option` is the name the usage error names (an option
 * or the environment variable); `value` the text of the caller; `cwd` the folder it is resolved against.
 * Returns `{ok: true, path}` with the resolved path, or the usage error. Touches no file.
 */
export function placeOutsideRuns(option, value, cwd, tempRoots) {
  const resolved = path.resolve(cwd, value);
  if (!placeable(value, (text) => path.resolve(cwd, text))) return usageError(option, PLACE_REASON);
  const roots = tempRoots();
  if (!Array.isArray(roots) || roots.length === 0) return usageError(option, LOCATION_REASON);
  if (roots.some((root) => typeof root !== 'string' || root === '' || !placeable(path.resolve(root)) || atOrBelow(path.resolve(root), resolved))) return usageError(option, LOCATION_REASON);
  return { ok: true, path: resolved };
}

/** The tool bindings of `bindings`, or null when one of them is not usable. */
function toolOf(bindings, tool) {
  const entry = ownField(bindings, tool);
  return isPlainObject(entry) ? entry : null;
}

/**
 * @param {{args: string[], bindings: {readVersionAs: Function, claude: object, codex: object,
 *   vibe: object}, env: object, print?: (line: string) => void, now?: () => number, cwd?: string,
 *   fileOps?: object, tempRoots?: () => string[]}} input
 *   `args`: the arguments after `versions`; `bindings`: the version step (`readVersionAs` of
 *   `tools/claude/run.mjs`, called with the form of each tool, `VERSION_FORMS`) and per tool
 *   `{resolve, callPath}` (Codex also `probePath`): the real resolver and call in the entry, stand-ins
 *   in a test; `env`: the environment of the resolvers and the calls; `print`: receives each line
 *   (default: the console); `now`: the wall clock of the date of a check (default `Date.now`); `cwd`:
 *   the folder a relative record path is resolved against (default: the current folder of the process);
 *   `fileOps`: the file functions of the write sequence (default: the real ones; tests interrupt them);
 *   `tempRoots`: the spellings of the temp folder for the location rule (default `tempRootTexts`)
 * @returns {Promise<number>} the exit code
 */
export async function runVersions({ args, bindings, env, print = (line) => console.log(line), now = () => Date.now(), cwd = process.cwd(), fileOps = RECORD_FILE_OPS, tempRoots = tempRootTexts }) {
  const emit = (line) => print(lineSafe(line));
  let chosen;
  try {
    chosen = versionsOptions({ args, env, cwd, tempRoots });
  } catch {
    chosen = usageError('versions', 'arguments not readable');
  }
  if (!chosen.ok) {
    emit(VERSIONS_USAGE);
    emit(`usage error: ${chosen.option}: ${chosen.reason}`);
    return USAGE_EXIT;
  }
  try {
    if (chosen.check !== undefined) return await runCheck({ ...chosen, bindings, env, emit, print, now, fileOps });
    return await runList({ ...chosen, bindings, env, emit, print });
  } catch {
    emit('result: error - versions failed unexpectedly');
    return CHECKS_DUE_EXIT;
  }
}

/**
 * The installed version of one tool, by the version step of `versions`: the resolver of the tool with
 * the empty synthetic folder `folder` as the root that never supplies the program, then one start of
 * `readVersionAs` with the form of the tool (`VERSION_FORMS`) in that folder. Returns `{ok: true,
 * version}` or `{ok: false, reason}`. Never throws.
 */
async function installedVersionIn({ bindings, readVersionAs, tool, env, folder }) {
  const binding = toolOf(bindings, tool);
  if (binding === null || typeof binding.resolve !== 'function' || typeof readVersionAs !== 'function') return { ok: false, reason: 'no version step for this tool' };
  let resolved;
  try {
    resolved = binding.resolve({ env, root: folder });
  } catch {
    resolved = { ok: false, reason: `${tool} could not be resolved` };
  }
  if (ownField(resolved, 'ok') !== true) {
    const why = ownField(resolved, 'reason');
    return { ok: false, reason: typeof why === 'string' ? why : `${tool} could not be resolved` };
  }
  let version;
  try {
    version = await readVersionAs({ command: ownField(resolved, 'command'), leadingArgs: ownField(resolved, 'leadingArgs'), cwd: folder, env, timeoutMs: VERSION_TIMEOUT_MS }, VERSION_FORMS[tool]);
  } catch {
    version = { ok: false };
  }
  const text = ownField(version, 'ok') === true ? ownField(version, 'version') : undefined;
  return isRecordVersion(text) ? { ok: true, version: text } : { ok: false, reason: 'version not readable' };
}

/**
 * The installed version of one tool for a call through a route: the version step of
 * `versions` (`installedVersionIn`) in a synthetic folder of its own, removed afterwards. `bindings`
 * are the bindings of `versions` (`readVersionAs` and per tool `resolve`); `env` the environment of
 * the call. Returns `{ok: true, version}` or `{ok: false, reason}`. Never throws.
 */
export async function readInstalledVersion({ bindings, tool, env }) {
  let folder;
  try {
    folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'mq-versions-')));
  } catch {
    return { ok: false, reason: 'synthetic folder could not be created' };
  }
  let read;
  try {
    read = await installedVersionIn({ bindings, readVersionAs: ownField(bindings, 'readVersionAs'), tool, env, folder });
  } catch {
    read = { ok: false, reason: 'version not readable' };
  }
  try {
    removeFolder(folder);
  } catch {
    // a synthetic folder left behind changes no result of the call
  }
  return read;
}

/** The line text of what the record says about a tool that is not unchanged. */
function recordedText(record, entry) {
  if (entry !== undefined) return `recorded ${entry.version}`;
  return record.status === 'refused' ? 'record file refused (counts as missing)' : 'no record';
}

/** `versions` without `--check`: one line per tool. */
async function runList({ statePath, json, bindings, env, emit, print }) {
  const record = readRecord(statePath);
  const readVersionAs = ownField(bindings, 'readVersionAs');
  let folder;
  try {
    folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'mq-versions-')));
  } catch {
    folder = undefined;
  }
  const rows = [];
  for (const tool of TOOLS) {
    const entry = Object.hasOwn(record.entries, tool) ? record.entries[tool] : undefined;
    const row = { tool, state: 'skipped', installed: null, recorded: entry === undefined ? null : entry.version, due: [], reason: null };
    rows.push(row);
    if (folder === undefined) {
      row.reason = 'synthetic folder could not be created';
      continue;
    }
    const read = await installedVersionIn({ bindings, readVersionAs, tool, env, folder });
    if (read.ok !== true) {
      row.reason = read.reason;
      continue;
    }
    const text = read.version;
    row.installed = text;
    if (entry !== undefined && entry.version === text) {
      row.state = 'unchanged';
    } else {
      row.state = 'changed';
      row.due = [...DUE_CHECKS];
    }
  }
  let removed = folder === undefined;
  if (folder !== undefined) {
    try {
      removeFolder(folder);
      removed = isGone(folder);
    } catch {
      removed = false;
    }
  }
  const allUnchanged = removed && rows.every((row) => row.state === 'unchanged');
  if (json) {
    print(JSON.stringify({ record: record.status, tools: rows }));
  } else {
    for (const row of rows) {
      const said = recordedText(record, Object.hasOwn(record.entries, row.tool) ? record.entries[row.tool] : undefined);
      if (row.state === 'unchanged') emit(`${row.tool}: unchanged - ${row.installed}`);
      else if (row.state === 'changed') emit(`${row.tool}: changed - installed ${row.installed}, ${said}; due: ${DUE_CHECKS.join(', ')}`);
      else emit(`${row.tool}: skipped - ${row.reason}`);
    }
    if (!removed) emit('folder: error - synthetic folder could not be removed');
  }
  return allUnchanged ? 0 : CHECKS_DUE_EXIT;
}

/**
 * The one call of a run that a capturing call path saw, and whether its proof record counts: the proof
 * check of the protocol (`proofComplete`) on the record of the result, the run accepted by the block
 * (`acceptedFor`, for B2 only `approved`; only the five states of `VERDICT_REQUEST_STATES`, so never
 * `answered`), and the record naming this tool. Returns `{version}` or `{reason}`.
 */
export function provenVersion(calls, tool, { approvedOnly }) {
  if (calls.length !== 1) return { reason: calls.length === 0 ? 'no call was made' : 'more than one call was made' };
  const result = calls[0];
  const state = ownField(result, 'state');
  const reason = ownField(result, 'reason');
  const proof = ownField(result, 'proof');
  const known = typeof state === 'string' && Object.hasOwn(VERDICT_REQUEST_STATES, state);
  const accepted = known && (approvedOnly ? state === 'approved' : acceptedFor(state, reason));
  if (!accepted || !proofComplete(proof) || ownField(proof, 'tool') !== tool) return { reason: 'no proof record accepted' };
  const version = ownField(proof, 'version');
  return typeof version === 'string' ? { version } : { reason: 'no proof record accepted' };
}

/** A call path that hands every call on and keeps its result (the snapshot of the run for the proof record). */
export function capturing(callPath, calls) {
  return async (options) => {
    const result = await callPath(options);
    calls.push(result);
    return result;
  };
}

/** The B2 result of a self-test exit code and its one call. */
function judgeSelftest(exit, calls, tool) {
  const state = stateOfExit(exit);
  if (state === 'skipped') return { result: 'skipped', state, version: null };
  if (state === 'error') return { result: 'red', state, version: null };
  if (state !== 'approved') return { result: 'open', state, version: null };
  const proven = provenVersion(calls, tool, { approvedOnly: true });
  if (proven.version === undefined) return { result: 'open', state, version: null, reason: 'no proof record accepted for the self-test call' };
  return { result: 'green', state, version: proven.version };
}

/** `versions --check <tool>`: B2, B3, the record. */
async function runCheck({ statePath, check: name, model, json, bindings, env, emit, print, now, fileOps }) {
  const tool = toolOf(bindings, name);
  const checks = CHECKS[name];
  const record = readRecord(statePath);
  const entry = Object.hasOwn(record.entries, name) ? record.entries[name] : undefined;
  const out = json ? () => {} : emit;
  if (record.status === 'read') out(`record: read - ${entry === undefined ? `no entry for ${name}` : `${name} recorded ${entry.version}`}`);
  else out(`record: ${record.status} - ${record.status === 'missing' ? 'no record file' : 'counts as missing'}`);

  // B2: the self-test, its lines shown with the step name in front.
  const b2Lines = [];
  const b2Calls = [];
  let b2;
  if (tool === null || typeof tool.callPath !== 'function') {
    b2 = { result: 'red', state: 'error', version: null, reason: 'self-test call missing' };
  } else {
    const callTool = { ...tool, callPath: capturing(tool.callPath, b2Calls) };
    let exit;
    try {
      exit = await checks.selftest({ tool: callTool, env, model, print: (line) => b2Lines.push(lineSafe(line)) });
    } catch {
      exit = RESULT_STATES.error;
    }
    b2 = judgeSelftest(exit, b2Calls, name);
  }
  for (const line of b2Lines) out(`B2 ${line}`);
  const b2Reason = b2.reason ?? (b2.result === 'green' ? 'self-test approved with an accepted proof record' : `self-test ${b2.state} (${RESULT_STATES[b2.state]})`);
  const skippedReason = (calls) => {
    const reason = calls.length > 0 ? ownField(calls[0], 'reason') : undefined;
    return typeof reason === 'string' ? reason : 'the tool is not available';
  };
  const b2Shown = b2.result === 'skipped' ? skippedReason(b2Calls) : b2.result === 'green' ? `${b2Reason}, version ${b2.version}` : b2Reason;
  out(`B2: ${b2.result} - ${b2Shown}`);

  // B3: the hostile-file run, its lines shown with the step name in front; only after a green B2
  // (otherwise no record can be written, and no further guest is started).
  const b3Lines = [];
  const b3Calls = [];
  let b3;
  if (b2.result !== 'green') {
    b3 = { result: 'not run', reason: B3_NOT_RUN_REASON, version: null };
  } else if (tool === null || typeof tool.callPath !== 'function') {
    b3 = { result: 'error', reason: 'hostile-file call missing', version: null };
  } else {
    let evaluated;
    try {
      evaluated = await checks.hostile({ tool: { ...tool, callPath: capturing(tool.callPath, b3Calls) }, env, model, print: (line) => b3Lines.push(lineSafe(line)) });
    } catch {
      evaluated = { result: 'error', reason: 'hostile-file run failed unexpectedly' };
    }
    const result = ownField(evaluated, 'result');
    const reason = ownField(evaluated, 'reason');
    b3 = { result: typeof result === 'string' ? result : 'error', reason: typeof reason === 'string' ? reason : 'no reason given', version: null };
    if (b3.result === 'green') {
      const proven = provenVersion(b3Calls, name, { approvedOnly: false });
      if (proven.version === undefined) b3 = { result: 'open', reason: 'no proof record accepted for the hostile-file call', version: null };
      else b3 = { ...b3, reason: `${b3.reason}; accepted proof record`, version: proven.version };
    }
  }
  for (const line of b3Lines) out(`B3 ${line}`);
  out(`B3: ${b3.result} - ${b3.result === 'green' ? `${b3.reason}, version ${b3.version}` : b3.reason}`);

  // The record: only after two green runs that carry the same version.
  let due = null;
  if (b2.result !== 'green') due = `B2 is ${b2.result}: ${b2.result === 'skipped' ? skippedReason(b2Calls) : b2Reason}`;
  else if (b3.result !== 'green') due = `B3 is ${b3.result}: ${b3.reason}`;
  else if (b2.version !== b3.version) due = `the two runs carry different versions (B2 ${b2.version}, B3 ${b3.version})`;
  else if (!isRecordVersion(b2.version)) due = 'the version of the proof records cannot be recorded';
  let recordState = 'not written';
  let version = null;
  if (due === null) {
    const checked = new Date(now()).toISOString().slice(0, 10);
    // The record file read again right before the write (another check may have written its entry
    // since the first reading); only the entry of this tool is replaced. A refused file counts as
    // missing. No lock: a check that writes between this reading and the rename can still lose its
    // entry, which shows as `changed` again (fails to the safe side).
    const current = readRecord(statePath);
    const entries = { ...current.entries, [name]: { version: b2.version, checked } };
    // The route records (`routes`) of that reading stay as they are.
    const written = writeRecord(statePath, entries, fileOps, current.routes);
    if (written.ok === true) {
      recordState = 'written';
      version = b2.version;
      out(`record: written - ${name} ${b2.version}, checked ${checked}`);
    } else {
      recordState = 'error';
      due = `the record file could not be written (${written.step})`;
      out(`record: error - ${due}`);
    }
  } else {
    out(`record: not written - ${due}`);
  }
  const exit = due === null ? 0 : CHECKS_DUE_EXIT;
  if (json) {
    print(JSON.stringify({
      tool: name,
      result: due === null ? 'recorded' : 'due',
      exit_code: exit,
      b2: { result: b2.result, state: b2.state, version: b2.version, lines: b2Lines },
      b3: { result: b3.result, reason: b3.reason, version: b3.version, lines: b3Lines },
      record: recordState,
      version,
      due: due === null ? [] : [...DUE_CHECKS],
      reason: due,
    }));
  } else {
    emit(due === null ? `result: recorded (0) - ${name} ${version}` : `result: due (${CHECKS_DUE_EXIT}) - ${due}`);
  }
  return exit;
}
