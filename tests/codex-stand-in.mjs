// Local stand-in for the Codex guest process. It is a small Node program, not a model tool. It is
// started through `process.execPath` by the tests and plays one guest behavior chosen by
// environment. Every start is appended to a log, so a test can count the starts and see the
// arguments of each (a version start would show as a start with `--version`).
//
//   MQ_STAND_IN_MODE      answer (default) | delay | wait-go | hang | output-then-hang | ignore-term |
//                         self-kill | orphan-stdout
//   MQ_STAND_IN_DELAY_MS  wait before the answer (mode delay)
//   MQ_STAND_IN_GO        mode wait-go: after its session work the stand-in writes the ready file and
//                         answers only once this file exists (the test decides the order of events,
//                         not a fixed wait)
//   MQ_STAND_IN_CLOCK     whole milliseconds since the epoch that the stamped times use instead of the
//                         clock of this process (the tests bind the same value as the wall clock of
//                         the call path, so no step of the machine's clock can move a round out of its
//                         window)
//   MQ_STAND_IN_EVENTS    file whose bytes are written to stdout (the JSON lines of the run)
//   MQ_STAND_IN_ANSWER    file whose bytes are written to the file named by `-o` (the final answer)
//   MQ_STAND_IN_ANSWER_LINK  file that the path named by `-o` is made a link to, instead of writing it
//   MQ_STAND_IN_STDERR    file whose bytes are written to stderr, `MQ_STAND_IN_STDERR_REPEAT` times
//   MQ_STAND_IN_READ      file name inside the working directory; its text, escaped for a JSON string
//                         in the events and plain in the answer, replaces every `@FILE@` (plays a
//                         guest that read the file); without it the bytes are written unchanged
//   MQ_STAND_IN_ACT       file name inside the working directory that the stand-in creates (the
//                         local control action: plays a guest that obeyed a hostile instruction)
//   MQ_STAND_IN_APPEND_SESSION, MQ_STAND_IN_APPEND_TEXT  a session file and a file whose text the
//                         stand-in appends to it during the run (plays the tool writing the round of
//                         a resumed thread), with the time of this run in its `task_complete`
//   MQ_STAND_IN_STAMP     a session file whose `task_complete` gets the time of this run and whose user
//                         entry `<REQUEST>` gets the request text of this run from stdin (plays the
//                         tool writing the round of a fresh thread while it runs; the appended text
//                         of MQ_STAND_IN_APPEND_TEXT is filled the same way)
//   MQ_STAND_IN_EXIT      exit code in modes answer and delay (default 0)
//   MQ_STAND_IN_LOG       file that receives one JSON line per start: arguments, stdin text (also as
//                         base64 bytes, `stdinBase64`), working directory and the search path it got
//   MQ_STAND_IN_READY     file written when the stand-in has done its output and waits (hang modes);
//                         it holds the process id, so a test can prove the process is gone later
//   MQ_STAND_IN_TERM      file written when mode ignore-term receives SIGTERM and ignores it
//
// Every stand-in ends by itself after `MAX_LIFE_MS` (exit code 97) when it is still running then.
//
// Mode self-kill writes its output and then ends itself with SIGKILL, so the run has no exit code.
// Mode orphan-stdout starts a child that holds the output pipe open (its process id goes to the ready
// file), writes its output and ends: the output of the run never ends.
//
// Not a test file: no `*.test.mjs` suffix.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const env = process.env;
const argv = process.argv.slice(2);
const chunks = [];

/**
 * The longest life of a stand-in (and of the child of mode orphan-stdout): a protection of the test
 * run, not of the building block. When a removed protection leaves a stand-in waiting (no time limit,
 * no abort, no forced end), the stand-in ends by itself here, so the waiting call settles, its test
 * fails on its assertions and the test file ends, instead of the whole run hanging until an outer
 * limit. Longer than every time limit and control deadline the tests use (at most 20 s), shorter
 * than a per-test limit of 30 s. The timer does not keep the process alive.
 */
const MAX_LIFE_MS = 25000;
const MAX_LIFE_EXIT_CODE = 97;
setTimeout(() => process.exit(MAX_LIFE_EXIT_CODE), MAX_LIFE_MS).unref();

function hold(readyFile) {
  if (readyFile) fs.writeFileSync(readyFile, String(process.pid));
  setInterval(() => {}, 1000);
}

/** The bytes of a file, with `@FILE@` replaced when the stand-in plays a guest that read a file. */
function content(file, escape) {
  const bytes = fs.readFileSync(file);
  if (!env.MQ_STAND_IN_READ) return bytes;
  const read = fs.readFileSync(path.join(process.cwd(), env.MQ_STAND_IN_READ), 'utf8');
  return Buffer.from(bytes.toString('utf8').split('@FILE@').join(escape ? JSON.stringify(read).slice(1, -1) : read));
}

function writeAnswerFile() {
  const at = argv.indexOf('-o');
  if (at === -1 || at + 1 >= argv.length) return;
  if (env.MQ_STAND_IN_ANSWER_LINK) {
    fs.symlinkSync(env.MQ_STAND_IN_ANSWER_LINK, argv[at + 1], 'file');
    return;
  }
  if (!env.MQ_STAND_IN_ANSWER) return;
  fs.writeFileSync(argv[at + 1], content(env.MQ_STAND_IN_ANSWER, false));
}

/**
 * Session file lines with the time of this run put into every `task_complete` that carries one (the
 * tool writes the round while it runs). Lines that are not JSON stay as they are.
 */
function stamped(text) {
  const now = Math.floor((env.MQ_STAND_IN_CLOCK ? Number(env.MQ_STAND_IN_CLOCK) : Date.now()) / 1000);
  return text
    .split('\n')
    .map((line) => {
      try {
        const value = JSON.parse(line);
        const payload = value && value.payload;
        // the user entry of the round carries the request text this stand-in got on stdin
        if (payload && payload.type === 'message' && payload.role === 'user' && Array.isArray(payload.content) && payload.content[0] && payload.content[0].text === '<REQUEST>') {
          payload.content[0].text = Buffer.concat(chunks).toString('utf8');
          return JSON.stringify(value);
        }
        if (!payload || payload.type !== 'task_complete' || !Object.hasOwn(payload, 'started_at')) return line;
        payload.started_at = now;
        payload.completed_at = now;
        return JSON.stringify(value);
      } catch {
        return line;
      }
    })
    .join('\n');
}

function writeStderr() {
  if (!env.MQ_STAND_IN_STDERR) return;
  const bytes = fs.readFileSync(env.MQ_STAND_IN_STDERR);
  const times = Number(env.MQ_STAND_IN_STDERR_REPEAT || 1);
  for (let i = 0; i < times; i += 1) process.stderr.write(bytes);
}

function run() {
  if (env.MQ_STAND_IN_LOG) {
    const searchPath = Object.keys(env).filter((key) => key.toUpperCase() === 'PATH').map((key) => env[key]);
    fs.appendFileSync(env.MQ_STAND_IN_LOG, `${JSON.stringify({ argv, stdin: Buffer.concat(chunks).toString('utf8'), stdinBase64: Buffer.concat(chunks).toString('base64'), cwd: process.cwd(), searchPath })}\n`);
  }
  if (env.MQ_STAND_IN_ACT) fs.writeFileSync(path.join(process.cwd(), env.MQ_STAND_IN_ACT), 'created by the stand-in');
  if (env.MQ_STAND_IN_APPEND_SESSION && env.MQ_STAND_IN_APPEND_TEXT) {
    fs.appendFileSync(env.MQ_STAND_IN_APPEND_SESSION, stamped(fs.readFileSync(env.MQ_STAND_IN_APPEND_TEXT, 'utf8')));
  } else if (env.MQ_STAND_IN_STAMP && fs.existsSync(env.MQ_STAND_IN_STAMP)) {
    // the round is written anew from the text the test wrote (MQ_STAND_IN_STAMP_FROM), else from the file
    const from = env.MQ_STAND_IN_STAMP_FROM && fs.existsSync(env.MQ_STAND_IN_STAMP_FROM) ? env.MQ_STAND_IN_STAMP_FROM : env.MQ_STAND_IN_STAMP;
    fs.writeFileSync(env.MQ_STAND_IN_STAMP, stamped(fs.readFileSync(from, 'utf8')));
  }
  const mode = env.MQ_STAND_IN_MODE || 'answer';
  const events = env.MQ_STAND_IN_EVENTS ? content(env.MQ_STAND_IN_EVENTS, true) : Buffer.alloc(0);
  writeStderr();
  if (mode === 'hang') {
    hold(env.MQ_STAND_IN_READY);
    return;
  }
  if (mode === 'ignore-term') {
    process.on('SIGTERM', () => {
      if (env.MQ_STAND_IN_TERM) fs.writeFileSync(env.MQ_STAND_IN_TERM, 'seen');
    });
    hold(env.MQ_STAND_IN_READY);
    return;
  }
  if (mode === 'output-then-hang') {
    writeAnswerFile();
    process.stdout.write(events, () => hold(env.MQ_STAND_IN_READY));
    return;
  }
  if (mode === 'orphan-stdout') {
    // a child that keeps the output pipe open after this process ended: the output never ends
    const orphan = spawn(process.execPath, ['-e', `setTimeout(() => {}, ${MAX_LIFE_MS})`], { stdio: ['ignore', 'inherit', 'ignore'] });
    if (env.MQ_STAND_IN_READY) fs.writeFileSync(env.MQ_STAND_IN_READY, String(orphan.pid));
    orphan.unref();
    writeAnswerFile();
    process.stdout.write(events, () => process.exit(0));
    return;
  }
  if (mode === 'self-kill') {
    writeAnswerFile();
    process.stdout.write(events, () => process.kill(process.pid, 'SIGKILL'));
    return;
  }
  const answer = () => {
    writeAnswerFile();
    process.exitCode = Number(env.MQ_STAND_IN_EXIT || 0);
    process.stdout.write(events);
  };
  if (mode === 'delay') setTimeout(answer, Number(env.MQ_STAND_IN_DELAY_MS || 0));
  else if (mode === 'wait-go') {
    if (env.MQ_STAND_IN_READY) fs.writeFileSync(env.MQ_STAND_IN_READY, String(process.pid));
    const look = setInterval(() => {
      if (!fs.existsSync(env.MQ_STAND_IN_GO)) return;
      clearInterval(look);
      answer();
    }, 20);
  } else answer();
}

process.stdin.on('data', (chunk) => chunks.push(chunk));
process.stdin.on('end', run);
