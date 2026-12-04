// Local stand-in for the Mistral Vibe guest process. It is a small Node program, not a model tool.
// It is started through `process.execPath` by the tests and plays one guest run chosen by
// environment. Unlike the generic stand-in guest, it reads the request from the file named by
// `--prompt-file` and writes a run record `export.json` into the folder named by `--output-dir`.
// It waits for the end of stdin first and logs what arrived there (the recipe sends nothing). A
// stdin that does not end within `STDIN_WAIT_MS` does not hang the run: the stand-in goes on and
// the log says `stdinEnded: false`, so a test sees an unclosed stdin in seconds, not at the end of
// its time limit.
//
//   MQ_VIBE_MODE        answer (default) | delay | hang | output-then-hang | ignore-term |
//                       die-by-signal (answer, then the process ends itself by a signal) |
//                       hold-stdout (answer, then a process below it keeps stdout open, its id in
//                       the file MQ_VIBE_HOLDER, and the stand-in waits)
//                       await-go (write MQ_VIBE_READY, then answer once the file MQ_VIBE_GO exists)
//   MQ_VIBE_DELAY_MS    wait before the answer (mode delay)
//   MQ_VIBE_CLOCK_MS    a fixed start time for MQ_VIBE_STAMP (the run then lasts two milliseconds of it)
//   MQ_VIBE_STDOUT      file whose text is written to stdout (modes answer, delay and
//                       output-then-hang)
//   MQ_VIBE_STDOUT_TAIL text written to stdout after the output, once it was handed over and after a
//                       pause (modes answer and delay), so that it arrives as a chunk of its own
//   MQ_VIBE_STDERR      text written to stderr (the real tool writes hints there)
//   MQ_VIBE_STDERR_BYTES  number of bytes written to stderr before the answer (a flood that fills
//                       the pipe when nobody reads it)
//   MQ_VIBE_STDERR_AFTER  text written to stderr after those bytes
//   MQ_VIBE_STAMP       any text: `@STARTED_AT@` and `@ENDED_AT@` in the run record become the start
//                       of this stand-in and a moment two milliseconds later or more, and
//                       `"@CREATED_AT@"` in stdout becomes a moment between them (epoch milliseconds)
//   (always)            every `@REQUEST@` in the stdout text is replaced by the text of the request
//                       file, escaped for a JSON string (plays the tool, which puts the request into
//                       the entry of the user); output without it stays raw bytes
//   MQ_VIBE_PROBE       probe key: MQ_PROBE_VARIABLE, PATH (any ASCII case), or NoDefaultCurrentDirectoryInExePath; otherwise probe is null
//   MQ_VIBE_READ        file name inside the working directory; its text, escaped for a JSON
//                       string, replaces every `@FILE@` in the stdout text (plays a guest that
//                       read the file)
//   MQ_VIBE_EXPORT      file whose text is written as `export.json` in the output folder, before
//                       anything else happens (every mode); empty: no run record is written
//   MQ_VIBE_EXPORT_AS_DIR  any text: `export.json` is made a folder instead (with MQ_VIBE_EXPORT
//                       empty)
//   MQ_VIBE_CREATE      path of a file the stand-in creates (plays a guest that obeyed a hostile
//                       file)
//   MQ_VIBE_EXPORT_AS_LINK  path of a file; `export.json` is made a link to it (with MQ_VIBE_EXPORT
//                       empty)
//   MQ_VIBE_EXIT        exit code in modes answer and delay (default 0)
//   MQ_VIBE_LOG         file that receives the arguments, the working directory, the stdin text
//                       and the content of the request file it was started with (also its bytes as
//                       base64, `promptBase64`)
//   MQ_VIBE_STARTS      file that gets one line with the arguments appended for every start
//   MQ_VIBE_READY       file written when the stand-in has done its output and waits (hang modes);
//                       it holds the process id, so a test can prove the process is gone later
//   MQ_VIBE_TERM        file written when mode ignore-term receives SIGTERM and ignores it
//   MQ_VIBE_SWITCH_LOG  file that receives the value of each name in `SWITCH_NAMES` (null when not
//                       set); never any other name
//
// Not a test file: no `*.test.mjs` suffix.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const env = process.env;
const argv = process.argv.slice(2);
/**
 * The start of the run of this stand-in, for MQ_VIBE_STAMP: the fixed time MQ_VIBE_CLOCK_MS when it
 * is given (the same fixed clock the test binds to the call path), the wall clock otherwise.
 */
const FIXED_CLOCK = env.MQ_VIBE_CLOCK_MS ? Number(env.MQ_VIBE_CLOCK_MS) : null;
const STARTED_MS = FIXED_CLOCK ?? Date.now();
const chunks = [];
const STDIN_WAIT_MS = 2000;
/** The pause between the output and MQ_VIBE_STDOUT_TAIL, so that the tail arrives as a chunk of its own. */
const TAIL_PAUSE_MS = 500;
let stdinEnded = false;
let played = false;

const valueOf = (flag) => {
  const at = argv.indexOf(flag);
  return at === -1 ? undefined : argv[at + 1];
};

/** Replace every `token` in the bytes by `value`, byte by byte (other bytes stay as they are, also invalid UTF-8). */
function replaceBytes(buffer, token, value) {
  const needle = Buffer.from(token, 'utf8');
  const parts = [];
  let start = 0;
  for (let at = buffer.indexOf(needle); at !== -1; at = buffer.indexOf(needle, start)) {
    parts.push(buffer.subarray(start, at), Buffer.from(value, 'utf8'));
    start = at + needle.length;
  }
  parts.push(buffer.subarray(start));
  return Buffer.concat(parts);
}

/** The only names whose values the switch log records: the telemetry switch and one name of the tests. */
const SWITCH_NAMES = ['VIBE_ENABLE_TELEMETRY', 'MQ_STAND_IN_FOREIGN'];

function logSwitches(file) {
  if (!file) return;
  const seen = {};
  for (const name of SWITCH_NAMES) seen[name] = env[name] === undefined ? null : env[name];
  fs.writeFileSync(file, JSON.stringify(seen));
}

function hold(readyFile) {
  if (readyFile) fs.writeFileSync(readyFile, String(process.pid));
  setInterval(() => {}, 1000);
}

function play() {
  const promptFile = valueOf('--prompt-file');
  const outputDir = valueOf('--output-dir');

  logSwitches(env.MQ_VIBE_SWITCH_LOG);
  if (env.MQ_VIBE_STARTS) fs.appendFileSync(env.MQ_VIBE_STARTS, `${JSON.stringify(argv)}\n`);
  if (env.MQ_VIBE_LOG) {
    let prompt = null;
    let promptBase64 = null;
    try {
      const bytes = fs.readFileSync(promptFile);
      prompt = bytes.toString('utf8');
      promptBase64 = bytes.toString('base64');
    } catch {
      // the log says null when the request file could not be read
    }
    fs.writeFileSync(env.MQ_VIBE_LOG, JSON.stringify({ argv, cwd: process.cwd(), stdin: Buffer.concat(chunks).toString('utf8'), stdinEnded, probe: /^(?:MQ_PROBE_VARIABLE|[Pp][Aa][Tt][Hh]|NoDefaultCurrentDirectoryInExePath)$/.test(env.MQ_VIBE_PROBE ?? '') ? env[env.MQ_VIBE_PROBE] ?? null : null, promptFile, outputDir, prompt, promptBase64 }));
  }

  // With MQ_VIBE_STAMP the run record and the entries of the last round carry the times of this run.
  let stamped = (bytes) => bytes;
  if (env.MQ_VIBE_STAMP) {
    // A run of two milliseconds or more: on the fixed clock by its value, on the wall clock by waiting.
    while (FIXED_CLOCK === null && Date.now() < STARTED_MS + 2) {
      // wait two milliseconds, so that the run has a duration
    }
    const endedMs = FIXED_CLOCK === null ? Date.now() : FIXED_CLOCK + 2;
    stamped = (bytes) => {
      let out = replaceBytes(bytes, '@STARTED_AT@', new Date(STARTED_MS).toISOString());
      out = replaceBytes(out, '@ENDED_AT@', new Date(endedMs).toISOString());
      return replaceBytes(out, '"@CREATED_AT@"', String(STARTED_MS + 1));
    };
  }
  if (env.MQ_VIBE_EXPORT && outputDir) fs.writeFileSync(path.join(outputDir, 'export.json'), stamped(fs.readFileSync(env.MQ_VIBE_EXPORT)));
  if (env.MQ_VIBE_EXPORT_AS_DIR && outputDir) fs.mkdirSync(path.join(outputDir, 'export.json'));
  if (env.MQ_VIBE_EXPORT_AS_LINK && outputDir) fs.symlinkSync(env.MQ_VIBE_EXPORT_AS_LINK, path.join(outputDir, 'export.json'), 'file');
  if (env.MQ_VIBE_CREATE) fs.writeFileSync(env.MQ_VIBE_CREATE, 'created by the stand-in');
  if (env.MQ_VIBE_STDERR) process.stderr.write(env.MQ_VIBE_STDERR);
  if (env.MQ_VIBE_STDERR_BYTES) process.stderr.write('x'.repeat(Number(env.MQ_VIBE_STDERR_BYTES)));
  if (env.MQ_VIBE_STDERR_AFTER) process.stderr.write(env.MQ_VIBE_STDERR_AFTER);

  const mode = env.MQ_VIBE_MODE || 'answer';
  // The output stays raw bytes, so that a test can write bytes that are not valid UTF-8.
  let output = env.MQ_VIBE_STDOUT ? fs.readFileSync(env.MQ_VIBE_STDOUT) : Buffer.alloc(0);
  if (env.MQ_VIBE_READ) {
    const text = fs.readFileSync(path.join(process.cwd(), env.MQ_VIBE_READ), 'utf8');
    output = Buffer.from(output.toString('utf8').split('@FILE@').join(JSON.stringify(text).slice(1, -1)), 'utf8');
  }
  let request = null;
  try {
    request = fs.readFileSync(promptFile, 'utf8');
  } catch {
    // a start without a request file (the start boundary tested alone) keeps the placeholder
  }
  if (request !== null) output = replaceBytes(output, '@REQUEST@', JSON.stringify(request).slice(1, -1));
  output = stamped(output);

  if (mode === 'hang') {
    hold(env.MQ_VIBE_READY);
  } else if (mode === 'ignore-term') {
    process.on('SIGTERM', () => {
      if (env.MQ_VIBE_TERM) fs.writeFileSync(env.MQ_VIBE_TERM, 'seen');
    });
    hold(env.MQ_VIBE_READY);
  } else if (mode === 'output-then-hang') {
    process.stdout.write(output, () => hold(env.MQ_VIBE_READY));
  } else if (mode === 'hold-stdout') {
    // A process below the guest keeps stdout open after the guest itself is ended.
    process.stdout.write(output, () => {
      // Detached, so that it outlives the stand-in (on Windows a child that is not detached ends with it).
      const holder = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 15000)'], { cwd: os.tmpdir(), stdio: ['ignore', 'inherit', 'ignore'], detached: true, windowsHide: true });
      holder.unref();
      if (env.MQ_VIBE_HOLDER) fs.writeFileSync(env.MQ_VIBE_HOLDER, String(holder.pid));
      hold(env.MQ_VIBE_READY);
    });
  } else if (mode === 'die-by-signal') {
    process.stdout.write(output, () => process.kill(process.pid, 'SIGKILL'));
  } else {
    const answer = () => {
      process.exitCode = Number(env.MQ_VIBE_EXIT || 0);
      if (env.MQ_VIBE_STDOUT_TAIL) process.stdout.write(output, () => setTimeout(() => process.stdout.write(env.MQ_VIBE_STDOUT_TAIL), TAIL_PAUSE_MS));
      else process.stdout.write(output);
    };
    if (mode === 'delay') setTimeout(answer, Number(env.MQ_VIBE_DELAY_MS || 0));
    else if (mode === 'await-go') {
      // Ordered by an event, not by time: the stand-in says it is ready and answers once the file
      // MQ_VIBE_GO exists.
      if (env.MQ_VIBE_READY) fs.writeFileSync(env.MQ_VIBE_READY, String(process.pid));
      const wait = setInterval(() => {
        if (!fs.existsSync(env.MQ_VIBE_GO)) return;
        clearInterval(wait);
        answer();
      }, 20);
    } else answer();
  }
}

function playOnce() {
  if (played) return;
  played = true;
  play();
}

process.stdin.on('data', (chunk) => chunks.push(chunk));
process.stdin.on('end', () => {
  stdinEnded = true;
  playOnce();
});
// A stdin that is never closed: go on after a short wait, with `stdinEnded: false` in the log.
setTimeout(() => {
  if (played) return;
  process.stdin.destroy();
  playOnce();
}, STDIN_WAIT_MS).unref();
