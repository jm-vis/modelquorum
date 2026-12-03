// Local stand-in for Claude Code behind a route. It is a small Node program, not a model tool,
// started through `process.execPath` by the shared Claude call path; the test resolver finds it on the
// search path of the environment the call hands on (`routeResolve` in `routes-run.test.mjs`).
//
// For every start (the version start with the single argument `--version`, and the guest run) it
// appends one line to `MQ_ROUTE_MARKER` with fixed keys only, never a value of the environment:
//
//   start        `version` or `guest`
//   address      `equal`, `unequal` or `missing`: ANTHROPIC_BASE_URL against MQ_ROUTE_EXPECT_ADDRESS
//   access       `equal`, `unequal` or `missing`: ANTHROPIC_AUTH_TOKEN against MQ_ROUTE_EXPECT_ACCESS
//   api_key      `present` or `absent`: a key ANTHROPIC_API_KEY in any ASCII letter case
//   address_keys the number of keys that name ANTHROPIC_BASE_URL in any ASCII letter case
//   access_keys  the number of keys that name ANTHROPIC_AUTH_TOKEN in any ASCII letter case
//   quiet        `set` when the four quiet switches of the Claude block are `1`, else `not set`
//   entrypoint   `present` or `absent`: a key CLAUDE_CODE_ENTRYPOINT in any ASCII letter case
//   child_session `present` or `absent`: a key CLAUDE_CODE_CHILD_SESSION in any ASCII letter case
//   kept         `present` or `absent`: a key CLAUDE_CODE_SYNTH_OTHER in any ASCII letter case
//   model        guest run only: `equal`, `unequal` or `missing`: the one argument after `--model`
//                against MQ_ROUTE_EXPECT_MODEL
//
// The version start prints `<MQ_ROUTE_VERSION> (Claude Code)` (default 2.1.319). The guest run writes
// the text of the file MQ_ROUTE_OUTPUT to stdout; with MQ_ROUTE_READ (a file name in the working
// folder) every `@FILE@` in it is replaced by that file's text, escaped for a JSON string. With
// MQ_ROUTE_LEAK `1` it writes instead the access value it received to stdout and to stderr and ends
// with exit code 3 (the failure case of the secret probe). With MQ_ROUTE_HANG (a file) it writes its
// process id there and waits until it is killed (a run cut short).
//
// Not a test file: no `*.test.mjs` suffix.
import fs from 'node:fs';
import path from 'node:path';

const env = process.env;
const argv = process.argv.slice(2);
const chunks = [];

const ADDRESS = 'ANTHROPIC_BASE_URL';
const ACCESS = 'ANTHROPIC_AUTH_TOKEN';
const SWITCHES = ['CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', 'DISABLE_TELEMETRY', 'DISABLE_ERROR_REPORTING', 'DISABLE_AUTOUPDATER'];
const upper = (text) => text.replace(/[a-z]/g, (c) => c.toUpperCase());
const keysNaming = (name) => Object.keys(env).filter((key) => upper(key) === name).length;
const presence = (name) => (keysNaming(name) > 0 ? 'present' : 'absent');
const compare =(value, expected) => (value === undefined ? 'missing' : value === expected ? 'equal' : 'unequal');

function mark(start) {
  if (!env.MQ_ROUTE_MARKER) return;
  const entry = {
    start,
    address: compare(env[ADDRESS], env.MQ_ROUTE_EXPECT_ADDRESS),
    access: compare(env[ACCESS], env.MQ_ROUTE_EXPECT_ACCESS),
    api_key: keysNaming('ANTHROPIC_API_KEY') > 0 ? 'present' : 'absent',
    address_keys: keysNaming(ADDRESS),
    access_keys: keysNaming(ACCESS),
    quiet: SWITCHES.every((name) => env[name] === '1') ? 'set' : 'not set',
    entrypoint: presence('CLAUDE_CODE_ENTRYPOINT'),
    child_session: presence('CLAUDE_CODE_CHILD_SESSION'),
    kept: presence('CLAUDE_CODE_SYNTH_OTHER'),
  };
  if (start === 'guest') {
    const at = argv.indexOf('--model');
    entry.model = compare(at === -1 ? undefined : argv[at + 1], env.MQ_ROUTE_EXPECT_MODEL);
  }
  fs.appendFileSync(env.MQ_ROUTE_MARKER, `${JSON.stringify(entry)}\n`);
}

process.stdin.on('data', (chunk) => chunks.push(chunk));
process.stdin.on('end', () => {
  if (argv.length === 1 && argv[0] === '--version') {
    mark('version');
    process.stdout.write(`${env.MQ_ROUTE_VERSION || '2.1.319'} (Claude Code)\n`);
    return;
  }
  mark('guest');
  if (env.MQ_ROUTE_HANG) {
    fs.writeFileSync(env.MQ_ROUTE_HANG, String(process.pid));
    setInterval(() => {}, 1000);
    return;
  }
  if (env.MQ_ROUTE_LEAK === '1') {
    const value = env[ACCESS] || '';
    process.stdout.write(`access value: ${value}\n`);
    process.stderr.write(`access value: ${value}\n`);
    process.exitCode = 3;
    return;
  }
  let output = env.MQ_ROUTE_OUTPUT ? fs.readFileSync(env.MQ_ROUTE_OUTPUT, 'utf8') : '';
  if (env.MQ_ROUTE_READ) {
    const text = fs.readFileSync(path.join(process.cwd(), env.MQ_ROUTE_READ), 'utf8');
    output = output.split('@FILE@').join(JSON.stringify(text).slice(1, -1));
  }
  process.stdout.write(output);
});
