# Review levels

The readable form of the review rubric. The text a guest receives is `REVIEW_RUBRIC` in
`protocol/contract.mjs`; this page explains it and does not replace it. Its version in the output of
`modelquorum ask` is `rubric_id`: `sha256:` and the SHA-256 of the UTF-8 bytes of that text (`null`
for a `plain_question` request).

## How the rubric reaches the guest

The building block checks the request first, with the question limit of the protocol (100000 UTF-16
code units). When it builds the text for the guest, it puts the rubric (1597 UTF-16 code units)
after the question, separated by an empty line (`requestFields` in `tools/shared/recipe.mjs`, used
by the recipes of Claude Code, Codex and Mistral Vibe). Every request of the types `review`,
`plan_discussion` and `second_opinion` carries the rubric; there is no switch to leave it out.
`plain_question` is no review, carries no rubric and gives no verdict. The
rubric has two parts: the criteria section (levels, questions, duty of proof, scope) and the form
section (the answer form of the protocol). The form section asks that each `MUST` text end with the
smallest fix as literal replacement text ("Each MUST text ends with the smallest fix as literal
replacement text."), then says "This form overrides any other form the question asks for.", and it
ends with the verdict sentence "End your answer with exactly one of these lines: `VERDICT: APPROVED`
or `VERDICT: REVISE`." Only the verdict line binds; the rest of the answer is free text.

The requests of `selftest`, `versions --check` and `crosscheck` are built by the same recipes and
carry the rubric too. The protection probe of Codex sends a fixed probe text of its own
(`tools/codex/probe.mjs`) and does not.

What `modelquorum` checks is the form of the lines (`protocol/README.md`, "Findings list"). It does
not check whether a guest chose the right level. A verdict line that does not fit the levels keeps
its state; the findings list gets a note: `revise_without_must` (`REVISE` without a read `MUST`) or
`approved_with_must` (`APPROVED` with a read `MUST`).

## Three levels

| Level | When | Verdict the guest is asked to write | SARIF 2.1.0 `level` |
|---|---|---|---|
| `MUST` | one of the five questions below is answered yes, with proof | `VERDICT: REVISE` | `error` |
| `SHOULD` | for this finding none of the five questions is answered yes, and it is one of the three cases below | `VERDICT: APPROVED` if the review has no `MUST` finding | `warning` |
| `MAY` | anything else, also smoothing of wording | `VERDICT: APPROVED` if the review has no `MUST` finding | `note` |

One level per finding; a review can hold `MUST`, `SHOULD` and `MAY` findings side by side. The questions are asked in order, and the first one answered yes decides.

## The five questions for `MUST`

1. **Promise broken.** The reviewed state breaks or weakens a promise, a protection or an
   acceptance condition. If one of two proofs of the same condition is lost and the other still
   proves it in full, this question applies only when that very duplication was promised or
   required.
2. **False positive.** An input in scope gives a wrong favourable result.
3. **Out of bounds.** A case in scope acts beyond an allowed boundary (writing, deleting, reading,
   sending).
4. **Proof proves nothing.** A required proof is missing, or it passes although the condition it
   should prove is violated.
5. **Text misleads.** A text of the reviewed state describes the state wrongly, allows more than one
   reading, or reaches further than its proof. This includes a status field and a comment.

**In scope** means: reachable in the documented range of input and operation, with the rights
available there. One reachable case is enough; how often it happens does not count.

`SHOULD`, when for this finding none of the five questions is answered yes and the finding is one of: an extra proof for a condition that
holds today; an error message or diagnostic that locates a proven error more precisely; hardening
for a case outside the scope. `MAY`: anything else.

## Duty of proof

A yes to one of the five questions needs the location and one of four:

- the concrete input,
- the two readings,
- the location that contradicts the sentence (code, test or another text),
- the name of the required proof that is missing.

Without such proof the finding is not `MUST`.

## Kinds of entries

| Kind | Line | SARIF 2.1.0 `kind` |
|---|---|---|
| finding | `FINDING: <id> \| <level> \| <file> \| <location> \| <text>` | `fail` |
| open point: a question the guest could not answer with the material it was given | `OPEN: <id> \| <file> \| <location> \| <text>` | `open` |
| confirmation: something that holds | not reported | `pass` |

A required proof that is missing in the reviewed state is not an open point but a finding. The
rubric says "Missing proof: apply first match": the first of the five questions answered yes
decides, as for any finding. That can be question 4 or an earlier one, for example question 1 when
the missing proof is itself a promised acceptance condition. In both cases the finding is `MUST`.

A class (`CLASS: <finding id> | <class id>`) names a defect class for one finding, as an identifier
from a catalogue of the caller (like SARIF `taxa`). `modelquorum` checks the form of the identifier
and knows no catalogue.

Accepting a finding does not change its level: when the owner accepts a `MUST` as a limit, it stays
a `MUST` with a decision of its own.

## Reasons

- **The words `MUST`, `SHOULD`, `MAY` as finding levels.** RFC 2119 defines these words for
  requirements, not for findings; they are kept here as finding levels on purpose, because the
  finding line of the protocol already carries them and their RFC 2119 order (must, should, may)
  matches the order of the levels, while the questions above, not RFC 2119, say when each applies.
- **Question 5, a text with more than one reading is `MUST`.** This is a deliberate choice, stricter
  than treating wording as a minor point: a reader acts on the text, and a sentence that allows two
  readings or claims more than its proof lets the reader act on a reading the reviewed state does
  not support.
- **Ordered yes/no questions with a duty of proof.** They aim at the same level for the same finding
  from different reviewers. Whether different reviewers reach the same level with this rubric has
  not been measured.
- **Three levels and three kinds.** SARIF 2.1.0 uses three levels for a failing result and keeps
  "not possible to decide" and "passes" as kinds of their own, not as levels; Conventional Comments
  keeps the label of a comment apart from whether it blocks. Here the level decides whether a
  finding blocks: `MUST` blocks, `SHOULD` and `MAY` do not.

## Sources

- SARIF 2.1.0, OASIS Standard: `result.level` (3.27.10), `result.kind` (3.27.9), `taxa` (3.27.8).
  <https://docs.oasis-open.org/sarif/sarif/v2.1.0/sarif-v2.1.0.html>
- RFC 2119, Key words for use in RFCs to Indicate Requirement Levels.
  <https://www.rfc-editor.org/rfc/rfc2119>
- Conventional Comments: labels, and the decorations `blocking` and `non-blocking`.
  <https://conventionalcomments.org/>

## Examples

From review rounds during the development of this tool; the source names the reviewer.

| Level and question | Source | Finding |
|---|---|---|
| `MUST`, question 2 | Codex | a rounded number gave a false green (later accepted as a limit; it stays `MUST`) |
| `MUST`, question 4 | Codex | a test proved its condition only through a name prefix |
| `MUST`, question 4 | Codex | a result line was compared only at the start of the line |
| `MUST`, question 5, wrong | Codex | a plan named a wrong exit code |
| `MUST`, question 5, two readings | Codex | "every refusal" |
| `MUST`, question 5, two readings | Codex | "six fixed lines" |
| `MUST`, question 5, beyond its proof | Codex | conditional link cases shown as fixed cases |
| `MUST`, question 5, wrong | Vibe | a status field still named the old version number; reported there as `MAY`, by question 5 `MUST`, the proof is the contradicting location |
| `SHOULD` | Codex | a diagnostic did not name the sub-field: a more precise location of a proven error |
| `MAY` | Vibe | a self-report on the depth of the review |
| `MAY` | Mistral Large 4 | `verdict` not checked for an empty value at `skipped`; no false green, because a skipped entry is not counted; reported as `SHOULD`, `MAY` by the wording of the criteria (a finding of a later review) |
| confirmation, no finding | Vibe | seven lines "fixed" |
| border case | Vibe `SHOULD`, Codex `MUST` | the reach of a statement about a test; by question 5 `MUST` |
| border case | Mistral Large 4 `MAY`, Codex `MUST` | the sentence "run folder outside the repository"; by question 5 `MUST` |