# protocol

The shared contract between a host and a guest, independent of any single tool. The constants
live in `contract.mjs`; the two checks live in `validate.mjs`. Both checks return a plain value,
never throw, never write, never start a process and never call a model.

Run the tests with `npm test` (`node --test` from the repository root).

## Request file

A JSON object with a fixed field list. Any other key is an unknown field and is rejected, so
there is no way to smuggle in a workspace root: the root is the argument the caller passes to the
check, and the file can neither set nor widen it.

| Field | Type | Rule |
|---|---|---|
| `type` | string, required | `review`, `plan_discussion`, `second_opinion` or `plain_question` |
| `tool` | string, required | `claude`, `codex` or `vibe` (a same-named folder in the workspace has no effect) |
| `question` | string, required | not empty, at most `MAX_QUESTION_LENGTH` characters, no control characters except tab and line breaks |
| `paths` | list of strings, required | at most `MAX_PATHS` distinct resolved paths (a duplicate counts once, so repeating a path never uses up the limit; the size of the request file still bounds the raw list); at least one for `review` and `plan_discussion` |

A single request has no number field. A number in any field is a wrong type; numbers are read
only in the proof record.

Request types: `review` (one verdict per round, fresh session), `plan_discussion` (several rounds
in one session), `second_opinion` (a single question), `plain_question` (the question alone, no
review and no verdict; see "Plain question"). A `plain_question` request follows the rules of
`second_opinion` for the request file: `paths` may be empty, named paths are checked the same way.

Paths are resolved with `realpath` and must lie inside the workspace root. Rejected: `..`
segments, absolute paths outside the root, another drive, UNC paths, drive-relative paths, links
(symlink, junction) that point outside, paths that do not exist, and NUL, control or invisible
characters (including default-ignorable code points such as U+FE0F). The final check is an exact
comparison of the canonical paths (on-disk casing, case-sensitive), so a sibling directory that
differs only in case is outside the root. Characters with a shell meaning (`$`, backtick, `&`, `;`, quotes) are accepted,
because no path is ever put into a shell line.

The file is read as strict UTF-8 without a byte order mark. A duplicate key, a reserved key
(`__proto__`, `constructor`, `prototype`) and any wrong type or `null` are rejected. The check answers `{ok: true, request}` or `{ok: false, field, reason}`;
`request` has no prototype and carries the resolved paths.

## Limits

Each limit has a test exactly on the limit (accepted) and one above (rejected).

| Constant | Value | Meaning | Date and basis |
|---|---|---|---|
| `MAX_REQUEST_BYTES` | 262144 | size of the request file in bytes | 2026-11-20, set for the protocol contract, not derived from a tool measurement; raised from 65536 on 2026-12-09 |
| `MAX_PATHS` | 50 | distinct resolved paths in a request | 2026-11-20, same basis |
| `MAX_QUESTION_LENGTH` | 100000 | length of the question (UTF-16 code units) | 2026-11-20, same basis; raised from 4000 on 2026-12-09 |
| `MAX_ANSWER_LENGTH` | 200000 | length of the guest answer (UTF-16 code units) | 2026-11-20, same basis |

`modelquorum --version --json` reports these four limits (`limits.max_request_bytes`,
`limits.max_paths`, `limits.max_question_length`, `limits.max_answer_length`) with the contract version
`PROTOCOL_VERSION` (`protocol`, now `"1"`), the request fields, the request types and the tools, all read from
`contract.mjs`. `PROTOCOL_VERSION` is raised on a change a caller must notice: a field, a limit, a
request type or a tool removed or narrowed.

The contract names exactly these four limits. A finding id has no maximum length, and the duration
in the proof record is bounded only by the number format (see below), not by a chosen limit.

## Verdict line

The answer of the guest is free text. Only the verdict line binds: one line that is one of

    VERDICT: APPROVED
    VERDICT: REVISE

The verdict instruction (`VERDICT_INSTRUCTION`) is the last sentence of each recipe prompt for
`review`, `plan_discussion` or `second_opinion`: "End your answer with exactly one of these lines: `VERDICT: APPROVED` or `VERDICT: REVISE`." Vibe
appends its call reference when writing the request file.

Rules, all by exact string comparison, no pattern (`readVerdictLine`):

- A line is a verdict line when, after removing outer spaces and tabs and emphasis marks that wrap
  it on both ends (`**`, `__`, `*` or a backtick, repeated), it is exactly one of the two lines. A
  carriage return inside the line, other white space (also a no-break space or a byte order mark),
  other spelling (also lower case), quotes, a list or quote mark, or extra text on the line is not a
  verdict line.
- The text is read line by line with a code-fence state. A line with at most three leading spaces
  and three or more of one character (backtick or tilde) opens a block and remembers character
  and length. Only a line with at most three leading spaces, the same character, at least the
  same length and nothing but whitespace closes it. Anything else inside the block is content.
  Verdict lines inside a closed block are quotes and do not count.
- The answer has a verdict when it does not end inside an open code block and has exactly one
  verdict line outside code blocks. It counts wherever it stands: as the last non-empty line, or
  with blank lines or text after it.

No verdict (`no_answer`), with one of three reasons: `answer ends inside an open code block`
(also when the verdict line stands before the block that stays open), `more than one verdict line`
(two or more verdict lines outside code blocks), `no verdict line` (for nonblank text without a
verdict line, also a truncated answer). An empty or whitespace-only answer is rejected earlier with
the reason `answer is empty`.

## Proof record

Handed in as a separate object from the run metadata of the same call. It is never parsed out of
the answer text, and a value written in the answer text counts for nothing. Fields are read by
fixed name from the object's own properties; unknown fields are ignored; a reserved key is
rejected.

| Field | Rule |
|---|---|
| `tool` | one of `claude`, `codex`, `vibe` |
| `version` | version text of the tool, not empty |
| `model` | name of the model that answered, not empty |
| `duration_ms` | finite number above zero, at most `Number.MAX_SAFE_INTEGER` (a bound of the number format, not a chosen limit) |
| `usage` | `{input_tokens, output_tokens}`, non-negative whole numbers |
| `is_error` | boolean; `true` makes the result `error` |
| `exit_code` | whole number, equal to the exit code of the run |
| `session_id` | session reference, not empty |
| `abort_reason` | `null` for a normal finish; any text means the run was cut short |

## Result states and exit codes

Each state has exactly one exit code of the calling script. Codes start at 10 so that a crashed
script (exit 1) is never read as a state.

| State | Exit code | When |
|---|---|---|
| `approved` | 0 | all four conditions hold (below) |
| `revise` | 10 | complete proof, exit 0, verdict line `VERDICT: REVISE` |
| `no_answer` | 11 | proof missing or invalid, empty or truncated answer, no valid verdict line |
| `error` | 12 | non-zero exit code or error flag set |
| `skipped` | 13 | the tool is not available on this machine; reported with its reason |
| `answered` | 16 | only for a `plain_question` request: exit 0, complete proof, a readable answer that is not empty (see "Plain question") |

A `plain_question` request never gives `approved` or `revise`; the three other request types never
give `answered`. 14 and 15 are states of `panel`, 20 is the exit code of a due check of `versions`.

## Answer check

For `plain_question`, the answer check is specified under "Plain question". For `review`,
`plan_discussion` and `second_opinion`, the following rules apply in order: exit code, proof
record, verdict line. Approval needs all of:
exit code 0; a complete and valid proof record (error flag false, model named, duration above
zero, finished without abort reason); proof values from the run metadata of the same call; the
one verdict line of the final answer text (rules above) is `VERDICT: APPROVED`. Everything else is
`revise`, `no_answer` or `error`, never approval.

## Findings list

Before the verdict line, one line per finding:

    FINDING: <id> | <level> | <file> | <location> | <text>

- `id`: letters, digits, `.`, `_`, `-`; not empty, no maximum length
- `level`: `MUST`, `SHOULD` or `MAY`
- `file`: path as the guest names it, not empty, never contains ` | `, no character of the Unicode
  categories `Cc`, `Cf`, `Zl`, `Zp` and no default-ignorable code point
- `location`: `line:<n>`, `line:<from>-<to>` (each number 1 to 9 digits `0`-`9`; 1 <= n,
  1 <= from <= to) or `section:<name>` (name not empty)
- `text`: not empty, may contain ` | `

A `file`, section name or `text` of white space only (as JavaScript `trim` removes it) counts as
empty.

The findings list is read after the verdict has been determined on the unmodified raw answer, and
it never changes the verdict. Notes on the list: `findings_not_evaluable` (no readable finding),
`finding_discarded` (a malformed line, dropped and listed with its line number),
`revise_without_must` (verdict `REVISE` without a readable `MUST` finding; recorded, not
reinterpreted), `approved_with_must` (verdict `APPROVED` with a readable `MUST` finding; recorded,
the state stays `approved`), `finding_after_verdict` (a finding line after the first verdict line;
not counted). Finding lines inside code blocks are quotes and are not read. The findings list and the
verdict use the same rule for a verdict line (`isVerdictLine` in `validate.mjs`).

### Open points and classes

Two optional line kinds before the verdict line. Neither is a finding, and neither changes the state:

    OPEN: <id> | <file> | <location> | <text>
    CLASS: <finding id> | <class id>

- `OPEN` is a question the guest could not answer with the material it was given. Its fields follow
  the rules of a finding line without `level`. A malformed `OPEN` line gets the reason a finding line
  gets for the same field, with one difference: a line with too few separators gets `expected four
  fields separated by " | "` (a finding line: `expected five fields separated by " | "`).
- `CLASS` names a class for a finding. `<finding id>` and `<class id>` have the form of a finding
  `id` (letters, digits, `.`, `_`, `-`). The protocol checks the form and knows no catalogue.
- Both are read like a finding line: a malformed line is dropped and listed with its line number
  (notes `open_discarded`, `class_discarded`); a line after the first verdict line is not counted
  (notes `open_after_verdict`, `class_after_verdict`); a line inside a code block is a quote, not
  read and not noted.
- A well-formed `CLASS` line before the verdict counts only when exactly one read finding of the
  same answer has its finding id and no second such `CLASS` line names that id. A malformed or a late
  `CLASS` line does not count for this check. Every other well-formed `CLASS` line read before the
  verdict is listed as discarded with its line number (`class_discarded`) and the first reason that
  applies: more than one such line with its id (`more than one class line for this finding id`), no
  read finding with its id (`no finding with this id`), more than one read finding with its id
  (`more than one finding with this id`). The findings stay.

`readFindings` returns `{status, items, discarded, notes, open_items}`. Each item has the fields
`id`, `level`, `file`, `line`, `section`, `text` and `class` (the class id of its counting `CLASS`
line, or `null`); `open_items` holds the read open points in reading order, with `id`, `file`,
`line`, `section` and `text`; `discarded` is in ascending line order.

## Plain question

A `plain_question` request is no review. The text for the guest is the question of the request,
unchanged, and per tool at most the reference line of the call; no type line, no read rule, no file
list (also not for named paths), no answer format, no rubric and no verdict sentence:

| Tool | Text for the guest (`<Q>` the question, `<ref>` 32 hexadecimal digits, fresh for every call) |
|---|---|
| `claude` | `<Q>` |
| `codex` | `<Q>`, line end, empty line, the line `Call reference: <ref> (it needs no answer).`, line end |
| `vibe` | `<Q>`, line end, the line `Call reference (ignore this line): <ref>`, line end |

A line end is a single `\n`. `<Q>` is the UTF-8 form of the field `question` as it is (an unpaired
UTF-16 surrogate unit becomes U+FFFD). The reference line is what assigns the answer to its call.
The argument list, the start check, the tool restriction, the sandbox, the environment and the
assignment of the answer to the call are those of `second_opinion`; a `plain_question` request always
runs in a fresh session.

The answer check (`checkPlainAnswer`) reads in fixed order: exit code, proof record, whether the
answer is readable. A readable answer that is not empty, with a complete and valid proof record
(`abort_reason` `null`) and exit code 0, and that the building block assigned to this call, is
`answered` with the reason `answer read, no verdict requested`. No verdict line and no finding line
is read: a line `VERDICT: APPROVED` in the answer changes nothing. `no_answer`, `error` and `skipped`
keep their reasons. A proof record counts for the call when it passes the proof check and the state
is `answered`.

## Review rubric

`REVIEW_RUBRIC` (`contract.mjs`) is a fixed text: the criteria section (`REVIEW_CRITERIA`: levels,
questions, duty of proof, scope), one line feed, and the form section (`REVIEW_FORM`: the answer
form above, the sentence that each `MUST` text ends with the smallest fix as literal replacement
text, the sentence that this form overrides any other form the question asks for, and last the
verdict sentence `VERDICT_INSTRUCTION`), without a final line feed: 1597 UTF-16 code units. A test
holds it at most 1600 (a set limit, not a measured value).
The building blocks put it after the question when they build the text for the guest, after the
request check, so the question limit applies to the question of the request alone. Every request of
the types `review`, `plan_discussion` and `second_opinion` carries the rubric; there is no switch to
leave it out. `plain_question` is no review, carries no rubric and gives no verdict. Readable form:
`docs/review-levels.md`.
