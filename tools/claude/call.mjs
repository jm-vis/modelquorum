// The public entry for Claude Code as a guest. It is the shared call path bound to the real
// resolver and the real version reader: the tool is always resolved here, and its version is
// read from the very program that is resolved. There is no way to pass a program or a version.
//
// Options (all read once; any other option is refused as `unknown option`):
//   requestText  the request file as text
//   root         workspace root, set by the caller
//   model        model alias or name, default `claude-fable-5-2`
//   sessionId    session reference of the previous round (plan discussion only)
//   timeoutMs    time limit set by the caller
//   maxTurns     turn limit set by the caller, no default
//   signal       abort signal of the caller
//   env          environment for the search path and the guest, default: the running process
//
// Result: `{state, exit, verdict, reason, started, stdout, proof?, findings?, observations?, answer?}`
// (`answer`: the answer text the check read, only after an evaluated run whose output carries one).

import { createCallPath } from './call-path.mjs';
import { resolveClaude } from './resolve.mjs';
import { readVersion } from './run.mjs';

export const callClaude = createCallPath({ resolve: resolveClaude, readVersion, now: () => performance.now() });
