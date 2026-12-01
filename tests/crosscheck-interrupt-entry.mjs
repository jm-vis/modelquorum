// `modelquorum crosscheck` as a real process that ends itself in the middle of writing a file: the file
// functions are the real ones, except the rename, which ends the process with exit code 70 (the sibling
// file is then written, brought to the disk and closed, the target file not yet in place). For
// `--run --host vibe` the first guest is Claude, bound to the local stand-in program `stand-in-guest.mjs`
// (its behavior from the environment of this process; it reads the one file of its request); the
// second guest is never reached. No model tool is started.
//
// Not a test file: no `*.test.mjs` suffix.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCrosscheck } from '../scripts/crosscheck.mjs';
import { RECORD_FILE_OPS } from '../scripts/version-record.mjs';
import { createCallPath } from '../tools/claude/call-path.mjs';
import { readVersion } from '../tools/claude/run.mjs';

const standIn = path.join(path.dirname(fileURLToPath(import.meta.url)), 'stand-in-guest.mjs');
const resolve = () => ({ ok: true, command: process.execPath, leadingArgs: [standIn], via: 'stand-in' });
const inner = createCallPath({ resolve, readVersion });
const callPath = (options) => inner({ ...options, env: { ...options.env, MQ_STAND_IN_READ: JSON.parse(options.requestText).paths[0] } });
const none = async () => ({ state: 'error', reason: 'no call of this tool in this entry' });
const bindings = {
  claude: { resolve, callPath },
  codex: { resolve, callPath: none, probePath: none },
  vibe: { resolve, callPath: none },
};
const fileOps = { ...RECORD_FILE_OPS, rename: () => process.exit(70) };

process.exitCode = await runCrosscheck({ args: process.argv.slice(2), bindings, env: process.env, fileOps });
