// Resolving the real program of Mistral Vibe (step 4 of the call path in README.md). The only
// program form measured is `vibe.exe` on the search path (2026-11-22); there is no wrapper
// candidate and no other location. On other systems the program named `vibe` is looked for.
//
// The search locations come from the environment passed in, never from the running process. A search
// path entry, or a program whose canonical path is the canonical workspace root or lies below it, is
// skipped (a property of the entries, see README.md "Search path of the guest"). Relative entries are skipped.
// A refused candidate moves on to the next search path entry. A tool that cannot be resolved is
// `skipped` with a reason. Nothing here throws.

import path from 'node:path';
import { RESULT_STATES } from '../../protocol/contract.mjs';
import { isPlainObject, ownField } from '../shared/objects.mjs';
import { canonicalPath, isInside, programOutside } from '../shared/paths.mjs';

const skipped = (reason) => ({ ok: false, state: 'skipped', exit: RESULT_STATES.skipped, reason });

/** The search path entries of a search path text, quotes around an entry removed, empty entries kept as ''. */
const searchPathEntries = (text, windows) => text.split(windows ? ';' : ':').map((entry) => entry.trim().replace(/^"(.*)"$/, '$1'));

/**
 * The environment of the guest process: a copy of `env` in which every search path variable (each
 * key that is `PATH` in any letter case) keeps only the entries that are absolute, exist, and whose
 * canonical path lies outside the canonical workspace root. A relative or empty entry would be read
 * against the working folder of the guest, which is the workspace; so would an entry inside it. What
 * is checked is this property of the entries; where a program started by name finally comes from (a
 * link, for example) is not checked (a hardening without promise, README.md "Threat boundary"). On
 * Windows `NoDefaultCurrentDirectoryInExePath` is
 * set as well, so that a program started by name is not looked for in the working folder first.
 * Nothing here throws; an environment that cannot be copied gives null.
 * @param {{env: object, root: string, platform?: string}} input `env`: an environment copy (text
 *   values); `root`: the canonical workspace root; `platform`: `process.platform` when not given
 * @returns {object|null}
 */
export function childEnvironment(input) {
  try {
    const env = ownField(input, 'env');
    const rootInput = ownField(input, 'root');
    const platformInput = ownField(input, 'platform');
    const platform = typeof platformInput === 'string' ? platformInput : process.platform;
    if (!isPlainObject(env) || typeof rootInput !== 'string' || rootInput === '') return null;
    const root = canonicalPath(rootInput);
    if (root === null) return null;
    const windows = platform === 'win32';
    const isAbsolute = windows ? path.win32.isAbsolute : path.posix.isAbsolute;
    const copy = { ...env };
    for (const key of Object.keys(copy)) {
      if (key.toUpperCase() !== 'PATH' || typeof copy[key] !== 'string') continue;
      const kept = searchPathEntries(copy[key], windows).filter((entry) => {
        if (entry === '' || !isAbsolute(entry)) return false;
        const canonical = canonicalPath(entry);
        return canonical !== null && !isInside(root, canonical);
      });
      copy[key] = kept.join(windows ? ';' : ':');
    }
    if (windows) copy.NoDefaultCurrentDirectoryInExePath = '1';
    return copy;
  } catch {
    return null;
  }
}

/**
 * Resolve the real program of Mistral Vibe.
 * @param {{env: object, root: string, platform?: string}} input `env`: environment whose search
 *   path is used; `root`: the workspace root under review, which never supplies the program;
 *   `platform`: `process.platform` when not given
 * @returns {{ok: true, command: string, leadingArgs: string[], via: string} | {ok: false, state: 'skipped', exit: number, reason: string}}
 */
export function resolveVibe(input) {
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
    const directories = searchPathEntries(searchPath, windows).filter((entry) => entry !== '');
    const isAbsolute = windows ? path.win32.isAbsolute : path.posix.isAbsolute;

    for (const directory of directories) {
      // A relative entry would be checked against this process's directory but started in the
      // workspace: only absolute directories are searched.
      if (!isAbsolute(directory)) continue;
      const canonicalDirectory = canonicalPath(directory);
      if (canonicalDirectory === null || isInside(root, canonicalDirectory)) continue;

      const program = programOutside(root, path.join(directory, windows ? 'vibe.exe' : 'vibe'));
      if (program !== null) return { ok: true, command: program, leadingArgs: [], via: 'program' };
    }
    return skipped('vibe not found on the search path');
  } catch {
    return skipped('vibe could not be resolved');
  }
}
