// Paths and folders, the same in every building block that uses them. Nothing here throws, except
// `removeFolder`, whose failure throws. This module imports only from Node and `protocol/`, never
// from a building block.

import fs from 'node:fs';
import path from 'node:path';

/** The canonical path of an existing entry, or null. */
export function canonicalPath(entry) {
  try {
    return fs.realpathSync.native(entry);
  } catch {
    return null;
  }
}

/** True when the path `inner` is the path `root` or lies below it (lexical, by `path.relative`). */
export function isInside(root, inner) {
  const relative = path.relative(root, inner);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

/** The canonical path of a file outside the workspace root, or null. */
export function programOutside(root, file) {
  const canonical = canonicalPath(file);
  if (canonical === null || isInside(root, canonical)) return null;
  try {
    return fs.statSync(canonical).isFile() ? canonical : null;
  } catch {
    return null;
  }
}

/**
 * Walk the segments `segments` below the folder `base`, one at a time, with `lstatSync`, which does
 * not follow the segment it looks at: `{link: true}` at the first segment that is a link (on
 * Windows also a junction), `{error}` with the original error at the first segment `lstatSync`
 * cannot look at, null when every segment was looked at. The caller chooses the segments and gives
 * the meaning of an error.
 */
export function walkSegments(base, segments) {
  let current = base;
  for (const segment of segments) {
    current = path.join(current, segment);
    let info;
    try {
      info = fs.lstatSync(current);
    } catch (error) {
      return { error };
    }
    if (info.isSymbolicLink()) return { link: true };
  }
  return null;
}

/** The default removal of a folder of the call. A failure throws. */
export function removeFolder(folder) {
  fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

/** True when nothing is left at the path. */
export function isGone(folder) {
  try {
    fs.lstatSync(folder);
    return false;
  } catch (error) {
    return Boolean(error) && error.code === 'ENOENT';
  }
}
