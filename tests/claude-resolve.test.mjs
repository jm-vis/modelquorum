// Resolving the real program of Claude Code (also next to the Windows command wrapper, whose
// content is never read), and the self-test script.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolveClaude } from '../tools/claude/resolve.mjs';
import { RESULT_STATES } from '../protocol/contract.mjs';
import { tryLink } from './helpers.mjs';

/** The fixed relative location of the program beside `claude.cmd` (measured install layout). */
const INSTALL_LOCATION = ['node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe'];

const NOT_FOUND = 'claude not found on the search path';
const NOT_AT_LOCATION = 'command wrapper found, program not at the measured install location';

/** A reviewed workspace for the calls below that are not about the workspace itself. */
const REVIEWED = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-reviewed-'));
after(() => fs.rmSync(REVIEWED, { recursive: true, force: true }));

const resolve = (env, platform = 'win32', root = REVIEWED) => resolveClaude({ env, platform, root });
const skippedWith = (reason) => ({ ok: false, state: 'skipped', exit: RESULT_STATES.skipped, reason });
const canonical = (file) => fs.realpathSync.native(file);

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'mq-resolve-'));
}

function withDir(fn) {
  const dir = tempDir();
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** A base folder with `workspace` and `outside` below it. */
function withWorkspace(fn) {
  const base = tempDir();
  const ws = path.join(base, 'workspace');
  const outside = path.join(base, 'outside');
  fs.mkdirSync(ws);
  fs.mkdirSync(outside);
  try {
    return fn({ ws, outside });
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}

/** The wrapper file and, when asked, the program at the fixed install location. */
function installWrapper(dir, { withProgram, content = '' }) {
  fs.writeFileSync(path.join(dir, 'claude.cmd'), content);
  const program = path.join(dir, ...INSTALL_LOCATION);
  fs.mkdirSync(path.dirname(program), { recursive: true });
  if (withProgram) fs.writeFileSync(program, 'x');
  return program;
}

test('tool unreachable: the search path holds no claude, result skipped with a reason', () => {
  withDir((dir) => {
    for (const platform of ['win32', 'linux']) {
      assert.deepEqual(resolve({ PATH: dir }, platform), skippedWith(NOT_FOUND));
    }
  });
});

test('tool unreachable: no search path in the environment, result skipped with a reason', () => {
  for (const env of [{}, { PATH: '' }, { Other: 'x' }]) {
    assert.deepEqual(resolve(env), skippedWith('no search path in the environment'));
  }
});

test('the search path key is found in any letter case, like on Windows', () => {
  withDir((dir) => {
    fs.writeFileSync(path.join(dir, 'claude.exe'), 'x');
    assert.equal(resolve({ Path: dir }).command, canonical(path.join(dir, 'claude.exe')));
  });
});

test('a direct claude.exe on the search path is used as it is', () => {
  withDir((dir) => {
    const exe = path.join(dir, 'claude.exe');
    fs.writeFileSync(exe, 'x');
    assert.deepEqual(resolve({ PATH: dir }), { ok: true, command: canonical(exe), leadingArgs: [], via: 'program' });
  });
});

test('on other systems the program named claude on the search path is used', (t) => {
  if (path.delimiter !== ':') {
    t.skip('the search path separator of this machine is not ":", so a temp folder path would be split');
    return;
  }
  withDir((dir) => {
    const program = path.join(dir, 'claude');
    fs.writeFileSync(program, 'x');
    assert.deepEqual(resolve({ PATH: dir }, 'linux'), { ok: true, command: canonical(program), leadingArgs: [], via: 'program' });
  });
});

test('a relative search path entry is never used', (t) => {
  withDir((dir) => {
    fs.writeFileSync(path.join(dir, 'claude.exe'), 'x');
    const relative = path.relative(process.cwd(), dir);
    if (path.isAbsolute(relative)) {
      t.skip('the temp folder is on another drive than the working directory, no relative path exists');
      return;
    }
    assert.deepEqual(resolve({ PATH: relative }), skippedWith(NOT_FOUND));
    assert.equal(resolve({ PATH: `${relative};${dir}` }).command, canonical(path.join(dir, 'claude.exe')));
  });
});

// ---------------------------------------------------------------------------------------------
// The command wrapper: only its existence counts, the program is at the fixed install location

test('wrapper present, program at the fixed install location: resolved to its canonical path', () => {
  withDir((dir) => {
    const program = installWrapper(dir, { withProgram: true });
    assert.deepEqual(resolve({ PATH: dir }), { ok: true, command: canonical(program), leadingArgs: [], via: 'command wrapper' });
  });
});

test('wrapper present, fixed install location empty: skipped with its own reason', () => {
  withDir((dir) => {
    installWrapper(dir, { withProgram: false });
    assert.deepEqual(resolve({ PATH: dir }), skippedWith(NOT_AT_LOCATION));
  });
});

test('the wrapper content is irrelevant: empty, arbitrary lines and a decoy invocation give the same result', () => {
  withDir((dir) => {
    fs.mkdirSync(path.join(dir, 'decoy'));
    fs.writeFileSync(path.join(dir, 'decoy', 'claude.exe'), 'x');
    const program = installWrapper(dir, { withProgram: true });
    const contents = ['', 'random text\r\nGOTO x\r\n:x\r\n', '@ECHO off\r\n"%~dp0\\decoy\\claude.exe" %*\r\n'];
    for (const content of contents) {
      fs.writeFileSync(path.join(dir, 'claude.cmd'), content);
      assert.deepEqual(resolve({ PATH: dir }), { ok: true, command: canonical(program), leadingArgs: [], via: 'command wrapper' }, JSON.stringify(content));
    }
  });
});

test('the wrapper is never read: a wrapper entry that cannot be read as a file still resolves by existence', () => {
  withDir((dir) => {
    const program = installWrapper(dir, { withProgram: true });
    fs.rmSync(path.join(dir, 'claude.cmd'));
    fs.mkdirSync(path.join(dir, 'claude.cmd'));
    assert.deepEqual(resolve({ PATH: dir }), { ok: true, command: canonical(program), leadingArgs: [], via: 'command wrapper' });
  });
});

test('the wrapper is only a Windows candidate', () => {
  withDir((dir) => {
    installWrapper(dir, { withProgram: true });
    assert.deepEqual(resolve({ PATH: dir }, 'linux'), skippedWith(NOT_FOUND));
  });
});

test('a refused candidate moves on: a wrapper without program does not end the search', () => {
  withDir((first) => {
    withDir((second) => {
      installWrapper(first, { withProgram: false });
      const exe = path.join(second, 'claude.exe');
      fs.writeFileSync(exe, 'x');
      assert.equal(resolve({ PATH: `${first};${second}` }).command, canonical(exe));
    });
  });
});

// ---------------------------------------------------------------------------------------------
// The reviewed workspace never supplies the guest program

test('a search path entry inside the reviewed workspace is skipped, the next entry outside is used', () => {
  withWorkspace(({ ws, outside }) => {
    fs.writeFileSync(path.join(ws, 'claude.exe'), 'x');
    fs.mkdirSync(path.join(ws, 'bin'));
    fs.writeFileSync(path.join(ws, 'bin', 'claude.exe'), 'x');
    installWrapper(ws, { withProgram: true });
    const real = path.join(outside, 'claude.exe');
    fs.writeFileSync(real, 'x');
    for (const entry of [ws, path.join(ws, 'bin')]) {
      assert.deepEqual(resolve({ PATH: entry }, 'win32', ws), skippedWith(NOT_FOUND), entry);
      assert.equal(resolve({ PATH: `${entry};${outside}` }, 'win32', ws).command, canonical(real), entry);
    }
  });
});

test('claude.exe linked into the workspace is refused, the valid wrapper candidate beside it is used', (t) => {
  withWorkspace(({ ws, outside }) => {
    fs.writeFileSync(path.join(ws, 'claude.exe'), 'x');
    if (!tryLink(t, path.join(ws, 'claude.exe'), path.join(outside, 'claude.exe'), 'file')) return;
    const program = installWrapper(outside, { withProgram: true });
    assert.deepEqual(resolve({ PATH: outside }, 'win32', ws), { ok: true, command: canonical(program), leadingArgs: [], via: 'command wrapper' });
  });
});

test('claude.cmd linked to a file inside the workspace is skipped, even with a program at the fixed location', (t) => {
  withWorkspace(({ ws, outside }) => {
    installWrapper(outside, { withProgram: true });
    fs.rmSync(path.join(outside, 'claude.cmd'));
    fs.writeFileSync(path.join(ws, 'claude.cmd'), '');
    if (!tryLink(t, path.join(ws, 'claude.cmd'), path.join(outside, 'claude.cmd'), 'file')) return;
    assert.deepEqual(resolve({ PATH: outside }, 'win32', ws), skippedWith(NOT_FOUND));
  });
});

test('a program at the fixed location that is a link into the workspace is skipped', (t) => {
  withWorkspace(({ ws, outside }) => {
    const program = installWrapper(outside, { withProgram: false });
    fs.writeFileSync(path.join(ws, 'claude.exe'), 'x');
    if (!tryLink(t, path.join(ws, 'claude.exe'), program, 'file')) return;
    assert.deepEqual(resolve({ PATH: outside }, 'win32', ws), skippedWith(NOT_AT_LOCATION));
  });
});

test('without a workspace root the resolver resolves nothing', () => {
  withDir((dir) => {
    fs.writeFileSync(path.join(dir, 'claude.exe'), 'x');
    for (const root of [undefined, '', 5]) {
      assert.deepEqual(resolveClaude({ env: { PATH: dir }, platform: 'win32', root }), skippedWith('workspace root missing'), String(root));
    }
  });
});

test('the resolver returns a result on bad input instead of throwing', () => {
  for (const bad of [undefined, null, 5, {}, { env: null }, { env: { PATH: 5 } }]) {
    let result;
    assert.doesNotThrow(() => { result = resolveClaude(bad); });
    assert.equal(result.ok, false);
    assert.equal(result.state, 'skipped');
  }
});

test('on this machine the real program is resolved (skipped when claude is not installed)', (t) => {
  const result = resolveClaude({ env: process.env, root: REVIEWED });
  if (!result.ok) {
    t.skip(`claude is not installed on this machine: ${result.reason}`);
    return;
  }
  assert.ok(fs.statSync(result.command).isFile());
  assert.ok(!result.command.toLowerCase().endsWith('.cmd'));
});

// ---------------------------------------------------------------------------------------------
// scripts/selftest.mjs

const SELFTEST = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'selftest.mjs');

function selftest(args, env) {
  return spawnSync(process.execPath, [SELFTEST, ...args], { env, encoding: 'utf8', timeout: 60000 });
}

test('selftest: a missing tool is skipped with its reason, exit code 13, never green', () => {
  withDir((dir) => {
    const run = selftest(['claude'], { ...process.env, PATH: dir, Path: dir });
    assert.equal(run.status, RESULT_STATES.skipped);
    assert.ok(run.stdout.includes('resolve: skipped - claude not found on the search path'), run.stdout);
    assert.ok(run.stdout.trimEnd().endsWith('result: skipped (13) - claude not found on the search path'), run.stdout);
    assert.ok(!run.stdout.includes('approved'));
  });
});

test('selftest: an unknown tool or no tool is a usage error, not a state', () => {
  // `vibe` is a tool of the script; a name no tool carries stands in its place.
  for (const args of [[], ['no-such-tool'], ['claude', 'extra'], ['codex', 'extra']]) {
    const run = selftest(args, process.env);
    assert.equal(run.status, 2, args.join(' '));
    assert.equal(run.stdout.trimEnd(), 'usage: node scripts/selftest.mjs claude|codex|vibe', run.stdout);
  }
});

test('selftest vibe: a missing tool (empty search path) is skipped with its reason, exit code 13, never green', () => {
  withDir((dir) => {
    const run = selftest(['vibe'], { ...process.env, PATH: dir, Path: dir });
    assert.equal(run.status, RESULT_STATES.skipped, run.stderr);
    assert.ok(run.stdout.includes('resolve: skipped - vibe not found on the search path'), run.stdout);
    assert.ok(run.stdout.trimEnd().endsWith('result: skipped (13) - vibe not found on the search path'), run.stdout);
    assert.ok(!run.stdout.includes('approved'));
  });
});
