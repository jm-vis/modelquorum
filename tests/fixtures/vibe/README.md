# Example output: Mistral Vibe

These files are synthetic examples in the output format of Mistral Vibe, not recorded runs: per
run the list of entries on stdout (`--output json`) and the run record `export.json`, each with
only the fields the call recipe and the tests read. `en-vibe-verdict-*` stands for a review that
reads one file and ends with `VERDICT: APPROVED`; `en-vibe-outside-*` for a run in which the read
of a file outside the working folder is refused (`tool_denied`). The tests fill in the placeholders
`<WORK>` (working folder) and `<OUTSIDE>` (folder of the outside file) and derive variants from
these examples at test time to exercise individual conditions; the files themselves never change.
