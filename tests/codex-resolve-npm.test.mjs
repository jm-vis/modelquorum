// The npm package as the third location of the Codex resolver. It is looked at only where the
// result would otherwise be "not found"; the order search path, unique app program folder, and the
// `skipped` for more than one app program folder stay. The programs are only looked at, never started.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveCodex } from '../tools/codex/resolve.mjs';
import { RESULT_STATES } from '../protocol/contract.mjs';
import { tryLink } from './helpers.mjs';

const NOT_FOUND = 'codex not found on the search path or in the app program folder';
const MORE_THAN_ONE = 'more than one program folder with a codex.exe under the app program folder, not guessing';
/** The layout measured 2026-11-24 with `@openai/codex` 0.171.0 on Windows 11 x64. */
const NPM_LOCATION = ['node_modules', '@openai', 'codex', 'node_modules', '@openai', 'codex-win32-x64', 'vendor', 'x86_64-pc-windows-msvc', 'bin', 'codex.exe'];

const REVIEWED = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-test-reviewed-'));
after(() => fs.rmSync(REVIEWED, { recursive: true, force: true }));

// The architecture is bound to x64 (the measured one), so that these tests mean the same on any machine.
const resolve = (env, platform = 'win32', root = REVIEWED, arch = 'x64') => resolveCodex({ env, platform, root, arch });
const skippedWith = (reason) => ({ ok: false, state: 'skipped', exit: RESULT_STATES.skipped, reason });
const canonical = (file) => fs.realpathSync.native(file);

function withDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-test-npm-'));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** An npm prefix with the package program at the measured layout, and the script wrappers beside it. */
function npmPrefix(prefix) {
  const program = path.join(prefix, ...NPM_LOCATION);
  fs.mkdirSync(path.dirname(program), { recursive: true });
  fs.writeFileSync(program, 'x');
  for (const name of ['codex.cmd', 'codex.ps1']) fs.writeFileSync(path.join(prefix, name), '');
  return program;
}

function appFolder(localAppData, ...ids) {
  const bin = path.join(localAppData, 'OpenAI', 'Codex', 'bin');
  fs.mkdirSync(bin, { recursive: true });
  return ids.map((id) => {
    fs.mkdirSync(path.join(bin, id));
    const program = path.join(bin, id, 'codex.exe');
    fs.writeFileSync(program, 'x');
    return program;
  });
}

test('npm:the package program below an npm prefix on the search path, alone, is found', () => {
  withDir((prefix) => {
    const program = npmPrefix(prefix);
    assert.deepEqual(resolve({ PATH: prefix }), { ok: true, command: canonical(program), leadingArgs: [], via: 'npm package' });
  });
});

test('npm:the package program below <APPDATA>/npm, alone, is found', () => {
  withDir((appData) => {
    const program = npmPrefix(path.join(appData, 'npm'));
    assert.deepEqual(resolve({ APPDATA: appData }), { ok: true, command: canonical(program), leadingArgs: [], via: 'npm package' });
  });
});

test('npm:a codex.exe on the search path keeps its place before the npm package', () => {
  withDir((dir) => {
    withDir((prefix) => {
      npmPrefix(prefix);
      const exe = path.join(dir, 'codex.exe');
      fs.writeFileSync(exe, 'x');
      assert.deepEqual(resolve({ PATH: `${prefix};${dir}`, APPDATA: prefix }), { ok: true, command: canonical(exe), leadingArgs: [], via: 'program' });
    });
  });
});

test('npm:the one app program folder keeps its place before the npm package', () => {
  withDir((appData) => {
    withDir((prefix) => {
      npmPrefix(prefix);
      const [program] = appFolder(appData, 'abc');
      assert.deepEqual(resolve({ PATH: prefix, LOCALAPPDATA: appData }), { ok: true, command: canonical(program), leadingArgs: [], via: 'app program folder' });
    });
  });
});

test('npm:more than one app program folder stays skipped, also with the npm package', () => {
  withDir((appData) => {
    withDir((prefix) => {
      npmPrefix(prefix);
      appFolder(appData, 'one', 'two');
      assert.deepEqual(resolve({ PATH: prefix, LOCALAPPDATA: appData }), skippedWith(MORE_THAN_ONE));
    });
  });
});

test('npm:an npm prefix inside the reviewed workspace is never used', () => {
  withDir((ws) => {
    npmPrefix(ws);
    assert.deepEqual(resolve({ PATH: ws, APPDATA: ws }, 'win32', ws), skippedWith(NOT_FOUND));
  });
});

test('npm:a package program that is a link into the reviewed workspace is never used', (t) => {
  withDir((base) => {
    const ws = path.join(base, 'workspace');
    fs.mkdirSync(ws);
    fs.writeFileSync(path.join(ws, 'codex.exe'), 'x');
    const prefix = path.join(base, 'prefix');
    const program = path.join(prefix, ...NPM_LOCATION);
    fs.mkdirSync(path.dirname(program), { recursive: true });
    if (!tryLink(t, path.join(ws, 'codex.exe'), program, 'file')) return;
    assert.deepEqual(resolve({ PATH: prefix }, 'win32', ws), skippedWith(NOT_FOUND));
  });
});

test('npm:on another platform nothing is looked for (Windows only)', () => {
  withDir((prefix) => {
    npmPrefix(prefix);
    assert.deepEqual(resolve({ PATH: prefix, APPDATA: prefix }, 'linux'), skippedWith('codex locations are measured on Windows only'));
  });
});

test('npm: on Windows arm64 the npm package is not looked at (not found, as without the npm location); on x64 it is found', () => {
  withDir((prefix) => {
    const program = npmPrefix(prefix);
    for (const arch of ['arm64', 'ia32']) {
      assert.deepEqual(resolve({ PATH: prefix, APPDATA: prefix }, 'win32', REVIEWED, arch), skippedWith(NOT_FOUND), arch);
    }
    assert.deepEqual(resolve({ PATH: prefix, APPDATA: prefix }, 'win32', REVIEWED, 'x64'), { ok: true, command: canonical(program), leadingArgs: [], via: 'npm package' });
  });
});

test('npm: on Windows arm64 the search path and the one app program folder are found as before', () => {
  withDir((dir) => {
    withDir((appData) => {
      const exe = path.join(dir, 'codex.exe');
      fs.writeFileSync(exe, 'x');
      assert.deepEqual(resolve({ PATH: dir }, 'win32', REVIEWED, 'arm64'), { ok: true, command: canonical(exe), leadingArgs: [], via: 'program' });
      const [program] = appFolder(appData, 'abc');
      assert.deepEqual(resolve({ LOCALAPPDATA: appData }, 'win32', REVIEWED, 'arm64'), { ok: true, command: canonical(program), leadingArgs: [], via: 'app program folder' });
      appFolder(appData, 'def');
      assert.deepEqual(resolve({ LOCALAPPDATA: appData }, 'win32', REVIEWED, 'arm64'), skippedWith(MORE_THAN_ONE));
    });
  });
});
