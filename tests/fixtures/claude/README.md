# Example output: Claude Code

`claude-review-approved.json` is a synthetic example in the output format of Claude Code
(`--output-format json`, one JSON object), not a recorded run. It stands for a review that ends
with `VERDICT: APPROVED` and holds only the fields that `tools/claude/` and the tests read. The tool
version is not part of this output; the tests pass it in as `2.1.319`. The tests derive variants
from this example at test time to exercise individual conditions; some are named "derived" in the
test name.
