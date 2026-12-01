// The public entry for Codex as a guest. It is the shared call path bound to the real resolver: the
// tool is always resolved here, and its version comes from the session file of the thread it ran.
// There is no way to pass a program or a version.
//
// Options (all read once; any other option is refused as `unknown option`):
//   requestText  the request file as text
//   root         workspace root, set by the caller
//   model        model name, default `gpt-6.2-astra`
//   thinking     thinking level, `medium` or `high` (a fresh thread only), default: `medium`
//   sessionId    thread id of the previous round (plan discussion only)
//   timeoutMs    time limit set by the caller
//   signal       abort signal of the caller
//   env          environment for the search path, the session folder and the guest, default: the
//                running process
//
// Result: `{state, exit, verdict, reason, started, stdout, answer, answerValid, answerOfRound, proof?, findings?, observations?}`.
// `answerOfRound` is on every result: true only when the evaluation bound the answer file to this
// run (it holds exactly the final message of this run in an output that is valid UTF-8 and
// complete), with or without a verdict line; false on every other result, `skipped` included.

import { createCallPath } from './call-path.mjs';
import { resolveCodex } from './resolve.mjs';

export const callCodex = createCallPath({ resolve: resolveCodex, now: () => performance.now() });
