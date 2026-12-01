// Resolving the real program of Codex: the program itself, never a script wrapper, the one
// subfolder of the app program folder, and never a program supplied by the reviewed workspace. The
// wrappers and the program are only looked at, never read and never started.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveCodex } from '../tools/codex/resolve.mjs';
import { createCallPath } from '../tools/codex/call-path.mjs';
import { makeRig, standInProgram } from './codex-helpers.mjs';
import { RESULT_STATES } from '../protocol/contract.mjs';
import { tryLink } from './helpers.mjs';

const NOT_FOUND = 'codex not found on the search path or in the app program folder';
const MORE_THAN_ONE = 'more than one program folder with a codex.exe under the app program folder, not guessing';

/** A reviewed workspace for the calls below that are not about the workspace itself. */
const REVIEWED = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-test-reviewed-'));
after(() => fs.rmSync(REVIEWED, { recursive: true, force: true }));

const resolve = (env, platform = 'win32', root = REVIEWED) => resolveCodex({ env, platform, root });
const skippedWith = (reason) => ({ ok: false, state: 'skipped', exit: RESULT_STATES.skipped, reason });
const canonical = (file) => fs.realpathSync.native(file);

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'mq-test-resolve-'));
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

/** The app program folder below a stand-in LOCALAPPDATA, with the given subfolders (each with a program). */
function appFolder(localAppData, ...ids) {
  const bin = path.join(localAppData, 'OpenAI', 'Codex', 'bin');
  fs.mkdirSync(bin, { recursive: true });
  const programs = [];
  for (const id of ids) {
    fs.mkdirSync(path.join(bin, id));
    const program = path.join(bin, id, 'codex.exe');
    fs.writeFileSync(program, 'x');
    programs.push(program);
  }
  return { bin, programs };
}

test('tool unreachable: nothing on the search path, no app folder, result skipped with a reason', () => {
  withDir((dir) => {
    assert.deepEqual(resolve({ PATH: dir, LOCALAPPDATA: dir }), skippedWith(NOT_FOUND));
    assert.deepEqual(resolve({ PATH: dir }), skippedWith(NOT_FOUND), 'no LOCALAPPDATA');
    assert.deepEqual(resolve({ LOCALAPPDATA: dir }), skippedWith(NOT_FOUND), 'no search path');
    assert.deepEqual(resolve({}), skippedWith(NOT_FOUND), 'nothing at all');
    assert.deepEqual(resolve({ PATH: '', LOCALAPPDATA: '' }), skippedWith(NOT_FOUND));
  });
});

test('the locations are measured on Windows only: another platform is skipped with its reason', () => {
  withDir((dir) => {
    fs.writeFileSync(path.join(dir, 'codex.exe'), 'x');
    fs.writeFileSync(path.join(dir, 'codex'), 'x');
    for (const platform of ['linux', 'darwin']) {
      assert.deepEqual(resolve({ PATH: dir }, platform), skippedWith('codex locations are measured on Windows only'), platform);
    }
  });
});

test('the search path and the app folder are found by name in any letter case, like on Windows', () => {
  withDir((dir) => {
    fs.writeFileSync(path.join(dir, 'codex.exe'), 'x');
    assert.equal(resolve({ Path: dir }).command, canonical(path.join(dir, 'codex.exe')));
    assert.equal(resolve({ path: dir }).command, canonical(path.join(dir, 'codex.exe')));
  });
  withDir((dir) => {
    const { programs } = appFolder(dir, 'abc');
    assert.equal(resolve({ LocalAppData: dir }).command, canonical(programs[0]));
  });
});

test('a codex.exe on the search path is used as it is', () => {
  withDir((dir) => {
    const exe = path.join(dir, 'codex.exe');
    fs.writeFileSync(exe, 'x');
    assert.deepEqual(resolve({ PATH: dir }), { ok: true, command: canonical(exe), leadingArgs: [], via: 'program' });
  });
});

test('script wrappers and a bare name on the search path are never the program, and their content is irrelevant', () => {
  withDir((dir) => {
    for (const name of ['codex.ps1', 'codex.cmd', 'codex.bat', 'codex']) fs.writeFileSync(path.join(dir, name), '@echo off\r\n"decoy.exe" %*\r\n');
    assert.deepEqual(resolve({ PATH: dir }), skippedWith(NOT_FOUND));
  });
});

test('the wrappers are never read: a wrapper that cannot be read as a file changes nothing', () => {
  withDir((dir) => {
    withDir((appData) => {
      const { programs } = appFolder(appData, 'abc');
      for (const name of ['codex.ps1', 'codex.cmd']) fs.mkdirSync(path.join(dir, name));
      assert.deepEqual(resolve({ PATH: dir, LOCALAPPDATA: appData }), { ok: true, command: canonical(programs[0]), leadingArgs: [], via: 'app program folder' });
    });
  });
});

test('script wrappers on the search path with the program in the app folder: the program of the app folder', () => {
  withDir((dir) => {
    withDir((appData) => {
      fs.writeFileSync(path.join(dir, 'codex.ps1'), '');
      fs.writeFileSync(path.join(dir, 'codex.cmd'), '');
      const { programs } = appFolder(appData, 'abc');
      const result = resolve({ PATH: dir, LOCALAPPDATA: appData });
      assert.equal(result.ok, true);
      assert.equal(result.command, canonical(programs[0]));
      assert.ok(!result.command.toLowerCase().endsWith('.cmd') && !result.command.toLowerCase().endsWith('.ps1'));
    });
  });
});

test('a relative search path entry is never used', (t) => {
  withDir((dir) => {
    fs.writeFileSync(path.join(dir, 'codex.exe'), 'x');
    const relative = path.relative(process.cwd(), dir);
    if (path.isAbsolute(relative)) {
      t.skip('the temp folder is on another drive than the working directory, no relative path exists');
      return;
    }
    assert.deepEqual(resolve({ PATH: relative }), skippedWith(NOT_FOUND));
    assert.equal(resolve({ PATH: `${relative};${dir}` }).command, canonical(path.join(dir, 'codex.exe')));
  });
});

test('the search path comes before the app folder', () => {
  withDir((dir) => {
    withDir((appData) => {
      const exe = path.join(dir, 'codex.exe');
      fs.writeFileSync(exe, 'x');
      appFolder(appData, 'abc');
      assert.equal(resolve({ PATH: dir, LOCALAPPDATA: appData }).command, canonical(exe));
    });
  });
});

test('quoted search path entries are unquoted, and an entry without the program does not end the search', () => {
  withDir((first) => {
    withDir((second) => {
      fs.writeFileSync(path.join(second, 'codex.exe'), 'x');
      assert.equal(resolve({ PATH: `"${first}";${second}` }).command, canonical(path.join(second, 'codex.exe')), 'quoted entries are unquoted');
    });
  });
});

// ---------------------------------------------------------------------------------------------
// The app program folder: <LOCALAPPDATA>/OpenAI/Codex/bin/<id>/codex.exe

test('the one subfolder of the app program folder holds the program: resolved to its canonical path', () => {
  withDir((appData) => {
    const { programs } = appFolder(appData, 'f3a9c1');
    assert.deepEqual(resolve({ LOCALAPPDATA: appData }), { ok: true, command: canonical(programs[0]), leadingArgs: [], via: 'app program folder' });
  });
});

test('more than one subfolder with a codex.exe is skipped with its own reason, nothing is guessed', () => {
  withDir((appData) => {
    appFolder(appData, 'one', 'two');
    assert.deepEqual(resolve({ LOCALAPPDATA: appData }), skippedWith(MORE_THAN_ONE));
  });
});

test('a subfolder without a codex.exe does not count: the one subfolder with the program is used (measured layout)', () => {
  withDir((appData) => {
    const { bin, programs } = appFolder(appData, 'one');
    fs.mkdirSync(path.join(bin, 'two'));
    assert.deepEqual(resolve({ LOCALAPPDATA: appData }), { ok: true, command: canonical(programs[0]), leadingArgs: [], via: 'app program folder' });
  });
  withDir((appData) => {
    const { bin, programs } = appFolder(appData, 'one');
    fs.mkdirSync(path.join(bin, 'two', 'codex.exe'), { recursive: true }); // a folder named like the program
    fs.mkdirSync(path.join(bin, 'three'));
    assert.equal(resolve({ LOCALAPPDATA: appData }).command, canonical(programs[0]));
  });
});

test('a subfolder whose codex.exe is a link into the workspace does not count', (t) => {
  withWorkspace(({ ws }) => {
    fs.writeFileSync(path.join(ws, 'codex.exe'), 'x');
    withDir((appData) => {
      const { bin, programs } = appFolder(appData, 'one');
      fs.mkdirSync(path.join(bin, 'two'));
      if (!tryLink(t, path.join(ws, 'codex.exe'), path.join(bin, 'two', 'codex.exe'), 'file')) return;
      assert.equal(resolve({ LOCALAPPDATA: appData }, 'win32', ws).command, canonical(programs[0]));
    });
  });
});

test('no subfolder, or one subfolder without the program, is not found', () => {
  withDir((appData) => {
    fs.mkdirSync(path.join(appData, 'OpenAI', 'Codex', 'bin'), { recursive: true });
    assert.deepEqual(resolve({ LOCALAPPDATA: appData }), skippedWith(NOT_FOUND));
  });
  withDir((appData) => {
    fs.mkdirSync(path.join(appData, 'OpenAI', 'Codex', 'bin', 'abc'), { recursive: true });
    assert.deepEqual(resolve({ LOCALAPPDATA: appData }), skippedWith(NOT_FOUND));
  });
  withDir((appData) => {
    fs.mkdirSync(path.join(appData, 'OpenAI', 'Codex', 'bin', 'abc', 'codex.exe'), { recursive: true });
    assert.deepEqual(resolve({ LOCALAPPDATA: appData }), skippedWith(NOT_FOUND), 'a folder named like the program');
  });
});

test('files beside the one subfolder do not count as subfolders', () => {
  withDir((appData) => {
    const { bin, programs } = appFolder(appData, 'abc');
    fs.writeFileSync(path.join(bin, 'notes.txt'), 'x');
    assert.equal(resolve({ LOCALAPPDATA: appData }).command, canonical(programs[0]));
  });
});

test('the program is looked for only directly in the subfolder, not deeper', () => {
  withDir((appData) => {
    const folder = path.join(appData, 'OpenAI', 'Codex', 'bin', 'abc', 'nested');
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'codex.exe'), 'x');
    assert.deepEqual(resolve({ LOCALAPPDATA: appData }), skippedWith(NOT_FOUND));
  });
});

test('a relative LOCALAPPDATA is never used', (t) => {
  withDir((appData) => {
    appFolder(appData, 'abc');
    const relative = path.relative(process.cwd(), appData);
    if (path.isAbsolute(relative)) {
      t.skip('the temp folder is on another drive than the working directory, no relative path exists');
      return;
    }
    assert.deepEqual(resolve({ LOCALAPPDATA: relative }), skippedWith(NOT_FOUND));
  });
});

// ---------------------------------------------------------------------------------------------
// The reviewed workspace never supplies the program

test('a search path entry inside the reviewed workspace is skipped, the next entry outside is used', () => {
  withWorkspace(({ ws, outside }) => {
    fs.writeFileSync(path.join(ws, 'codex.exe'), 'x');
    fs.mkdirSync(path.join(ws, 'bin'));
    fs.writeFileSync(path.join(ws, 'bin', 'codex.exe'), 'x');
    const real = path.join(outside, 'codex.exe');
    fs.writeFileSync(real, 'x');
    for (const entry of [ws, path.join(ws, 'bin')]) {
      assert.deepEqual(resolve({ PATH: entry }, 'win32', ws), skippedWith(NOT_FOUND), entry);
      assert.equal(resolve({ PATH: `${entry};${outside}` }, 'win32', ws).command, canonical(real), entry);
    }
  });
});

test('a search path folder inside the workspace whose codex.exe is a link to a program outside is never used', (t) => {
  withWorkspace(({ ws, outside }) => {
    const real = path.join(outside, 'codex.exe');
    fs.writeFileSync(real, 'x');
    fs.mkdirSync(path.join(ws, 'bin'));
    // the program itself lies outside, only the folder of the search path entry is inside
    if (!tryLink(t, real, path.join(ws, 'bin', 'codex.exe'), 'file')) return;
    assert.deepEqual(resolve({ PATH: path.join(ws, 'bin') }, 'win32', ws), skippedWith(NOT_FOUND));
  });
});

test('an app program folder inside the workspace whose codex.exe is a link to a program outside is never used', (t) => {
  withWorkspace(({ ws, outside }) => {
    const real = path.join(outside, 'codex.exe');
    fs.writeFileSync(real, 'x');
    const { bin } = appFolder(ws);
    fs.mkdirSync(path.join(bin, 'abc'));
    if (!tryLink(t, real, path.join(bin, 'abc', 'codex.exe'), 'file')) return;
    assert.deepEqual(resolve({ LOCALAPPDATA: ws }, 'win32', ws), skippedWith(NOT_FOUND));
  });
});

/** Record every call of a file system function on a path at or below `prefix` (the originals are kept). */
function watchBelow(t, prefix) {
  const seen = [];
  const below = (entry) => typeof entry === 'string' && (path.resolve(entry).toLowerCase() === path.resolve(prefix).toLowerCase() || path.resolve(entry).toLowerCase().startsWith(`${path.resolve(prefix).toLowerCase()}${path.sep}`));
  for (const name of ['realpathSync', 'statSync', 'lstatSync', 'existsSync', 'readdirSync', 'readlinkSync', 'accessSync', 'openSync']) {
    const original = fs[name];
    t.mock.method(fs, name, (...args) => {
      if (below(args[0])) seen.push(`${name} ${args[0]}`);
      return original(...args);
    });
  }
  const native = fs.realpathSync.native;
  t.mock.method(fs.realpathSync, 'native', (...args) => {
    if (below(args[0])) seen.push(`realpathSync.native ${args[0]}`);
    return native(...args);
  });
  return seen;
}

test('an app program folder inside the reviewed workspace is never used', () => {
  withWorkspace(({ ws }) => {
    appFolder(ws, 'abc');
    assert.deepEqual(resolve({ LOCALAPPDATA: ws }, 'win32', ws), skippedWith(NOT_FOUND));
  });
});

test('codex.exe linked into the workspace is refused, the valid program in the app folder is used', (t) => {
  withWorkspace(({ ws, outside }) => {
    fs.writeFileSync(path.join(ws, 'codex.exe'), 'x');
    if (!tryLink(t, path.join(ws, 'codex.exe'), path.join(outside, 'codex.exe'), 'file')) return;
    withDir((appData) => {
      const { programs } = appFolder(appData, 'abc');
      assert.equal(resolve({ PATH: outside, LOCALAPPDATA: appData }, 'win32', ws).command, canonical(programs[0]));
      assert.deepEqual(resolve({ PATH: outside }, 'win32', ws), skippedWith(NOT_FOUND));
    });
  });
});

test('a program in the app folder that is a link into the workspace is skipped', (t) => {
  withWorkspace(({ ws }) => {
    fs.writeFileSync(path.join(ws, 'codex.exe'), 'x');
    withDir((appData) => {
      const { bin } = appFolder(appData);
      fs.mkdirSync(path.join(bin, 'abc'));
      if (!tryLink(t, path.join(ws, 'codex.exe'), path.join(bin, 'abc', 'codex.exe'), 'file')) return;
      assert.deepEqual(resolve({ LOCALAPPDATA: appData }, 'win32', ws), skippedWith(NOT_FOUND));
    });
  });
});

test('without a workspace root the resolver resolves nothing', () => {
  withDir((dir) => {
    fs.writeFileSync(path.join(dir, 'codex.exe'), 'x');
    for (const root of [undefined, '', 5]) {
      assert.deepEqual(resolveCodex({ env: { PATH: dir }, platform: 'win32', root }), skippedWith('workspace root missing'), String(root));
    }
    assert.deepEqual(resolveCodex({ env: { PATH: dir }, platform: 'win32', root: path.join(dir, 'does-not-exist') }), skippedWith('workspace root not readable'));
  });
});

test('the resolver returns a result on bad input instead of throwing', () => {
  for (const bad of [undefined, null, 5, {}, { env: null }, { env: { PATH: 5 } }]) {
    let result;
    assert.doesNotThrow(() => { result = resolveCodex(bad); });
    assert.equal(result.ok, false);
    assert.equal(result.state, 'skipped');
  }
});

test('on this machine the real program is resolved, never started (skipped when Codex is not installed)', (t) => {
  const result = resolveCodex({ env: process.env, root: REVIEWED });
  if (!result.ok) {
    t.skip(`codex is not available on this machine: ${result.reason}`);
    return;
  }
  assert.ok(fs.statSync(result.command).isFile());
  const lower = result.command.toLowerCase();
  assert.ok(!lower.endsWith('.cmd') && !lower.endsWith('.ps1'));
});

const DIR_LINK = process.platform === 'win32' ? 'junction' : 'dir';

test('resolver: a search path alias outside that leads to a folder inside, with a codex.exe linked to a program outside, is never used', (t) => {
  withWorkspace(({ ws, outside }) => {
    const real = path.join(outside, 'codex.exe');
    fs.writeFileSync(real, 'x');
    const bin = path.join(ws, 'bin');
    fs.mkdirSync(bin);
    if (!tryLink(t, real, path.join(bin, 'codex.exe'), 'file')) return;
    const alias = path.join(outside, 'alias-bin');
    if (!tryLink(t, bin, alias, DIR_LINK)) return;
    assert.deepEqual(resolve({ PATH: alias }, 'win32', ws), skippedWith(NOT_FOUND));
  });
});

test('resolver: an app program folder outside that is an alias of a folder inside is never listed', (t) => {
  withWorkspace(({ ws, outside }) => {
    const real = path.join(outside, 'codex.exe');
    fs.writeFileSync(real, 'x');
    const insideBin = path.join(ws, 'appbin');
    fs.mkdirSync(path.join(insideBin, 'abc'), { recursive: true });
    if (!tryLink(t, real, path.join(insideBin, 'abc', 'codex.exe'), 'file')) return;
    const appData = path.join(outside, 'appdata');
    fs.mkdirSync(path.join(appData, 'OpenAI', 'Codex'), { recursive: true });
    const bin = path.join(appData, 'OpenAI', 'Codex', 'bin');
    if (!tryLink(t, insideBin, bin, DIR_LINK)) return;
    const listed = [];
    const readdir = fs.readdirSync;
    t.mock.method(fs, 'readdirSync', (...args) => {
      listed.push(String(args[0]));
      return readdir(...args);
    });
    assert.deepEqual(resolve({ LOCALAPPDATA: appData }, 'win32', ws), skippedWith(NOT_FOUND));
    t.mock.restoreAll();
    assert.deepEqual(listed, [], 'the app program folder that is canonically inside is not listed');
  });
});

test('resolver: with the root a direct subfolder of the app program folder, its codex.exe linked to a program outside is never used', (t) => {
  withDir((dir) => {
    const real = path.join(dir, 'real-codex.exe');
    fs.writeFileSync(real, 'x');
    const { bin } = appFolder(path.join(dir, 'appdata'));
    const root = path.join(bin, 'reviewed');
    fs.mkdirSync(root);
    if (!tryLink(t, real, path.join(root, 'codex.exe'), 'file')) return;
    assert.deepEqual(resolve({ LOCALAPPDATA: path.join(dir, 'appdata') }, 'win32', root), skippedWith(NOT_FOUND));
  });
});

test('resolver: the root of a direct call must be a path of the caller', () => {
  withDir((dir) => {
    fs.writeFileSync(path.join(dir, 'codex.exe'), 'x');
    const reason = skippedWith('workspace root must be an absolute path in normal form');
    assert.deepEqual(resolve({ PATH: dir }, 'win32', '.'), reason, 'a relative root');
    assert.deepEqual(resolve({ PATH: dir }, 'win32', `${REVIEWED}${path.sep}`), reason, 'a trailing separator');
    assert.equal(resolve({ PATH: dir }, 'win32', REVIEWED).ok, true, 'control');
  });
});
