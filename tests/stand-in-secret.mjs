// Local stand-in for a guest process in the secret probe of `modelquorum ask`. It is a small Node
// program, not a model tool, started through `process.execPath`. For every start (also a version
// start) it reads its stdin to the end, then:
//
//   MQ_SECRET_NAME    name of the environment variable that holds the synthetic access value
//   MQ_SECRET_MARKER  file that receives one JSON line per start: the arguments and the value it
//                     received (the proof that the value reached the guest)
//
// and writes the value to stdout and to stderr and ends with exit code 3 (a failure case).
//
// Not a test file: no `*.test.mjs` suffix.
import fs from 'node:fs';

const argv = process.argv.slice(2);
process.stdin.on('data', () => {});
process.stdin.on('end', () => {
  const name = process.env.MQ_SECRET_NAME || '';
  const value = name === '' ? '' : process.env[name] || '';
  if (process.env.MQ_SECRET_MARKER) fs.appendFileSync(process.env.MQ_SECRET_MARKER, `${JSON.stringify({ argv, received: value })}\n`);
  process.stdout.write(`access value: ${value}\n`);
  process.stderr.write(`access value: ${value}\n`);
  process.exitCode = 3;
});
