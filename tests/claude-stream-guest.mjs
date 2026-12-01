// Local stand-in for the Claude guest that writes raw bytes, for the byte limits and the strict
// decoding of the run. It is a small Node program, not a model tool. Not a test file: no
// `*.test.mjs` suffix.
//
//   started with the single argument `--version`: writes the bytes of MQ_SG_VERSION (a file) to
//   stdout, or `2.1.319 (Claude Code)` when it is not set
//   started with any other arguments: writes MQ_SG_STDERR_BYTES bytes (`e`) to stderr, then the bytes
//   of MQ_SG_STDERR (a file) to stderr, then the bytes of MQ_SG_STDOUT (a file) to stdout, unchanged;
//   with MQ_SG_SELF_KILL set it then ends itself by SIGKILL once stdout is written (a run without an
//   exit code, where signals end processes)
import fs from 'node:fs';

const env = process.env;
const argv = process.argv.slice(2);

process.stdin.resume();
process.stdin.on('end', () => {
  if (argv.length === 1 && argv[0] === '--version') {
    process.stdout.write(env.MQ_SG_VERSION ? fs.readFileSync(env.MQ_SG_VERSION) : '2.1.319 (Claude Code)\n');
    return;
  }
  const errorBytes = Number(env.MQ_SG_STDERR_BYTES || 0);
  if (errorBytes > 0) process.stderr.write(Buffer.alloc(errorBytes, 0x65));
  if (env.MQ_SG_STDERR) process.stderr.write(fs.readFileSync(env.MQ_SG_STDERR));
  const output = env.MQ_SG_STDOUT ? fs.readFileSync(env.MQ_SG_STDOUT) : Buffer.alloc(0);
  if (env.MQ_SG_SELF_KILL) process.stdout.write(output, () => process.kill(process.pid, 'SIGKILL'));
  else process.stdout.write(output);
});
