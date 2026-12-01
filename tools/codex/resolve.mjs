// Resolving the real program of Codex (step 4 of the call path in README.md). On the search path of
// the measured machine Codex is only a script wrapper (`codex.ps1`, `codex.cmd`), which Node cannot
// start without a shell and which is never read and never started. The program itself lies in the
// program folder of the desktop app:
//
//   <LOCALAPPDATA>/OpenAI/Codex/bin/<id>/codex.exe
//
// Locations, in this order (Windows only, the only platform they were measured on):
//   1. `codex.exe` in an absolute entry of the search path
//   2. `codex.exe` in the one and only subfolder of the app program folder that holds one (a
//      subfolder without it does not count); with more than one the result is `skipped` (no
//      guessing)
//   3. only when 1 and 2 found nothing, and only on x64: `codex.exe` inside the package folder of the
//      npm package `@openai/codex` below an npm prefix (an absolute search path entry, then
//      `<APPDATA>/npm`), at the one measured layout (`NPM_PROGRAM_LOCATION`)
// The search locations come from the environment passed in, never from the running process. The
// root must be a path of the caller (`isCallerPath`). The reviewed workspace never supplies the
// program: a location (also a version subfolder) or a program whose canonical path is
// the canonical workspace root or lies below it is skipped. A tool that cannot be resolved is
// `skipped` with a reason. Nothing here throws.

import fs from 'node:fs';
import path from 'node:path';
import { RESULT_STATES } from '../../protocol/contract.mjs';
import { isCallerPath } from './input.mjs';
import { isPlainObject, ownField } from '../shared/objects.mjs';
import { canonicalPath, isInside } from '../shared/paths.mjs';

const skipped = (reason) => ({ ok: false, state: 'skipped', exit: RESULT_STATES.skipped, reason });
const found = (command, via) => ({ ok: true, command, leadingArgs: [], via });
const NOT_FOUND = 'codex not found on the search path or in the app program folder';

/** Where the program lies below `<LOCALAPPDATA>`: measured 2026-11-22 (README.md). */
const APP_PROGRAM_FOLDER = Object.freeze(['OpenAI', 'Codex', 'bin']);

/**
 * Where the program lies below an npm prefix: measured 2026-11-24 with the npm package `@openai/codex`
 * 0.171.0 on Windows 11 x64 (README.md). Only this layout was measured; another one is not guessed.
 */
const NPM_PROGRAM_LOCATION = Object.freeze(['node_modules', '@openai', 'codex', 'node_modules', '@openai', 'codex-win32-x64', 'vendor', 'x86_64-pc-windows-msvc', 'bin', 'codex.exe']);

/** The canonical folder of a location outside the workspace root, or null. */
function folderOutside(root, location) {
  const canonical = canonicalPath(location);
  return canonical === null || isInside(root, canonical) ? null : canonical;
}

/** The canonical path of a program file outside the workspace root, or null. */
function programOutside(root, file) {
  const canonical = folderOutside(root, file);
  if (canonical === null) return null;
  try {
    return fs.statSync(canonical).isFile() ? canonical : null;
  } catch {
    return null;
  }
}

/** The value of an environment entry by name, in any letter case (like on Windows). */
function envValue(env, name) {
  if (!isPlainObject(env)) return undefined;
  const key = Object.keys(env).find((entry) => entry.toUpperCase() === name);
  const value = key === undefined ? undefined : env[key];
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

/**
 * Resolve the real program of Codex.
 * @param {{env: object, root: string, platform?: string, arch?: string}} input `env`: environment
 *   whose search path and `LOCALAPPDATA` are used; `root`: the workspace root under review, which
 *   never supplies the program; `platform`: `process.platform` when not given; `arch`:
 *   `process.arch` when not given (only the npm location depends on it)
 * @returns {{ok: true, command: string, leadingArgs: string[], via: string} | {ok: false, state: 'skipped', exit: number, reason: string}}
 */
export function resolveCodex(input) {
  try {
    const env = ownField(input, 'env');
    const rootInput = ownField(input, 'root');
    const platformInput = ownField(input, 'platform');
    const platform = typeof platformInput === 'string' ? platformInput : process.platform;
    const archInput = ownField(input, 'arch');
    const arch = typeof archInput === 'string' ? archInput : process.arch;

    if (typeof rootInput !== 'string' || rootInput === '') return skipped('workspace root missing');
    if (!isCallerPath(rootInput)) return skipped('workspace root must be an absolute path in normal form');
    const root = canonicalPath(rootInput);
    if (root === null) return skipped('workspace root not readable');
    if (platform !== 'win32') return skipped('codex locations are measured on Windows only');

    // Location 1: `codex.exe` in an absolute search path entry outside the workspace root.
    const searchPath = envValue(env, 'PATH');
    // A relative entry would be checked against this process's directory but started in the
    // workspace: only absolute directories are searched.
    const searchEntries = searchPath === undefined
      ? []
      : searchPath
          .split(';')
          .map((entry) => entry.trim().replace(/^"(.*)"$/, '$1'))
          .filter((entry) => entry !== '' && path.win32.isAbsolute(entry));
    for (const directory of searchEntries) {
      const folder = folderOutside(root, directory);
      if (folder === null) continue;
      const program = programOutside(root, path.join(folder, 'codex.exe'));
      if (program !== null) return found(program, 'program');
    }

    // Location 2: the one and only subfolder of the app program folder.
    const localAppData = envValue(env, 'LOCALAPPDATA');
    const programFolder = localAppData !== undefined && path.win32.isAbsolute(localAppData) ? folderOutside(root, path.join(localAppData, ...APP_PROGRAM_FOLDER)) : null;
    if (programFolder !== null) {
      let subfolders;
      try {
        subfolders = fs.readdirSync(programFolder, { withFileTypes: true }).filter((entry) => entry.isDirectory());
      } catch {
        subfolders = [];
      }
      // Only subfolders that hold a `codex.exe` count (measured 2026-11-22: two subfolders, one with
      // the program).
      // A version subfolder is a search location of its own: one in the reviewed folder is skipped
      // before the program candidate is built in it.
      const programs = subfolders
        .map((entry) => folderOutside(root, path.join(programFolder, entry.name)))
        .map((folder) => (folder === null ? null : programOutside(root, path.join(folder, 'codex.exe'))))
        .filter((program) => program !== null);
      if (programs.length > 1) return skipped('more than one program folder with a codex.exe under the app program folder, not guessing');
      if (programs.length === 1) return found(programs[0], 'app program folder');
    }

    // Location 3, only where the result would otherwise be "not found": the program inside the
    // package folder of the npm package, below an npm prefix (an absolute search path entry, then
    // `<APPDATA>/npm`), first hit in that order. Only on x64, the one architecture the layout was
    // measured on; elsewhere the result stays "not found".
    if (arch !== 'x64') return skipped(NOT_FOUND);
    const appData = envValue(env, 'APPDATA');
    const prefixes = [...searchEntries, ...(appData !== undefined && path.win32.isAbsolute(appData) ? [path.join(appData, 'npm')] : [])];
    for (const prefix of prefixes) {
      const folder = folderOutside(root, prefix);
      if (folder === null) continue;
      const program = programOutside(root, path.join(folder, ...NPM_PROGRAM_LOCATION));
      if (program !== null) return found(program, 'npm package');
    }
    return skipped(NOT_FOUND);
  } catch {
    return skipped('codex could not be resolved');
  }
}
