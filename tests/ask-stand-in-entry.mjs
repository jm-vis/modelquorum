// The command `modelquorum` as a real process, bound to a local stand-in program instead of the
// tools: the same `runCommand` as `scripts/modelquorum.mjs`, with the shared call path of each block
// whose resolver returns the program named in `MQ_ASK_STAND_IN` (started through the running Node
// binary). For `versions` (and `crosscheck`, which uses the same bindings) the same resolver is the
// resolver of each tool and the version step is the real one. The tests start it to see the real stdout, stderr and exit code of the entry. No model
// tool is ever started.
//
// Not a test file: no `*.test.mjs` suffix.
import { createCallPath as createClaudeCallPath } from '../tools/claude/call-path.mjs';
import { readVersion, readVersionAs } from '../tools/claude/run.mjs';
import { createCallPath as createCodexCallPath } from '../tools/codex/call-path.mjs';
import { createCallPath as createVibeCallPath } from '../tools/vibe/call-path.mjs';
import { runCommand } from '../scripts/command.mjs';

const program = process.env.MQ_ASK_STAND_IN;
const resolve = () => (typeof program === 'string' && program !== '' ? { ok: true, command: process.execPath, leadingArgs: [program], via: 'stand-in' } : { ok: false, reason: 'no stand-in program named' });

const callPaths = {
  claude: createClaudeCallPath({ resolve, readVersion }),
  codex: createCodexCallPath({ resolve }),
  vibe: createVibeCallPath({ resolve }),
};
const probePath = async () => ({ state: 'error', reason: 'no probe' });
const selftestBindings = { claude: { callPath: callPaths.claude }, codex: { callPath: callPaths.codex, probePath }, vibe: { callPath: callPaths.vibe } };
const versionsBindings = {
  readVersionAs,
  claude: { resolve, callPath: callPaths.claude },
  codex: { resolve, callPath: callPaths.codex, probePath },
  vibe: { resolve, callPath: callPaths.vibe },
};

process.exitCode = await runCommand({ argv: process.argv.slice(2), callPaths, selftestBindings, versionsBindings, env: process.env });
