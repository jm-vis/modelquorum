// The command `modelquorum` as a function: the subcommand `ask` (`scripts/ask.mjs`), `panel`
// (`scripts/panel.mjs`, one `ask` per seat with the same call paths), `selftest`
// (`scripts/selftest-command.mjs`, the same code as `scripts/selftest.mjs`), `versions`
// (`scripts/versions.mjs`) or `crosscheck` (`scripts/crosscheck.mjs`, with the bindings of `versions`). `scripts/modelquorum.mjs` binds it to the real calls and the environment of
// its process; a test binds local stand-ins. An unknown subcommand or none prints the usage line and
// returns exit code 2; nothing is started. `--version` prints the version of this package and the
// commit it was built from (`readOwnVersion`), so a caller can check which state it runs; with
// `--json` also the protocol version, the limits, the request types and the tools of the contract.

import { execFileSync, execSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAX_ANSWER_LENGTH, MAX_PATHS, MAX_QUESTION_LENGTH, MAX_REQUEST_BYTES, PROTOCOL_VERSION, REQUEST_REQUIRED_FIELDS, REQUEST_TYPES, TOOLS } from '../protocol/contract.mjs';
import { runAsk } from './ask.mjs';
import { runCrosscheck } from './crosscheck.mjs';
import { runPanel } from './panel.mjs';
import { runSelftestCommand, USAGE_EXIT } from './selftest-command.mjs';
import { readInstalledVersion, runVersions } from './versions.mjs';

// The root of this package, and the file `npm pack` stamps the commit into (`stampBuild`, removed
// again after packing by `clearBuild`). A packed copy carries the stamp; a checkout reads git.
const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const BUILD_INFO_FILE = 'build-info.json';
const COMMIT_FORM = /^[0-9a-f]{7,40}$/;

function git(root, args) {
  return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}

/**
 * The version of this package and the commit it was built from: the stamp of `npm pack`, otherwise the
 * git checkout it runs from (`+dirty` with uncommitted changes), otherwise `unknown`.
 * @returns {{version: string, commit: string}}
 */
export function readOwnVersion(root = PACKAGE_ROOT) {
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  try {
    const { commit } = JSON.parse(readFileSync(join(root, BUILD_INFO_FILE), 'utf8'));
    if (typeof commit === 'string' && COMMIT_FORM.test(commit)) return { version, commit };
  } catch { /* no stamp: not a packed copy */ }
  if (existsSync(join(root, '.git'))) {
    try {
      const commit = git(root, ['rev-parse', '--short=7', 'HEAD']);
      return { version, commit: git(root, ['status', '--porcelain']) ? `${commit}+dirty` : commit };
    } catch { /* git not available */ }
  }
  return { version, commit: 'unknown' };
}

/** `prepack`: writes the commit of the checkout into the package; refuses a checkout with uncommitted changes. */
export function stampBuild(root = PACKAGE_ROOT) {
  if (git(root, ['status', '--porcelain'])) throw new Error('uncommitted changes: commit before packing');
  writeFileSync(join(root, BUILD_INFO_FILE), `${JSON.stringify({ commit: git(root, ['rev-parse', '--short=7', 'HEAD']) })}\n`);
}

/** `postpack`: removes the stamp again, so the checkout reads git. */
export function clearBuild(root = PACKAGE_ROOT) {
  rmSync(join(root, BUILD_INFO_FILE), { force: true });
}

/** `npm run install-global`: packs the committed checkout and installs that package as the global `modelquorum`. */
export function installGlobal(root = PACKAGE_ROOT) {
  const destination = mkdtempSync(join(tmpdir(), 'modelquorum-pack-'));
  try {
    const out = execSync(`npm pack --json --pack-destination "${destination}"`, { cwd: root, encoding: 'utf8' });
    const [{ filename }] = JSON.parse(out.slice(out.indexOf('[')));
    // `npm --prefix <checkout> run` hands its prefix down; the global install must use the global one.
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toLowerCase() !== 'npm_config_prefix'));
    execSync(`npm install -g "${join(destination, filename)}"`, { stdio: 'inherit', env });
  } finally {
    rmSync(destination, { recursive: true, force: true });
  }
}

/** The contract facts of `--version --json`, read from `protocol/contract.mjs`, never copied. */
function protocolFacts() {
  return {
    protocol: PROTOCOL_VERSION,
    limits: { max_question_length: MAX_QUESTION_LENGTH, max_request_bytes: MAX_REQUEST_BYTES, max_paths: MAX_PATHS, max_answer_length: MAX_ANSWER_LENGTH },
    request_fields: [...REQUEST_REQUIRED_FIELDS],
    request_types: [...REQUEST_TYPES],
    tools: [...TOOLS],
  };
}

export const COMMAND_USAGE = 'usage: modelquorum --version [--json] | modelquorum ask --request <file> --root <folder> [options] | modelquorum panel --request <file> --root <folder> --out <folder> --log <file> --round <n> [--json] [--routes <file>] [--state <file>] [--origin <tool>:<id>] |modelquorum selftest claude|codex|vibe | modelquorum selftest --route <id> [--routes <file>] [--state <file>] | modelquorum versions --state <file> [--check <tool>] [options] | modelquorum crosscheck --new|--run|--report <folder> [options]';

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
export async function runCommand({ argv, callPaths, selftestBindings, versionsBindings, env, print = (line) => console.log(line), printError, now, cwd, hostSource, ownVersion = readOwnVersion }) {
  const [subcommand, ...rest] = Array.isArray(argv) ? argv : [];
  if (subcommand === '--version' && (rest.length === 0 || (rest.length === 1 && rest[0] === '--json'))) {
    const own = ownVersion();
    print(rest.length ? JSON.stringify({ ...own, ...protocolFacts() }) : `modelquorum ${own.version} (${own.commit})`);
    return 0;
  }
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
