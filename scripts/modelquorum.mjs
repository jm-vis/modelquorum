#!/usr/bin/env node
// The command `modelquorum`:
//
//   modelquorum ask --request <file> --root <folder> [options]
//   modelquorum panel --request <file> --root <folder> --out <folder> --log <file> --round <n> [--json] [--origin <tool>:<id>]
//   modelquorum selftest claude|codex|vibe [--model <name>]
//   modelquorum selftest --route <id> [--routes <file>] [--state <file>]
//   modelquorum versions --state <file> [--json]
//   modelquorum versions --check claude|codex|vibe --state <file> [--model <name>] [--json]
//   modelquorum crosscheck --new <folder> | --run <folder> --host <tool> [--model <name>] | --report <folder> [--json]
//
// A thin entry: the logic is `runCommand` in `scripts/command.mjs`, bound here to the public calls
// of the tools (`callClaude`, `callCodex`, `callVibe`), their resolvers, the version step of the
// repository (`readVersionAs` of the Claude block, with the form of each tool), the device id of the
// operating system for `origin.host` (`readMachineId`, only its checksum is shown) and the environment of this process. The exit code of
// the process is the exit code of the result, or 2 for a usage error (nothing started). Every call costs
// model time (`versions` without `--check`, `crosscheck --new` and `crosscheck --report` call no model;
// `crosscheck` uses the bindings of `versions`); `npm test` never runs this entry against a tool.

import { callClaude } from '../tools/claude/call.mjs';
import { resolveClaude } from '../tools/claude/resolve.mjs';
import { readVersionAs } from '../tools/claude/run.mjs';
import { callCodex } from '../tools/codex/call.mjs';
import { runProtectionProbe } from '../tools/codex/probe.mjs';
import { resolveCodex } from '../tools/codex/resolve.mjs';
import { callVibe } from '../tools/vibe/call.mjs';
import { resolveVibe } from '../tools/vibe/resolve.mjs';
import { runCommand } from './command.mjs';
import { readMachineId } from './origin.mjs';

const callPaths = { claude: callClaude, codex: callCodex, vibe: callVibe };
const selftestBindings = {
  claude: { callPath: callClaude },
  codex: { callPath: callCodex, probePath: runProtectionProbe },
  vibe: { callPath: callVibe },
};
const versionsBindings = {
  readVersionAs,
  claude: { resolve: resolveClaude, callPath: callClaude },
  codex: { resolve: resolveCodex, callPath: callCodex, probePath: runProtectionProbe },
  vibe: { resolve: resolveVibe, callPath: callVibe },
};

process.exitCode = await runCommand({ argv: process.argv.slice(2), callPaths, selftestBindings, versionsBindings, env: process.env, hostSource: () => readMachineId() });
