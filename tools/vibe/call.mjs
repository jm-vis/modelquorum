// The public entry for Mistral Vibe as a guest. It is the shared call path bound to the real
// resolver: the tool is always resolved here. There is no way to pass a program or a version; the
// version comes from the run record of the call itself.
//
// Options (all read once; any other option is refused as `unknown option`):
//   requestText  the request file as text
//   root         workspace root, set by the caller
//   model        model name, default `zai-glm-5-3-flash`
//   thinking     thinking level of the caller, one word, optional; passed for a fresh session only
//   sessionId    session reference of the previous round (plan discussion only)
//   timeoutMs    time limit set by the caller, one deadline for the whole call
//   maxTurns     turn limit set by the caller, no default
//   signal       abort signal of the caller
//   env          environment for the search path and the guest, default: the running process
//
// Result: `{state, exit, verdict, reason, started, stdout, exportText, stderr, stdoutValid,
// exportValid, stderrComplete, answer?, proof?, findings?}` (see README.md, "Result").

import { createCallPath } from './call-path.mjs';
import { resolveVibe } from './resolve.mjs';

export const callVibe = createCallPath({ resolve: resolveVibe, now: () => performance.now() });
