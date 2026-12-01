// Resolving the real program of Claude Code (step 4 of the call path in README.md). On Windows the
// program found on the search path may be a command wrapper (`claude.cmd`), which Node cannot start
// without a shell. The content of that wrapper is never read: when it exists, the program is taken
// from the fixed relative location of the measured install layout beside it.
//
// The search locations come from the environment passed in, never from the running process.
// The reviewed workspace never supplies the program: a search path entry, a wrapper entry or a
// program whose canonical path is the canonical workspace root or lies below it is skipped.
// Relative entries are skipped. A refused candidate moves on to the next candidate. A tool that
// cannot be resolved is `skipped` with a reason. Nothing here throws.

import path from 'node:path';
import { RESULT_STATES } from '../../protocol/contract.mjs';
import { isPlainObject, ownField } from '../shared/objects.mjs';
import { canonicalPath, isInside, programOutside } from '../shared/paths.mjs';

const skipped = (reason) => ({ ok: false, state: 'skipped', exit: RESULT_STATES.skipped, reason });
const found = (command, via) => ({ ok: true, command, leadingArgs: [], via });

/**
 * Where the program lies relative to the folder of `claude.cmd`: measured 2026-11-20 with Claude
 * Code 2.1.319 installed through the package manager on Windows 11.
 */
const INSTALL_LOCATION = Object.freeze(['node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe']);

/**
 * Resolve the real program of Claude Code.
 * @param {{env: object, root: string, platform?: string}} input `env`: environment whose search
 *   path is used; `root`: the workspace root under review, which never supplies the program;
 *   `platform`: `process.platform` when not given
 * @returns {{ok: true, command: string, leadingArgs: string[], via: string} | {ok: false, state: 'skipped', exit: number, reason: string}}
 */
export function resolveClaude(input) {
  try {
    const env = ownField(input, 'env');
    const rootInput = ownField(input, 'root');
    const platformInput = ownField(input, 'platform');
    const platform = typeof platformInput === 'string' ? platformInput : process.platform;

    if (typeof rootInput !== 'string' || rootInput === '') return skipped('workspace root missing');
    const root = canonicalPath(rootInput);
    if (root === null) return skipped('workspace root not readable');

    let searchPath;
    if (isPlainObject(env)) {
      const key = Object.keys(env).find((name) => name.toUpperCase() === 'PATH');
      if (key !== undefined) searchPath = env[key];
    }
    if (typeof searchPath !== 'string' || searchPath.trim() === '') return skipped('no search path in the environment');

    const windows = platform === 'win32';
    const directories = searchPath
      .split(windows ? ';' : ':')
      .map((entry) => entry.trim().replace(/^"(.*)"$/, '$1'))
      .filter((entry) => entry !== '');
    const isAbsolute = windows ? path.win32.isAbsolute : path.posix.isAbsolute;

    let wrapperSeen = false;
    for (const directory of directories) {
      // A relative entry would be checked against this process's directory but started in the
      // workspace: only absolute directories are searched.
      if (!isAbsolute(directory)) continue;
      const canonicalDirectory = canonicalPath(directory);
      if (canonicalDirectory === null || isInside(root, canonicalDirectory)) continue;

      // Candidate a: the program itself.
      const program = programOutside(root, path.join(directory, windows ? 'claude.exe' : 'claude'));
      if (program !== null) return found(program, 'program');

      // Candidate b (Windows): the wrapper is only checked for existence, never read; the program
      // is at the fixed location of the measured install layout beside it.
      if (!windows) continue;
      const wrapper = canonicalPath(path.join(directory, 'claude.cmd'));
      if (wrapper === null || isInside(root, wrapper)) continue;
      wrapperSeen = true;
      const behind = programOutside(root, path.join(directory, ...INSTALL_LOCATION));
      if (behind !== null) return found(behind, 'command wrapper');
    }
    return skipped(wrapperSeen ? 'command wrapper found, program not at the measured install location' : 'claude not found on the search path');
  } catch {
    return skipped('claude could not be resolved');
  }
}
