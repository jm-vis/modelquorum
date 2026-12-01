// The self-test command for one tool, as a function: the argument handling and the dispatch of
// `scripts/selftest.mjs` and of `modelquorum selftest`. Both entries bind it to the public calls of
// the tools and the environment of their process; a test binds local stand-in programs. One code
// path, so the two entries print the same lines and end with the same exit code.
//
// It prints one line per step; the last line of the self-test is `result: <state> (<exit code>) -
// <reason>`, and the returned number is the exit code of the state. Exit code 2 means a usage error
// and is not a result state; nothing is started then. Only the Vibe self-test takes an option:
// `--model <name>`.
//
// The self-test of a route: `selftest --route <id> [--routes <file>] [--state <file>]`
// reads the routes file (`--routes`, else `MODELQUORUM_ROUTES_FILE`), takes the route, and runs the
// self-test of its tool with the model of the route and the environment of the route (the copy of
// `routeEnvironment`, `scripts/routes.mjs`). The routes file and the record file (`--state`, else
// `MODELQUORUM_STATE_FILE`) are both required, lie outside the synthetic folders of the self-test (the
// location rule of `versions`, `placeOutsideRuns`) and are not the same file; every refusal before
// the start is a usage error. Only a green self-test (`approved`) with an accepted proof record of its
// one read call writes the record of the route (`routes.<id>` of the record file of `versions`); red,
// open, cut short or `skipped` write nothing. After the result line of the self-test one line
// `record: written - ...` or `record: not written - ...` follows.

import { RESULT_STATES } from '../protocol/contract.mjs';
import { runSelftest as runClaudeSelftest } from '../tools/claude/selftest-run.mjs';
import { runSelftest as runCodexSelftest } from '../tools/codex/selftest-run.mjs';
import { ownField } from '../tools/shared/objects.mjs';
import { lineSafe, runSelftest as runVibeSelftest, selftestArguments as vibeArguments } from '../tools/vibe/selftest-run.mjs';
import { atOrBelow, parseOptionForms } from './ask.mjs';
import { controlFileOf, credentialOf, readRoutesFile, ROUTES_ENV, routeAddress, routeEnvironment, routeLine } from './routes.mjs';
import { isRouteText, RECORD_FILE_OPS, readRecord, writeRecord } from './version-record.mjs';
import { capturing, placeOutsideRuns, provenVersion, STATE_ENV, tempRootTexts } from './versions.mjs';

export const SELFTEST_USAGE = 'usage: node scripts/selftest.mjs claude|codex|vibe';
/** The usage line of the self-test of a route, printed with a usage error of that form. */
export const ROUTE_SELFTEST_USAGE = 'usage: node scripts/selftest.mjs --route <id> [--routes <file>] [--state <file>]';
export const VIBE_USAGE = 'usage: node scripts/selftest.mjs vibe [--model <name>]';

/** Exit code of a usage error; not a result state. */
export const USAGE_EXIT = 2;

/** The options of the self-test of a route. */
export const ROUTE_SELFTEST_OPTIONS = Object.freeze({ '--route': 'text', '--routes': 'text', '--state': 'text' });

/** No option: any argument after the tool name is a usage error (the usage line alone). */
const noArguments = (rest) => (rest.length === 0 ? { ok: true, options: {} } : { ok: false });

const SELFTESTS = Object.freeze({
  claude: {
    parse: noArguments,
    run: (bindings, env, print, options) => runClaudeSelftest({ callPath: bindings.claude.callPath, env, print, ...options }),
  },
  codex: {
    parse: noArguments,
    run: (bindings, env, print, options) => runCodexSelftest({ callPath: bindings.codex.callPath, probePath: bindings.codex.probePath, env, print, ...options }),
  },
  vibe: {
    parse: vibeArguments,
    run: (bindings, env, print, options) => runVibeSelftest({ ...options, callPath: bindings.vibe.callPath, env, print }),
  },
});

/**
 * @param {{args: string[], bindings: {claude: {callPath: Function}, codex: {callPath: Function,
 *   probePath: Function}, vibe: {callPath: Function}}, env: object, print?: (line: string) => void,
 *   now?: () => number, cwd?: string, tempRoots?: () => string[], fileOps?: object}} input
 *   `args`: the arguments after the command (tool name first, or `--route`); `bindings`: the calls of
 *   the tools (the public calls in the entries, stand-ins in a test); `env`: the environment of the
 *   calls; `print`: receives each line (default: the console); for the self-test of a route also
 *   `now` (the wall clock of the date of the record), `cwd` (the folder relative files are resolved
 *   against), `tempRoots` (the spellings of the temp folder, `tempRootTexts` of `versions`) and
 *   `fileOps` (the file functions of the write sequence of the record)
 * @returns {Promise<number>} the exit code
 */
export async function runSelftestCommand({ args, bindings, env, print = (line) => console.log(line), now = () => Date.now(), cwd = process.cwd(), tempRoots = tempRootTexts, fileOps = RECORD_FILE_OPS }) {
  const list = Array.isArray(args) ? args : [];
  if (list[0] === '--route') return runRouteSelftest({ args: list, bindings, env, print, now, cwd, tempRoots, fileOps });
  const [tool, ...rest] = list;
  const selftest = tool !== undefined && Object.hasOwn(SELFTESTS, tool) ? SELFTESTS[tool] : undefined;
  const parsed = selftest === undefined ? { ok: false } : selftest.parse(rest);
  if (!parsed.ok) {
    print(SELFTEST_USAGE);
    // A refused option of the Vibe self-test names its reason and the one form of the option.
    if (parsed.reason !== undefined) print(`${VIBE_USAGE}\nusage error: ${parsed.reason}`);
    return USAGE_EXIT;
  }
  return selftest.run(bindings, env, print, parsed.options);
}

/** The self-test of a route (see above). */
async function runRouteSelftest({ args, bindings, env, print, now, cwd, tempRoots, fileOps }) {
  const emit = (line) => print(lineSafe(line));
  const refuse = (refusal) => {
    emit(ROUTE_SELFTEST_USAGE);
    emit(`usage error: ${refusal.option}: ${refusal.reason}`);
    return USAGE_EXIT;
  };
  const parsed = parseOptionForms(args, ROUTE_SELFTEST_OPTIONS, 'selftest');
  if (!parsed.ok) return refuse(parsed);
  const { options } = parsed;
  // The two control files: required, outside the synthetic folders of the run, not the same file.
  const placed = {};
  for (const [option, variable] of [['--routes', ROUTES_ENV], ['--state', STATE_ENV]]) {
    const given = controlFileOf(options, option, env, variable);
    if (!given.ok) return refuse(given);
    if (given.value === undefined) return refuse({ option, reason: `missing required option (or the environment variable ${variable})` });
    const at = placeOutsideRuns(given.source, given.value, cwd, tempRoots);
    if (!at.ok) return refuse(at);
    placed[option] = { ...given, path: at.path };
  }
  const routesFile = placed['--routes'];
  const stateFile = placed['--state'];
  if (atOrBelow(routesFile.path, stateFile.path) && atOrBelow(stateFile.path, routesFile.path)) return refuse({ option: stateFile.source, reason: 'must not be the file of the routes file' });
  const read = readRoutesFile(routesFile.path, routesFile.source);
  if (!read.ok) return refuse(read);
  const route = read.routes.find((entry) => entry.id === options['--route']);
  if (route === undefined) return refuse({ option: '--route', reason: 'unknown route id' });
  if (route.provider !== undefined) {
    const value = credentialOf(env, route.provider.credential_env);
    if (value === undefined || value === '') return refuse({ option: 'credential_env', reason: 'the named variable is missing or empty' });
  }

  // The line `route:` before the start, then the self-test of the tool with the model and the
  // environment of the route; its one read call is kept for the proof record.
  emit(routeLine(route));
  const calls = [];
  const binding = ownField(bindings, route.tool);
  const callBindings = { ...bindings, [route.tool]: { ...binding, callPath: capturing(ownField(binding, 'callPath'), calls) } };
  let exit;
  try {
    exit = await SELFTESTS[route.tool].run(callBindings, routeEnvironment(env, route), print, { model: route.model });
  } catch {
    exit = RESULT_STATES.error;
  }

  // The record: only after a green self-test with an accepted proof record that names a model.
  const proven = exit === RESULT_STATES.approved ? provenVersion(calls, route.tool, { approvedOnly: true }) : { reason: 'the self-test is not green' };
  const observed = proven.version === undefined ? undefined : ownField(ownField(calls[0], 'proof'), 'model');
  if (proven.version === undefined || typeof observed !== 'string') {
    emit(`record: not written - ${proven.reason ?? 'no model in the proof record'}`);
    return exit;
  }
  // A model the reader of the record file would refuse is never written: such an entry would make the
  // whole record file invalid, and with it every tool entry and every other route record.
  if (!isRouteText(observed)) {
    emit('record: not written - the model of the proof record cannot be recorded');
    return exit;
  }
  const checked = new Date(now()).toISOString().slice(0, 10);
  // The record file read again right before the write; only the entry of this route is replaced, the
  // tool entries and the other routes stay (the rule of `versions --check`).
  const current = readRecord(stateFile.path);
  const routes = { ...current.routes, [route.id]: { tool: route.tool, address: routeAddress(route), model_requested: route.model, model_observed: observed, version: proven.version, checked } };
  const written = writeRecord(stateFile.path, current.entries, fileOps, routes);
  if (written.ok !== true) {
    emit(`record: error - the record file could not be written (${written.step})`);
    return RESULT_STATES.error;
  }
  emit(`record: written - route ${route.id}, version ${proven.version}, checked ${checked}`);
  return exit;
}
