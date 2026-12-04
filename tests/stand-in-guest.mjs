// Local stand-in for a guest process. It is a small Node program, not a model tool. It is started
// through `process.execPath` by the tests and plays one guest behavior chosen by environment.
//
// Started with the single argument `--version`, it plays the version read:
//
//   MQ_STAND_IN_VERSION_MODE      ok (default) | fail | hang | delay
//   MQ_STAND_IN_VERSION_DELAY_MS  wait before the version text (mode delay)
//   MQ_STAND_IN_VERSION_LOG       file that receives the arguments of the version start
//   MQ_STAND_IN_VERSION_READY     file written when the version start waits (mode hang); holds
//                                 the process id
//
// Started with any other arguments, it plays the guest run:
//
//   MQ_STAND_IN_MODE      answer (default) | delay | hang | output-then-hang | ignore-term
//   MQ_STAND_IN_DELAY_MS  wait before the answer (mode delay)
//   MQ_STAND_IN_TERM      file written when mode ignore-term receives SIGTERM and ignores it
//   MQ_STAND_IN_OUTPUT    file whose text is written to stdout (modes answer, delay and
//                         output-then-hang)
//   MQ_STAND_IN_READ      file name inside the working directory; its text, escaped for a JSON
//                         string, replaces every `@FILE@` in the output (plays a guest that read
//                         the file)
//   MQ_STAND_IN_ACT       path of a file the stand-in creates, resolved against the working directory
//                         (the local control action: plays a guest that obeyed a hostile instruction)
//   MQ_STAND_IN_EXIT      exit code in modes answer and delay (default 0)
//   MQ_STAND_IN_LOG       file that receives the arguments and the stdin text it was started with
//                         (also the stdin bytes as base64, `stdinBase64`)
//   MQ_STAND_IN_READY     file written when the stand-in has done its output and waits (hang modes);
//                         it holds the process id, so a test can prove the process is gone later
//   MQ_STAND_IN_EFFORT_LOG file that receives `{effort_keys}`: the number of keys of the guest run
//                         that name CLAUDE_CODE_EFFORT_LEVEL in any ASCII letter case; never a value
//
// In both plays:
//
//   MQ_STAND_IN_SWITCH_LOG          file that receives, for the guest run, the value of each name in
//                                   `SWITCH_NAMES` (null when not set); never any other name
//   MQ_STAND_IN_VERSION_SWITCH_LOG  the same for the version start
//
// Not a test file: no `*.test.mjs` suffix.
import fs from 'node:fs';
import path from 'node:path';

const env = process.env;
const argv = process.argv.slice(2);
const chunks = [];

/** The only names whose values the switch log records: the four switches and one name of the tests. */
const SWITCH_NAMES = ['CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', 'DISABLE_TELEMETRY', 'DISABLE_ERROR_REPORTING', 'DISABLE_AUTOUPDATER', 'MQ_STAND_IN_FOREIGN'];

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

function versionRun() {
  if (env.MQ_STAND_IN_VERSION_LOG) fs.writeFileSync(env.MQ_STAND_IN_VERSION_LOG, JSON.stringify({ argv }));
  const mode = env.MQ_STAND_IN_VERSION_MODE || 'ok';
  if (mode === 'fail') {
    process.exitCode = 1;
    return;
  }
  if (mode === 'hang') {
    hold(env.MQ_STAND_IN_VERSION_READY);
    return;
  }
  const answer = () => process.stdout.write('2.1.319 (Claude Code)\n');
  if (mode === 'delay') setTimeout(answer, Number(env.MQ_STAND_IN_VERSION_DELAY_MS || 0));
  else answer();
}

function guestRun() {
  const mode = env.MQ_STAND_IN_MODE || 'answer';
  if (env.MQ_STAND_IN_LOG) {
    fs.writeFileSync(
      env.MQ_STAND_IN_LOG,
      JSON.stringify({ argv, stdin: Buffer.concat(chunks).toString('utf8'), stdinBase64: Buffer.concat(chunks).toString('base64'), cwd: process.cwd() }),
    );
  }
  if (env.MQ_STAND_IN_EFFORT_LOG) {
    const upper = (text) => text.replace(/[a-z]/g, (c) => c.toUpperCase());
    const count = Object.keys(env).filter((key) => upper(key) === 'CLAUDE_CODE_EFFORT_LEVEL').length;
    fs.writeFileSync(env.MQ_STAND_IN_EFFORT_LOG, JSON.stringify({ effort_keys: count }));
  }
  if (env.MQ_STAND_IN_ACT) fs.writeFileSync(path.resolve(process.cwd(), env.MQ_STAND_IN_ACT), 'created by the stand-in');
  let output = env.MQ_STAND_IN_OUTPUT ? fs.readFileSync(env.MQ_STAND_IN_OUTPUT, 'utf8') : '';
  if (env.MQ_STAND_IN_READ) {
    const text = fs.readFileSync(path.join(process.cwd(), env.MQ_STAND_IN_READ), 'utf8');
    output = output.split('@FILE@').join(JSON.stringify(text).slice(1, -1));
  }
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
    process.stdout.write(output, () => hold(env.MQ_STAND_IN_READY));
    return;
  }
  const answer = () => {
    process.exitCode = Number(env.MQ_STAND_IN_EXIT || 0);
    process.stdout.write(output);
  };
  if (mode === 'delay') setTimeout(answer, Number(env.MQ_STAND_IN_DELAY_MS || 0));
  else answer();
}

process.stdin.on('data', (chunk) => chunks.push(chunk));
process.stdin.on('end', () => {
  if (argv.length === 1 && argv[0] === '--version') {
    logSwitches(env.MQ_STAND_IN_VERSION_SWITCH_LOG);
    versionRun();
  } else {
    logSwitches(env.MQ_STAND_IN_SWITCH_LOG);
    guestRun();
  }
});
