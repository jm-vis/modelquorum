// The command `modelquorum` as a function: the subcommand `ask` (`scripts/ask.mjs`), `panel`
// (`scripts/panel.mjs`, one `ask` per seat with the same call paths), `selftest`
// (`scripts/selftest-command.mjs`, the same code as `scripts/selftest.mjs`), `versions`
// (`scripts/versions.mjs`) or `crosscheck` (`scripts/crosscheck.mjs`, with the bindings of `versions`). `scripts/modelquorum.mjs` binds it to the real calls and the environment of
// its process; a test binds local stand-ins. An unknown subcommand or none prints the usage line and
// returns exit code 2; nothing is started.

import { runAsk } from './ask.mjs';
import { runCrosscheck } from './crosscheck.mjs';
import { runPanel } from './panel.mjs';
import { runSelftestCommand, USAGE_EXIT } from './selftest-command.mjs';
import { readInstalledVersion, runVersions } from './versions.mjs';

export const COMMAND_USAGE = 'usage: modelquorum ask --request <file> --root <folder> [options] | modelquorum panel --request <file> --root <folder> --out <folder> --log <file> --round <n> [--json] [--routes <file>] [--state <file>] [--origin <tool>:<id>] |modelquorum selftest claude|codex|vibe | modelquorum selftest --route <id> [--routes <file>] [--state <file>] | modelquorum versions --state <file> [--check <tool>] [options] | modelquorum crosscheck --new|--run|--report <folder> [options]';

/**
 * @param {{argv: string[], callPaths: {claude: Function, codex: Function, vibe: Function},
 *   selftestBindings: object, versionsBindings?: object, env: object, print?: (line: string) => void,
 *   now?: () => number, cwd?: string}} input
 *   `argv`: the arguments after the program; `callPaths`: the call of each tool for `ask`;
 *   `selftestBindings`: the calls of the self-test (`runSelftestCommand`); `versionsBindings`: the
 *   version step, the resolvers and the calls of `versions` (`runVersions`); `hostSource`: the source of
 *   the device id for `origin.host` of `ask` and `panel` (default: none); the rest as in `runAsk`
 * @returns {Promise<number>} the exit code
 */
export async function runCommand({ argv, callPaths, selftestBindings, versionsBindings, env, print = (line) => console.log(line), printError, now, cwd, hostSource }) {
  const [subcommand, ...rest] = Array.isArray(argv) ? argv : [];
  // A call through a route reads the installed version by the version step of `versions`.
  const installedVersion = ({ tool, env: callEnv }) => readInstalledVersion({ bindings: versionsBindings, tool, env: callEnv });
  const errors = printError ? { printError } : {};
  const host = hostSource ? { hostSource } : {};
  if (subcommand === 'ask') return runAsk({ args: rest, callPaths, env, print, ...errors, installedVersion, ...host, ...(now ? { now } : {}), ...(cwd ? { cwd } : {}) });
  // `panel` runs one `ask` per seat with the same call paths.
  if (subcommand === 'panel') return runPanel({ args: rest, callPaths, env, print, ...errors, installedVersion, ...host, ...(now ? { now } : {}), ...(cwd ? { cwd } : {}) });
  if (subcommand === 'selftest') return runSelftestCommand({ args: rest, bindings: selftestBindings, env, print, ...(now ? { now } : {}), ...(cwd ? { cwd } : {}) });
  if (subcommand === 'versions') return runVersions({ args: rest, bindings: versionsBindings, env, print, ...(now ? { now } : {}), ...(cwd ? { cwd } : {}) });
  // `crosscheck` uses the bindings of `versions`: the resolvers and the self-test calls of each tool.
  if (subcommand === 'crosscheck') return runCrosscheck({ args: rest, bindings: versionsBindings, env, print, ...(cwd ? { cwd } : {}) });
  print(COMMAND_USAGE);
  return USAGE_EXIT;
}
