# tools

One folder per tool: `claude/`, `codex/`, `vibe/`.

Each folder holds the call recipe of its tool, and the folders of Claude Code and Codex also hold
its host profile:

- **Call recipe**: how this tool is started as a read-only guest, and how its answer and proof
  are read.
- **Host profile**: what this tool needs to call others: shell, sandbox rules, network allowlist.
  Mistral Vibe has no host profile here: a Vibe session runs modelquorum with its own shell tool,
  under the approval rules of that session.

Adding a guest requires a tool folder and registration in the protocol and command dispatch.
