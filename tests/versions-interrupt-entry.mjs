// `modelquorum versions` as a real process that ends itself in the middle of writing the record: the
// file functions are the real ones, except the rename, which ends the process with exit code 70 (the
// sibling file is then written, brought to the disk and closed, the record file not yet replaced). The
// Claude call path is bound to the local stand-in program `stand-in-guest.mjs` (its behavior from the
// environment of this process); each run reads the one file of its request. No model tool is started.
//
// Not a test file: no `*.test.mjs` suffix.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runVersions } from '../scripts/versions.mjs';
import { RECORD_FILE_OPS } from '../scripts/version-record.mjs';
import { createCallPath } from '../tools/claude/call-path.mjs';
import { readVersion, readVersionAs } from '../tools/claude/run.mjs';

const standIn = path.join(path.dirname(fileURLToPath(import.meta.url)), 'stand-in-guest.mjs');
const resolve = () => ({ ok: true, command: process.execPath, leadingArgs: [standIn], via: 'stand-in' });
const inner = createCallPath({ resolve, readVersion });
const callPath = (options) => inner({ ...options, env: { ...options.env, MQ_STAND_IN_READ: JSON.parse(options.requestText).paths[0] } });
const none = async () => ({ state: 'error', reason: 'no call of this tool in this entry' });
const bindings = {
  readVersionAs,
  claude: { resolve, callPath },
  codex: { resolve, callPath: none, probePath: none },
  vibe: { resolve, callPath: none },
};
const fileOps = { ...RECORD_FILE_OPS, rename: () => process.exit(70) };

process.exitCode = await runVersions({ args: process.argv.slice(2), bindings, env: process.env, fileOps });
