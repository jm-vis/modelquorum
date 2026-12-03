# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), versions follow
[Semantic Versioning](https://semver.org/). The `version` in `package.json` is the single source.

## [0.1.1] - 2026-12-02

### Fixed

- Provider routes started from inside a Claude desktop app session: a route with `provider` now
  also takes `CLAUDE_CODE_ENTRYPOINT` and `CLAUDE_CODE_CHILD_SESSION` out of the environment copy
  of its call, so the guest sends the access value of the route. Routes without `provider` and calls
  without a route keep the environment of the caller as before.

## [0.1.0] - 2026-12-01

### Added

- Installation as the npm package `modelquorum` (`npm install -g modelquorum`, Node.js 20 or later,
  no dependencies), which provides the command `modelquorum`.
- `modelquorum ask`: one request file, one read-only guest call, one result state
  (`approved`, `revise`, `no_answer`, `error`, `skipped`, each with its own exit code). Options for
  the model, a thinking level (Codex and Mistral Vibe), a time limit, a turn limit (Claude Code and
  Mistral Vibe), a run log (`--log`) and an answer file (`--answer`).
- Protocol contract (`protocol/`): request types (review, plan discussion, second opinion), the
  request file, the verdict line `VERDICT: APPROVED` / `VERDICT: REVISE`, the proof record, the
  findings list (`FINDING`, `OPEN`, `CLASS`) and named limits, with one validation module.
- Review rubric with the levels `MUST`, `SHOULD`, `MAY`, appended to every question for the guest;
  readable form in `docs/review-levels.md`.
- Building blocks for three guests: Claude Code (`tools/claude/`), Codex (`tools/codex/`) and
  Mistral Vibe (`tools/vibe/`). Each has a read-only call recipe, a start check on the effective
  arguments, a resolver for the real program, a guest process started without a shell (for Claude
  Code followed by a version read of the same program), byte limits on every source it reads and a
  proof mapping from the run data of the tool; Claude Code and Codex also have a host profile.
- Measurements instead of trust: an outside-file evaluation (B9) per tool, run live in the Codex
  self-test and covered by the offline tests for all three; the hostile-file run (B3) per tool; for
  Codex a check of the read-only permission profile on every run before its answer counts.
- `modelquorum selftest <tool>`: one live read call in a synthetic folder, followed for Codex, only
  when that call is approved, by a separate live protection probe; a tool that is not installed is
  `skipped` with its reason.
- `modelquorum panel`: one review to one, two or three reviewer seats (voting or advisory, parallel
  or sequential), an overall state with escalation and baskets of findings by place.
- `modelquorum versions`: compares the installed version of each tool with the version of its last
  green check in a record file; `versions --check <tool>` runs the self-test and, only when it is
  green, the hostile-file run, and writes the record only if both checks are green and report the
  same recordable version.
- `modelquorum crosscheck`: every tool calls every other tool as a guest, one host session at a
  time, and a report over the six directions.
- Routes and fallback lists: a routes file (`--routes`; example `docs/routes.example.json`, schema
  `docs/routes.schema.json`) names a tool, a model, a data class and, for Claude Code, another
  provider; `ask --route`, `ask --fallback`, panel seats through a route, and `selftest --route`,
  which records a route only after a green self-test whose accepted proof record names a recordable
  model.
- Mistral Vibe as guest from Codex on Windows: `ask --handoff` writes a checked envelope, and the
  Codex hook `tools/codex/hooks/posttool-vibe-handoff-run.mjs` runs the review on the host. This
  repository is also a Codex plugin with its own marketplace catalog.
- Output formats: `ask` format 4 (text lines or one JSON object, with run statistics and a run id),
  `panel` format 2; a run log with one JSON line per call that reaches the building block.
- Offline test suite (`npm test`, `node:test`, no dependencies) with synthetic examples of the
  output of each tool and local stand-in programs.
