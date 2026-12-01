// Local stand-in for Claude Code guests of several panel seats at once. It is a small Node program,
// not a model tool, started through `process.execPath` by the shared Claude call path. Each start
// finds its seat by the value of `--model` in its arguments (every seat of a test has a model of its
// own), so seats of the same tool get their own behavior and their own records.
//
//   MQ_PANEL_DIR   folder of the test; for the model <m>:
//     <m>.output.json   text written to stdout (the result JSON of the run)
//     <m>.exit          optional exit code (default 0)
//     <m>.started       written by the stand-in at its start (holds the process id)
//     <m>.ended         written directly before the stand-in writes its output
//     <m>.log.json      the arguments, the stdin text and the working folder of the start, and
//                       `others_open`: the models whose start was seen and whose end was not, at the
//                       moment of this start
//     barrier.json      optional list of models: before its output, the stand-in waits until the
//                       start file of every listed model exists (readiness, not a sleep); it gives up
//                       after `MQ_PANEL_BARRIER_MS` (default 20000) and then exits with code 3
//                       without output
//     <m>.wait-ended    optional model name: before its output, the stand-in waits until that model
//                       has ended (sets the order in which the seats end); same deadline
//     copy-into.json   optional `{model, target, remove}`: while the stand-in of `model` runs, after
//                       the barrier, it writes its own output into the file `target` (plays an
//                       intermediate copy of an answer); with `remove` true it removes the copy again
//                       after the checkpoint, before its output, so the copy is gone before its block
//                       returns. It records in <m>.copy.json `open_at_copy` and `open_at_removal`: the
//                       models whose start was seen and whose end was not, at each of the two moments
//     checkpoint.json  optional: present, each stand-in, after the barrier and the copy, writes
//                       <m>.checkpoint and waits until <m>.checkpoint-ack exists (written by the test
//                       after it has read the workspace root; readiness, not a sleep); same deadline
//
// The steps of a start, in this order: the start records, the barrier, the copy, the checkpoint, the
// removal of the copy, the wait for the end of another model, the output.
//
// Started with the single argument `--version`, it prints a version text.
//
// Not a test file: no `*.test.mjs` suffix.
import fs from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
const dir = process.env.MQ_PANEL_DIR;
const chunks = [];

const at = (name) => path.join(dir, name);
const readText = (name) => (fs.existsSync(at(name)) ? fs.readFileSync(at(name), 'utf8') : undefined);

/** The models whose start was seen and whose end was not, other than `model`. */
const openOthers = (model) => fs
  .readdirSync(dir)
  .filter((name) => name.endsWith('.started'))
  .map((name) => name.slice(0, -'.started'.length))
  .filter((other) => other !== model && !fs.existsSync(at(`${other}.ended`)));

async function guestRun() {
  const index = argv.indexOf('--model');
  const model = index === -1 ? '' : argv[index + 1];
  const othersOpen = openOthers(model);
  fs.writeFileSync(at(`${model}.started`), String(process.pid));
  fs.writeFileSync(at(`${model}.log.json`), JSON.stringify({ argv, stdin: Buffer.concat(chunks).toString('utf8'), cwd: process.cwd(), others_open: othersOpen }));
  const output = readText(`${model}.output.json`) ?? '';
  const deadline = Date.now() + Number(process.env.MQ_PANEL_BARRIER_MS || 20000);
  // Waits until `ready()` is true, polling; false when the deadline passed first.
  const until = async (ready) => {
    while (!ready()) {
      if (Date.now() > deadline) return false;
      await new Promise((resolve) => { setTimeout(resolve, 10); });
    }
    return true;
  };
  const giveUp = () => {
    process.exitCode = 3;
  };

  const barrier = readText('barrier.json');
  const waitFor = barrier === undefined ? [] : JSON.parse(barrier);
  if (!(await until(() => waitFor.every((other) => fs.existsSync(at(`${other}.started`)))))) return giveUp();

  const copyText = readText('copy-into.json');
  const copy = copyText === undefined ? undefined : JSON.parse(copyText);
  const copies = copy !== undefined && copy.model === model;
  const copyRecord = {};
  if (copies) {
    fs.writeFileSync(copy.target, output);
    copyRecord.open_at_copy = openOthers(model);
  }

  if (readText('checkpoint.json') !== undefined) {
    fs.writeFileSync(at(`${model}.checkpoint`), 'checkpoint');
    if (!(await until(() => fs.existsSync(at(`${model}.checkpoint-ack`))))) return giveUp();
  }

  if (copies && copy.remove === true) {
    fs.rmSync(copy.target);
    copyRecord.open_at_removal = openOthers(model);
  }
  if (copies) fs.writeFileSync(at(`${model}.copy.json`), JSON.stringify(copyRecord));

  const endedFirst = readText(`${model}.wait-ended`);
  if (endedFirst !== undefined && !(await until(() => fs.existsSync(at(`${endedFirst}.ended`))))) return giveUp();

  fs.writeFileSync(at(`${model}.ended`), 'ended');
  process.exitCode = Number(readText(`${model}.exit`) ?? 0);
  process.stdout.write(output);
  return undefined;
}

process.stdin.on('data', (chunk) => chunks.push(chunk));
process.stdin.on('end', () => {
  if (argv.length === 1 && argv[0] === '--version') process.stdout.write('2.1.319 (Claude Code)\n');
  else guestRun();
});
