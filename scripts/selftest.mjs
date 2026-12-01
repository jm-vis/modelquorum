// Self-test for one tool: node scripts/selftest.mjs <tool>
//                          node scripts/selftest.mjs vibe [--model <name>]
//
// A thin entry: the self-test logic is `runSelftest` in `tools/<tool>/selftest-run.mjs`, dispatched
// by `runSelftestCommand` (`scripts/selftest-command.mjs`, shared with `modelquorum selftest`) and
// bound here to the public call of the tool and the environment of this process. It prints one line
// per step; the last line is `result: <state> (<exit code>) - <reason>`, and the process exit code is
// the exit code of the state. A tool that is not available is `skipped` with its reason, never
// green. Only the Vibe self-test takes an option: `--model <name>` replaces its default model.
//
// The live call costs model time; it is run on purpose by a person, never by `npm test`.
// Exit code 2 means a usage error and is not a result state; nothing is started then.

import { callClaude } from '../tools/claude/call.mjs';
import { callCodex } from '../tools/codex/call.mjs';
import { runProtectionProbe } from '../tools/codex/probe.mjs';
import { callVibe } from '../tools/vibe/call.mjs';
import { runSelftestCommand } from './selftest-command.mjs';

const bindings = {
  claude: { callPath: callClaude },
  codex: { callPath: callCodex, probePath: runProtectionProbe },
  vibe: { callPath: callVibe },
};

process.exitCode = await runSelftestCommand({ args: process.argv.slice(2), bindings, env: process.env });
