# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), versions follow
[Semantic Versioning](https://semver.org/). The `version` in `package.json` is the single source.

## [Unreleased]

## [0.4.2] - 2026-12-09

### Added

- `modelquorum --version --json` also reports the contract: `protocol` (`PROTOCOL_VERSION`, now `"1"`),
  `limits` (`max_question_length`, `max_request_bytes`, `max_paths`, `max_answer_length`),
  `request_fields`, `request_types` and `tools`, all read from `protocol/contract.mjs`, so a caller needs no copy.

## [0.4.1] - 2026-12-09

### Added

- `modelquorum --version [--json]` prints the version and the commit the package was built from, e.g.
  `modelquorum 0.4.1 (21ddce4)`; a git checkout shows its commit, with `+dirty` for uncommitted changes.
- `npm pack` stamps the commit into `build-info.json` and refuses a checkout with uncommitted changes;
  `npm run install-global` packs the committed checkout and installs it as the global `modelquorum`.

### Changed

- Codex guest: the skills catalog of the caller stays out of the guest
  (`skills.include_instructions=false`).
- Claude guest: the default model is `claude-opus-5-5`.

- Protocol limits: the question limit is now 100000 characters (UTF-16 code units, was 4000) and the
  request file 262144 bytes (was 65536), so review material can travel inside the question instead of
  a file in the root.
- Vibe origin hook: a command with white space at its start or end now stays unchanged; the hook no
  longer trims it before it appends `--origin`.
- Vibe origin hook: `tools/vibe/hooks/pretool-origin.mjs` imports only from Node and runs as a copy on
  its own.

## [0.4.0] - 2026-12-08

### Added

- Every result of `ask` and `panel` now names the session that started it, in the new field
  `origin`: `state` (`observed`, `given` or `unknown`), `tool`, `session_id`, `source`, `host` and
  `host_label`. A Claude Code or Codex session is recognised from `CLAUDE_CODE_SESSION_ID` or
  `CODEX_THREAD_ID`; any caller can name itself with the new option `--origin <tool>:<id>`. So a
  review round can be traced back to the working session that asked for it.
- `host` names the computer by a one-way value of the device id of the operating system
  (`h1-` and 32 hex digits); `host_label` is an optional display name from
  `MODELQUORUM_HOST_LABEL`.
- `panel` determines the origin once and hands it to every seat. For each seat that reaches a run,
  the ask outputs and any run-log entry include the panel origin. If ask refuses the seat before
  its run, panel attempts to write the usage error to the seat's ask text file.
- A Vibe hook, `tools/vibe/hooks/pretool-origin.mjs`, lets a Mistral Vibe session name itself when
  it calls `modelquorum ask` or `modelquorum panel` directly.
- `docs/panel-output.schema.json` describes the JSON output of `panel`.

### Changed

- `ask` writes output format 7: the field `origin` after `session_id` in the JSON output and in the
  run log, and the line `origin:` after `run:`. Every other field and line stays as in format 6.
- `panel` writes output format 3: the field `origin` after `panel` and the line `origin:` after
  `panel: started`.
- `ask --handoff` writes envelope format 2 with the origin of the Codex session; the Codex hook
  passes it on, so the result of the run on the host names the Codex session (`source`
  `handoff:<source>`). Envelopes of format 1 are still read.

## [0.3.0] - 2026-12-04

### Added

- `--thinking <level>` now works with Claude Code too: `low`, `medium`, `high`, `xhigh` or `max`,
  passed as `--effort <level>` for a new session, also for a Claude seat of `panel`. Without the
  option the argument list for Claude Code stays as it was. With a level, the guest run gets no
  `CLAUDE_CODE_EFFORT_LEVEL` in its environment copy, so that variable cannot override the requested level; the environment
  of the caller stays as it is. The start check of the Claude block accepts `--effort` at most once,
  with one of the five levels, and never together with `--resume`.

### Changed

- For Claude Code, `run.thinking_requested` is `observed` with the requested level, or
  `not_requested` without the option (it was `not_supported`). `run.thinking_effective` stays
  `not_supported`, since Claude Code does not report the applied level. The output stays format 6.
- For Claude Code, `--thinking` together with `--route` or `--fallback` is a usage error
  (`--thinking: for claude not with --route or --fallback`), and a level outside the five is a usage
  error (`--thinking: for claude only low, medium, high, xhigh or max`). Codex and Mistral Vibe keep
  their rules.
- The documentation, the banner and the social preview write the product name as ModelQuorum; the
  package, the command and the repository stay `modelquorum`.

## [0.2.0] - 2026-12-03

### Added

- A fourth request type, `plain_question`: the guest gets the question of the request unchanged,
  without the review frame (Codex and Mistral Vibe add only the reference line of the call). It is no
  review: the answer is read without a verdict line and without findings, and a readable answer with
  a complete proof record gives the new state `answered` (exit code 16, reason `answer read, no
  verdict requested`). It never gives `approved` or `revise`. The request file follows the rules of
  `second_opinion`; argument list, start check, sandbox and environment are those of `second_opinion`.
  `--session`, `--handoff` and `panel` do not take it.

### Changed

- The output of `ask` is format 6 (`format_version` 6, and `format 6` in the line `run:`). For a
  `plain_question` request `rubric_id`, `verdict` and `findings` are `null`, the line `run:` names
  `rubric none` and the findings lines are left out. For `review`, `plan_discussion` and
  `second_opinion` only the format number changes in the output, and the text for the guest is unchanged.
- The schema files `docs/ask-output.schema.json` and `docs/run-log.schema.json` describe format 6.

## [0.1.2] - 2026-12-03

### Added

- `ask --json`: the fields `tool` (the tool of the request), `request_type` (the request type, or
  `null` for a type that is not known) and `abort_reason` (`{state, value}`: the abort code the tool
  reported for the end of the run, in code form only), directly before `format_version`.
- Run log (`--log`): the fields `request_type`, `session_id` (the session id of a proven record),
  `reason` (the reason of the result, the text of the JSON output) and `abort_reason`, directly after
  `run`. A run can now be evaluated from its log line alone.
- Schema files for both outputs: `docs/ask-output.schema.json` (the JSON object of `ask --json`) and
  `docs/run-log.schema.json` (one line of the run log), JSON Schema 2020-12.

### Changed

- The output of `ask` is format 5 (`format_version` 5, and `format 5` in the line `run:`). A reader
  of format 4 finds every field of format 4 unchanged, with the same name, type and meaning; the
  text lines differ only in the number of the format. `panel` stays format 2.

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
