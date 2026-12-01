// The command `modelquorum versions`: the version of each tool read through the version
// step from the program its resolver returns (a local stand-in program per tool, a real child process),
// compared with the record file; the option forms, the location rule of the record file, the refused
// record forms and the secret probe. No model tool is ever started, and `versions` starts no guest.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as askModule from '../scripts/ask.mjs';
import { atOrBelow } from '../scripts/ask.mjs';
import { runCommand } from '../scripts/command.mjs';
import * as versionsModule from '../scripts/versions.mjs';
import { CHECKS_DUE_EXIT, runVersions, STATE_ENV, VERSIONS_USAGE } from '../scripts/versions.mjs';
import { recordText } from '../scripts/version-record.mjs';
import { resolveClaude } from '../tools/claude/resolve.mjs';
import { FIRST_WORD_VERSION, guestStartCounter as claudeGuests, readVersion, readVersionAs, versionStartCounter as claudeVersions } from '../tools/claude/run.mjs';
import { resolveCodex } from '../tools/codex/resolve.mjs';
import { guestStartCounter as codexGuests } from '../tools/codex/run.mjs';
import { resolveVibe } from '../tools/vibe/resolve.mjs';
import { guestStartCounter as vibeGuests } from '../tools/vibe/run.mjs';
import { isolateTemp, makeVersionStandIns } from './versions-helpers.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ENTRY = path.join(here, 'ask-stand-in-entry.mjs');
const SECRET_STAND_IN = path.join(here, 'stand-in-secret.mjs');

// The synthetic folders of this process lie in a temp folder of its own; the record files in a sibling
// of it, outside that workspace root (the location rule of the record file).
const temp = isolateTemp();
after(() => temp.restore());

const guestStarts = () => claudeGuests.count + codexGuests.count + vibeGuests.count;
const LOCATION = 'must lie outside the workspace root of the runs (the system temp folder)';
/** The rule for a path that cannot be placed, and the check itself (read at call time, so the file loads without them). */
const PLACE_REASON = versionsModule.PLACE_REASON;
const placeable = (file, resolve) => askModule.placeable(file, resolve);

/** A call path that must never be called by `versions` without `--check`. */
const neverCalled = (calls) => async () => {
  calls.count += 1;
  throw new Error('no call expected');
};

/** Bindings of `versions` with the version stand-ins; every call path counts and refuses. */
function bindingsWith(standIns, calls = { count: 0 }) {
  return {
    readVersionAs,
    claude: { resolve: standIns.resolve('claude'), callPath: neverCalled(calls) },
    codex: { resolve: standIns.resolve('codex'), callPath: neverCalled(calls), probePath: neverCalled(calls) },
    vibe: { resolve: standIns.resolve('vibe'), callPath: neverCalled(calls) },
  };
}

async function versions(args, { bindings, env = {}, cwd, tempRoots }) {
  const lines = [];
  const exit = await runVersions({ args, bindings, env, print: (line) => lines.push(line), ...(cwd ? { cwd } : {}), ...(tempRoots ? { tempRoots } : {}) });
  return { exit, lines, last: lines[lines.length - 1] };
}

const versionEnv = (values) => Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined).map(([tool, value]) => [`MQ_VERSION_${tool.toUpperCase()}`, value]));

/** The environment that makes the stand-in of each named tool print exactly this text for `--version`. */
const rawEnv = (values) => Object.fromEntries(Object.entries(values).map(([tool, value]) => [`MQ_VERSION_RAW_${tool.toUpperCase()}`, value]));

/** A record file in the folder of the record files, with the given entries (or a text). */
function writeState(name, content) {
  const file = path.join(temp.stateBase, name);
  fs.writeFileSync(file, typeof content === 'string' || Buffer.isBuffer(content) ? content : recordText(content));
  return file;
}

const today = '2026-11-25';
const RECORDED = { claude: { version: '2.1.319', checked: today }, codex: { version: '0.167.0-alpha.3.2', checked: today }, vibe: { version: '3.1.3', checked: today } };
const INSTALLED = { claude: '2.1.319', codex: '0.167.0-alpha.3.2', vibe: '3.1.3' };

// ---------------------------------------------------------------------------------------------
// Unchanged, changed, skipped; no guest start

test('per tool unchanged, changed and skipped; versions starts zero guest processes, one version start per resolved tool', async () => {
  const standIns = makeVersionStandIns();
  try {
    const state = writeState('mixed.json', { claude: RECORDED.claude, codex: RECORDED.codex });
    const calls = { count: 0 };
    const guests = guestStarts();
    const versionStarts = claudeVersions.count;
    const r = await versions(['--state', state], { bindings: bindingsWith(standIns, calls), env: versionEnv({ claude: '2.1.319', codex: '0.171.0' }) });
    assert.deepEqual(r.lines, [
      'claude: unchanged - 2.1.319',
      'codex: changed - installed 0.171.0, recorded 0.167.0-alpha.3.2; due: B2, B3',
      'vibe: skipped - version not readable',
    ]);
    assert.equal(r.exit, CHECKS_DUE_EXIT);
    assert.equal(guestStarts() - guests, 0, 'no guest process');
    assert.equal(calls.count, 0, 'no call path');
    assert.equal(claudeVersions.count - versionStarts, 3, 'one version start per tool (the version step)');
    const starts = standIns.starts();
    assert.deepEqual(starts.map((entry) => entry.tool), ['claude', 'codex', 'vibe']);
    for (const entry of starts) {
      assert.deepEqual(entry.argv, ['--version']);
      assert.ok(entry.cwd.startsWith(fs.realpathSync.native(os.tmpdir())), 'the version start runs in a synthetic folder of the temp folder');
      assert.equal(fs.existsSync(entry.cwd), false, 'the synthetic folder is removed');
    }
    assert.equal(fs.readFileSync(state, 'utf8'), recordText({ claude: RECORDED.claude, codex: RECORDED.codex }), 'versions never writes the record');
  } finally {
    standIns.cleanup();
  }
});

test('every tool unchanged is exit 0; --json gives one object with one entry per tool', async () => {
  const standIns = makeVersionStandIns();
  try {
    const state = writeState('all.json', RECORDED);
    const text = await versions(['--state', state], { bindings: bindingsWith(standIns), env: versionEnv(INSTALLED) });
    assert.deepEqual(text.lines, ['claude: unchanged - 2.1.319', 'codex: unchanged - 0.167.0-alpha.3.2', 'vibe: unchanged - 3.1.3']);
    assert.equal(text.exit, 0);
    const json = await versions(['--state', state, '--json'], { bindings: bindingsWith(standIns), env: versionEnv({ ...INSTALLED, vibe: '3.1.5', codex: undefined }) });
    assert.equal(json.lines.length, 1);
    assert.deepEqual(JSON.parse(json.lines[0]), {
      record: 'read',
      tools: [
        { tool: 'claude', state: 'unchanged', installed: '2.1.319', recorded: '2.1.319', due: [], reason: null },
        { tool: 'codex', state: 'skipped', installed: null, recorded: '0.167.0-alpha.3.2', due: [], reason: 'version not readable' },
        { tool: 'vibe', state: 'changed', installed: '3.1.5', recorded: '3.1.3', due: ['B2', 'B3'], reason: null },
      ],
    });
    assert.equal(json.exit, CHECKS_DUE_EXIT);
  } finally {
    standIns.cleanup();
  }
});

test('a missing record gives changed for every tool, with B2 and B3 due', async () => {
  const standIns = makeVersionStandIns();
  try {
    const state = path.join(temp.stateBase, 'never-written.json');
    const r = await versions(['--state', state], { bindings: bindingsWith(standIns), env: versionEnv(INSTALLED) });
    assert.deepEqual(r.lines, [
      'claude: changed - installed 2.1.319, no record; due: B2, B3',
      'codex: changed - installed 0.167.0-alpha.3.2, no record; due: B2, B3',
      'vibe: changed - installed 3.1.3, no record; due: B2, B3',
    ]);
    assert.equal(r.exit, CHECKS_DUE_EXIT);
    assert.equal(fs.existsSync(state), false, 'versions creates no record');
  } finally {
    standIns.cleanup();
  }
});

test('skipped through the real resolver of each tool (nothing to find), no start at all', async () => {
  const empty = fs.mkdtempSync(path.join(temp.stateBase, 'empty-'));
  try {
    const calls = { count: 0 };
    const bindings = {
      readVersionAs,
      claude: { resolve: resolveClaude, callPath: neverCalled(calls) },
      codex: { resolve: resolveCodex, callPath: neverCalled(calls), probePath: neverCalled(calls) },
      vibe: { resolve: resolveVibe, callPath: neverCalled(calls) },
    };
    const versionStarts = claudeVersions.count;
    const guests = guestStarts();
    const r = await versions(['--state', writeState('real.json', RECORDED)], { bindings, env: { PATH: empty, Path: empty, LOCALAPPDATA: empty, APPDATA: empty } });
    const codexReason = process.platform === 'win32' ? 'codex not found on the search path or in the app program folder' : 'codex locations are measured on Windows only';
    assert.deepEqual(r.lines, ['claude: skipped - claude not found on the search path', `codex: skipped - ${codexReason}`, 'vibe: skipped - vibe not found on the search path']);
    assert.equal(r.exit, CHECKS_DUE_EXIT);
    assert.equal(claudeVersions.count - versionStarts, 0, 'no version start');
    assert.equal(guestStarts() - guests, 0);
    assert.equal(calls.count, 0);
  } finally {
    fs.rmSync(empty, { recursive: true, force: true });
  }
});

test('a program that gives no readable version is skipped (a first word that is no version, a failed start)', async () => {
  const standIns = makeVersionStandIns();
  try {
    const r = await versions(['--state', writeState('unreadable.json', RECORDED)], { bindings: bindingsWith(standIns), env: rawEnv({ claude: 'Claude Code\n', codex: 'Codex CLI\n' }) });
    assert.deepEqual(r.lines, ['claude: skipped - version not readable', 'codex: skipped - version not readable', 'vibe: skipped - version not readable']);
    assert.equal(r.exit, CHECKS_DUE_EXIT);
  } finally {
    standIns.cleanup();
  }
});

// ---------------------------------------------------------------------------------------------
// The version step of each tool reads its measured form only

/** The measured versions of 2026-11-25 and a record that carries exactly them. */
const MEASURED = Object.freeze({ claude: '2.1.319', codex: '0.171.0', vibe: '3.1.5' });
const MEASURED_RECORD = Object.freeze(Object.fromEntries(Object.entries(MEASURED).map(([tool, version]) => [tool, { version, checked: today }])));

/**
 * `versions` with the stand-ins printing the given texts, against a record of the measured versions:
 * the lines, the exit code, the version starts (the counter and the log of the stand-ins) and the guest starts.
 */
async function versionsOf(env, label) {
  const standIns = makeVersionStandIns();
  try {
    const calls = { count: 0 };
    const guests = guestStarts();
    const versionStarts = claudeVersions.count;
    const r = await versions(['--state', writeState(`read-${label}.json`, MEASURED_RECORD)], { bindings: bindingsWith(standIns, calls), env });
    assert.equal(claudeVersions.count - versionStarts, 3, `${label}: one version start per tool`);
    assert.deepEqual(standIns.starts().map((entry) => [entry.tool, entry.argv]), [['claude', ['--version']], ['codex', ['--version']], ['vibe', ['--version']]], `${label}: one --version start of each stand-in`);
    assert.equal(guestStarts() - guests, 0, `${label}: zero guest starts`);
    assert.equal(calls.count, 0, `${label}: no call path`);
    return r;
  } finally {
    standIns.cleanup();
  }
}

test('the measured form of each tool gives its version (claude `<v> (Claude Code)`, codex `codex-cli <v>`, vibe `vibe <v>`): unchanged, one version start per tool, zero guest starts', async () => {
  const r = await versionsOf(rawEnv({ claude: '2.1.319 (Claude Code)\n', codex: 'codex-cli 0.171.0\n', vibe: 'vibe 3.1.5\n' }), 'measured');
  assert.deepEqual(r.lines, ['claude: unchanged - 2.1.319', 'codex: unchanged - 0.171.0', 'vibe: unchanged - 3.1.5']);
  assert.equal(r.exit, 0);
  // the same through the measured form of the stand-ins themselves, and with a line end of Windows
  const own = await versionsOf(versionEnv(MEASURED), 'measured-own');
  assert.deepEqual(own.lines, r.lines);
  const crlf = await versionsOf(rawEnv({ claude: '2.1.319 (Claude Code)\r\n', codex: 'codex-cli 0.171.0\r\n', vibe: 'vibe 3.1.5\r\n' }), 'measured-crlf');
  assert.deepEqual(crlf.lines, r.lines);
});

test('Codex and Vibe: a bare version without the leading word is skipped, never unchanged', async () => {
  const r = await versionsOf(rawEnv({ claude: '2.1.319 (Claude Code)\n', codex: '0.171.0\n', vibe: '3.1.5\n' }), 'bare');
  assert.deepEqual(r.lines, ['claude: unchanged - 2.1.319', 'codex: skipped - version not readable', 'vibe: skipped - version not readable']);
  assert.equal(r.exit, CHECKS_DUE_EXIT);
});

test('a foreign leading word is skipped (each tool, also the word of another tool or another letter case)', async () => {
  const forms = [
    { claude: 'Claude 2.1.319\n', codex: 'codex 0.171.0\n', vibe: 'mistral-vibe 3.1.5\n' },
    { claude: 'v2.1.319 (Claude Code)\n', codex: 'vibe 0.171.0\n', vibe: 'codex-cli 3.1.5\n' },
    { claude: '(Claude Code) 2.1.319\n', codex: 'Codex-CLI 0.171.0\n', vibe: 'Vibe 3.1.5\n' },
  ];
  for (const [i, form] of forms.entries()) {
    const r = await versionsOf(rawEnv(form), `foreign-${i}`);
    assert.deepEqual(r.lines, ['claude: skipped - version not readable', 'codex: skipped - version not readable', 'vibe: skipped - version not readable'], `form ${i}`);
    assert.equal(r.exit, CHECKS_DUE_EXIT, `form ${i}`);
  }
});

test('the leading word without a version is skipped (no second word, a second word that is no version text, a word after the version)', async () => {
  const forms = [
    { claude: '(Claude Code)\n', codex: 'codex-cli\n', vibe: 'vibe\n' },
    { claude: 'Claude Code 2.1.319\n', codex: 'codex-cli v0.171.0\n', vibe: 'vibe (3.1.5)\n' },
    { claude: '\n', codex: 'codex-cli  \n', vibe: 'vibe 3.1.5 beta\n' },
    { claude: '', codex: 'codex-cli 0.171.0 (research preview)\n', vibe: ' vibe\n' },
  ];
  for (const [i, form] of forms.entries()) {
    const r = await versionsOf(rawEnv(form), `no-version-${i}`);
    assert.deepEqual(r.lines, ['claude: skipped - version not readable', 'codex: skipped - version not readable', 'vibe: skipped - version not readable'], `form ${i}`);
  }
});

test('more than one line of text, output that is not valid UTF-8, or a non-zero exit code with the measured form is skipped (each tool)', async () => {
  const twoLines = await versionsOf(rawEnv({ claude: '2.1.319 (Claude Code)\nupdate available\n', codex: 'codex-cli 0.171.0\nnote\n', vibe: 'vibe 3.1.5\r\nnote\r\n' }), 'two-lines');
  assert.deepEqual(twoLines.lines, ['claude: skipped - version not readable', 'codex: skipped - version not readable', 'vibe: skipped - version not readable']);
  const hex = (text) => Buffer.concat([Buffer.from(text), Buffer.from([0xff])]).toString('hex');
  const invalid = await versionsOf({ MQ_VERSION_HEX_CLAUDE: hex('2.1.319 (Claude Code)\n'), MQ_VERSION_HEX_CODEX: hex('codex-cli 0.171.0\n'), MQ_VERSION_HEX_VIBE: hex('vibe 3.1.5\n') }, 'invalid-utf8');
  assert.deepEqual(invalid.lines, ['claude: skipped - version not readable', 'codex: skipped - version not readable', 'vibe: skipped - version not readable']);
  const failed = await versionsOf({ ...versionEnv(MEASURED), MQ_VERSION_EXIT_CLAUDE: '1', MQ_VERSION_EXIT_CODEX: '2', MQ_VERSION_EXIT_VIBE: '1' }, 'exit');
  assert.deepEqual(failed.lines, ['claude: skipped - version not readable', 'codex: skipped - version not readable', 'vibe: skipped - version not readable']);
});

test('a line separator U+2028, a paragraph separator U+2029, NEL U+0085, a vertical tab or a form feed in the version output makes it two lines: skipped, not unchanged (each tool, record of the same versions)', async () => {
  const separators = [['U+2028', '\u2028'], ['U+2029', '\u2029'], ['U+0085', '\u0085'], ['vertical tab', '\v'], ['form feed', '\f']];
  for (const [label, sep] of separators) {
    const r = await versionsOf(rawEnv({ claude: `2.1.319 (Claude${sep}Code)\n`, codex: `codex-cli${sep}0.171.0\n`, vibe: `vibe${sep}3.1.5\n` }), `sep-${label.replace(/[^a-z0-9]/gi, '')}`);
    assert.deepEqual(r.lines, ['claude: skipped - version not readable', 'codex: skipped - version not readable', 'vibe: skipped - version not readable'], label);
    assert.equal(r.exit, CHECKS_DUE_EXIT, label);
  }
  // readVersion keeps its present mode: the first word, more lines allowed (control)
  const standIns = makeVersionStandIns();
  try {
    const program = standIns.resolve('claude')();
    const spec = { command: program.command, leadingArgs: program.leadingArgs, cwd: standIns.dir, env: rawEnv({ claude: '2.1.319 (Claude\u2028Code)\n' }), timeoutMs: 60000 };
    assert.deepEqual(await readVersion(spec), { ok: true, version: '2.1.319' });
  } finally {
    standIns.cleanup();
  }
});

test('versions through the command `modelquorum versions`', async () => {
  const standIns = makeVersionStandIns();
  try {
    const lines = [];
    const exit = await runCommand({ argv: ['versions', '--state', writeState('command.json', RECORDED)], callPaths: {}, selftestBindings: {}, versionsBindings: bindingsWith(standIns), env: versionEnv(INSTALLED), print: (line) => lines.push(line) });
    assert.equal(exit, 0);
    assert.deepEqual(lines, ['claude: unchanged - 2.1.319', 'codex: unchanged - 0.167.0-alpha.3.2', 'vibe: unchanged - 3.1.3']);
  } finally {
    standIns.cleanup();
  }
});

test('scripts/modelquorum.mjs versions as a real process in an environment in which no tool can be found: skipped per tool, exit of the due checks; a usage error is exit 2', () => {
  const blind = fs.mkdtempSync(path.join(temp.stateBase, 'blind-'));
  try {
    const env = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (!['PATH', 'LOCALAPPDATA', 'APPDATA', 'CODEX_HOME', STATE_ENV].includes(key.toUpperCase())) env[key] = value;
    }
    Object.assign(env, { PATH: blind, Path: blind, LOCALAPPDATA: blind, APPDATA: blind, CODEX_HOME: blind });
    const entry = path.join(here, '..', 'scripts', 'modelquorum.mjs');
    const state = writeState('process.json', RECORDED);
    const r = spawnSync(process.execPath, [entry, 'versions', '--state', state], { env, encoding: 'utf8', timeout: 60000 });
    const codexReason = process.platform === 'win32' ? 'codex not found on the search path or in the app program folder' : 'codex locations are measured on Windows only';
    assert.equal(r.stdout, `claude: skipped - claude not found on the search path\ncodex: skipped - ${codexReason}\nvibe: skipped - vibe not found on the search path\n`);
    assert.equal(r.status, CHECKS_DUE_EXIT);
    const usage = spawnSync(process.execPath, [entry, 'versions'], { env, encoding: 'utf8', timeout: 60000 });
    assert.equal(usage.status, 2);
    assert.equal(usage.stdout, `${VERSIONS_USAGE}\nusage error: --state: missing required option (or the environment variable MODELQUORUM_STATE_FILE)\n`);
  } finally {
    fs.rmSync(blind, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------------------------
// The refused forms of the record file through the command

test('record forms: every refused form counts as missing through versions: every tool changed, exit of the due checks, never exit 2, no exception', async () => {
  const standIns = makeVersionStandIns();
  try {
    const forms = [
      '[]', 'null', '', '{"claude":{"version":"2.1.319","checked":"2026-11-25"},"claude":{"version":"2.1.319","checked":"2026-11-25"}}',
      '{"claude":{"version":"2.1.319","checked":"2026-11-25","model":"x"}}', '{"constructor":{"version":"2.1.319","checked":"2026-11-25"}}',
      '{"claude":{"version":"2.1.319\\u200b","checked":"2026-11-25"}}',
      Buffer.from([0x7b, 0xff, 0x7d]), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(recordText(RECORDED))]),
    ];
    for (const [i, form] of forms.entries()) {
      const state = writeState(`form-${i}.json`, form);
      let r;
      await assert.doesNotReject(async () => { r = await versions(['--state', state], { bindings: bindingsWith(standIns), env: versionEnv(INSTALLED) }); }, String(i));
      assert.equal(r.exit, CHECKS_DUE_EXIT, `form ${i}`);
      assert.deepEqual(r.lines, [
        'claude: changed - installed 2.1.319, record file refused (counts as missing); due: B2, B3',
        'codex: changed - installed 0.167.0-alpha.3.2, record file refused (counts as missing); due: B2, B3',
        'vibe: changed - installed 3.1.3, record file refused (counts as missing); due: B2, B3',
      ], `form ${i}`);
      const json = await versions(['--state', state, '--json'], { bindings: bindingsWith(standIns), env: versionEnv(INSTALLED) });
      assert.equal(JSON.parse(json.lines[0]).record, 'refused', `form ${i}`);
    }
  } finally {
    standIns.cleanup();
  }
});

// ---------------------------------------------------------------------------------------------
// Option forms, --state and the environment variable

/** A usage error: exit 2, the usage line and the option with its reason, nothing started, no value echoed. */
async function assertRefused(args, { option, reason, env = {}, hidden = [], cwd, tempRoots } = {}) {
  const standIns = makeVersionStandIns();
  try {
    const calls = { count: 0 };
    const versionStarts = claudeVersions.count;
    const guests = guestStarts();
    const before = fs.readdirSync(os.tmpdir()).sort();
    const r = await versions(args, { bindings: bindingsWith(standIns, calls), env: { ...versionEnv(INSTALLED), ...env }, cwd, tempRoots });
    const label = JSON.stringify(args);
    assert.equal(r.exit, 2, `${label}: ${r.lines.join('\n')}`);
    assert.deepEqual(r.lines, [VERSIONS_USAGE, `usage error: ${option}: ${reason}`], label);
    assert.equal(claudeVersions.count - versionStarts, 0, `${label}: no version start`);
    assert.equal(guestStarts() - guests, 0, `${label}: no guest start`);
    assert.equal(calls.count, 0, `${label}: no call`);
    assert.deepEqual(standIns.starts(), [], `${label}: no start of a stand-in`);
    assert.deepEqual(fs.readdirSync(os.tmpdir()).sort(), before, `${label}: no synthetic folder`);
    for (const value of hidden) for (const line of r.lines) assert.ok(!line.includes(value), `${label}: the diagnostic echoes a value: ${line}`);
  } finally {
    standIns.cleanup();
  }
}

test('options: every refused form is exit 2 with option and reason, counter zero, no value echoed', async () => {
  const state = writeState('options.json', RECORDED);
  const value = 'private-value';
  const cases = [
    [[5], 'argument', 'unknown option'],
    [['--state', state, 7], 'argument', 'unknown option'],
    [['--state', ''], '--state', 'value is empty'],
    [['--state', '   '], '--state', 'value is empty'],
    [['--state', state, '--state', state], '--state', 'given more than once'],
    [['--state', state, '--json', '--json'], '--json', 'given more than once'],
    [['--state', state, `--${value}`], 'argument', 'unknown option'],
    [['--state', state, value], 'argument', 'unknown option'],
    [[`--state=${state}`], '--state', 'value must be given as a separate argument'],
    [['--state', state, `--nonsense=${value}`], 'argument', 'unknown option'],
    [['--state'], '--state', 'value missing'],
    [['--state', '--json'], '--state', 'value missing'],
    [['--state', state, '--check'], '--check', 'value missing'],
    [['--state', `${state}\u0000`], '--state', 'value contains NUL, control or invisible characters'],
    [['--state', `${state}${String.fromCodePoint(0x200b)}`], '--state', 'value contains NUL, control or invisible characters'],
    [['--state', `${state}${String.fromCodePoint(0xad)}`], '--state', 'value contains NUL, control or invisible characters'],
    [['--state', state, '--check', value], '--check', 'unknown tool (allowed: claude, codex, vibe)'],
    [['--state', state, '--check', '5'], '--check', 'unknown tool (allowed: claude, codex, vibe)'],
    [['--state', state, '--check', 'Claude'], '--check', 'unknown tool (allowed: claude, codex, vibe)'],
    [['--state', state, '--check', 'claude', '--model', 'x'], '--model', 'only with --check vibe'],
    [['--state', state, '--model', 'x'], '--model', 'only with --check vibe'],
    [['--state', state, '--check', 'vibe', '--model', 'a b'], '--model', 'must be a plain name (no white space, no leading -)'],
  ];
  for (const [args, option, reason] of cases) await assertRefused(args, { option, reason, hidden: [value] });
});

test('options: --state wins over the environment variable; the variable alone works; neither is exit 2', async () => {
  const standIns = makeVersionStandIns();
  try {
    const fromOption = writeState('option-wins.json', RECORDED);
    const fromEnv = writeState('env-only.json', { claude: { version: '2.1.300', checked: today } });
    const env = { ...versionEnv(INSTALLED), [STATE_ENV]: fromEnv };
    const both = await versions(['--state', fromOption], { bindings: bindingsWith(standIns), env });
    assert.equal(both.exit, 0, both.lines.join('\n'));
    assert.equal(both.lines[0], 'claude: unchanged - 2.1.319', 'the option wins');
    const envOnly = await versions([], { bindings: bindingsWith(standIns), env });
    assert.equal(envOnly.lines[0], 'claude: changed - installed 2.1.319, recorded 2.1.300; due: B2, B3', 'the environment variable alone');
    // an invalid environment variable does not matter when the option is given
    const invalid = await versions(['--state', fromOption], { bindings: bindingsWith(standIns), env: { ...versionEnv(INSTALLED), [STATE_ENV]: '' } });
    assert.equal(invalid.exit, 0);
  } finally {
    standIns.cleanup();
  }
  await assertRefused([], { option: '--state', reason: 'missing required option (or the environment variable MODELQUORUM_STATE_FILE)' });
  await assertRefused(['--json'], { option: '--state', reason: 'missing required option (or the environment variable MODELQUORUM_STATE_FILE)' });
  await assertRefused([], { option: STATE_ENV, reason: 'value is empty', env: { [STATE_ENV]: ' ' } });
  await assertRefused([], { option: STATE_ENV, reason: 'value contains NUL, control or invisible characters', env: { [STATE_ENV]: `x${String.fromCodePoint(0x2060)}` } });
});

// ---------------------------------------------------------------------------------------------
// The location rule of the record file

test('location: a record path equal to the workspace root of the runs or below it is exit 2, nothing opened, nothing started', async (t) => {
  const root = os.tmpdir();
  const inside = path.join(root, 'state.json');
  fs.writeFileSync(inside, recordText(RECORDED));
  const deeper = path.join(root, 'a', 'b', 'state.json');
  const opened = { count: 0 };
  for (const name of ['openSync', 'readFileSync', 'lstatSync', 'mkdtempSync']) {
    const original = fs[name];
    t.mock.method(fs, name, (...args) => {
      opened.count += 1;
      return original(...args);
    });
  }
  const cases = [
    [['--state', root], {}],
    [['--state', inside], {}],
    [['--state', deeper], {}],
    [['--state', `${root}${path.sep}`], {}],
    [['--state', inside, '--check', 'claude'], {}],
    [['--state', inside, '--json'], {}],
  ];
  try {
    for (const [args] of cases) {
      opened.count = 0;
      const r = await versions(args, { bindings: bindingsWith(makeVersionStandInsNoFiles()), env: versionEnv(INSTALLED) });
      assert.equal(r.exit, 2, JSON.stringify(args));
      assert.deepEqual(r.lines, [VERSIONS_USAGE, `usage error: --state: ${LOCATION}`]);
      assert.equal(opened.count, 0, `${JSON.stringify(args)}: nothing opened`);
    }
    t.mock.restoreAll();
    // the environment variable is held to the same rule, named by its own name
    await assertRefused([], { option: STATE_ENV, reason: LOCATION, env: { [STATE_ENV]: inside } });
    assert.equal(fs.readFileSync(inside, 'utf8'), recordText(RECORDED), 'the file there is unchanged');
    assert.equal(fs.existsSync(path.join(root, 'a')), false, 'no folder was created');
  } finally {
    t.mock.restoreAll();
    fs.rmSync(inside, { force: true });
  }
});

/** Resolvers that never start anything (the location rule decides before any start). */
function makeVersionStandInsNoFiles() {
  return { resolve: () => () => assert.fail('no resolver call expected') };
}

test('location: another letter case or separator (Windows), a relative path and a literal `..` argument are compared after resolving', async (t) => {
  const root = os.tmpdir();
  const sep = path.sep;
  // a literal `..` that leads from the folder of the record files back into the temp folder of the runs
  const back = `${temp.stateBase}${sep}..${sep}${path.basename(root)}${sep}state.json`;
  assert.ok(back.includes(`${sep}..${sep}`));
  await assertRefused(['--state', back], { option: '--state', reason: LOCATION, hidden: [back] });
  // a relative path resolved against the current folder into the root
  await assertRefused(['--state', 'state.json'], { option: '--state', reason: LOCATION, cwd: root });
  await assertRefused(['--state', `sub${sep}..${sep}state.json`], { option: '--state', reason: LOCATION, cwd: root });
  if (process.platform === 'win32') {
    const swap = (text) => text.replace(/[A-Za-z]/g, (letter) => (letter === letter.toUpperCase() ? letter.toLowerCase() : letter.toUpperCase()));
    await assertRefused(['--state', swap(path.join(root, 'state.json')).replaceAll('\\', '/')], { option: '--state', reason: LOCATION });
  } else {
    t.diagnostic('the letter case rule of Windows paths applies only on Windows');
  }
  // control: a literal `..` that leads out of the root, and a sibling whose name only starts like the root
  const standIns = makeVersionStandIns();
  try {
    const outside = `${root}${sep}..${sep}${path.basename(temp.stateBase)}${sep}out.json`;
    assert.equal(atOrBelowText(root, path.resolve(outside)), false);
    const r = await versions(['--state', outside], { bindings: bindingsWith(standIns), env: versionEnv(INSTALLED) });
    assert.equal(r.exit, CHECKS_DUE_EXIT, r.lines.join('\n'));
    const prefixed = `${root}-records${sep}state.json`;
    const p = await versions(['--state', prefixed], { bindings: bindingsWith(standIns), env: versionEnv(INSTALLED) });
    assert.equal(p.exit, CHECKS_DUE_EXIT, p.lines.join('\n'));
  } finally {
    standIns.cleanup();
  }
});

/** The plain text rule, for the control above only. */
const atOrBelowText = (root, file) => file === root || file.startsWith(`${root}${path.sep}`);

test('location: the file-system root as the workspace root of the runs refuses every record path, nothing opened, nothing started', async () => {
  const fsRoot = path.parse(os.tmpdir()).root;
  const saved = {};
  for (const key of ['TEMP', 'TMP', 'TMPDIR']) saved[key] = process.env[key];
  for (const key of ['TEMP', 'TMP', 'TMPDIR']) process.env[key] = fsRoot;
  try {
    assert.equal(path.resolve(os.tmpdir()), fsRoot, 'the temp folder of this process is the root of the file system');
    const state = path.join(temp.stateBase, 'anywhere.json');
    const calls = { count: 0 };
    const versionStarts = claudeVersions.count;
    const lines = [];
    const exit = await runVersions({ args: ['--state', state], bindings: { readVersionAs, claude: { resolve: () => assert.fail('no resolve'), callPath: neverCalled(calls) }, codex: { resolve: () => assert.fail('no resolve'), callPath: neverCalled(calls), probePath: neverCalled(calls) }, vibe: { resolve: () => assert.fail('no resolve'), callPath: neverCalled(calls) } }, env: {}, print: (line) => lines.push(line) });
    assert.equal(exit, 2);
    assert.deepEqual(lines, [VERSIONS_USAGE, `usage error: --state: ${LOCATION}`]);
    assert.equal(claudeVersions.count - versionStarts, 0);
    assert.equal(calls.count, 0);
    assert.equal(fs.existsSync(state), false);
  } finally {
    for (const key of ['TEMP', 'TMP', 'TMPDIR']) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
});

test('one start path: readVersion keeps its present form (first word, more lines allowed); readVersionAs with an invalid form starts nothing', async () => {
  const standIns = makeVersionStandIns();
  try {
    const program = standIns.resolve('claude')();
    const spec = { command: program.command, leadingArgs: program.leadingArgs, cwd: standIns.dir, env: rawEnv({ claude: '2.1.319 (Claude Code)\nupdate available\n' }), timeoutMs: 60000 };
    const starts = claudeVersions.count;
    assert.deepEqual(await readVersion(spec), { ok: true, version: '2.1.319' }, 'the present behavior of readVersion');
    assert.deepEqual(await readVersionAs(spec, FIRST_WORD_VERSION), { ok: true, version: '2.1.319' });
    assert.equal(claudeVersions.count - starts, 2, 'both through the one start boundary');
    for (const form of [undefined, null, {}, { leadingWord: 'codex cli', oneLine: true, exactWords: true }, { leadingWord: '', oneLine: true, exactWords: true }, { leadingWord: 5, oneLine: true, exactWords: true }, { leadingWord: null, oneLine: 'yes', exactWords: false }, { leadingWord: null, oneLine: true }]) {
      const before = claudeVersions.count;
      const result = await readVersionAs(spec, form);
      assert.deepEqual(result, { ok: false, ended: 'refused', reason: 'version not readable' }, JSON.stringify(form));
      assert.equal(claudeVersions.count, before, `${JSON.stringify(form)}: nothing started`);
    }
    assert.equal(standIns.starts().length, 2, 'the stand-in was started twice only');
  } finally {
    standIns.cleanup();
  }
});

// ---------------------------------------------------------------------------------------------
// The location rule holds for both spellings of the temp folder

/** Remove a link this test made (a junction or a directory link), never its target; true when it is gone. */
function removeLink(link) {
  for (const remove of [() => fs.unlinkSync(link), () => fs.rmdirSync(link)]) {
    try {
      remove();
    } catch {
      // the other way, or it is gone already
    }
    try {
      fs.lstatSync(link);
    } catch {
      return true;
    }
  }
  return false;
}

// The temp folder of this process is never pointed at the link and nothing is created or
// read through the link. Measured 2026-11-26 on Windows 11 with Node 24.14.1: creating a folder through
// a junction blocked the synchronous call without end below a folder outside the user temp folder (the
// same call below the user temp folder returned at once), and a call that never returns cannot be ended
// by a `finally`. The rule gets the temp folder text through the injected `tmpdir` of the real
// `tempRootTexts`, whose real path step reads the real link; everything the runs create lies in the temp
// folder of this file (`isolateTemp`), whatever the platform and wherever the temp folder lies.
test('a temp folder reached through a link (a junction on Windows): a record path at or below its real path or its link text is exit 2, nothing opened, nothing started', async (t) => {
  const target = fs.realpathSync.native(fs.mkdtempSync(path.join(temp.stateBase, 'tmp-real-')));
  const link = path.join(temp.stateBase, `tmp-link-${process.pid}`);
  try {
    fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    fs.rmSync(target, { recursive: true, force: true });
    t.skip(`the platform refused the link (${error && error.code}); the test with the injected texts proves the rule`);
    return;
  }
  let gone = false;
  try {
    const { tempRootTexts } = versionsModule;
    const tempRoots = () => tempRootTexts({ tmpdir: () => link });
    assert.notEqual(path.resolve(link), target, 'the temp folder has two spellings');
    assert.deepEqual(tempRoots(), [path.resolve(link), target], 'the link text and the real path read through the real link');
    for (const record of [target, path.join(target, 'state.json'), path.join(target, 'a', 'state.json'), path.join(link, 'state.json')]) {
      await assertRefused(['--state', record], { option: '--state', reason: LOCATION, hidden: [record], tempRoots });
    }
    await assertRefused([], { option: STATE_ENV, reason: LOCATION, env: { [STATE_ENV]: path.join(target, 'state.json') }, tempRoots });
    assert.deepEqual(fs.readdirSync(target), [], 'nothing was created in the temp folder');
    // control: a record path beside the link and its target is accepted
    const standIns = makeVersionStandIns();
    try {
      const beside = await versions(['--state', path.join(temp.stateBase, 'beside-link.json')], { bindings: bindingsWith(standIns), env: versionEnv(INSTALLED), tempRoots });
      assert.equal(beside.exit, CHECKS_DUE_EXIT, beside.lines.join('\n'));
    } finally {
      standIns.cleanup();
    }
  } finally {
    gone = removeLink(link);
    fs.rmSync(target, { recursive: true, force: true });
  }
  assert.ok(gone, 'the link is removed');
});

test('the two spellings of the temp folder injected as texts: a record path at or below either one is exit 2 before anything is opened or started; a path beside both is accepted', async (t) => {
  const short = path.join(temp.stateBase, 'TEMPOR~1');
  const long = path.join(temp.stateBase, 'temporary-long-name');
  const tempRoots = () => [short, long];
  const opened = { count: 0 };
  for (const name of ['openSync', 'readFileSync', 'lstatSync', 'mkdtempSync']) {
    const original = fs[name];
    t.mock.method(fs, name, (...args) => {
      opened.count += 1;
      return original(...args);
    });
  }
  const versionStarts = claudeVersions.count;
  const guests = guestStarts();
  for (const record of [short, path.join(short, 'state.json'), long, path.join(long, 'x', 'state.json'), `${long}${path.sep}`]) {
    opened.count = 0;
    const r = await versions(['--state', record], { bindings: bindingsWith(makeVersionStandInsNoFiles()), env: versionEnv(INSTALLED), tempRoots });
    assert.equal(r.exit, 2, `${record}: ${r.lines.join('\n')}`);
    assert.deepEqual(r.lines, [VERSIONS_USAGE, `usage error: --state: ${LOCATION}`]);
    assert.equal(opened.count, 0, `${record}: nothing opened`);
  }
  t.mock.restoreAll();
  assert.equal(claudeVersions.count - versionStarts, 0, 'no version start');
  assert.equal(guestStarts() - guests, 0, 'no guest start');
  assert.equal(fs.existsSync(short) || fs.existsSync(long), false, 'no folder was created');
  // the environment variable is held to the same rule
  await assertRefused([], { option: STATE_ENV, reason: LOCATION, env: { [STATE_ENV]: path.join(long, 'state.json') }, tempRoots });
  // control: beside both spellings (also a name that only starts like one of them) the record path is accepted
  const standIns = makeVersionStandIns();
  try {
    for (const record of [path.join(temp.stateBase, 'beside.json'), `${long}-records${path.sep}state.json`]) {
      const r = await versions(['--state', record], { bindings: bindingsWith(standIns), env: versionEnv(INSTALLED), tempRoots });
      assert.equal(r.exit, CHECKS_DUE_EXIT, `${record}: ${r.lines.join('\n')}`);
    }
  } finally {
    standIns.cleanup();
  }
});

test('spellings of the temp folder that are not usable (none, not a list, an empty text) refuse every record path, nothing started', async () => {
  for (const [label, tempRoots] of [['none', () => []], ['not a list', () => 'x'], ['an empty text', () => ['']], ['not a text', () => [5]]]) {
    const versionStarts = claudeVersions.count;
    const r = await versions(['--state', path.join(temp.stateBase, 'unusable.json')], { bindings: bindingsWith(makeVersionStandInsNoFiles()), env: versionEnv(INSTALLED), tempRoots });
    assert.equal(r.exit, 2, `${label}: ${r.lines.join('\n')}`);
    assert.deepEqual(r.lines, [VERSIONS_USAGE, `usage error: --state: ${LOCATION}`], label);
    assert.equal(claudeVersions.count - versionStarts, 0, label);
  }
});

test('the texts of the temp folder are its resolved text and its real path; a real path that cannot be read gives the text alone', () => {
  const { tempRootTexts } = versionsModule;
  assert.equal(typeof tempRootTexts, 'function', 'tempRootTexts is exported');
  const text = path.join(temp.stateBase, 'TEMPOR~1');
  const real = path.join(temp.stateBase, 'temporary-long-name');
  assert.deepEqual(tempRootTexts({ tmpdir: () => text, realpath: () => real }), [path.resolve(text), path.resolve(real)]);
  assert.deepEqual(tempRootTexts({ tmpdir: () => text, realpath: () => text }), [path.resolve(text)], 'one spelling only once');
  assert.deepEqual(tempRootTexts({ tmpdir: () => text, realpath: () => { throw Object.assign(new Error('no such folder'), { code: 'ENOENT' }); } }), [path.resolve(text)], 'the text alone');
  assert.deepEqual(tempRootTexts({ tmpdir: () => text, realpath: () => '' }), [path.resolve(text)], 'an empty real path is not a spelling');
  // the defaults: the temp folder of this process and its real path
  assert.deepEqual(tempRootTexts(), [...new Set([path.resolve(os.tmpdir()), path.resolve(fs.realpathSync.native(os.tmpdir()))])]);
});

// ---------------------------------------------------------------------------------------------
// The extended Windows spelling of a path is compared in its plain form

/** The extended spellings of a resolved Windows path: `\\?\X:\...` and `\\.\X:\...`, or `\\?\UNC\server\share\...` for `\\server\share\...`. */
const extendedForms = (file) => (file.startsWith('\\\\') ? [`\\\\?\\UNC\\${file.slice(2)}`] : [`\\\\?\\${file}`, `\\\\.\\${file}`]);

test('(Windows): a record path or a temp root in the extended spelling (the prefixes of a drive path and of a UNC path) is compared in its plain form: exit 2, nothing opened, nothing started', { skip: process.platform !== 'win32' && 'the extended spelling is a form of Windows paths' }, async (t) => {
  const root = os.tmpdir();
  const unc = '\\\\server\\share\\tmp';
  const opened = { count: 0 };
  for (const name of ['openSync', 'readFileSync', 'lstatSync', 'mkdtempSync']) {
    const original = fs[name];
    t.mock.method(fs, name, (...args) => {
      opened.count += 1;
      return original(...args);
    });
  }
  const versionStarts = claudeVersions.count;
  const guests = guestStarts();
  const cases = [];
  // the record path in the extended spelling, the temp root plain (also another letter case of the drive)
  for (const record of [...extendedForms(path.join(root, 'state.json')), ...extendedForms(root), `\\\\?\\${path.join(root, 'a', 'state.json').replace(/^[A-Z]:/, (drive) => drive.toLowerCase())}`]) cases.push([record, undefined]);
  for (const record of extendedForms(path.join(unc, 'state.json'))) cases.push([record, () => [unc]]);
  // the temp root in the extended spelling, the record path plain
  for (const form of extendedForms(root)) cases.push([path.join(root, 'state.json'), () => [form]]);
  for (const form of extendedForms(unc)) cases.push([path.join(unc, 'x', 'state.json'), () => [form]]);
  try {
    for (const [record, tempRoots] of cases) {
      opened.count = 0;
      const r = await versions(['--state', record], { bindings: bindingsWith(makeVersionStandInsNoFiles()), env: versionEnv(INSTALLED), ...(tempRoots ? { tempRoots } : {}) });
      assert.equal(r.exit, 2, `${record}: ${r.lines.join('\n')}`);
      assert.deepEqual(r.lines, [VERSIONS_USAGE, `usage error: --state: ${LOCATION}`], record);
      assert.equal(opened.count, 0, `${record}: nothing opened`);
    }
  } finally {
    t.mock.restoreAll();
  }
  assert.equal(claudeVersions.count - versionStarts, 0, 'no version start');
  assert.equal(guestStarts() - guests, 0, 'no guest start');
  // the environment variable in the extended spelling, through the counting stand-ins
  await assertRefused([], { option: STATE_ENV, reason: LOCATION, env: { [STATE_ENV]: `\\\\?\\${path.join(root, 'state.json')}` } });
  // control: the extended spelling of a path beside the temp root is accepted
  const standIns = makeVersionStandIns();
  try {
    const beside = await versions(['--state', `\\\\?\\${path.join(temp.stateBase, 'beside-extended.json')}`], { bindings: bindingsWith(standIns), env: versionEnv(INSTALLED) });
    assert.equal(beside.exit, CHECKS_DUE_EXIT, beside.lines.join('\n'));
  } finally {
    standIns.cleanup();
  }
});

test('(other platforms): the texts of an extended Windows spelling are compared as they are', { skip: process.platform === 'win32' && 'on Windows the extended spelling is brought into its plain form (the test above)' }, () => {
  assert.equal(atOrBelow('C:\\Temp', '\\\\?\\C:\\Temp'), false);
  assert.equal(atOrBelow('\\\\?\\C:\\Temp', 'C:\\Temp'), false);
  assert.equal(atOrBelow('/tmp', '\\\\?\\/tmp/x'), false);
  assert.equal(atOrBelow('\\\\?\\UNC\\server\\share', '\\\\server\\share'), false);
  assert.equal(atOrBelow('/tmp', '/tmp/x'), true, 'control');
  // no text is a device path that cannot be placed on another platform
  for (const file of ['\\\\?\\Volume{00000000-0000-0000-0000-000000000000}\\x', '\\\\.\\pipe\\x', '/tmp/x']) assert.equal(placeable(file), true, file);
});

// ---------------------------------------------------------------------------------------------
// Both device prefixes for the drive and the UNC form; every other device
// path cannot be placed

/**
 * Counting stand-ins of the file functions; a path in a UNC or device spelling is never touched (no
 * network), nor any other path for which `untouched` is true (a drive that is not the one of
 * the test folders).
 */
function countFileFunctions(t, untouched = () => false) {
  const opened = { count: 0 };
  for (const name of ['openSync', 'readFileSync', 'lstatSync', 'mkdtempSync', 'mkdirSync']) {
    const original = fs[name];
    t.mock.method(fs, name, (...args) => {
      opened.count += 1;
      if (typeof args[0] === 'string' && (args[0].startsWith('\\\\') || untouched(args[0]))) throw Object.assign(new Error('not touched by the test'), { code: 'ENOENT' });
      return original(...args);
    });
  }
  return opened;
}

const UNC_TMP_ROOT = '\\\\server\\share\\tmp';

test('(Windows): a record path or a temp root in the UNC form with the device prefix \\\\.\\ (UNC in any letter case) is compared in its plain form: exit 2, nothing opened, nothing started', { skip: process.platform !== 'win32' && 'the device prefixes are a form of Windows paths' }, async (t) => {
  const opened = countFileFunctions(t);
  const versionStarts = claudeVersions.count;
  const guests = guestStarts();
  const cases = [
    ['the record path in the \\\\.\\UNC\\ form, the root plain', '\\\\.\\UNC\\server\\share\\tmp\\state.json', [UNC_TMP_ROOT]],
    ['the record path in the \\\\.\\unc\\ form, the root plain', '\\\\.\\unc\\server\\share\\tmp\\state.json', [UNC_TMP_ROOT]],
    ['the record path equal to the root in the \\\\.\\UNC\\ form', '\\\\.\\UNC\\server\\share\\tmp', [UNC_TMP_ROOT]],
    ['the root in the \\\\.\\UNC\\ form, the record path plain', '\\\\server\\share\\tmp\\x\\state.json', ['\\\\.\\UNC\\server\\share\\tmp']],
    ['the root and the record path in the \\\\.\\UNC\\ form', '\\\\.\\UNC\\server\\share\\tmp\\state.json', ['\\\\.\\UNC\\server\\share\\tmp']],
    ['the root in the \\\\.\\Unc\\ form, the record path in the \\\\?\\UNC\\ form', '\\\\?\\UNC\\server\\share\\tmp\\state.json', ['\\\\.\\Unc\\server\\share\\tmp']],
  ];
  const seen = {};
  const expected = {};
  try {
    for (const [label, record, roots] of cases) {
      opened.count = 0;
      const r = await versions(['--state', record], { bindings: bindingsWith(makeVersionStandInsNoFiles()), env: versionEnv(INSTALLED), tempRoots: () => roots });
      seen[label] = { exit: r.exit, lines: r.lines, opened: opened.count };
      expected[label] = { exit: 2, lines: [VERSIONS_USAGE, `usage error: --state: ${LOCATION}`], opened: 0 };
    }
  } finally {
    t.mock.restoreAll();
  }
  assert.deepEqual(seen, expected);
  assert.equal(claudeVersions.count - versionStarts, 0, 'no version start');
  assert.equal(guestStarts() - guests, 0, 'no guest start');
  // the environment variable in the same form, through the counting stand-ins
  await assertRefused([], { option: STATE_ENV, reason: LOCATION, env: { [STATE_ENV]: '\\\\.\\UNC\\server\\share\\tmp\\state.json' }, tempRoots: () => [UNC_TMP_ROOT] });
  // control: the mapped UNC forms beside the root are accepted by the rule (text only, nothing opened)
  for (const record of ['\\\\.\\UNC\\server\\share\\other\\state.json', '\\\\?\\UNC\\server\\share\\tmp-records\\state.json']) {
    assert.equal(placeable(record), true, record);
    assert.equal(atOrBelow(UNC_TMP_ROOT, record), false, record);
  }
});

test('(Windows): a record path in another device spelling (a volume, GLOBALROOT, a pipe) cannot be placed: exit 2 naming the option and the rule, nothing opened, nothing started', { skip: process.platform !== 'win32' && 'the device prefixes are a form of Windows paths' }, async (t) => {
  const tempRoots = () => [path.join(temp.stateBase, 'device-root')];
  const opened = countFileFunctions(t);
  const versionStarts = claudeVersions.count;
  const guests = guestStarts();
  const records = [
    '\\\\?\\Volume{00000000-0000-0000-0000-000000000000}\\x\\state.json',
    '\\\\?\\GLOBALROOT\\Device\\x\\state.json',
    '\\\\.\\Volume{00000000-0000-0000-0000-000000000000}\\x\\state.json',
    '\\\\.\\pipe\\x\\state.json',
  ];
  const seen = {};
  const expected = {};
  try {
    for (const record of records) {
      opened.count = 0;
      const r = await versions(['--state', record], { bindings: bindingsWith(makeVersionStandInsNoFiles()), env: versionEnv(INSTALLED), tempRoots });
      seen[record] = { exit: r.exit, lines: r.lines, opened: opened.count };
      expected[record] = { exit: 2, lines: [VERSIONS_USAGE, `usage error: --state: ${PLACE_REASON}`], opened: 0 };
    }
  } finally {
    t.mock.restoreAll();
  }
  assert.deepEqual(seen, expected);
  assert.equal(claudeVersions.count - versionStarts, 0, 'no version start');
  assert.equal(guestStarts() - guests, 0, 'no guest start');
  // the diagnosis names the option and the rule, not the value
  for (const word of ['Volume', 'GLOBALROOT', 'pipe']) assert.ok(!PLACE_REASON.includes(word), word);
  // the environment variable is held to the same rule, named by its own name
  for (const record of records.slice(0, 2)) await assertRefused([], { option: STATE_ENV, reason: PLACE_REASON, env: { [STATE_ENV]: record }, tempRoots, hidden: ['Volume{', 'GLOBALROOT'] });
});

test('(Windows): a temp root in another device spelling refuses every record path, nothing started; the mapped device forms of a drive path beside the root are accepted', { skip: process.platform !== 'win32' && 'the device prefixes are a form of Windows paths' }, async () => {
  for (const root of ['\\\\?\\Volume{00000000-0000-0000-0000-000000000000}\\tmp', '\\\\?\\GLOBALROOT\\Device\\tmp']) {
    await assertRefused(['--state', path.join(temp.stateBase, 'device-beside.json')], { option: '--state', reason: LOCATION, tempRoots: () => [root] });
  }
  // control: the drive form with either device prefix beside the root is accepted as today
  const tempRoots = () => [path.join(temp.stateBase, 'device-root')];
  const standIns = makeVersionStandIns();
  try {
    for (const record of [`\\\\?\\${path.join(temp.stateBase, 'device-beside.json')}`, `\\\\.\\${path.join(temp.stateBase, 'device-beside.json')}`]) {
      const beside = await versions(['--state', record], { bindings: bindingsWith(standIns), env: versionEnv(INSTALLED), tempRoots });
      assert.equal(beside.exit, CHECKS_DUE_EXIT, `${record}: ${beside.lines.join('\n')}`);
    }
  } finally {
    standIns.cleanup();
  }
});

// ---------------------------------------------------------------------------------------------
// One text per place; the root of a share has one text whichever spelling
// arrived

const SHARE_ROOT = '\\\\server\\share';

test('(Windows): the root of a share in any spelling (the two device prefixes, a trailing separator, a `..` back to it) is the injected temp root: exit 2, nothing opened or read, nothing started; a record path beside it is accepted', { skip: process.platform !== 'win32' && 'the device prefixes are a form of Windows paths' }, async (t) => {
  const opened = countFileFunctions(t);
  const versionStarts = claudeVersions.count;
  const guests = guestStarts();
  const cases = [
    ['the record path \\\\.\\UNC\\server\\share, the root \\\\server\\share', '\\\\.\\UNC\\server\\share', [SHARE_ROOT]],
    ['the record path \\\\?\\UNC\\server\\share, the root \\\\server\\share', '\\\\?\\UNC\\server\\share', [SHARE_ROOT]],
    ['the record path \\\\server\\share\\, the root \\\\server\\share', '\\\\server\\share\\', [SHARE_ROOT]],
    ['the record path \\\\.\\UNC\\server\\share\\x\\.., the root \\\\server\\share', '\\\\.\\UNC\\server\\share\\x\\..', [SHARE_ROOT]],
    ['the record path \\\\server\\share\\state.json, the root \\\\.\\UNC\\server\\share', '\\\\server\\share\\state.json', ['\\\\.\\UNC\\server\\share']],
  ];
  const seen = {};
  const expected = {};
  try {
    for (const [label, record, roots] of cases) {
      opened.count = 0;
      const r = await versions(['--state', record], { bindings: bindingsWith(makeVersionStandInsNoFiles()), env: versionEnv(INSTALLED), tempRoots: () => roots });
      seen[label] = { exit: r.exit, lines: r.lines, opened: opened.count };
      expected[label] = { exit: 2, lines: [VERSIONS_USAGE, `usage error: --state: ${LOCATION}`], opened: 0 };
    }
  } finally {
    t.mock.restoreAll();
  }
  assert.deepEqual(seen, expected);
  assert.equal(claudeVersions.count - versionStarts, 0, 'no version start');
  assert.equal(guestStarts() - guests, 0, 'no guest start');
  // control: a record path on another share of the same server, in the \\.\UNC\ form, is accepted (the
  // counting stand-ins answer for it without reaching a share: no record, every tool changed)
  const control = countFileFunctions(t);
  const standIns = makeVersionStandIns();
  try {
    const beside = await versions(['--state', '\\\\.\\UNC\\server\\other\\state.json'], { bindings: bindingsWith(standIns), env: versionEnv(INSTALLED), tempRoots: () => [SHARE_ROOT] });
    assert.equal(beside.exit, CHECKS_DUE_EXIT, beside.lines.join('\n'));
    assert.ok(control.count > 0, 'the accepted record path is looked at');
  } finally {
    t.mock.restoreAll();
    standIns.cleanup();
  }
});

test('(Windows): atOrBelow is equal at a drive root and at the root of a share in either spelling; a device text whose plain form has no root of its own cannot be placed', { skip: process.platform !== 'win32' && 'the device prefixes are a form of Windows paths' }, () => {
  const seen = {};
  const expected = {};
  const pairs = [
    ['C:\\', '\\\\?\\C:'],
    ['C:\\', '\\\\?\\C:\\'],
    ['\\\\?\\C:', 'C:\\'],
    ['\\\\?\\C:\\', 'c:\\'],
    [SHARE_ROOT, '\\\\.\\UNC\\server\\share'],
    ['\\\\.\\UNC\\server\\share', SHARE_ROOT],
    [`${SHARE_ROOT}\\`, '\\\\?\\UNC\\server\\share'],
  ];
  for (const [root, file] of pairs) {
    seen[`${root} | ${file}`] = atOrBelow(root, file);
    expected[`${root} | ${file}`] = true;
  }
  // control: another share and another drive are not at or below
  for (const [root, file] of [[SHARE_ROOT, '\\\\.\\UNC\\server\\other'], ['C:\\', '\\\\?\\D:\\']]) {
    seen[`${root} | ${file}`] = atOrBelow(root, file);
    expected[`${root} | ${file}`] = false;
  }
  // a UNC device text with a server but no share: its plain form would take the drive of the current
  // folder on the second resolution, so it cannot be placed
  for (const file of ['\\\\?\\UNC\\server', '\\\\.\\UNC\\server\\']) {
    seen[`placeable ${file}`] = placeable(file);
    expected[`placeable ${file}`] = false;
  }
  for (const file of ['\\\\?\\UNC\\server\\share', 'C:\\', '\\\\?\\C:']) {
    seen[`placeable ${file}`] = placeable(file);
    expected[`placeable ${file}`] = true;
  }
  assert.deepEqual(seen, expected);
});

// ---------------------------------------------------------------------------------------------
// A path can be placed only when its plain form carries a complete root of
// its own, and the root after the second resolution is that same root; nothing is taken from the working
// folder. The working folder and the temp root are injected, never those of the test process.

/** A working folder on a share (text only: no share is reached). */
const UNC_CWD = '\\\\host\\work\\project';
const UNC_TEMP = 'C:\\Temp';
/** Record paths whose plain form has no complete root of its own. */
const UNC_NOT_PLACED = Object.freeze(['\\\\?\\UNC\\server', '\\\\.\\UNC\\server\\', '\\\\server', '\\\\?\\UNC\\']);
/** Record paths with a complete root of their own (the controls). */
const UNC_PLACED = Object.freeze(['\\\\?\\UNC\\server\\share\\state.json', '\\\\host\\work\\state.json', 'D:\\state.json']);
/** The resolution against the injected working folder. */
const inUncCwd = (text) => path.win32.resolve(UNC_CWD, text);

test('(Windows): with the working folder on a share and the temp root on drive C, a record path without a complete root of its own (the four UNC texts without a share) is exit 2 with the reason of a path that cannot be placed, nothing opened or read, nothing started; a record path with a complete root is accepted', { skip: process.platform !== 'win32' && 'the device prefixes are a form of Windows paths' }, async (t) => {
  // the control on another drive is answered by the counting stand-ins as well, never looked up
  const opened = countFileFunctions(t, (file) => file === 'D:\\state.json');
  const versionStarts = claudeVersions.count;
  const guests = guestStarts();
  const seen = {};
  const expected = {};
  try {
    for (const record of UNC_NOT_PLACED) {
      opened.count = 0;
      const r = await versions(['--state', record], { bindings: bindingsWith(makeVersionStandInsNoFiles()), env: versionEnv(INSTALLED), cwd: UNC_CWD, tempRoots: () => [UNC_TEMP] });
      seen[record] = { exit: r.exit, lines: r.lines, opened: opened.count };
      expected[record] = { exit: 2, lines: [VERSIONS_USAGE, `usage error: --state: ${PLACE_REASON}`], opened: 0 };
    }
    seen.starts = { version: claudeVersions.count - versionStarts, guest: guestStarts() - guests };
    expected.starts = { version: 0, guest: 0 };
    // the same through the environment variable; the starts are counted after each case of this loop too
    for (const record of UNC_NOT_PLACED) {
      opened.count = 0;
      const r = await versions([], { bindings: bindingsWith(makeVersionStandInsNoFiles()), env: { [STATE_ENV]: record }, cwd: UNC_CWD, tempRoots: () => [UNC_TEMP] });
      seen[`${STATE_ENV} ${record}`] = { exit: r.exit, lines: r.lines, opened: opened.count, starts: { version: claudeVersions.count - versionStarts, guest: guestStarts() - guests } };
      expected[`${STATE_ENV} ${record}`] = { exit: 2, lines: [VERSIONS_USAGE, `usage error: ${STATE_ENV}: ${PLACE_REASON}`], opened: 0, starts: { version: 0, guest: 0 } };
    }
    // controls: accepted, a full run through the counting stand-ins (no record, every tool changed)
    const standIns = makeVersionStandIns();
    try {
      for (const record of UNC_PLACED) {
        opened.count = 0;
        const r = await versions(['--state', record], { bindings: bindingsWith(standIns), env: versionEnv(INSTALLED), cwd: UNC_CWD, tempRoots: () => [UNC_TEMP] });
        seen[`control ${record}`] = { exit: r.exit, lines: r.lines, lookedAt: opened.count > 0 };
        expected[`control ${record}`] = { exit: CHECKS_DUE_EXIT, lines: ['claude: changed - installed 2.1.319, no record; due: B2, B3', 'codex: changed - installed 0.167.0-alpha.3.2, no record; due: B2, B3', 'vibe: changed - installed 3.1.3, no record; due: B2, B3'], lookedAt: true };
      }
    } finally {
      standIns.cleanup();
    }
  } finally {
    t.mock.restoreAll();
  }
  assert.deepEqual(seen, expected);
});

test('(Windows): placeable decides on the parsed root of the plain form (a drive root or the root of a share can be placed; an empty root, a lone separator, a drive letter without the separator and a device prefix cannot) and on the root after the second resolution (equal to it, apart from the letter case and a separator at the end); with the working folder on a share nothing is taken from it', { skip: process.platform !== 'win32' && 'the device prefixes are a form of Windows paths' }, () => {
  const seen = {};
  const expected = {};
  // each kind of root, with a resolution that changes nothing (the root of each text is decided as it is)
  const unchanged = (text) => text;
  const kinds = [
    ['a drive root', 'D:\\state.json', true],
    ['a drive root alone', 'D:\\', true],
    ['a drive root in the \\\\?\\ form', '\\\\?\\D:\\state.json', true],
    ['the root of a share', '\\\\server\\share\\state.json', true],
    ['the root of a share without the separator at the end', '\\\\server\\share', true],
    ['the root of a share in the \\\\.\\UNC\\ form', '\\\\.\\UNC\\server\\share\\state.json', true],
    ['an empty root', 'state.json', false],
    ['the root \\', '\\state.json', false],
    ['the root \\ of a server without a share', '\\\\server', false],
    ['X: without the separator', 'D:state.json', false],
    ['the device prefix of a volume', '\\\\?\\Volume{00000000-0000-0000-0000-000000000000}\\x', false],
    ['the device prefix of GLOBALROOT', '\\\\?\\GLOBALROOT\\Device\\x', false],
    ['the device prefix of a pipe', '\\\\.\\pipe\\x', false],
    ['the device prefix \\\\?\\UNC without a server', '\\\\?\\UNC', false],
  ];
  for (const [label, file, placed] of kinds) {
    seen[label] = placeable(file, unchanged);
    expected[label] = placed;
  }
  // the second resolution: a root that moves cannot be placed; another letter case or a separator at the
  // end of the root is the same root
  const moving = (from, to) => (text) => (text === from ? to : text);
  const second = [
    ['a drive root resolved to a share', '\\\\?\\D:\\state.json', moving('D:\\state.json', '\\\\host\\work\\state.json'), false],
    ['a drive root resolved to another drive', '\\\\?\\D:\\state.json', moving('D:\\state.json', 'E:\\state.json'), false],
    ['the root of a share resolved to another share', '\\\\?\\UNC\\server\\share', moving('\\\\server\\share', '\\\\server\\other\\'), false],
    ['a drive root resolved in another letter case', '\\\\?\\D:\\state.json', moving('D:\\state.json', 'd:\\STATE.json'), true],
    ['the root of a share resolved with a separator at the end and in another letter case', '\\\\?\\UNC\\server\\share', moving('\\\\server\\share', '\\\\SERVER\\Share\\'), true],
  ];
  for (const [label, file, resolve, placed] of second) {
    seen[label] = placeable(file, resolve);
    expected[label] = placed;
  }
  // these texts against the working folder on a share
  for (const file of UNC_NOT_PLACED) {
    seen[`${UNC_CWD}: ${file}`] = placeable(file, inUncCwd);
    expected[`${UNC_CWD}: ${file}`] = false;
  }
  for (const file of [...UNC_PLACED, '//server/share/state.json', 'state.json']) {
    seen[`${UNC_CWD}: ${file}`] = placeable(file, inUncCwd);
    expected[`${UNC_CWD}: ${file}`] = true;
  }
  assert.deepEqual(seen, expected);
});

// ---------------------------------------------------------------------------------------------
// Accepted limit: a share path is written with one
// separator between the server and the share; a text with more than one separator between them cannot be
// placed and is refused to the safe side.

const DOUBLED_CWD = 'C:\\project';
const DOUBLED_TEMP = 'C:\\Temp';
// the promised wording, written out here and not taken from the product module
const DOUBLED_NOT_PLACED = 'cannot be placed against the workspace root of the runs (a device path that is neither a drive nor a UNC path)';

test('accepted limit (Windows): a record path with more than one separator between the server and the share is exit 2 with the reason of a path that cannot be placed, through --state and the environment variable, nothing opened or read, nothing started; the same path with one separator is accepted', { skip: process.platform !== 'win32' && 'the share spelling is a form of Windows paths' }, async (t) => {
  const opened = countFileFunctions(t);
  const versionStarts = claudeVersions.count;
  const guests = guestStarts();
  const doubled = '\\\\host\\\\work\\state.json';
  const single = '\\\\host\\work\\state.json';
  const starts = () => ({ version: claudeVersions.count - versionStarts, guest: guestStarts() - guests });
  const seen = {};
  const expected = {};
  try {
    for (const [label, args, env, source] of [
      ['--state', ['--state', doubled], versionEnv(INSTALLED), '--state'],
      [STATE_ENV, [], { [STATE_ENV]: doubled }, STATE_ENV],
    ]) {
      opened.count = 0;
      const r = await versions(args, { bindings: bindingsWith(makeVersionStandInsNoFiles()), env, cwd: DOUBLED_CWD, tempRoots: () => [DOUBLED_TEMP] });
      seen[label] = { exit: r.exit, lines: r.lines, opened: opened.count, starts: starts() };
      expected[label] = { exit: 2, lines: [VERSIONS_USAGE, `usage error: ${source}: ${DOUBLED_NOT_PLACED}`], opened: 0, starts: { version: 0, guest: 0 } };
    }
    seen.placeable = { doubled: placeable(doubled, (text) => path.win32.resolve(DOUBLED_CWD, text)), single: placeable(single, (text) => path.win32.resolve(DOUBLED_CWD, text)) };
    expected.placeable = { doubled: false, single: true };
    // control: the same path with one separator is accepted, a full run through the counting stand-ins
    // (the share is never reached: no record, every tool changed)
    const standIns = makeVersionStandIns();
    try {
      opened.count = 0;
      const r = await versions(['--state', single], { bindings: bindingsWith(standIns), env: versionEnv(INSTALLED), cwd: DOUBLED_CWD, tempRoots: () => [DOUBLED_TEMP] });
      seen.control = { exit: r.exit, lines: r.lines, lookedAt: opened.count > 0 };
      expected.control = { exit: CHECKS_DUE_EXIT, lines: ['claude: changed - installed 2.1.319, no record; due: B2, B3', 'codex: changed - installed 0.167.0-alpha.3.2, no record; due: B2, B3', 'vibe: changed - installed 3.1.3, no record; due: B2, B3'], lookedAt: true };
    } finally {
      standIns.cleanup();
    }
  } finally {
    t.mock.restoreAll();
  }
  assert.deepEqual(seen, expected);
});

// ---------------------------------------------------------------------------------------------
// Secret probe, with the command as a real process

test('secret: an access value of the caller reaches the stand-in but never the output of versions, stderr or the record file', () => {
  const secret = `mq-synthetic-access-${process.pid}-3b9e1c7d5a`;
  const old = writeState('secret.json', { claude: { version: '2.1.300', checked: '2026-11-01' } });
  const before = fs.readFileSync(old);
  const runs = [['versions', '--state', old], ['versions', '--state', old, '--check', 'claude'], ['versions', '--state', old, '--check', 'codex'], ['versions', '--state', old, '--check', 'vibe', '--model', 'model-under-test']];
  for (const args of runs) {
    for (const json of [false, true]) {
      const marker = path.join(temp.stateBase, `marker-${process.pid}-${args.length}-${json}.jsonl`);
      const env = { ...process.env, MQ_ASK_STAND_IN: SECRET_STAND_IN, MQ_SECRET_NAME: 'MQ_TEST_ACCESS_TOKEN', MQ_TEST_ACCESS_TOKEN: secret, MQ_SECRET_MARKER: marker, CODEX_HOME: temp.stateBase };
      const run = spawnSync(process.execPath, [ENTRY, ...args, ...(json ? ['--json'] : [])], { env, encoding: 'utf8', timeout: 120000 });
      const label = `${args.join(' ')}${json ? ' --json' : ''}`;
      const received = fs.readFileSync(marker, 'utf8').split('\n').filter((line) => line !== '').map((line) => JSON.parse(line));
      assert.ok(received.length >= 1 && received.every((entry) => entry.received === secret), `${label}: the value reached the stand-in`);
      assert.equal(run.status, CHECKS_DUE_EXIT, `${label}: ${run.stdout}${run.stderr}`);
      assert.ok(!run.stdout.includes(secret), `${label} stdout: ${run.stdout}`);
      assert.ok(!run.stderr.includes(secret), `${label} stderr`);
      assert.deepEqual(fs.readFileSync(old), before, `${label}: the record file is unchanged`);
      if (json) JSON.parse(run.stdout);
      fs.rmSync(marker);
    }
  }
  assert.ok(!fs.readFileSync(old, 'utf8').includes(secret));
});
