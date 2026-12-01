// The project configuration of Mistral Vibe in the workspace root.
//
// Mistral Vibe 3.1.5 reads a project configuration from its working folder (`--workdir`, here the
// workspace root): `.vibe/` (with `hooks.toml`, `config.toml`, skills, prompts, tools, plugins, agents)
// and `.agents/skills/`, in the root itself, not in its parents (read at the source of the tool,
// `vibe/core/paths/_local_config_files.py`). A project hook of the same name replaces a hook of the
// user once the folder is trusted, and whether it is trusted cannot be seen from outside. So the block
// refuses, for every run and whatever the request lists, a root in which `.vibe` or `.agents/skills`
// exists as anything (a folder, a file, a link, also a dangling one), before any guest starts. Vibe as
// a tool outside ModelQuorum is not touched.
//
// Nothing here throws.

import fs from 'node:fs';
import path from 'node:path';

/** The entries of the workspace root that hold a project configuration of Vibe, relative to the root. */
export const PROJECT_CONFIG_ENTRIES = Object.freeze(['.vibe', path.join('.agents', 'skills')]);

export const PROJECT_CONFIG_REASON = 'workspace root holds a project configuration of Vibe (.vibe or .agents/skills); name a root without them';

/**
 * The refusal of a workspace root with a project configuration of Vibe: the fixed reason, or null.
 * `root` is the canonical root. An entry counts when `lstat` sees anything at it; an error other than
 * "not found" (or "not a folder" on the way) refuses as well, since the rule cannot be decided.
 */
export function projectConfigRefusal(root) {
  for (const entry of PROJECT_CONFIG_ENTRIES) {
    try {
      fs.lstatSync(path.join(root, entry));
      return PROJECT_CONFIG_REASON;
    } catch (error) {
      const code = error && error.code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') return PROJECT_CONFIG_REASON;
    }
  }
  return null;
}
