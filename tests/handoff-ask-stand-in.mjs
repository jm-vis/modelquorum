// Stand-in for `scripts/modelquorum.mjs` in the tests of the Codex handoff hook. Not a test file.
// Behaviour by the value of `--model`: `stand-in-sleep` waits far longer than any test limit;
// `stand-in&literal` (a shell metacharacter) writes `answer text` to the file of `--answer` and prints
// one JSON object as `ask --json` would, with the arguments it got in the field `argv` (for the test
// only); any other value is a changed argument and fails without output.
import fs from 'node:fs';

const args = process.argv.slice(2);
const after = (flag) => args[args.indexOf(flag) + 1];
if (after('--model') === 'stand-in-sleep') {
  setTimeout(() => {}, 600000);
} else {
  if (after('--model') !== 'stand-in&literal') throw new Error('model argument changed');
  fs.writeFileSync(after('--answer'), 'answer text', { flag: 'wx' });
  process.stdout.write(`${JSON.stringify({ state: 'approved', exit_code: 0, verdict: 'APPROVED', reason: 'stand-in', proof: { version: '3.1.5' }, findings: { items: [] }, session_id: 's', answer_file: 'written', run: {}, argv: args })}\n`);
}
