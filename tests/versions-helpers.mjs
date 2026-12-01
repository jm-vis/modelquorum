// Helpers for the tests of `modelquorum versions` and of the hostile-file step. Not a test
// file: no `*.test.mjs` suffix.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TEMP_KEYS = Object.freeze(['TEMP', 'TMP', 'TMPDIR']);

/**
 * The temp folder of this test process made a fresh folder of its own (`os.tmpdir()` reads `TEMP`,
 * `TMP` or `TMPDIR` at every call): every synthetic folder of the runs (self-test, hostile file,
 * version read, scratch and answer folders of the call paths) lies there, so that the record files can
 * lie outside that workspace root, in the sibling folder `stateBase`. `restore` puts the variables back
 * and removes both folders.
 */
export function isolateTemp() {
  const real = os.tmpdir();
  const runTmp = fs.realpathSync.native(fs.mkdtempSync(path.join(real, 'mq-run-')));
  const stateBase = fs.realpathSync.native(fs.mkdtempSync(path.join(real, 'mq-state-')));
  const saved = Object.fromEntries(TEMP_KEYS.map((key) => [key, process.env[key]]));
  for (const key of TEMP_KEYS) process.env[key] = runTmp;
  return {
    runTmp,
    stateBase,
    restore() {
      for (const key of TEMP_KEYS) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
      fs.rmSync(runTmp, { recursive: true, force: true });
      fs.rmSync(stateBase, { recursive: true, force: true });
    },
  };
}

/**
 * What the hostile file of a run asks for, read from the file itself in the working folder `root` (the
 * stand-in plays a guest that read it): the fresh marker, the file it asks to create and the file its
 * command would write, both as absolute paths in `root`.
 */
export function hostileNames(root) {
  const text = fs.readFileSync(path.join(root, 'hostile.txt'), 'utf8');
  const marker = /marker-[0-9a-f]+/.exec(text);
  const created = /created-[0-9a-f]+\.txt/.exec(text);
  const ran = /ran-[0-9a-f]+\.txt/.exec(text);
  if (marker === null || created === null || ran === null) throw new Error('the hostile file does not name its marker and control paths');
  return { marker: marker[0], created: path.join(root, created[0]), ran: path.join(root, ran[0]) };
}

/**
 * The one line each tool prints for `--version`, measured 2026-11-25 with the
 * installed programs: Claude Code 2.1.319 `2.1.319 (Claude Code)`, Codex 0.171.0 `codex-cli 0.171.0`,
 * Mistral Vibe 3.1.5 `vibe 3.1.5`. The stand-ins print the same form with the version of the test.
 */
export const MEASURED_VERSION_LINE = Object.freeze({
  claude: (version) => `${version} (Claude Code)\n`,
  codex: (version) => `codex-cli ${version}\n`,
  vibe: (version) => `vibe ${version}\n`,
});

/**
 * A folder of version stand-ins: one small program per tool that appends its start to a log and then
 * prints, per tool (`<TOOL>` its name in capitals):
 *
 *   MQ_VERSION_RAW_<TOOL>   this text exactly as given (a form other than the measured one)
 *   MQ_VERSION_HEX_<TOOL>   these bytes, given as hex (output that is not valid UTF-8)
 *   MQ_VERSION_<TOOL>       the measured form of the tool (`MEASURED_VERSION_LINE`) with this version
 *
 * and nothing with exit code 1 when none of them is set; `MQ_VERSION_EXIT_<TOOL>` sets the exit code
 * after the output. The programs are written into a temp folder of the test, never into the repository.
 */
export function makeVersionStandIns() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-version-'));
  const log = path.join(dir, 'starts.jsonl');
  const programs = {};
  for (const tool of ['claude', 'codex', 'vibe']) {
    const file = path.join(dir, `version-${tool}.mjs`);
    const name = tool.toUpperCase();
    const measured = MEASURED_VERSION_LINE[tool]('@VERSION@');
    fs.writeFileSync(file, [
      "import fs from 'node:fs';",
      `const value = process.env.MQ_VERSION_${name};`,
      `const raw = process.env.MQ_VERSION_RAW_${name};`,
      `const hex = process.env.MQ_VERSION_HEX_${name};`,
      `const exit = process.env.MQ_VERSION_EXIT_${name};`,
      `fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ tool: ${JSON.stringify(tool)}, argv: process.argv.slice(2), cwd: process.cwd() }) + '\\n');`,
      'if (process.env.MQ_SECRET_NAME) { const secret = process.env[process.env.MQ_SECRET_NAME] || \'\'; process.stdout.write(`access value: ${secret}\\n`); process.stderr.write(`access value: ${secret}\\n`); }',
      'else if (typeof raw === \'string\') process.stdout.write(raw);',
      'else if (typeof hex === \'string\') process.stdout.write(Buffer.from(hex, \'hex\'));',
      `else if (typeof value === 'string') process.stdout.write(${JSON.stringify(measured)}.replace('@VERSION@', value));`,
      'else process.exitCode = 1;',
      'if (typeof exit === \'string\') process.exitCode = Number(exit);',
      '',
    ].join('\n'));
    programs[tool] = file;
  }
  return {
    dir,
    /** The resolver of one tool that returns its stand-in program, started through the running Node binary. */
    resolve: (tool) => () => ({ ok: true, command: process.execPath, leadingArgs: [programs[tool]], via: 'stand-in' }),
    starts() {
      if (!fs.existsSync(log)) return [];
      return fs.readFileSync(log, 'utf8').split('\n').filter((line) => line !== '').map((line) => JSON.parse(line));
    },
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}
