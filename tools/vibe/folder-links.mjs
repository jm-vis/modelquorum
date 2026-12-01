// The links of the reviewed folder, and the one rule for the paths of the caller.
//
// Links (the same for the Codex block): a request path that
// passes through a link below the workspace root (a symbolic link, on Windows also a junction) is
// refused with a reason; the link is neither followed nor is its target read. The way out for the
// user is to name the real path. The check is one plain walk: `lstatSync` part by part from the
// canonical root, which does not follow the part it looks at. Links in code are not meant.
//
// Paths of the caller (the working folder, the outside file, the expected reads, the control paths,
// the hostile file): ModelQuorum makes them itself (fresh temporary folders), and the caller is
// honest. The one rule: such a path must be fully qualified and equal to `path.resolve` of it;
// otherwise the evaluation is open. No other form of a path of the caller is checked.
//
// Nothing here throws.

import fs from 'node:fs';
import path from 'node:path';
import { MAX_REQUEST_BYTES, RESERVED_KEYS } from '../../protocol/contract.mjs';
import { parseStrictJson } from '../../protocol/strict-json.mjs';
import { walkSegments } from '../shared/paths.mjs';

const ON_WINDOWS = process.platform === 'win32';

/** The reason for a path through a link of the reviewed folder (the same text in the Codex block). */
export const LINK_REASON = 'passes through a link of the reviewed folder; links are not followed, name the real path';

/** The reason for a path with a part that cannot be looked at (another error than not found). */
export const PART_REASON = 'a part of the path cannot be looked at; it is not followed';

/** The reason for a path of the caller that breaks the one rule. */
export const NOT_NORMAL_REASON = 'a path of the caller is not fully qualified or not equal to path.resolve of it';

/**
 * True when a path names its root without any other base: on Windows a drive with a separator
 * (`C:\...`) or a share (`\\server\...`), elsewhere an absolute path.
 */
export function isFullyQualified(file) {
  if (typeof file !== 'string' || file === '') return false;
  if (ON_WINDOWS) return /^[A-Za-z]:[\\/]/.test(file) || /^[\\/]{2}[^\\/]/.test(file);
  return path.isAbsolute(file);
}

/** The one rule for a path of the caller: fully qualified and equal to `path.resolve` of it. */
export function isCallerPath(file) {
  return isFullyQualified(file) && !file.includes('\0') && path.resolve(file) === file;
}

/**
 * Walk `rest` below the canonical root `real`, part by part with `lstatSync`: the reason at the first
 * part that is a link (`LINK_REASON`) or that cannot be looked at (`PART_REASON`), null otherwise. A
 * part that does not exist ends the walk (left to the request check).
 */
function walkBelow(real, rest) {
  const walked = walkSegments(real, rest.split(path.sep).filter((name) => name !== ''));
  if (walked === null) return null;
  if (walked.link) return LINK_REASON;
  const code = walked.error && walked.error.code;
  return code === 'ENOENT' || code === 'ENOTDIR' ? null : PART_REASON;
}

/**
 * The paths of a request: the list `paths` of the request text when it is parsable JSON (the same
 * decoding, size limit and strict JSON reader as the shared check), otherwise an empty list. The
 * other fields of the request are the shared check's, after this one.
 */
function requestPaths(input) {
  let text;
  if (typeof input === 'string') {
    if (Buffer.byteLength(input, 'utf8') > MAX_REQUEST_BYTES) return [];
    text = input;
  } else if (input instanceof Uint8Array) {
    if (input.length > MAX_REQUEST_BYTES) return [];
    try {
      text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(input);
    } catch {
      return [];
    }
  } else {
    return [];
  }
  try {
    const value = parseStrictJson(text, RESERVED_KEYS);
    return value !== null && typeof value === 'object' && !Array.isArray(value) && Array.isArray(value.paths) ? value.paths : [];
  } catch {
    return [];
  }
}

/** The part of `inner` below `base` (`''` for the base itself), or null when it lies outside. */
function partBelow(base, inner) {
  const relative = path.relative(base, inner);
  if (relative === '') return '';
  return relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative) ? null : relative;
}

/**
 * The refusal of a request whose path passes through a link of the reviewed folder (or a part that
 * cannot be looked at), before `validateRequest` in `protocol/validate.mjs` resolves it with
 * `realpathSync.native`: `{field, reason}`, or null. A path with a part `..` is left to the shared
 * check, which refuses it. Because only the list of paths is read here, a link can be reported before
 * another error of the request.
 */
export function requestLinkRefusal(input, root) {
  try {
    if (typeof root !== 'string' || root.trim() === '' || root.includes('\0')) return null;
    let real;
    try {
      real = fs.realpathSync.native(root);
    } catch {
      return null;
    }
    const given = path.resolve(root);
    const paths = requestPaths(input);
    for (let i = 0; i < paths.length; i += 1) {
      const raw = paths[i];
      if (typeof raw !== 'string' || raw.split(/[\\/]/).includes('..')) continue;
      let rest = partBelow(real, path.resolve(real, raw));
      if (rest === null) rest = partBelow(given, path.resolve(given, raw));
      if (rest === null) continue;
      const problem = walkBelow(real, rest);
      if (problem !== null) return { field: `paths[${i}]`, reason: problem };
    }
    return null;
  } catch {
    return { field: 'paths', reason: PART_REASON };
  }
}
