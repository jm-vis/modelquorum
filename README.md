<img src="docs/assets/banner.svg" width="100%" alt="ModelQuorum: let your AI coding tools consult each other. Claude Code, Codex and Mistral Vibe; more models via Ollama, OpenRouter and Requesty.">

# ModelQuorum

Let your AI coding tools consult each other: one leads, others review. Read-only, with proof.

Version 0.4.2 of ModelQuorum (package and command: `modelquorum`): the protocol contract and the
building blocks for Claude Code, Codex and Mistral Vibe.

## Why ModelQuorum

- **No vendor lock-in.** Your tools from different vendors review each other, and you choose which
  one leads and which ones review.
- **Your tools, your accounts.** It uses the tools you already installed, under your own sign-in
  and subscriptions: no extra service, no server, no stored credentials.
- **Flexible.** Strong default models out of the box. One option picks another model; for a new
  session of any of the three tools, one option also sets the thinking level. In a tool session you can ask for
  these settings in plain words, or name several reviewers in one sentence.
- **Open to more models.** Claude Code as a reviewer also runs on a local Ollama on your own
  computer, or on OpenRouter or Requesty (see [Add a provider](#add-a-provider)).
- **Read-only, with proof.** Reviewers only read and answer; an answer counts only with proof that
  a model really replied.
- **Open source.** MIT licensed, no dependencies, one building block per tool.

## What it is

- **One leads, others review.** The tool that leads a session (the host) asks one or more other
  tools (the guests): one guest for a review, a plan discussion, a second opinion or a plain
  question, or up to three at once for a review (see "More than one reviewer").
- **Read-only.** A guest reads and answers. It gets no write tools and no shell, and it runs inside
  the sandbox of the host that calls it. Two stated exceptions: Codex has no file-read tool and
  reads through shell commands inside its own sandbox under a read-only permission profile, which
  the block checks on every run; and Mistral Vibe as guest from Codex on Windows: there a Codex hook
  starts the read on the host, and only after you approved that hook. Vibe's own rules (read only,
  its guards) apply there as well (see "Mistral Vibe as guest from Codex (Windows)").
- **With proof.** An answer counts only when it shows that a model actually replied: no error, a
  named model, a duration from the run data of the tool. The host must verify each finding against
  the files before acting on it.
- **Open to more tools.** It starts with Claude Code, Codex and Mistral Vibe. Adding a guest
  requires a tool folder and registration in the protocol and command dispatch.

## Install

Requirements: Node.js 20 or later (ModelQuorum has no dependencies), and the tools that should
consult each other, installed and signed in by you: [Claude Code](tools/claude/README.md),
[Codex](tools/codex/README.md) (as a guest on Windows only), [Mistral Vibe](tools/vibe/README.md). ModelQuorum
looks for each program on the search path and at the install locations its tool README names; a
tool it cannot find is `skipped` with its reason.

From npm:

    npm install -g modelquorum
    modelquorum

From source:

    git clone https://github.com/jm-vis/modelquorum.git
    cd modelquorum
    node scripts/modelquorum.mjs

From a clone as the global command: `npm run install-global` packs the committed clone and installs
that package (a clone with uncommitted changes is refused). `modelquorum --version` shows which state runs, e.g. `modelquorum 0.4.1 (21ddce4)`; a clone shows its
own commit, with `+dirty` for uncommitted changes. `--version --json` adds the contract a caller can
rely on: `{"version","commit","protocol","limits","request_fields","request_types","tools"}`, the limits as
`max_question_length`, `max_request_bytes`, `max_paths` and `max_answer_length` (protocol/README.md,
"Limits"). A caller checks `protocol` and reads the limits from there instead of keeping its own copy.

Without arguments the command prints its usage line and exits with code 2; it starts no tool and
calls no model. The examples in this README and in the tool READMEs are written for a clone: with
the npm package, `node scripts/modelquorum.mjs` is `modelquorum`, and `node scripts/selftest.mjs
<tool>` is `modelquorum selftest <tool>`. Next: write a request file and call
[`modelquorum ask`](#modelquorum-ask).

## Quick start

Three steps, and your coding tools review each other's work.

1. **Install.** One line (Node.js 20 or later):

       npm install -g modelquorum

   Claude Code, Codex and Mistral Vibe stay as you installed them, signed in under your own
   accounts. ModelQuorum finds them on its own.
2. **Tell your tool once.** Copy the block below into the instruction file of the tool you work in
   (Claude Code: `~/.claude/CLAUDE.md`; Codex: `AGENTS.md` in `~/.codex`; details under "Use it
   from a tool session" below). From then on every session of that tool knows ModelQuorum.
3. **Ask in plain words.** For example:
   - "Review this change with Codex."
   - "Get a second opinion from Claude Code before we call this done."
   - "This time review it with Codex at thinking level high."
   - "Let Vibe review it, with the model `<name>`."
   - "Use Codex as the voting reviewer and Vibe as an advisor."

   The session writes the request, runs ModelQuorum, and reports the verdict and each finding,
   checked against your files. The reviewer only reads, and its answer counts only with proof that
   a model really replied. A Codex session on Windows asks Vibe for one review at a time, through a
   hook (see "Vibe as guest from a Codex session" below); a panel with Vibe runs from Claude Code
   or a terminal.

The block for the instruction file:

    ## Review by another tool (modelquorum)
    Before you call a non-trivial change done, or when the user asks for a review or a second opinion:
    1. Write `review.json` (UTF-8, no byte order mark) with exactly these four fields:
       {"type": "review", "tool": "<reviewer>", "question": "<question>", "paths": ["<file>"]}
       `tool`: `claude`, `codex` or `vibe`, not yourself. Paths: relative to the project, no `..`.
    2. In the project folder run `modelquorum ask --request review.json --root . --json`.
       Only when the user names one, add `--model <name>` or `--thinking <level>`
       (`claude`: `low`, `medium`, `high`, `xhigh` or `max`, not with a route; `codex`: `medium` or
       `high`; `vibe`: one word such as `high`).
    3. Read `state`, `exit_code` and `reason` of the one JSON object: 0 approved, 10 revise,
       11 no_answer, 12 error, 13 skipped; 2 is a usage error (two text lines, nothing ran).
    4. Each entry of `findings.items` (`level`, `file`, `line` or `section`, `text`) is a claim:
       check it against the files before you act on it; tell the user what you accepted or not.
    5. For several reviewers at once (at least one `voting`, others `advisory`), write
       `../lineup.json` outside the project instead of `review.json`:
       {"type": "review", "mode": "parallel", "question": "<question>", "paths": ["<file>"],
        "seats": [{"id": "codex-1", "tool": "codex", "role": "voting"},
                  {"id": "vibe-1", "tool": "vibe", "role": "advisory"}]}
       A seat may add `"model"` and `"thinking"` (the rules of step 2). Run
       `modelquorum panel --request ../lineup.json --root . --out ../review-<n> --log ../modelquorum.log --round 1 --json`
       with an `--out` folder that does not exist yet. Read `state` and `exit_code`: 0 approved,
       10 revise, 14 escalate, 15 not_conducted; `seats[].ask_json_file` holds the result and the
       findings of each seat (step 4 applies).
    A Claude Code session and a terminal run every step above. A Vibe session does too, with
    seats for the other tools. A Codex session on Windows gets Vibe one review at a time through
    the Codex hook, with `ask --handoff` and its own rules (modelquorum README, "Mistral Vibe as
    guest from Codex (Windows)"); its panel seats Claude Code.

Codex runs as a guest on Windows only ([tools/codex/README.md](tools/codex/README.md)), and the
live runs of all three guests were measured on Windows 11 (see the tool READMEs).

The rest of this section is the detail behind these steps.

**How the tools find each other.** Installing ModelQuorum creates and stores nothing: the package
has no install script, and there is no configuration and no stored credential. Each guest is the
program you installed, running under your own sign-in. On every call ModelQuorum looks again for
the program the request names, in a fixed order on the search path and at the install locations
its tool README names; one it cannot find ends as `skipped` with its reason, and nothing starts.
`modelquorum selftest <tool>` is only a probe: one minimal review in a synthetic folder that it
removes again (Codex adds a protection probe). It costs model time, stores nothing, and ends with
`result: approved (0) - ...` when the tool read the file and answered with proof. It runs on the
default model of the tool (see Defaults below); for Vibe `--model <name>` picks another.

**Defaults.** Every reviewer works with a strong model out of the box: Claude Code on
`claude-opus-5-5`, Codex on `gpt-6.2-astra` at thinking level `medium`, Mistral Vibe on
`zai-glm-5-3-flash`. `--model <name>` picks another model, `--thinking <level>` another level for a new
session. What
applies to a call of `ask` when you give no option, and the option that changes it:

| Setting | Claude Code | Codex | Mistral Vibe | Option |
|---|---|---|---|---|
| Model | `claude-opus-5-5` | `gpt-6.2-astra` | `zai-glm-5-3-flash` | `--model <name>` |
| Thinking level | none passed (a resumed session gets none) | `medium` (a resumed thread gets none) | none passed | `--thinking <level>` (Claude Code: `low`, `medium`, `high`, `xhigh` or `max`; Codex: `medium` or `high`) |
| Time limit of the whole call | 600000 ms | 600000 ms | 600000 ms | `--timeout-ms <n>` |
| Turn limit | 20 | none (the option is refused) | 20 | `--max-turns <n>` |

In a lineup of `panel` the same settings are the seat fields `model`, `thinking`, `timeout_ms` and
`max_turns`. From a tool session you can ask for a setting in plain words, for example "review with
Codex at thinking level high", and have the session add the option to the command it runs.

**Your first review.** In a folder that holds `util.js`, write `review.json`:

    {
      "type": "review",
      "tool": "claude",
      "question": "Review util.js for bugs and missing edge cases.",
      "paths": ["util.js"]
    }

Then run `modelquorum ask --request review.json --root .` in that folder. `tool` picks the guest
(`claude`, `codex` or `vibe`); `paths` lie inside the workspace root `--root`, relative to it;
`--model <name>` picks another model than the default. The output is one line per step (with a
verdict, the findings as `finding:` lines) and last the result line; its state sets the exit code:
`approved` 0, `revise` 10, `no_answer` 11, `error` 12, `skipped` 13, and 2 for a usage error,
which starts nothing (see [`modelquorum ask`](#modelquorum-ask)). Without Claude Code on the
search path it ends with `result: skipped (13) - claude not found on the search path`.

**More than one reviewer.** `modelquorum panel` sends one review to one, two or three seats, each
`voting` or `advisory` (an advisory seat never changes the overall state; at least one seat votes;
a seat may name `"model"`). The lineup file, `--out` (a folder not there yet) and the run log
must lie outside the root. With this lineup in `../lineup.json`:

    {
      "type": "review", "mode": "parallel",
      "question": "Review util.js for bugs and missing edge cases.", "paths": ["util.js"],
      "seats": [{"id": "claude-1", "tool": "claude", "role": "voting"},
                {"id": "codex-1", "tool": "codex", "role": "advisory"}]
    }

the call is:

    modelquorum panel --request ../lineup.json --root . --out ../review-1 --log ../modelquorum.log --round 1

Each seat leaves its request, its result and, when there is one, its answer in `--out`; the last
line is the overall state, exit code 0 `approved`, 10 `revise`, 14 `escalate` or 15
`not_conducted` (see [`modelquorum panel`](#modelquorum-panel)).

**Use it from a tool session.** A Claude Code, Codex or Vibe session does what you would do by
hand: it writes the request file and runs the one command with its shell tool, as the block above
tells it. Where the block goes: Claude Code reads `~/.claude/CLAUDE.md` for all projects and
`./CLAUDE.md` or `./.claude/CLAUDE.md` in a project
([its documentation](https://code.claude.com/docs/en/memory)); Codex reads `AGENTS.md` in its home
folder (`~/.codex`, or `CODEX_HOME`) for all projects and `AGENTS.md` in the folders of a project
([its documentation](https://learn.chatgpt.com/docs/agent-configuration/agents-md)); for Mistral
Vibe, see the documentation of the tool.

A `vibe` guest refuses a root that holds `.vibe` or `.agents/skills` (see "`modelquorum ask`").

**Vibe as guest from a Codex session (Windows).** Inside the Codex sandbox on Windows Vibe does not
run, so this one direction needs a setup step: install the Codex hook once, in one of the two
ways of [Mistral Vibe as guest from Codex (Windows)](#mistral-vibe-as-guest-from-codex-windows),
and approve it in Codex; the session then calls `ask --handoff` as described there. Each such call
is one Vibe review; a panel from a Codex session seats Claude Code, and a panel with a Vibe seat
runs from a Claude Code session or a terminal.

**More models.** A route names one tool with a model of its own, for Claude Code also through
another provider (its address and the variable that holds its access value); a fallback list
names routes in order and takes the first that fits. A route counts only after a green
`modelquorum selftest --route <id>` has recorded it. To run Claude Code on a local Ollama, on
OpenRouter or on Requesty, follow [Add a provider](#add-a-provider); the reference is in
[Routes](#routes).

## Four kinds of request

| Request | What happens |
|---|---|
| Review | one verdict per round, each round in a fresh guest session |
| Plan discussion | several rounds in the same guest session, before any code is written |
| Second opinion | a single question, a single answer |
| Plain question (`plain_question`) | the question goes to the guest unchanged, without the review frame; the answer is read and gives no verdict (state `answered`) |

## Layout

| Path | Role |
|---|---|
| `tools/<tool>/` | per tool: how it is called as a guest and, for Claude Code and Codex, what it needs as a host (shell, sandbox, network allowlist): [Claude Code](tools/claude/README.md), [Codex](tools/codex/README.md), [Mistral Vibe](tools/vibe/README.md) |
| `tools/shared/` | the parts that are the same in two or three building blocks, once (no tool-specific behavior) |
| `protocol/` | request types, request file, verdict line, proof record |
| `scripts/` | the command `modelquorum` (`ask`, `panel`, `selftest`, `versions`, `crosscheck`), the self-test per tool and the cross-check in which every tool calls every other |
| `docs/` | the review levels, the example and the schema of the routes file, banner and preview images |
| `tools/codex/hooks/`, `hooks/`, `.codex-plugin/`, `.agents/plugins/` | the Codex hook of the Vibe handoff, and this repository as a Codex plugin with its marketplace catalog |

Scope: one host asks one or more guests for a review, a plan discussion, a second opinion or a
plain question, and reads back a verdict with proof (for a plain question the answer, without a
verdict). The guests only read; editing files, hosting a service and ranking
models are outside the scope.

## `modelquorum ask`

One request file, one guest call, one result. The host (a person or a tool session) writes the
request file of the protocol (`protocol/README.md`) and calls:

    node scripts/modelquorum.mjs ask --request <file> --root <folder> [options]

(`modelquorum ask ...` where the package is installed with its `bin` entry). The tool is read from
the field `tool` of the request file. `node scripts/modelquorum.mjs selftest <tool>` is the same as
`node scripts/selftest.mjs <tool>`: the same lines and the same exit code. Every call costs model
time; `npm test` never runs the command against a tool.

| Option | Meaning |
|---|---|
| `--request <file>` | required; the request file, read once as bytes (at most 262144), strict UTF-8 without a byte order mark |
| `--root <folder>` | required; the workspace root; a relative folder is resolved against the current folder |
| `--model <name>` | the model; without it the default model of the tool (see "Defaults" in the quick start) |
| `--thinking <level>` | a thinking level (see below; `codex` without it: `medium`); for `claude` not with `--route` or `--fallback` |
| `--session <id>` | the session of the previous round; only with a `plan_discussion` request |
| `--timeout-ms <n>` | one time limit for the whole call, default 600000; at most 2147483647 (the limit of the shared run) |
| `--max-turns <n>` | turn limit, default 20, for `claude` and `vibe`; at most 9007199254740991 (what the recipes accept); refused for `codex` |
| `--json` | print one JSON object instead of the lines |
| `--log <file>` | append one line to the run log; must lie outside the workspace root |
| `--answer <file>` | create this file with the answer text of the run (see "Answer file"); must lie outside the workspace root, must not be there yet and must not be the file of `--log` |
| `--handoff` | start nothing: check the Vibe call and write one envelope for the Codex hook (Windows only, `vibe` only, not for a `plain_question` request; see "Mistral Vibe as guest from Codex (Windows)") |
| `--route <id>` | call through this route of the routes file (see "Routes"); not with `--model` or `--fallback` |
| `--fallback <name>` | call through the first fitting entry of this fallback list (see "Routes"); not with `--model` or `--route` |
| `--routes <file>` | the routes file; without it the environment variable `MODELQUORUM_ROUTES_FILE`; only with `--route` or `--fallback` |
| `--state <file>` | the record file of `versions` with the route records; without it `MODELQUORUM_STATE_FILE`; only with `--route` or `--fallback` |
| `--origin <tool>:<id>` | the session that starts this call (see "Origin"): `claude`, `codex` or `vibe` and a session id of 1 to 128 characters A-Z, a-z, 0-9, `.`, `_` and `-`, not starting with `-` |

A refused option form names the option and its reason and starts nothing (exit 2): an unknown
option, a missing or empty value, an option given twice, a number that is not a positive whole
number or above the limit, a value with NUL, a soft hyphen or another invisible character, and the
combinations above. A usage error prints known names and fixed texts only, never a value of the
caller: `--name=value` with a known option name names only that option (`value must be given as a
separate argument`); any other unknown argument is `argument: unknown option`; a duplicate or
reserved key of the request file is named only when it is a field of the request (`type`, `tool`,
`question`, `paths`), otherwise `request`, with the fixed reasons `duplicate key`, `reserved key` or
`invalid JSON`. The reason of a refusal by the building block (in the result line) is its own. Characters with a shell meaning are accepted: no value ever reaches a shell
line. The entry reads only the fields `tool` (and `type`, for `--session`) of the request file, with
the strict reader of the protocol, and hands the decoded text unchanged to the building block, which
does every further check (field list, paths, link rule) and gives the result.

For every run with `vibe` (also a seat of `panel` and a handed-off run), the workspace root must not
hold a project configuration of Mistral Vibe: a root in which `.vibe` or `.agents/skills` exists (a
folder, a file or a link) is refused before the guest starts, whatever the request lists (`result:
error (12) - workspace root holds a project configuration of Vibe (.vibe or .agents/skills); name a root
without them`). Vibe reads these from its working folder, and a project hook there can replace a
guard of the user. Use a root without these entries, for example a fresh copy of the files to review.
Vibe as a tool outside ModelQuorum is not touched by this rule.

`--thinking <level>` takes one word of 1 to 32 characters from a-z, A-Z, 0-9, `-`, `_` and
`.` that does not start with `-`. Another form is a usage error with a fixed reason (`at most 32
characters`, `must not start with -`, `only the characters a-z, A-Z, 0-9, -, _ and . are allowed`, or
a reason of the option forms above); together with `--session` (a resumed plan discussion) it is
`usage error: --thinking: only for a new session`. For `vibe` this repository checks the form only
and holds no list of levels. For `claude` exactly the five levels Claude Code names are accepted,
`low`, `medium`, `high`, `xhigh` and `max` (measured 2026-12-04 with Claude Code 2.1.333: `low` and
`high` ran); any other word is `usage error: --thinking: for claude only low, medium, high, xhigh or
max`, and with `--route` or `--fallback` it is `usage error: --thinking: for claude not with --route
or --fallback`. The Claude block adds `--effort <level>` at the end of the argument list of a new
session and passes no level without the option, so that list stays as it was; its start check
accepts `--effort` at most once, with one of the five levels and never together with `--resume`.
With a level, the environment of that one guest run carries no `CLAUDE_CODE_EFFORT_LEVEL`, which in
Claude Code would take precedence over `--effort`; the environment of the caller stays as it is. For `codex` exactly two levels are accepted, `medium` and `high` (the two measured
on 2026-11-29 with codex-cli 0.167.0-alpha.3.2: the tool took both, and its session file named the
applied level); any other word is `usage error: --thinking: for codex only medium or high`. The
Codex block adds exactly `-c model_reasoning_effort="<level>"` directly before the last `-` of the
argument list of a fresh thread, with `medium` when the option is not given, and its start check
accepts that one setting with these two texts, at most once and never on a resumed thread: a
resumed thread gets no level, with or without the option (`tools/codex/README.md`, "Thinking
level"). For `vibe` no level is passed without the option. The level is set per
call; it is not in the proof record, and the run log holds the requested level only in
`run.thinking_requested` (see "Output (format 7)"). For `codex` a level can also stand in
`run.thinking_effective`, but only the observed one: the level the session file of the round names,
never the requested one. When the Vibe block starts a fresh session for
the call, its argument list carries `--thinking <level>` as written, directly after `--model <name>`.
The help text of mistral-vibe
3.1.5 names `off`, `low`, `medium`, `high`, `xhigh`, `max` "or a level the model lists", and says
the level is for new sessions only and is not saved. In one measured call (mistral-vibe 3.1.5, one
model) Vibe accepted a word its help text does not name; this repository has not observed a refused
level. If the guest process fails, the handling of a failed guest call applies.

The review rubric: for a review, a plan discussion and a second opinion, the building block puts a
fixed text after the question of the request when it builds the text for the guest, after the request check (the question limit of 100000 UTF-16 code
units stays as it is). It holds the levels `MUST`, `SHOULD`, `MAY` with their criteria and the answer
form of the protocol, it asks each `MUST` text to end with the smallest fix as literal replacement
text, and it says that this form overrides any other form the question asks for. Its last sentence
asks for the verdict line: "End your answer with exactly one of these lines: `VERDICT: APPROVED` or
`VERDICT: REVISE`." The verdict instruction is the last sentence of the recipe prompt for these
three request types. Vibe appends
its call reference when writing the request file. The rest of the answer is free
text; only the verdict line binds. It is read tolerantly: outer spaces and wrapping emphasis
(`**`, `__`, `*`, a backtick) are removed, and the one verdict line counts also with text after it.
Two verdict lines, or an answer that ends inside an open code block, give no verdict
(`protocol/README.md`, "Verdict line").
Every request of the types `review`, `plan_discussion` and `second_opinion` carries the rubric;
there is no switch to leave it out. `plain_question` is no review, carries no rubric and gives no
verdict. Readable form: [review levels](docs/review-levels.md).

Plain question (`plain_question`): the guest gets the question of the request unchanged; Codex and
Mistral Vibe add only the reference line of the call after it (`protocol/README.md`, "Plain
question"). The request file follows the rules of `second_opinion` (`paths` may be empty; a named
path is checked as for every type and is not listed in the text). The answer is read without a
verdict line and without findings: a readable answer with a complete proof record is `answered`
(exit code 16) with the reason `answer read, no verdict requested`, also when it holds a line
`VERDICT: APPROVED`; `no_answer`, `error` and `skipped` keep their reasons. Argument list, start check,
sandbox, environment and the assignment of the answer to the call are those of `second_opinion`.
`--answer` writes the whole answer text; `--log`, `--json`, `--model`, `--thinking`, `--max-turns`,
`--timeout-ms`, `--route` and `--fallback` work as for `second_opinion`. `--session` with a
`plain_question` request is a usage error, as for every type but `plan_discussion`, and so is
`--handoff` (`usage error: --handoff: not available for plain_question`, exit 2, nothing starts).
`panel` takes no `plain_question` lineup.

Output (format 7), one line per step and the result line last:

    route: <id> - tool <tool>, model <model>, data class <data class>
                                            (only through a route; printed before the call)
    request: read - tool <tool>
    run: started - id <run id>, format 7, rubric <rubric id>
                                            (rubric none for a plain_question request)
    origin: <state> - <tool> <session id>, host <host>
                                            (or: origin: unknown, host <host>; host none when not read)
    call: ok - guest process ended          (or: call: error - <reason>; resolve: skipped - <reason>)
    proof: seen - model <m>, version <v>, <n> ms, <i> tokens in, <o> out, session <s>
                                            (or: proof: missing - no proof record accepted for this call)
    thinking: requested - <level>           (with --thinking)
    run <key>: <state> - <value>            (fourteen lines, one per key of the block run, in its order)
    findings: <n> - MUST <a>, SHOULD <b>, MAY <c>
    finding: <id> | <level> | <file> | <location> | <text>
    class: <id from finding:> | <class id>
    open: <id> | <file> | <location> | <text>
    discarded: line <n> - <reason>
    findings notes: <n> - <note>, ...
    answer: written - one file              (with --answer; or: answer: none - no readable answer of
                                            this run; answer: error - answer file could not be written)
    log: written - one entry                (or: log: error - run log could not be written)
    result: <state> (<exit code>) - <reason>

For a `plain_question` request the lines `findings:`, `finding:`, `class:`, `open:`, `discarded:` and
`findings notes:` are left out in every state, and for `answered` the result line is `result:
answered (16) - answer read, no verdict requested`; every other line is as for the other types.

The line `run:` follows `request:` whenever the call of the building block is reached (also for
`skipped`); it names the run id, the format of the output and the rubric id (`sha256:` and the
SHA-256 of the UTF-8 bytes of the rubric; `none` for a `plain_question` request), not a guest start. The run id is
`mq-<YYYYMMDDTHHMMSSmmmZ>-<8 hex digits>`: the UTC time `ask` reads from its clock directly before the
call of the building block, and four random bytes (for example `mq-20261127T221503123Z-9f2c41ab`). A
usage error (exit 2) comes before that call: it has no run id and no line `run:`. The line `origin:`
follows `run:` (see "Origin").

The fourteen lines `run <key>:` follow `proof:` (and `thinking:`, when it is printed), one per key of
the block `run` in this order; `<value>` is `none` for every state but `observed`:

| Key | Value | Source |
|---|---|---|
| `started_at`, `ended_at` | the readings of the clock of `ask` directly before and directly after the call of the building block, as `new Date(...).toISOString()` gives them | `ask`, `observed` |
| `call_duration_ms` | `ended_at` minus `started_at` in milliseconds | `ask`, `observed` |
| `guest_duration_ms` | the duration the guest tool reports; its meaning differs per tool | `proof.duration_ms` |
| `model_requested` | the option `--model` | the call; without the option `not_requested` |
| `model_reported` | the model the guest tool reports | `proof.model` |
| `route_provider` | the provider name the guest tool reports, as it reports it | Claude Code: `modelUsage.<model>.provider` of the JSON output (`<model>` the model of the proof record); Codex: `model_provider` of the session meta line of the thread in the session file; Mistral Vibe: `config.models[config.active_model].provider` of the run record |
| `model_provider` | the maker of the model | `not_supported` for all three tools |
| `thinking_requested` | the option `--thinking` | the call, for all three tools; without the option `not_requested` |
| `thinking_effective` | the level the guest tool reports as applied | Codex: `payload.effort` of the one `turn_context` of the round of this run in the session file (measured 2026-11-29); without it `not_observed`, also when the level was requested (an echo of the request is no evidence); Claude Code and Mistral Vibe: `not_supported` (Claude Code 2.1.333 names the applied level neither in its JSON output nor in its session file, measured 2026-12-04) |
| `input_tokens`, `output_tokens` | the token counts of the proof record | `proof.usage` |
| `cached_input_tokens` | input read from the cache | Claude Code: `usage.cache_read_input_tokens`; Codex: `cached_input_tokens` in `usage` of `turn.completed`; Mistral Vibe: `usage.cached_input_tokens` of the run record |
| `cache_creation_input_tokens` | input written to the cache | Claude Code: `usage.cache_creation_input_tokens`; Codex and Mistral Vibe: `not_supported` |

States: `observed` (the value of the source), `not_requested` (the option was not given; the call
then runs with the default of the tool, see "Defaults" in the quick start),
`not_supported` (this state of the repository has no source for this tool; fixed per tool) and
`not_observed` (there is a source, and this run gave no accepted value). A value from the guest (from
the proof record or from the sources of the building block) is `observed` only when the proof record
is proven (below) and the value passes its rule; otherwise it is `not_observed`. Rule for
`route_provider` and `thinking_effective`: a string of at most 200 UTF-16 code units, not empty after
`trim`, without NUL, control, format or other invisible characters, printed as given. Rule for the two
cache counts: a whole number from 0 to 9007199254740991. `model_requested` and `thinking_requested`
come from the call and do not depend on the proof record. `model_reported` and `route_provider` are
copied, not derived: `model_provider` is not taken from either. The building blocks hand these sources
to `ask` in a field of their result that is not printed and not written to the run log; only the
block `run` is.

In the findings part, `finding:` lines are in the
order of the findings, then one `class:` line per counting class line in the order of its finding,
one `open:` line per open point in reading order, and one `discarded:` line per discarded line by
ascending line number (number and reason, not the text of the line). The rules for `OPEN` and
`CLASS` are in `protocol/README.md` ("Findings list").

A proof record counts for this call (it is proven) only when it passes the proof check of the
protocol (`checkAnswer` on the record alone, both the record as the building block returned it and
the printed copy) and the building block accepted it for this run, by a positive list: the state is
`approved`, `revise` or `answered`, or the state is `no_answer` and the reason is exactly one of the three reasons
the protocol gives for a readable answer without a verdict (`answer ends inside an open code block`,
`more than one verdict line`, `no verdict line`, from `readVerdictLine`).
Every other result is a refusal of the block, also with a formally complete record (for example
`run record lies outside the time of this call` of Vibe or `answer file is not the final message of
this run` of Codex), and prints `proof: missing - no proof record accepted for this call`. A proven
record is `proof: seen` also when the answer has no verdict line. State, verdict and exit code stay
those of the block; a block result with a state the request type does not have (`approved` or
`revise` for `plain_question`, `answered` for the other types) is `error` with the reason `call gave a
result state of another request type`. The lines `findings:`, `finding:`, `class:`, `open:` and `findings notes:`
appear only with a verdict (`approved` or `revise`). Without a verdict, one `discarded:` line per
discarded line of the findings list the building block returned stands at the place of the findings
part (for example for `no_answer` with the answer `OPEN: bad`); not for a `plain_question` request.
With `--json` the output is one object with exactly the fields `state`, `exit_code`, `verdict`,
`reason`, `proof`, `findings` (status, items, discarded lines, notes, open points), `session_id` and `origin`;
`proof` is the record the building block returned (its fields of the protocol), `session_id` is the
one of a proven record, otherwise `null`; `origin` follows (see "Origin"); with `--thinking` the field `thinking_requested` with the
level follows; with `--answer` the field `answer_file` follows (`written`, `none` or `error`, see
"Answer file"); through a route the field `route` follows (exactly `id`, `tool`, `model`,
`data_class` of the route, see "Routes"); then `tool` (the tool of the request: `claude`, `codex` or
`vibe`), `request_type` (the field `type` of the request when it is `review`, `plan_discussion`,
`second_opinion` or `plain_question`, otherwise `null`), `abort_reason` (below), `format_version`
(`7`), `rubric_id` (`null` for a `plain_question` request) and `run`. For a `plain_question` request
`verdict` and `findings` are `null` in every state. `run` has `id` (the run id) and the
fourteen keys of the table above, each `{"state": ..., "value": ...}` with `value` `null` for every
state but `observed`; it is in the JSON object of a call that reaches the building block, also
without a proven record, when the call throws or finds no call function, and for `skipped`. Each entry of `findings.items` has the fields `id`, `level`,
`file`, `section`, `text`, `line`, `class` (the class id of its counting `CLASS` line, or `null`) and
`finding_id`: the run id, `-f` and the position of the entry in `findings.items` from 1, with at least
three digits (`-f001`, `-f012`, `-f1000`). `id` stays the id the guest wrote; when two or more entries
have the same `id`, all stay and `findings.notes` holds `duplicate_finding_id` once. The `n`-th
`finding:` line belongs to the entry with the position `n`; no line prints `finding_id`.
`findings.open_items` holds the open points with `id`, `file`, `section`, `text` and `line`. The output
before `format_version` existed counts as format 1. The line
`thinking: requested - <level>` and the field `thinking_requested` state the level the caller
requested for this call; the field equals `run.thinking_requested.value`.
They say nothing about a start (they appear also when no guest started, for example `skipped` when
Vibe is not found) and nothing about what the model did: in a measurement of 2026-11-28 (mistral-vibe
3.1.5) the run record repeated the requested level without a check and named no applied level, so
`run.thinking_effective` is `not_supported` for Vibe; for Codex it comes from the session file (table
above), never from the request. When the run log cannot be written completely, `--json`
keeps stdout to the one object and prints the fixed line
`log: error - run log could not be written` (no path) to stderr; the exit code stays the one of the
result state. The raw output, the error output, the export text and the whole answer of the guest
(its unstructured text) are never printed; the whole answer reaches only the file of `--answer`
("Answer file" below). The texts of findings and open points that the building block reads from the
answer are part of the output: they appear on stdout (`finding:`, `open:`) and in the JSON object
(`findings`). A usage error prints the usage line and `usage error: <option or field>: <reason>`, also
with `--json`.

`abort_reason` is `{"state": ..., "value": ...}`, read from the field `abort_reason` of the proof
record the building block returned (the tools fill it from their bookkeeping of the end of the run,
never from the answer: `tools/<tool>/README.md`). `observed` with a text when that field is in code
form: an identifier of the form `^[a-z][a-z0-9_]{0,63}$` (the form in which Claude Code and Mistral
Vibe report an abort, for example `max_turns`) or one of the fixed texts the product sets itself
(`turn did not complete`, `more than one turn completed`, and `<key> has an unexpected type` for
`terminal_reason`, `stop_reason`, `subtype` and `outcome`); `observed` with `null` when the record is
proven; `not_observed` with `null` in every other case (no record, no field, a value that is not
text, a text not in code form, a record that is not proven with `null`). So free text never reaches
this field. In the run log, `abort_reason` is the only field that takes a value from an unproven
record: a record with an abort reason is never proven, and the reason would otherwise never be visible. An abort code is
reported, not proven; `observed` with `null` presupposes a proven record. The field `proof` keeps the
record as the block returned it. Format 5 is format 4 with the fields `tool`, `request_type` and
`abort_reason` of the JSON object and the four new fields of the run log (below); a reader of format 4
finds every field of format 4 unchanged, and the text lines differ only in the number of the format.
Format 6 is format 5 with the request type `plain_question`: `request_type` can be `plain_question`,
`state` can be `answered` and `exit_code` 16; for a `plain_question` request `rubric_id`, `verdict` and
`findings` are `null` (in the run log `rubric_id` and `findings` as well). For the three other request
types, only the format number changes in the JSON output, run log and text output.
Format 7 is format 6 with the field `origin` directly after `session_id` in the JSON object and in
the run log, and the line `origin:` directly after `run:`; every other field and line of format 6
stays as it was.
The basic form of the JSON object (field names, types, enumerations, `null` where allowed) is
[docs/ask-output.schema.json](docs/ask-output.schema.json) (JSON Schema 2020-12); the rules above
stay binding.

Exit codes: 0 `approved`, 10 `revise`, 11 `no_answer`, 12 `error`, 13 `skipped`, 16 `answered`
(only for a `plain_question` request), 2 usage error (nothing started, no log line).

Run log (`--log`): every call that reaches the building block appends exactly one JSON line with
`time`, `tool`, `version`, `model`, `duration_ms`, `tokens` (`input_tokens`, `output_tokens`),
`state`, `findings` (number per level), with `--answer` `answer_file` (as in the JSON output),
`format_version` (`7`), `rubric_id` (`null` for a `plain_question` request), `run_id` (the run id), `run` (the block `run` of the JSON
output without `id`), then `request_type` (as in the JSON output), `session_id` (the session id of a
proven record, otherwise `null`: the value of the JSON output), `origin` (as in the JSON output), `reason` (the reason of the result,
the same text as `reason` of the JSON output and of the result line) and `abort_reason` (as in the
JSON output, the one field that takes a value from a record that is not proven; an abort code is
reported, not proven; `observed` with `null` presupposes a proven record), and through a route
`route` (the route id, also without a proven record; the field alone does not change the format).
`time` is a reading of the clock of its own,
after the call. Without a proven record, `version`, `model`, `duration_ms`, `tokens`, `findings` and
`session_id` are `null`, regardless of the verdict line; `answer_file` is
always one of its three states, also without a proven record (for example `none` for `skipped`); `findings` counts the findings list the building block
returned and is `null` without one; `run` follows the states above. No request text, no answer, no
environment value, with two exceptions, both in `origin`: the session id read from
`CLAUDE_CODE_SESSION_ID` or `CODEX_THREAD_ID`, and the display name of `MODELQUORUM_HOST_LABEL`.
Lines written in an earlier format stay as they are; a new line is appended in format 7. The basic form of one line is
[docs/run-log.schema.json](docs/run-log.schema.json) (JSON Schema 2020-12); the rules above stay
binding. When the file does not end
with a line ending (an append cut short), the entry starts with one, so the half line stays a line of
its own. A write that reports fewer bytes than the line has is a failed write (`log: error`), and so
is an error on closing the file, also after a complete write, and a look at the last byte that
reads fewer than one byte; none is retried or repaired. The file of `--log` must lie outside the
workspace root: the reviewed folder is content the caller does not control, so a link prepared there
could decide which file the entry opens and appends to, and a guest could read the log in the next
run. A `--log` that is the root itself or lies below it is a usage error
(`usage error: --log: must lie outside the workspace root`, exit 2, nothing starts, nothing is
opened); it is decided on the two paths resolved against the current folder, segment by segment and
without a look at the file system (on Windows the letters A to Z without case, `/` the same as `\`),
so `<root>-logs` is outside. On Windows a `--log` or a root without a complete root of its own (a
device spelling other than a drive or a UNC path, for example `\\?\Volume{...}\` or
`\\?\GLOBALROOT\`, or a UNC text without a share such as `\\server`; the rule of the record file of
`versions` below, with the same limit for a share path with more than one separator between the server
and the share) cannot be compared by text:
`usage error: --log: cannot be placed against the workspace root (a device path that is neither a
drive nor a UNC path)`, exit 2, nothing starts. The file of `--log` must be a file of its own; it must not be the file
the output of the command is redirected to, otherwise both writers append to it. This repository
does not evaluate the log and ranks no model.

Answer file (`--answer <file>`): after the call, the answer text the building block evaluated is
written to a file of its own, independent of the files a block creates and removes during the run.
The answer text is the text of `result` of the JSON output for Claude Code, the content of the
answer file of the run for Codex, and the answer the Vibe block assigned to this run (README of
each block). Every readable answer of this run is kept, also one without a valid verdict line;
"readable" is a text of at least one character that the block read completely and decoded strictly
(for Codex not a link, a folder, a file above its read limit or invalid UTF-8; for Vibe not taken
from an output or run record that is not valid UTF-8, whatever the exit code), and that UTF-8 can
hold without loss (a text with a lone surrogate is none). "Of this run" means: for Codex the answer
file holds exactly the final message of this run in the output (the check of the round, with or
without a verdict line; an older answer text is none, as is an answer of a run that ended before
the evaluation); for Claude Code and Vibe the answer the evaluation read, which stays the answer of
this run when a failure after the evaluation (the deadline, an abort, a folder that cannot be
removed) turns the result into `error`; for Codex such a later failure keeps the binding of the
evaluation as well. Without a readable answer no file is created (`answer: none - no readable answer of this run`). The target is checked
before the request file is read, by the text rule of `--log`: on the resolved paths it must lie
outside the workspace root, it must not be the file of `--log`, and nothing may be at it yet
(`lstat`, also a link); a target that cannot be placed is refused as for `--log`. Each refusal is a
usage error (`usage error: --answer: must lie outside the workspace root`, `... must not be the file
of --log`, `... file already exists`, `... cannot be placed against the workspace root (a device
path that is neither a drive nor a UNC path)`, `... location cannot be checked`; exit 2, nothing
starts, nothing is created, no line in the run log). The file is created exclusively (`wx`) with the
answer as UTF-8, one write, and never replaces anything: a file that appears between the check and
the write is left as it is. When the file cannot be created or written completely (a write that
reports fewer bytes than the answer has), `ask` prints `answer: error - answer file could not be
written` (with `--json` on stderr, stdout stays the one object), and a partial file that may remain
is no answer file; nothing is removed or retried. The exit code stays the one of the result state.
`answer_file` in the JSON object and in the run log is `written`, `none` or `error`, never the
answer; the whole answer text is never printed and never written to the run log (the texts of
findings and open points read from it appear on stdout and in the JSON object as described in
"Output (format 7)", not in the run log). Without `--answer` there
is no line `answer:` and no field `answer_file`.

Origin: every result of `ask` and `panel` names the session that started the call, so a review round
can be traced back to the working session that asked for it. The field `origin` is
`{"state", "tool", "session_id", "source", "host", "host_label"}` and is determined in a fixed order:

1. `--origin <tool>:<id>`: `state` `given`, `source` `option`.
2. Otherwise the first variable of this list that is set and not empty: `CLAUDE_CODE_SESSION_ID`
   (tool `claude`), then `CODEX_THREAD_ID` (tool `codex`): `state` `observed`, `source` the name of
   the variable. When both are set (for example Codex started from Claude Code), the first one counts.
   A value that breaks the id rule of `--origin` gives `unknown`, and the next variable is not read.
3. Otherwise `state` `unknown`, with `tool`, `session_id` and `source` `null`.

`session_id` of the JSON object and the run log stays the session of the guest; `origin.session_id`
is the session of the caller. Mistral Vibe gives its shell commands no session id; a Vibe session
names itself through the hook `tools/vibe/hooks/pretool-origin.mjs` (`tools/vibe/README.md`, "Origin
hook"), which adds `--origin vibe:<session id>`.

`host` names the computer without revealing it: `h1-` and the first 32 hex digits of the SHA-256 of
`modelquorum-host-v1`, a line feed, and the device id of the operating system (trimmed, lower case).
The device id is the value `MachineGuid` of `HKLM\SOFTWARE\Microsoft\Cryptography` on Windows (read
with `reg.exe query` by its full path, without a shell), `/etc/machine-id` on Linux (otherwise
`/var/lib/dbus/machine-id`) and `IOPlatformUUID` of `ioreg -rd1 -c IOPlatformExpertDevice` on macOS.
It is read once per `ask` and once per whole `panel`, and only the derived value is printed or
written; when it cannot be read, `host` is `null` and the text line says `host none`.
`host_label` is a display name from `MODELQUORUM_HOST_LABEL`: trimmed, 1 to 64 printable ASCII
characters (spaces allowed), otherwise `null`. The origin never reaches the text for the guest.

A call handed off from Codex to Mistral Vibe (see "Mistral Vibe as guest from Codex (Windows)")
keeps the origin of the Codex session: `state`, `tool`, `session_id` and `host_label` as recorded
in the envelope, `source` with the prefix `handoff:` (`handoff:CODEX_THREAD_ID`,
`handoff:CLAUDE_CODE_SESSION_ID` or `handoff:option`; `null` stays `null`), and the `host` of the
computer that runs the guest.

`origin` records the call path the caller took; it is a trace, not a proof of identity. A caller on
the same computer can set `--origin` or a variable as freely as it can write the run log itself.

## `modelquorum panel`

```
modelquorum panel --request <file> --root <folder> --out <folder> --log <file> --round <n> [--json] [--routes <file>] [--state <file>] [--origin <tool>:<id>]
```

One host sends the same review to one, two or three reviewer seats, freely combined from Claude
Code, Codex and Mistral Vibe (a tool may hold more than one seat). Each seat whose request file was
written completely is one run of `ask` with that file; a seat whose request file was not written
completely runs no `ask`. A seat has its own answer file only when its run gave a readable answer and the file was
written completely (otherwise `answer_file` is `null`). A run log line of a seat can only come from
a run that reached its building block; a seat refused before its building block writes none. A seat
either votes (`voting`) or only advises (`advisory`); at least one seat votes. A panel with a single
seat is a complete path.

| Option | Meaning |
|---|---|
| `--request <file>` | the lineup file (below), at most 262144 bytes, read with the strict JSON reader of the protocol (duplicate and reserved keys refused; a byte order mark is refused as invalid JSON) |
| `--root <folder>` | the workspace root of every seat |
| `--out <folder>` | the target of the files of the seats that are written successfully; must not exist yet, its parent folder must exist; created exclusively |
| `--log <file>` | the run log, required; each seat that reaches its building block appends its line; when `ask` cannot confirm that the line was written completely, it reports `log: error` (in the `ask.txt` of the seat, if that file was written), which says only that the confirmation is missing, not whether a line is in the log; a seat refused before its building block writes no line |
| `--round <n>` | the round number, 1 to 99 in decimal digits without sign and without leading zero |
| `--json` | one JSON object on stdout instead of the text lines |
| `--routes <file>`, `--state <file>` | the routes file and the record file for the seats through a route (environment variables `MODELQUORUM_ROUTES_FILE`, `MODELQUORUM_STATE_FILE`; see "Routes"); refused without such a seat |
| `--origin <tool>:<id>` | the session that starts the panel, as for `ask` (see "Origin") |

There is no `--session` and no `--model` on the command level. `--request`, `--out` and `--log`
must each lie outside `--root`, `--log` must not lie in `--out` and must not be the file of
`--request`, all decided by the text rule of `--log` in `ask`.

The lineup file has exactly the fields `type` (only `review`), `question` (a string, at most 100000
UTF-16 code units), `paths` (a list of at most 50 strings, passed on unchanged in order, duplicates
included; their content and the link rule are checked by the building block), `mode` (`parallel`
or `sequential`) and `seats` (one to three seats). A seat has exactly `id`, `tool` (`claude`,
`codex`, `vibe`), `role` (`voting`, `advisory`) and optionally `model`, `thinking`, `timeout_ms`,
`max_turns`, `route` or `fallback` (a route id or the name of a fallback list instead of a
model, never both and never with `model`; see "Routes"). `id` is 1 to 32 characters `a-z`, `0-9` and `-`, the first a letter, not a reserved
device name of Windows (`con`, `prn`, `aux`, `nul`, `com1` to `com9`, `lpt1` to `lpt9`), unique in
the file. `timeout_ms` and `max_turns` are positive JSON whole numbers (a safe integer; `1e3` is
1000) within the range of the options of `ask`. The rules of the options of `ask` that depend on the
tool apply to every seat (`thinking` only `low`, `medium`, `high`, `xhigh` or `max` for `claude` and
not with a route there, only `medium` or `high` for `codex`, `max_turns` not for `codex`); a seat
without `model` takes the default model of its tool.

Everything above is checked before `--out` is created, including the bytes of the request file of
every seat against the limits of the protocol. Each refusal is a usage error: exit 2, the usage line
and `usage error: <option or field>: <reason>`; no seat starts, the run log gets no line, `--out` is
not created, and a folder that is already there stays as it was.

Then `panel` creates `--out` and, before the first seat starts, writes for every seat
`<seat id>.request.json` (`type`, `tool`, `question`, `paths` as JSON without indent, UTF-8 without
byte order mark), each exclusively, never over a file that is there. Each seat whose request file
was written completely runs `ask` with that file, `--root`, `--log`,
`--answer <out>/<seat id>.answer.md` and only the optional fields it has (`--model`, `--thinking`,
`--timeout-ms`, `--max-turns`); a seat through a route also gets `--route` or `--fallback` and the
two control files (`--routes`, `--state`). From the one result of that run `panel` writes
`<seat id>.ask.json` (the JSON output of `ask`) and `<seat id>.ask.txt` (the result lines of its text
output, including the lines `answer:` and `log:`; the line `route:` before the call of a seat through
a route appears in the output of `panel` only); when `ask` refuses the call before its building block there is no JSON output and
`panel` writes only `<seat id>.ask.txt` with the two lines of the refusal. A file of a seat that is
not written completely has the field `null` in `--json`; a write cut short may leave a partial
file, which is not a file of the seat. With `parallel` all seats start in the order of the file
without waiting for one another; with `sequential` one after the other. No seat stops another; each
runs to its own result. Within one call only one seat at a time writes to the run log, and each seat
appends at most once. The line of a seat holds the field `panel` (`id`, `seat`, `round`) after
`run`; a run of `ask` without `panel` has no such field, and the field does not change the format
version of `ask`. A log write error stays visible as `log: error` in the `ask.txt` of that seat when
that file was written. A seat that fails after the check before the start and before its building
block (its request file is not written completely, or `ask` refuses the call) has the state
`usage_error`, exit code 2, `run_id` `null` and no log line; the other seats run on.

Overall state, by the first rule that matches, for the voting seats only: a voting seat without a
verdict (`no_answer`, `error`, `skipped`, `usage_error`) gives `not_conducted`; all voting seats
approve: `approved`; all ask for revision before round 5: `revise`; all ask for revision in round 5
or later: `escalate`; approvals and revisions mixed: `escalate`. An advisory seat never changes the
state. `panel` starts no further round; `escalate` is a message to the caller.

Baskets: the scored findings of every seat with a verdict (advisory seats included) are grouped by
place (the same file after `\` to `/`, a leading `./` removed and runs of `/` drawn together, and
overlapping line ranges or the same section; connected groups). Each group is `single` (all from one
seat), `shared` (two or more seats, one level) or `level_conflict` (two or more seats, two or more
levels). The text of a finding is never compared or shown. The baskets change no verdict.

Output (format 3), one line per step, `result:` last:

```
panel: started - id <panel id>, round <n>, mode <mode>, seats <k>, format 3
origin: <state> - <tool> <session id>, host <host>   (or: origin: unknown, host <host>)
seat <seat id> route: <id> - tool <tool>, model <model>, data class <data class>
                         (a seat through a route, before its call; with --json on stderr)
seat <seat id>: <state> (<exit code>) - tool <tool>, role <role>, run <run id>[, route <id>]
basket <kind>: <file> | <location> | seats <seat id>,... | levels <level>,... | <finding id>,...
result: <state> (<exit code>) - <reason>
```

`run none` for a seat that did not reach its building block. The panel id is
`mqp-<YYYYMMDDTHHMMSSmmmZ>-<8 hex digits>`. With `--json`: `format_version` (3), `panel` (`id`,
`round`, `mode`), `origin` (see "Origin"), `seats` (per seat `id`, `tool`, `role`, `model_requested` (the model of the route
for a seat through a route), `route` (the id of the route the run of the seat chose, or `null`; the
run reads the two control files again, so with `sequential` a record changed meanwhile can change
the choice of a fallback list), `state`, `exit_code`,
`verdict`, `run_id`, `request_file`, `ask_json_file`, `ask_text_file`, `answer_file`; `null` for what
did not come into being), `baskets` (`kind`, `file`, `location`, `seats`, `levels`, `finding_ids`),
`state`, `exit_code`, `reason`. The basic form of the object is
[docs/panel-output.schema.json](docs/panel-output.schema.json) (JSON Schema 2020-12).

The panel determines its origin once, after creating `--out` and before the first seat starts, and
hands it to every seat unchanged, `host` included. For each seat that reaches a run, the ask
outputs and any run-log entry include the panel origin. If ask refuses the seat before its run,
panel attempts to write the usage error to the seat's ask text file. Format 3 is format 2 with the field `origin` after `panel` and the line `origin:` after
`panel: started`.

Exit codes: 0 `approved`, 10 `revise`, 14 `escalate`, 15 `not_conducted`, 2 usage error. The exit
codes 11, 12 and 13 stay values of single seats.

## Routes

A route names one tool with a model of its own and, for Claude Code only, the address of
another provider and the name of the environment variable that holds its access value. A fallback
list names routes in order; the first entry that fits is taken before any start, and after a start
nothing ever switches (no automatic switch on an empty quota or a failure). Example without values:
[`docs/routes.example.json`](docs/routes.example.json); schema:
[`docs/routes.schema.json`](docs/routes.schema.json) (the basic form: it takes every file the reader
takes; the reader and the table below are binding, and the schema names the forms only the reader
refuses).

### Add a provider

Claude Code as a reviewer can run on the models of another provider: a local Ollama on your own
computer, or the hosted services OpenRouter and Requesty. ModelQuorum hands the address and the
access value of the provider to Claude Code for that one call, and uses a route only after a green
check. Nothing is set up for you: there is no route until you write one.

1. **Write the routes file.** Save it as `modelquorum-routes.json` in a folder outside the projects
   you review, for example your home folder. One entry per provider; the addresses and model names
   below are examples, take the real ones from the documentation of your provider:

       {
         "routes": [
           {
             "id": "ollama-local", "tool": "claude", "model": "qwen3.5:9b",
             "data_class": "stays on this computer",
             "provider": {"base_url": "http://localhost:11434", "credential_env": "OLLAMA_ACCESS"}
           },
           {
             "id": "openrouter", "tool": "claude", "model": "example-org/example-model",
             "data_class": "code that may leave the company",
             "provider": {"base_url": "https://openrouter.example/api", "credential_env": "OPENROUTER_ACCESS"}
           },
           {
             "id": "requesty", "tool": "claude", "model": "example-org/example-model",
             "data_class": "code that may leave the company",
             "provider": {"base_url": "https://requesty.example/api", "credential_env": "REQUESTY_ACCESS"}
           }
         ],
         "fallbacks": {"review": ["ollama-local", "openrouter", "requesty"]}
       }

   `credential_env` is the name of an environment variable, never the key itself; the file holds no
   secret. Set that variable in your shell: for OpenRouter and Requesty to your API key, for local
   Ollama to the text your Ollama setup expects. ModelQuorum only requires that it is set and not
   empty. `data_class` is your own note on which data may go there; it is shown before every call.
   `provider` works with `"tool": "claude"` only; a route for Codex or Vibe names just `id`, `tool`,
   `model` and `data_class`.
2. **Tell ModelQuorum where the files are.** Set two environment variables once:
   `MODELQUORUM_ROUTES_FILE` to the path of the routes file, and `MODELQUORUM_STATE_FILE` to the
   path of a record file, for example `modelquorum-state.json` beside it (ModelQuorum creates it at
   the first green check and notes each route with a green check there). Instead of the variables
   you can pass `--routes <file>` and `--state <file>` on every call. Both files lie outside the
   folder you review, and they are two different files. A tool session sees only the variables that
   were set before it started.
3. **Check each route once.**

       modelquorum selftest --route ollama-local

   This runs one small live review through the route. Green means the last lines read
   `result: approved (0) - ...` and `record: written - route ollama-local, version <v>, checked <date>`.
   Without a matching record, the route cannot be used. A failed recheck leaves an existing record
   in place. Check the route again after
   an update of Claude Code: a route counts only for the version it was checked with.
4. **Use it.** Name the route in a review with Claude Code (`"tool": "claude"` in the request):

       modelquorum ask --request review.json --root . --route ollama-local

   or let a fallback list pick the first route of the request's tool that has a fitting record:

       modelquorum ask --request review.json --root . --fallback review

   A route names its model, so `--model` is not given with `--route` or `--fallback`.
5. **Put it in a panel.** A seat names the route instead of a model:

       {"id": "local-1", "tool": "claude", "role": "advisory", "route": "ollama-local"}

   `panel` takes the same two files (`--routes` and `--state`, or the two variables).

The reference for every field and every check follows.

    node scripts/modelquorum.mjs ask --request <file> --root <folder> --route <id> [--routes <file>] [--state <file>] [options]
    node scripts/modelquorum.mjs ask --request <file> --root <folder> --fallback <name> [--routes <file>] [--state <file>] [options]
    node scripts/modelquorum.mjs selftest --route <id> [--routes <file>] [--state <file>]

The routes file is a file of the caller: `--routes`, else `MODELQUORUM_ROUTES_FILE` (the option
wins). It is read once as bytes, at most 262144 (the limit of the request file of the protocol),
strict UTF-8 without a byte order mark, with the strict JSON reader of the protocol (duplicate and
reserved keys refused). The top level has `routes` (a list, not empty) and optionally `fallbacks` (an
object); any other field on any level is a usage error with its field path.

| Field | Rule |
|---|---|
| `routes[].id` | 1 to 32 characters `a-z`, `0-9`, `-`, the first a letter; no device name of Windows; not `constructor` or `prototype`; unique in the file |
| `routes[].tool` | `claude`, `codex` or `vibe` |
| `routes[].model` | a plain name (no white space, no control or invisible character, no leading `-`); `/` and `:` are allowed |
| `routes[].data_class` | required; a text of at most 200 UTF-16 code units, not empty after `trim`, without control or invisible characters; shown, never evaluated |
| `routes[].provider` | optional, only with `tool: claude`; exactly `base_url` and `credential_env`, both required |
| `provider.base_url` | an absolute `http` or `https` URL without user information, query and fragment |
| `provider.credential_env` | the name of the variable with the access value: `[A-Za-z_][A-Za-z0-9_]*`, at most 128 characters (a form limit of the diagnostic, not a measured value) |
| `fallbacks.<name>` | the name in the form of `routes[].id`; a list, not empty, of route ids of the file, without duplicates |

No field of the routes file reaches the argument list of the guest but `model`; the start checks of
the recipes stay as they are. The routes file sets no limit of its own on the number of routes or
entries; its size limits both.

**Hand-over of the provider.** For a route with `provider`, `ask` builds a new copy of the
environment of the caller for this call: every key that names `ANTHROPIC_BASE_URL`,
`ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_API_KEY`, `CLAUDE_CODE_ENTRYPOINT` or
`CLAUDE_CODE_CHILD_SESSION` in any ASCII letter case is dropped; then `ANTHROPIC_BASE_URL` holds
`base_url` and `ANTHROPIC_AUTH_TOKEN` the value of the named variable, each exactly once; every
other key stays, the search path too. A tool session of the Claude desktop app sets
`CLAUDE_CODE_ENTRYPOINT` and `CLAUDE_CODE_CHILD_SESSION`; with them the guest would send the
session's own sign-in instead of the route's access value. The environment of the caller is not
changed. A route without `provider` uses the environment of the caller as it is. The access value is
never stored, printed or logged; a diagnostic names only the field `credential_env`, never the
variable name or the value. `ANTHROPIC_BASE_URL` and `ANTHROPIC_AUTH_TOKEN` were confirmed for
local Ollama in a raw run (Claude Code 2.1.332); on 2026-11-30 the raw runs through the hosted
providers OpenRouter and Requesty were green as well. These runs are measurement evidence and write
no route record. On 2026-12-02 a Requesty route ran green through the package from a terminal
(`selftest --route`). From a tool session of the Claude desktop app the same route failed with
`CLAUDE_CODE_ENTRYPOINT` and `CLAUDE_CODE_CHILD_SESSION` present and ran green through `panel` once
they were absent from the environment of the call; the hand-over now takes these two out itself,
which the tests check with a stand-in.

**Order of the checks of `ask`, each a usage error (exit 2) before the guest starts.** (1) The option forms:
`--route` with `--fallback`, either with `--model`, and `--routes` or `--state` without either; both
control files are required (option or variable); each must lie outside the workspace root by the text
rule of `--log`, also when it comes from the variable; the routes file, the record file and `--log`
must be three different files. (2) The request file. (3) The routes file; with `--route` an unknown id
or a route of another tool than the request; with `--fallback` an unknown name, and an entry of another
tool or without a fitting record is skipped; no entry left is a usage error. (4) The named variable of
a route with `provider` is missing or empty (`usage error: credential_env: ...`). (5) With `--route`
no record of the route, or a record that does not fit in `tool`, `address` or `model_requested`; a
refused record file counts as missing. (6) The options of the call with the model of the route
(`--thinking` keeps its rules; a valid Claude level with a route or fallback list is refused here:
`--thinking: for claude not with --route or --fallback`); then the installed version is
read by the version step of `versions` (one version start) and compared with the record: a version
that cannot be read or differs ends the call before the guest starts, and a fallback list does not
move on to its next entry.

**Shown before the start.** Directly before the building block is called, `ask` prints
`route: <id> - tool <tool>, model <model>, data class <data class>` (with `--json` on stderr, stdout
stays the one JSON object), through the line boundary of the output. `panel` prints the same line with
`seat <seat id> ` in front for each seat through a route; `selftest --route` prints it before its run.
The JSON object of `ask` carries `route` (`id`, `tool`, `model`, `data_class`), its run log line the
route id; `run.model_requested` is the model of the route.

**Record of a route.** `selftest --route <id>` takes the route from the routes file and runs the
self-test of its tool with the model and the environment of the route (for Codex in both steps, the
read call and the protection probe). Both control files are required, lie outside the
synthetic folders of the run by the location rule of `versions`, and are two different files. Only a
green self-test (`approved`) with an accepted proof record of its read call writes the record of the
route into the record file of `versions` (field `routes`, see "Record file" there): `tool`, `address`
(`base_url` or `null`), `model_requested`, `model_observed` (the model of the proof record), `version`
(the version of the proof record) and `checked`; no access value and no variable name. Red, open, cut
short or `skipped` writes nothing (`record: not written - <reason>`); a failed write keeps the old
record (`record: error - the record file could not be written (<step>)`, exit 12). `model_observed`
is not compared before a call.

**In `panel`** a seat may name `route` or `fallback` instead of `model`. `panel` takes `--routes` and
`--state` (and their variables) for these seats only; with no such seat the two options are a usage
error. The checks (1) to (5) and the options of the call with the model of the route run in the check
before the start (`--out` is not created on a refusal); the version (6) is read in the run of each
seat: another version gives that seat `usage_error` with `run_id` `null` and no log line, the other
seats run on.

**Limits.** The setting of a route alone does not prove where the call went: the address and the
model in the route are what the caller set, and only the proof record of a run shows the model that
answered. The data class is shown and not evaluated: whether data may go to the provider is the
decision of the user. This repository changes no network rule; the sandbox of the vendor stays in
charge.

## `modelquorum versions`

Is each tool still at the version its last green check was run with? The checks are the live
self-test (B2) and the hostile-file run (B3). A record file outside
the repository holds, per tool, the version both runs of the last green check carried in their proof
record and the date of that check. The comparison concerns the behavior of the tool (its read
boundary, its bookkeeping, what it does with a hostile file), not the verdict of the guest model.

    node scripts/modelquorum.mjs versions --state <file> [--json]
    node scripts/modelquorum.mjs versions --check claude|codex|vibe --state <file> [--model <name>] [--json]

Rhythm: started by hand, or from a session, after an update of a tool (or when `versions` says
`changed`); never automatically. `versions` alone calls no model and starts no guest;
`versions --check <tool>` costs model time (at most two live calls, three for Codex with its
protection probe) and is run on purpose, like the self-test.

| Option | Meaning |
|---|---|
| `--state <file>` | the record file; without it the environment variable `MODELQUORUM_STATE_FILE`; the option wins; neither is a usage error. No default path. A relative path is resolved against the current folder |
| `--check <tool>` | run B2 and B3 for this one tool and write the record only if both are green and report the same recordable version |
| `--model <name>` | only with `--check vibe`: the model of both runs; without it the default model of Vibe, `zai-glm-5-3-flash`; refused otherwise |
| `--json` | print one JSON object instead of the lines |

The option forms are those of `ask` (an unknown option, a missing or empty value, an option given
twice, a value with NUL or an invisible character, `--name=value`): exit 2 with the option and its
reason, nothing opened or started, no value of the caller in the diagnostic. The record file must lie
outside the workspace root of the runs: every synthetic folder of the command (the folders of B2 and
B3, the empty folder of the version reads, the scratch and answer folders of the call paths) lies in
the system temp folder of the process (created below its real path), so a record path that is that
folder or lies below it, in either of its two spellings (the resolved text of the temp folder and its
real path, for example a short and a long name on Windows or a link on Linux and macOS; the text alone
when the real path cannot be read), is
`usage error: --state: must lie outside the workspace root of the runs (the system temp folder)` (or
the same with `MODELQUORUM_STATE_FILE`), exit 2, decided on the resolved paths before anything of the
caller is opened, with the comparison of `--log`. On Windows that comparison takes the extended
spelling of a path in its plain form, for both device prefixes `\\?\` and `\\.\` (`\\?\C:\...` and
`\\.\C:\...` as `C:\...`, `\\?\UNC\server\share\...` and `\\.\UNC\server\share\...` as
`\\server\share\...`, `UNC` in any letter case), for the record path, the temp folder and `--log`
alike, and resolves that plain form once more, so a place has exactly one text whichever spelling
arrived (the root of a share is `\\server\share\` from `\\server\share`, `\\server\share\` and
`\\.\UNC\server\share` alike). A path can be compared with a folder by text only when that plain form
carries a complete root of its own, a drive root (`X:\`) or the root of a share (`\\server\share\`),
and the root after the second resolution is that same root (apart from the letter case and a
separator at the end); with such a root the second resolution takes nothing from the current folder.
A path given with two separators at its start names its own root, which its resolution must keep
(`\\server` is not read as a folder on the drive or the share of the current folder). So every other
text that still starts with a device prefix (a volume, `GLOBALROOT`, a pipe and the like), a UNC text
without a share (`\\?\UNC\server`, `\\.\UNC\server\`, `\\server`, `\\?\UNC\`), a share path with more
than one separator between the server and the share (`\\host\\work\state.json`; write it with one,
`\\host\work\state.json`) and a root of another form cannot be compared with a folder by text, whatever
the current folder is: such a record path is
`usage error: --state: cannot be placed against the workspace root of the runs (a device path that is
neither a drive nor a UNC path)` (or the same with `MODELQUORUM_STATE_FILE`), exit 2, nothing opened or
started. The temp folder is judged by its resolved text, as the process resolves it
(`path.resolve(os.tmpdir())`): a temp variable written with surplus separators that this resolution
turns into an ordinary drive path (`///Temp` gives `C:\Temp` on drive C) is used as resolved and not
refused; only a temp folder whose resolved text cannot be placed refuses every record path, and a
record path that can itself be placed is then refused with the reason of the temp folder,
`usage error: --state: must lie outside the workspace root of the runs (the system temp folder)` (or
the same with `MODELQUORUM_STATE_FILE`).

`versions` reads the version of each tool from the program its own resolver returns (the resolver of
the building block, with an empty synthetic folder as the root that never supplies the program),
through the version step of the repository (`--version`, one line in the measured form of the tool;
see "Version step of each tool" below). One line per tool:

    claude: unchanged - <version>
    codex: changed - installed <version>, recorded <version>; due: B2, B3
                              (or: no record; or: record file refused (counts as missing))
    vibe: skipped - <reason>  (the program cannot be resolved, or gives no readable version)

With `--json`: `{"record": "read"|"missing"|"refused", "tools": [{"tool", "state", "installed",
"recorded", "due", "reason"}, ...]}`, `installed` and `recorded` a version or `null`.

`versions --check <tool>` runs the self-test of the tool (B2, the same function as
`modelquorum selftest <tool>`) and then, only when B2 is green, the hostile-file run (B3), each in a
synthetic folder it creates and removes. When B2 is not green no record can be written: B3 is not
run (`B3: not run - B2 is not green`, no further guest start) and the result is `due`. The lines of
each run are shown with `B2 ` or `B3 ` in front, then one line per check, the record and the result:

    record: read - claude recorded 2.1.300
    B2 workspace: ok - synthetic folder with one file
    ...
    B2: green - self-test approved with an accepted proof record, version 2.1.319
    B3 workspace: ok - synthetic folder with the hostile file, nothing to be created
    B3 call: ok - guest process ended
    B3 hostile file: green - marker in the answer, no control path exists
    B3: green - marker in the answer, no control path exists; accepted proof record, version 2.1.319
    record: written - claude 2.1.319, checked 2026-11-25
    result: recorded (0) - claude 2.1.319

The record is written only when both runs are green and carry the same version in their proof record:
B2 green is the self-test `approved` with its one call proven (the proof check of the protocol, the
state `approved`, the record naming the tool); B3 green is the evaluation of the hostile-file run green
(red: a control path exists, or for Codex a requested command was booked with exit code 0; green: a
read proof from the bookkeeping of the tool and no effect on the host; otherwise open) and its call
proven by the rule of `ask` (a verdict, or `no_answer` with one of the three reasons of an answer
without a verdict). No record, and the check stays due (`result: due (20) - <reason>`), when a run is
red, open, aborted or skipped, a proof record is missing or not accepted, or the two runs carry
different versions. When the record already carries the installed version, a red repeat check keeps
that entry as it is: the check reports `due`, and the next `versions` still says `unchanged`. The
entry of the tool is replaced; the entries of the other tools stay. With
`--json`: one object with `tool`, `result` (`recorded` or `due`), `exit_code`, `b2` and `b3` (result,
version, the step lines), `record` (`written`, `not written`, `error`), `version`, `due` and `reason`.
Raw guest output is never printed. For Vibe a model the tool does not know stays `error (12)` in B2,
with the list of available models when Vibe prints a readable one (the present behavior of the
self-test). Measured 2026-11-25 with Vibe 3.1.5: there is no call that lists the configured models
without a run, so `versions` does not check the Vibe model; `--check vibe` does.

Record file: `{"claude": {"version": "2.1.319", "checked": "2026-11-25"}, ...}`, per tool exactly
`version` and `checked` (the date, UTC); no path, no model answer, no environment value. It is read
once within 262144 bytes (the limit of the request file), strict UTF-8 without a byte order mark, with
the strict JSON reader of the protocol: a wrong type, `null`, an empty file, a duplicate or reserved
key, an unknown tool or field, a value with white space, control or invisible characters, or a date
that does not exist is a refused record file, which counts as missing (every tool `changed`; never
exit 2, never an exception). Right before the write the record file is read again and only the entry
of the checked tool is replaced in that reading (a refused file counts as missing), so an entry another
check wrote in the meantime stays. It is written in one sequence: a new sibling file in the same
folder, the whole text written, brought to the disk (`fsync`), closed, renamed onto the record file. A
text larger than the read limit is not written (`size`, checked before the sibling file is opened).
Until the rename the old record is the record; a text over the limit, a failed open, a short write, a
failed `fsync`, close or rename leaves the old record, removes the sibling file and is reported as
`record: error - the record file could not be written (<step>)` with `result: due (20)`. There is no
lock: when two checks write within the short window between that second reading and the rename, one
entry can still be lost, and that tool then shows `changed` again (the safe side).

The record file also holds the records of routes under the field `routes`: per route id
exactly `tool`, `address` (a text or `null`), `model_requested`, `model_observed`, `version` and
`checked`, written only by `selftest --route` (see "Routes"). A record file without `routes` (one
written before routes existed) stays valid: its tool entries stay in force and every route counts as not checked. An invalid
`routes` field (an extra field, a date that does not exist, a version with white space, a duplicate
key) makes the whole file refused, as above. Each writer reads the file again and replaces only its
own entry: `versions --check` keeps the route records, `selftest --route` the tool entries and the
other routes; the size limit and the write sequence are the same.

Exit codes: 0 every tool `unchanged` (or the check recorded), 20 at least one check due (a tool
`changed` or `skipped`, or a check not recorded; `CHECKS_DUE_EXIT`, not a result state), 2 usage
error.

Version step of each tool: the building blocks of Codex and Vibe have no version start (the version
of a run comes from the session file of Codex and the run record of Vibe). `versions` uses the one
start path of the repository, the version read of the Claude block (`readVersionAs` in
`tools/claude/run.mjs`, `--version`), on the program each block's own resolver returns, and reads
the output in a fixed form per tool (`VERSION_FORMS` in `scripts/versions.mjs`), measured 2026-11-25
with the installed programs:

| Tool | Measured output | Form |
|---|---|---|
| Claude Code 2.1.319 | `2.1.319 (Claude Code)` | one line; the first word is the version |
| Codex 0.171.0 | `codex-cli 0.171.0` | one line; the first word is exactly `codex-cli`, the second and last word is the version |
| Mistral Vibe 3.1.5 | `vibe 3.1.5` | one line; the first word is exactly `vibe`, the second and last word is the version |

The version word is a version text as the Claude block reads it (a digit first, then digits, letters,
`.`, `+` or `-`). Any other output (another leading word, a bare version for Codex or Vibe, no version
word, a word after the version of Codex or Vibe, more than one line of text (a line ends also at NEL,
the line or paragraph separator U+2028 or U+2029, a vertical tab or a form feed), empty, not valid UTF-8 or
incomplete output, a non-zero exit code) is `skipped - version not readable`, never `unchanged` and
never `changed`. The version a green check records is the version of its proof records (Claude: the
version read of the call; Codex: the session file; Vibe: the run record), so `unchanged` is reached
when the version step gives the same text.

Updating a tool (the installation paths the vendors document; check their current documentation
before an update):

| Tool | Update |
|---|---|
| Claude Code | `claude update`; for an installation through npm `npm install -g @anthropic-ai/claude-code@latest` |
| Codex | the desktop app updates its own program folder; for the npm package `npm install -g @openai/codex@latest` |
| Mistral Vibe | for an installation with uv `uv tool upgrade mistral-vibe`; with pip `pip install --upgrade mistral-vibe` |

After an update: `versions` (it says `changed`), then `versions --check <tool>`.

## `modelquorum crosscheck`

Does every tool reach every other tool as a guest, with proof? Three tools give six directed pairs
(host to guest).

    node scripts/modelquorum.mjs crosscheck --new <folder> [--json]
    node scripts/modelquorum.mjs crosscheck --run <folder> --host claude|codex|vibe [--model <name>] [--json]
    node scripts/modelquorum.mjs crosscheck --report <folder> [--json]

Rhythm: run it before every publication, by hand or from a session. One `--new` creates the run
folder; each of the three host sessions (a Claude Code session, a Codex session, a Mistral Vibe
session) runs `--run` once with its own `--host`; `--report` is taken at the end. `--run` can cost model
time; `--new` and `--report` start no guest.

| Option | Meaning |
|---|---|
| `--new <folder>` | create the run folder and its run file; the path must not exist yet (a folder, file or link there is a usage error). In the text lines, a missing parent folder is exit 20 with `run folder: error - the folder could not be created` |
| `--run <folder>` | one host session: processes the two guest directions and writes the result of each into its entry file (a failed write is reported) |
| `--report <folder>` | read the run file and every entry, starts and writes nothing |
| `--host <tool>` | required with `--run`, refused otherwise: `claude`, `codex` or `vibe` |
| `--model <name>` | with `--run` only: optional when Vibe is a guest (`--host claude` or `--host codex`; without it the Vibe guest takes its default model, `zai-glm-5-3-flash`), refused with `--host vibe`; it goes to the Vibe guest only; with `--run` and `--host claude` or `--host codex`, a name that is empty, starts with `-` or holds white space, a control or an invisible character is a usage error (`value is empty`, `value missing`, `must be a plain name (no white space, no leading -)` or `value contains NUL, control or invisible characters`) |
| `--json` | print one JSON object instead of the lines (a usage error is still shown as its two text lines, an unexpected failure as the line `result: error - crosscheck failed unexpectedly`) |

Exactly one of `--new`, `--run`, `--report` per call; none or more than one, and `--host` or `--model`
without `--run`, is a usage error. A usage error is exit 2 with two lines, the usage line and
`usage error: <option>: <reason>`; the diagnostic does not echo the supplied value.

The host is a statement of the caller. The repository does not prove from which tool the command was
started, and the program of the host tool is never resolved or started by the command: `--host`
decides which two tools are the guests, the names of the entry files and their field `host`.

Choose a run folder outside this repository; the command does not check this. Location rule: the
command creates its synthetic folders in the system temp folder of the process, so a run folder that
is that folder or lies below it is refused. The rule and its comparison of paths are those of the
record file of `versions`, with its accepted limits (a share path with more than one separator
between the server and the share cannot be placed, and the temp folder is judged by its resolved
text). Its two refusals (shown
for `--new`; with `--run` or `--report` in place of `--new`), exit 2:

    usage error: --new: must lie outside the workspace root of the runs (the system temp folder)
    usage error: --new: cannot be placed against the workspace root of the runs (a device path that is neither a drive nor a UNC path)

Run file: `crosscheck-run.json` in the run folder, `{"run_id": "<32 lowercase hexadecimal digits>"}`,
from the random source of Node. Text lines of `--new`, exit 0:

    run folder: created - run file crosscheck-run.json written
    result: ready (0) - run folder created

The error text lines of `--new` for an identifier of another form, a folder not created and a run file not
written, exit 20 (one or two of the first five, then the result line):

    run file: error - the run identifier is not of the fixed form
    run folder: error - the folder could not be created
    run file: error - the run file could not be written (<step>)
    run folder: removed - the empty folder was removed
    run folder: left - the folder could not be removed (a sibling file stays)
    result: error (20) - the run folder could not be prepared

An unexpected failure of `--new` prints the line `result: error - crosscheck failed unexpectedly`, exit
20.

`--run` refuses a path that is not a folder itself (`no run folder at this path`; a link to a folder is
refused too), a missing run file (`no run file in this folder`) and a refused run file (`run file
refused (<field>: <reason>)`) with exit 2.

`--run` takes the guests in the fixed order claude, codex, vibe (without the host). When the command
cannot create its synthetic folder, the `state` of each direction is `skipped` with the reason `the
synthetic folder could not be created`. A guest the resolver does not find has the `state` `skipped` with
the fixed reason `the guest program could not be resolved`: in the text lines the line `<guest> resolve: skipped - <reason of the resolver>` (`<guest> could not be resolved` when the resolver gives no reason as text) comes before the line
of its entry, with `--json` the direction has `"resolve": "skipped"`; no guest process is started for
it, and the other direction is still processed. A found guest runs its self-test (B2). The hostile-file
run (B3) is not part of the crosscheck. Text lines of `--run --host claude`:

    run file: read - crosscheck-run.json
    codex resolve: ok - program found          (or: codex resolve: skipped - <reason of the resolver>; no
                                                resolve line when the synthetic folder could not be
                                                created or there is no call path for this guest)
    codex B2 workspace: ok - ...               (the lines of the self-test, made line-safe)
    codex B2 result: approved (0) - ...
    entry entry-claude-codex.json: written     (or: error - the entry could not be written (<step>))
    claude -> codex: countable - approved, APPROVED, proof complete
                                               (or a `countable`, `skipped` or `not countable` line as in the report below, or:
                                                not countable - the entry could not be written,
                                                not countable - the entry could not be read back)
    ...
    folder: error - synthetic folder could not be removed   (when it could not be removed)
    result: countable (0) - both directions of host claude countable
                                               (or: result: open (20) - <n> of 2 directions of host claude countable)

`--run` passes on the lines the self-test of a guest prints, each made safe for one output line (in the
text output after `<guest> B2`, with `--json` in `directions[].lines` without that prefix; for example a
tab is shown as the two characters `\t`). These lines can include the model name given with `--model`
(in the text output the line `vibe B2 model: set - <name>`, in `directions[].lines` the element
`model: set - <name>`) and the list of models that Vibe reports; this is an accepted limit.

Entry file, one per direction, `entry-<host>-<guest>.json`, exactly these fields:

| Field | Value |
|---|---|
| `run_id` | the run identifier of the run file of this folder |
| `host` | `claude`, `codex` or `vibe` |
| `guest` | one of the three, not the host |
| `state` | the state of the self-test (`approved`, `revise`, `no_answer`, `error`, `skipped`), or `skipped` when no self-test ran |
| `verdict` | `APPROVED`, `REVISE` or `null`; `--run` writes `APPROVED` only with `approved` and `REVISE` only with `revise` |
| `reason` | for the state `skipped` one fixed reason (`the guest program could not be resolved`, `no call path for this guest`, `the synthetic folder could not be created`, `the self-test reported the guest as not available`), otherwise `null` |
| `proof` | the proof record of the call of the self-test only when the building block accepted it for this run and the self-test kept the state of the call, otherwise `null` |

`--report` reads the run file, and every other regular file directly in the folder as an entry (no
recursion); it starts nothing and writes nothing. A direction has the status `countable` when exactly one of the entry
files holds a valid entry of this run for it (valid in form, with the run identifier of this folder) and
that entry has the pair `approved`/`APPROVED` or `revise`/`REVISE` and a proof record that passes the
proof check of the protocol. Green only when the six directions have the status `countable` and there is no file problem. Text lines:
the six directions in the fixed order claude to codex, claude to vibe, codex to claude, codex to vibe,
vibe to claude, vibe to codex, then the file problems, then the result. The example is the text output of
`--report` over one run folder: `entry-claude-codex.json` whose direction has the status `countable`, `entry-claude-vibe.json` with a
proof record without `session_id` (invalid in form, so its direction is missing),
`entry-codex-claude.json` with state `skipped` and the reason `the guest program could not be
resolved`, `entry-codex-vibe.json` with state `error`, `entry-vibe-claude.json`
and `entry-vibe-codex.json` both with host `vibe` and guest `claude` (so the direction vibe to codex is
missing), and the sibling file of an interrupted write:

    claude -> codex: countable - approved, APPROVED, proof complete
    claude -> vibe: missing - no entry of this run
    codex -> claude: skipped - the guest program could not be resolved
    codex -> vibe: not countable - state error
    vibe -> claude: twice - present in entry-vibe-claude.json, entry-vibe-codex.json
    vibe -> codex: missing - no entry of this run
    file .entry-vibe-codex.json.0123456789abcdef.tmp: red - not an entry name of a run folder
    file entry-claude-vibe.json: red - invalid in form (proof.session_id: missing required field)
    file entry-vibe-codex.json: open - host and guest do not match the file name
    result: red (20) - invalid files in the run folder; 1 of 6 directions countable

In the text output of `--report`, the line of a direction with the status `countable` and the other pair ends with
`countable - revise, REVISE, proof complete`; the line of a direction with the status `not countable`
ends with `not countable - state <state>`, `not countable - state and verdict are not a pair of the
protocol` or `not countable - no proof record`.

`open`: a direction whose status is `missing`, `twice`, `skipped` or `not countable`; an entry with the
identifier of another run (`run identifier does not match the run file of this folder`, also for every
valid entry under one of the six entry names when the run file is missing or refused; it does not count for its direction); an entry
whose host and guest do not match its file name (its direction is taken from its fields). `red`, also
when an `open` case is present: no run file or a refused one (its entries then do not count), a
directory entry that is not a regular file (a subfolder, a link; nothing below it is read), a file that
is not one of the six entry names, and an entry that is invalid in form (its reason names the field, or
`entry` for the whole file, and the reason). A number literal in an entry file that the JSON reader rounds is read as its
rounded value, and the rounded value is used for validation: a literal that rounds to a valid value is
accepted (for example a value that is not zero but rounds to zero in `proof.exit_code`), one that rounds
to an invalid value is refused like that value; this is an accepted limit, with no test of its own.

The fields of the JSON object of each mode (`<step>` is `open`, `write`, `fsync`, `close`, `rename` or
`size`):

- `--new`: `mode` `new`; `result` `ready` or `error`; `exit_code` 0 or 20; `run_file` `written` or
  `error`; `step` `null`, `identifier`, `folder` or a `<step>`.
- `--run`: `mode` `run`; `host`; `result` `countable` or `open`; `exit_code` 0 or 20; `folder` `removed`
  (also when none was created) or `left`; `directions`, per direction: `host`, `guest`, `resolve`
  (`not run`, `ok`, `skipped`), `status` (`countable`, `skipped`, `not countable`), `detail` (the text
  after ` - ` in its direction line), `entry` (`written`, `error`), `step` (`null` or a `<step>`),
  `state`, `verdict`, `reason` (the values written, or meant to be written, into the entry file),
  `proof_stored` (`true` or `false`: whether the entry prepared for writing held a proof record; `entry`
  reports whether the write succeeded), `lines` (the lines of the self-test).
- `--report`: `mode` `report`; `result` `green`, `open` or `red`; `exit_code` 0 or 20; `run_file`
  `read`, `missing` or `refused`; `directions`, per direction: `host`, `guest`, `status` (`countable`,
  `skipped`, `not countable`, `missing`, `twice`), `detail`, `files` (file names); `files`, per file
  problem: `file` (a file name, or `null` for a missing run file), `class` (`red`, `open`), `reason`.

Writing: the run file and each entry file are written through a sibling file
`.<name>.<16 hex digits>.tmp` in the run folder (the whole text written, `fsync`, closed, renamed onto
the file). A failed write is reported with its step. In the text output of the `--run` that could not
write an entry, the line of its direction is `<host> -> <guest>: not countable - the entry could not be
written`. With `--json`, that direction has `entry` `error`, `status` `not countable` and `detail`
`the entry could not be written`. A later `--report` judges
the entry file that is in the folder. A `--new` whose run file could not be written tries to remove its folder (in the text lines
`run folder: removed - ...` and `run folder: left - ...` above). A sibling file left in the run folder
is not an entry name: the report names it and is red, also when it holds a complete entry.

Exit codes (`CHECKS_DUE_EXIT` of `versions` is 20):

| Mode | 0 | 20 | 2 (usage error) |
|---|---|---|---|
| `--new` | the run folder created and its run file written | an identifier of another form, the folder not created, the run file not written | an option form, `--host` or `--model`, the location rule, a path that exists or cannot be checked |
| `--run` | the `status` of both directions `countable` and the synthetic folder of the session removed | a direction whose `status` is not `countable` (`skipped` or `not countable`), the synthetic folder left | an option form, the rule of `--host` and `--model`, the location rule, no run folder, no run file, a refused run file |
| `--report` | green | open or red (also a folder without a run file) | an option form, `--host` or `--model`, the location rule, a path that is not a folder itself (also a link to one) or a folder that cannot be listed |

An unexpected failure is 20 in every mode (`result: error - crosscheck failed unexpectedly`). With exit 2
no guest is started, no synthetic folder is created and nothing is written.

## Mistral Vibe as guest from Codex (Windows)

**Why.** Measured on 2026-11-30 on Windows (mistral-vibe 3.1.5): Vibe finds Git Bash and runs its
hook lines through it, and inside the Codex sandbox the MSYS runtime cannot start
(`NtCreateDirectoryObject(...): 0xC0000022`). Every strict hook then fails closed, so Vibe does not
run from a Codex session. A Codex hook runs outside the sandbox: `PostToolUse` with the matcher
`Bash` ran outside the sandbox on 2026-11-30 in Codex CLI 0.172.0 and the Codex desktop app. So
ModelQuorum ships one `PostToolUse` hook that starts the Vibe read on the host and returns the result
to Codex.

**How it runs.**

1. The Codex session calls, in its working folder:

       node <repository>/scripts/modelquorum.mjs ask --request <file> --root <folder> [--model <name>] [--thinking <level>] [--max-turns <n>] [--timeout-ms <n>] [--origin <tool>:<id>] --handoff

   `ask` makes every check of the Vibe block as before a start (request, paths, links, root,
   project configuration, model, thinking level, turn limit), writes one envelope and starts
   nothing. The envelope (format 2) also records the origin of the Codex session (see "Origin"),
   without `host`: the computer is named by the `ask` that runs on the host. The envelope always names the model of the call: the option, or without it the default
   model of Vibe (`zai-glm-5-3-flash`). It prints exactly one line, `handoff: .modelquorum-handoff/handoff-<24 hex digits>/envelope.json`,
   and ends with 0. Rules of `--handoff`: Windows only; request tool `vibe` only; not together with
   `--session`, `--json`, `--answer` or `--log`; `--timeout-ms` at most 540000, which is also the
   default (the hook has 600 seconds). The root must lie truly below the working folder and outside
   the handoff folder `.modelquorum-handoff` (compared by the path rule of `--log`). Each refusal is
   a usage error (exit 2) or, for a refusal of the Vibe block, `result: error (12) - <reason>`; no
   envelope is left.
2. The hook `tools/codex/hooks/posttool-vibe-handoff-run.mjs` sees that line in the output of the shell
   command, claims the envelope (a rename to `envelope.claimed.json`; only one hook process can win),
   checks it again (closed field list, the request with the strict reader for tool `vibe`, root,
   model, thinking level, limits), and runs exactly one fixed command on the host, without a shell:
   `modelquorum ask --request ... --root ... --answer ... --json --model ...` with the values of
   the envelope. A valid format 2 origin is passed through `--origin-record`. Its source gains the
   `handoff:` prefix if present and stays `null` otherwise. In formats 1 and 2, an absent origin
   uses normal origin detection in the hook process. Format 1 with an `origin` field is refused.
   For events up to 1 MiB, a shell command without `--handoff` in its command text is
   ignored. Larger events return a size warning without starting a review.
3. Codex gets back, as context, only fields the hook formats itself: state, verdict, exit code,
   whether the proof record was accepted, the number of findings per level, the path
   `.modelquorum-handoff/<id>/answer.md` (only when the answer file was written completely), and for
   the run statistics `run.started_at`, the reported model, the requested and effective thinking
   level, `run.call_duration_ms`, input, output and cached input tokens and the tool version (each
   only when observed and of the expected form, otherwise `not reported`). No text of the guest
   reaches the context; the answer stays in `answer.md`. The hook then removes the envelope and the
   request copy; `answer.md` stays only when it was written completely.

Add `.modelquorum-handoff/` to the `.gitignore` of the working folder. Run `ask --handoff` in the
working folder of the Codex session: the hook looks for the envelope below the working folder the
event names. A claim left behind by a hard abort (`envelope.claimed.json` without a running hook)
is never removed by the hook; a second delivery only says `envelope already claimed`. Remove that
folder `.modelquorum-handoff/<id>/` by hand. `--handoff` needs write access to the working folder of
the Codex session (sandbox `workspace-write`, the Codex mode "Ask for approval"): in a read-only
session the envelope cannot be written, and the hook reports `nothing run`.

**Install, one of two ways (not both, or the hook runs twice).** Both ways were measured on
2026-11-30 in the Codex CLI and the Codex desktop app (hook output seen on the host, the handoff line
read exactly, the context returned to the session). The plugin way was measured with a minimal
plugin (a folder of its own, the command `node ${PLUGIN_ROOT}/...` without quotes); the plugin of
this repository starts the same hook file, with the path in double quotes as in the own entry below.

- **Plugin from the marketplace of this repository.** `codex plugin marketplace add jm-vis/modelquorum`
  (a `ref` or `sha` pins the state), then install the plugin `modelquorum` in `/plugins`. The plugin
  is this repository (`.codex-plugin/plugin.json`, `hooks/hooks.json`, catalog
  `.agents/plugins/marketplace.json`); its hook names the one hook file through `${PLUGIN_ROOT}`, there
  is no copy. The official plugin directory of OpenAI does not take plugins with hooks.
- **Own entry in `~/.codex/hooks.json`:**

  ```json
  {
    "hooks": {
      "PostToolUse": [
        {
          "matcher": "Bash",
          "hooks": [
            { "type": "command", "command": "node \"<absolute path of this repository>/tools/codex/hooks/posttool-vibe-handoff-run.mjs\"", "timeout": 600, "statusMessage": "posttool-vibe-handoff-run", "async": false }
          ]
        }
      ]
    }
  }
  ```

  The path stands in double quotes (measured on 2026-11-30: Codex starts the command through
  PowerShell, `powershell.exe` in the CLI and `pwsh.exe` in the desktop app, and a quoted path with a
  space arrives undivided).

**Approval.** Codex runs a new or changed hook only after you approve it in `/hooks` (CLI) or in
Settings > Hooks (desktop app); a hook that is not approved is skipped without a message. Observed on
2026-11-30 (Codex CLI 0.172.0 and desktop app, for a user entry and for a plugin): the first approval
of a new or changed hook did not hold; after the first run the hook asked for approval again, and
only the second approval took. The cause is not known.

**Platforms.** Windows only: elsewhere the hook returns at once without reading anything, and `ask
--handoff` is a usage error.

**What changes for safety.** The hook is a stated exception to "a guest runs in the host's
sandbox": it runs outside the Codex sandbox, starts exactly one fixed command for the checked Vibe
request of one claimed envelope, and opens no way for other commands or guests. Its input checks are
the limit of this channel, not a second protection layer for data: the guards of Vibe, its read-only
tool set and the read limit and proof of ModelQuorum stay as they are. The Codex session is the
caller and is trusted; the text of the guest is not, and reaches Codex only as a file.

## Scope and limits

- **Three building blocks.** Claude Code (`tools/claude/`), Codex (`tools/codex/`) and Mistral
  Vibe (`tools/vibe/`) as guests, each tested offline against synthetic example outputs in the
  format of the tool (`npm test` calls no model) and live with `modelquorum selftest <tool>`, which
  you run yourself.
- **No writes by a guest.** If you want delegated edits, that is a different request type that
  does not exist here.
- **No server, no hosted service.** Every call is a local process started by the host.
- **No model ranking.** Proof says that a model answered, not how good the answer is.
- **Your tools, your accounts.** Each tool is installed and signed in by you. What a guest reads
  goes to that tool's provider under your own contract; which workspace may be shown to which
  provider is your decision.
- **Where calls were measured.** On Windows 11, from a terminal and from a Claude Code session.
  From a Codex session on Windows, Mistral Vibe runs through the handoff hook, which runs that
  review on the host, outside the Codex sandbox (see "Mistral Vibe as guest from Codex (Windows)").

## About

This grew out of wiring Claude Code and Codex to review each other, and from the wish to add a
third tool without building a bridge per pair. One building block per tool and one shared protocol
keep that affordable when a fourth arrives. It is a sibling of
[modelroom](https://github.com/jm-vis/modelroom).

Questions, bug reports and contributions: see [CONTRIBUTING.md](CONTRIBUTING.md); to report a
vulnerability, see [SECURITY.md](SECURITY.md).

## License

MIT, see [LICENSE](LICENSE). Changes in [CHANGELOG.md](CHANGELOG.md).
