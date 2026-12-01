// The link rule for request paths and the one rule for a path of the caller, the same in the Claude
// and the Codex block. A request path that passes through a link
// of the reviewed folder (a symbolic link, on Windows also a junction) is refused with its reason.
// The rule runs before the shared request check (`protocol/validate.mjs`), so that the shared check
// never resolves a path through such a link: every request path that lies below the canonical root,
// or below the root as the caller gave it (the shared check accepts both), is walked from the
// canonical root, one segment at a time, with `lstat` (`walkSegments`), which does not follow a link.
// A segment that `lstat` cannot look at (any error but `ENOENT`, `ENOTDIR`) is refused as unchecked.
// Everything else (the forms of a path, outside paths, missing paths) is left to the shared check.
// The Vibe block keeps its own rule (`tools/vibe/folder-links.mjs`). This module imports only from
// Node and `protocol/`, never from a building block. Nothing here throws for bad input.

import path from 'node:path';
import { walkSegments } from './paths.mjs';

/** The reason text of the link rule, the same in every building block. */
export const LINK_TEXT = 'passes through a link of the reviewed folder; links are not followed, name the real path';

/** The reason for a segment that `lstat` cannot look at. */
export const UNCHECKED_TEXT = 'cannot be checked for links of the reviewed folder';

/**
 * True when a path of the caller (a root, a working folder, an outside path, a control path) is
 * absolute and equal to `path.resolve` of it. ModelQuorum makes these paths itself; nothing more is
 * checked (no letter case, no Unicode form).
 */
export const isCallerPath = (file) => typeof file === 'string' && file !== '' && path.isAbsolute(file) && path.resolve(file) === file;

/** The paths of a request, read leniently (the shared check reads it strictly afterwards): a list, or []. */
function requestPathsOf(requestText) {
  try {
    const text = typeof requestText === 'string' ? requestText : requestText instanceof Uint8Array ? Buffer.from(requestText).toString('utf8') : '';
    const value = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
    return Array.isArray(value?.paths) ? value.paths : [];
  } catch {
    return [];
  }
}

/** The segments of `raw` below `base`, or null when it does not lie below it. */
function segmentsBelow(base, raw) {
  const relative = path.relative(base, path.resolve(base, raw));
  if (relative === '' || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return null;
  return relative.split(path.sep);
}

/**
 * The refusal reason of one request path, or null: below the canonical root, or else below the
 * given root, its segments are walked from the canonical root.
 */
function linkReason(roots, raw) {
  const segments = segmentsBelow(roots.real, raw) ?? (typeof roots.given === 'string' ? segmentsBelow(roots.given, raw) : null);
  if (segments === null) return null;
  const walked = walkSegments(roots.real, segments);
  if (walked === null) return null;
  if (walked.link) return LINK_TEXT;
  const { error } = walked;
  const code = error !== null && typeof error === 'object' ? error.code : undefined;
  // A missing segment, and a text the file system refuses as an argument (a NUL), go to the
  // shared check, which names them; any other error of the file system is unchecked.
  const systemError = typeof code === 'string' && /^E[A-Z]+$/.test(code);
  return !systemError || code === 'ENOENT' || code === 'ENOTDIR' ? null : UNCHECKED_TEXT;
}

/**
 * @param {string|Uint8Array} requestText the request file
 * @param {string} root the canonical workspace root
 * @param {string} [givenRoot] the workspace root as the caller gave it (a path of the caller)
 * @returns {{field: string, reason: string}|null} the first refused path, or null
 */
export function requestLinkRefusal(requestText, root, givenRoot) {
  try {
    const paths = requestPathsOf(requestText);
    for (let i = 0; i < paths.length; i += 1) {
      const reason = typeof paths[i] === 'string' ? linkReason({ real: root, given: givenRoot }, paths[i]) : null;
      if (reason !== null) return { field: `paths[${i}]`, reason };
    }
    return null;
  } catch {
    return null;
  }
}
