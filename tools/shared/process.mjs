// Time settings and the start and end of a guest process, the same in every building block. The
// counters of the starts, the reading of the streams, the marks of a result, the abort poll and the
// way to stdin stay in each building block. This module imports only from Node and `protocol/`,
// never from a building block.

import { spawn } from 'node:child_process';

/** Largest delay the timer of the runtime accepts (a bound of the number format). */
export const MAX_TIME_LIMIT_MS = 2147483647;

/**
 * Time a guest gets to end after the first termination attempt, before it is forced down. A
 * caller-side setting, not a measured limit of any tool.
 */
export const KILL_GRACE_MS = 2000;

/**
 * How often the abort signal is read while the guest runs. A caller-side setting, not a measured
 * limit of any tool.
 */
export const ABORT_POLL_MS = 50;

/**
 * Start the program of `spec` (`command`, `leadingArgs`, `cwd`, `env`) with the argument list
 * `args`, directly and never through a shell, with a pipe for each of the three streams. A failure
 * of the start throws; the caller turns it into its result.
 */
export function spawnGuest(spec, args) {
  return spawn(spec.command, [...spec.leadingArgs, ...args], {
    cwd: spec.cwd,
    env: spec.env,
    shell: false,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

/**
 * The first termination attempt of `child`, now. When the process has not exited (`hasExited()`)
 * after `KILL_GRACE_MS`, it is forced down and `onForced` runs (the caller settles its result
 * there). Returns the timer of the grace period.
 */
export function terminateGuest(child, hasExited, onForced) {
  child.kill();
  return setTimeout(() => {
    if (hasExited()) return;
    child.kill('SIGKILL');
    onForced();
  }, KILL_GRACE_MS);
}
