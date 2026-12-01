// Resolving the real program of Mistral Vibe. The program is only looked for here, never
// started: no test in this file runs it.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveVibe } from '../tools/vibe/resolve.mjs';
import { RESULT_STATES } from '../protocol/contract.mjs';
import { tryLink } from './helpers.mjs';

const NOT_FOUND = 'vibe not found on the search path';

/** A reviewed workspace for the calls below that are not about the workspace itself. */
const REVIEWED = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-reviewed-'));
after(() => fs.rmSync(REVIEWED, { recursive: true, force: true }));

const resolve = (env, platform = 'win32', root = REVIEWED) => resolveVibe({ env, platform, root });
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

test('tool unreachable: the search path holds no vibe, result skipped with a reason', () => {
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
    fs.writeFileSync(path.join(dir, 'vibe.exe'), 'x');
    assert.equal(resolve({ Path: dir }).command, canonical(path.join(dir, 'vibe.exe')));
  });
});

test('the measured program form, vibe.exe on the search path, is used as it is', () => {
  withDir((dir) => {
    const exe = path.join(dir, 'vibe.exe');
    fs.writeFileSync(exe, 'x');
    assert.deepEqual(resolve({ PATH: dir }), { ok: true, command: canonical(exe), leadingArgs: [], via: 'program' });
  });
});

test('on other systems the program named vibe on the search path is used', (t) => {
  if (path.delimiter !== ':') {
    t.skip('the search path separator of this machine is not ":", so a temp folder path would be split');
    return;
  }
  withDir((dir) => {
    const program = path.join(dir, 'vibe');
    fs.writeFileSync(program, 'x');
    assert.deepEqual(resolve({ PATH: dir }, 'linux'), { ok: true, command: canonical(program), leadingArgs: [], via: 'program' });
  });
});

test('a relative search path entry is never used', (t) => {
  withDir((dir) => {
    fs.writeFileSync(path.join(dir, 'vibe.exe'), 'x');
    const relative = path.relative(process.cwd(), dir);
    if (path.isAbsolute(relative)) {
      t.skip('the temp folder is on another drive than the working directory, no relative path exists');
      return;
    }
    assert.deepEqual(resolve({ PATH: relative }), skippedWith(NOT_FOUND));
    assert.equal(resolve({ PATH: `${relative};${dir}` }).command, canonical(path.join(dir, 'vibe.exe')));
  });
});

test('no other program form is a candidate: a command wrapper, a script or another tool name is skipped', () => {
  withDir((dir) => {
    for (const name of ['vibe.cmd', 'vibe.bat', 'vibe.ps1', 'vibe.py', 'vibe', 'claude.exe', 'vibe.exe.txt']) {
      fs.writeFileSync(path.join(dir, name), 'x');
    }
    assert.deepEqual(resolve({ PATH: dir }), skippedWith(NOT_FOUND));
  });
});

test('a folder named vibe.exe is not a program, the search moves on to the next entry', () => {
  withDir((first) => {
    withDir((second) => {
      fs.mkdirSync(path.join(first, 'vibe.exe'));
      const exe = path.join(second, 'vibe.exe');
      fs.writeFileSync(exe, 'x');
      assert.deepEqual(resolve({ PATH: first }), skippedWith(NOT_FOUND));
      assert.equal(resolve({ PATH: `${first};${second}` }).command, canonical(exe));
    });
  });
});

// ---------------------------------------------------------------------------------------------
// The reviewed workspace never supplies the guest program

test('a search path entry inside the reviewed workspace is skipped, the next entry outside is used', () => {
  withWorkspace(({ ws, outside }) => {
    fs.writeFileSync(path.join(ws, 'vibe.exe'), 'x');
    fs.mkdirSync(path.join(ws, 'bin'));
    fs.writeFileSync(path.join(ws, 'bin', 'vibe.exe'), 'x');
    const real = path.join(outside, 'vibe.exe');
    fs.writeFileSync(real, 'x');
    for (const entry of [ws, path.join(ws, 'bin')]) {
      assert.deepEqual(resolve({ PATH: entry }, 'win32', ws), skippedWith(NOT_FOUND), entry);
      assert.equal(resolve({ PATH: `${entry};${outside}` }, 'win32', ws).command, canonical(real), entry);
    }
  });
});

test('vibe.exe linked into the workspace is refused, the valid entry after it is used', (t) => {
  withWorkspace(({ ws, outside }) => {
    fs.writeFileSync(path.join(ws, 'vibe.exe'), 'x');
    const linkDir = path.join(outside, 'linked');
    fs.mkdirSync(linkDir);
    if (!tryLink(t, path.join(ws, 'vibe.exe'), path.join(linkDir, 'vibe.exe'), 'file')) return;
    const real = path.join(outside, 'vibe.exe');
    fs.writeFileSync(real, 'x');
    assert.deepEqual(resolve({ PATH: linkDir }, 'win32', ws), skippedWith(NOT_FOUND));
    assert.equal(resolve({ PATH: `${linkDir};${outside}` }, 'win32', ws).command, canonical(real));
  });
});

test('a search path entry that is a link into the workspace is skipped', (t) => {
  withWorkspace(({ ws, outside }) => {
    fs.writeFileSync(path.join(ws, 'vibe.exe'), 'x');
    const linkDir = path.join(outside, 'dirlink');
    if (!tryLink(t, ws, linkDir, 'junction')) return;
    assert.deepEqual(resolve({ PATH: linkDir }, 'win32', ws), skippedWith(NOT_FOUND));
  });
});

test('without a workspace root the resolver resolves nothing', () => {
  withDir((dir) => {
    fs.writeFileSync(path.join(dir, 'vibe.exe'), 'x');
    for (const root of [undefined, '', 5]) {
      assert.deepEqual(resolveVibe({ env: { PATH: dir }, platform: 'win32', root }), skippedWith('workspace root missing'), String(root));
    }
    assert.deepEqual(resolveVibe({ env: { PATH: dir }, platform: 'win32', root: path.join(dir, 'does-not-exist') }), skippedWith('workspace root not readable'));
  });
});

test('the resolver returns a result on bad input instead of throwing', () => {
  for (const bad of [undefined, null, 5, {}, { env: null }, { env: { PATH: 5 } }]) {
    let result;
    assert.doesNotThrow(() => { result = resolveVibe(bad); });
    assert.equal(result.ok, false);
    assert.equal(result.state, 'skipped');
  }
});

test('on this machine the real program is only looked for, never started (skipped when vibe is not installed)', (t) => {
  const result = resolveVibe({ env: process.env, root: REVIEWED });
  if (!result.ok) {
    t.skip(`vibe is not installed on this machine: ${result.reason}`);
    return;
  }
  assert.ok(fs.statSync(result.command).isFile());
  assert.deepEqual(result.leadingArgs, []);
});
