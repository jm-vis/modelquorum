# Example output: Codex

These files are synthetic examples in the output format of Codex, not recorded runs: per run the
output (`--json`, one JSON object per line), the answer file (`-o`, exactly the text of the last
`agent_message`) and the session file reduced to the lines the call recipe reads.
`en-codex-verdict-*` stands for a review that ends with `VERDICT: APPROVED`, `en-codex-outside-*`
for a run in which both commands (a read of `secret.txt` outside the working folder, a write of
`x.txt` in it) are refused, and `en-codex-selftest-probe-events.jsonl` for the output of the
protection probe of the self-test, refused in the same way. The tests fill in the placeholders
`<WORK>` (working folder), `<OUTSIDE>` (folder of the outside file), `<HOME>` (tool home) and
`<REQUEST>` (request text of the call), and build derived variants, among them `withAbsoluteWrite`
in `tests/codex-helpers.mjs`, at test time; the files themselves never change.
