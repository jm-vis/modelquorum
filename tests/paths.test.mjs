import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { validateRequest, isInsideExact } from '../protocol/validate.mjs';
import { makeWorkspace, validRequest, tryLink } from './helpers.mjs';

function setup(t) {
  const ws = makeWorkspace();
  t.after(ws.cleanup);
  return ws;
}

function check(ws, p) {
  return validateRequest(JSON.stringify(validRequest({ paths: [p] })), ws.root);
}

function assertRejectedPath(result) {
  assert.equal(result.ok, false, 'expected a rejection');
  assert.equal(result.field, 'paths[0]');
  assert.ok(result.reason.length > 0);
}

// C3: paths that would read outside the workspace are rejected.
test('C3: path with .. is rejected', (t) => {
  const ws = setup(t);
  assertRejectedPath(check(ws, '../outside/secret.txt'));
  assertRejectedPath(check(ws, 'src/../a.txt'));
  assertRejectedPath(check(ws, 'src\\..\\a.txt'));
  const result = check(ws, '..');
  assertRejectedPath(result);
  assert.match(result.reason, /"\.\."/);
});

test('C3: absolute path outside the workspace is rejected', (t) => {
  const ws = setup(t);
  assertRejectedPath(check(ws, path.join(ws.outside, 'secret.txt')));
});

test('C3: absolute path inside the workspace is accepted', (t) => {
  const ws = setup(t);
  const result = check(ws, path.join(ws.root, 'a.txt'));
  assert.equal(result.ok, true, JSON.stringify(result));
});

test('C3: path on another drive is rejected', (t) => {
  const ws = setup(t);
  const rootLetter = path.parse(ws.root).root.slice(0, 1).toUpperCase();
  const letter = rootLetter === 'Z' ? 'Y' : 'Z';
  for (const p of [`${letter}:\\data\\file.txt`, `${letter}:/data/file.txt`, `${letter}:file.txt`]) {
    const result = check(ws, p);
    assertRejectedPath(result);
    assert.match(result.reason, /drive/, p);
  }
});

test('C3: UNC path is rejected', (t) => {
  const ws = setup(t);
  for (const p of ['\\\\server\\share\\file.txt', '//server/share/file.txt', '\\\\?\\C:\\file.txt']) {
    const result = check(ws, p);
    assertRejectedPath(result);
    assert.match(result.reason, /UNC/, p);
  }
});

test('C3: path that does not exist is rejected', (t) => {
  const ws = setup(t);
  assertRejectedPath(check(ws, 'missing.txt'));
});

test('C3: symlinked directory pointing outside is rejected', (t) => {
  const ws = setup(t);
  if (!tryLink(t, ws.outside, path.join(ws.root, 'linked-dir'), 'dir')) return;
  assertRejectedPath(check(ws, 'linked-dir/secret.txt'));
  assertRejectedPath(check(ws, 'linked-dir'));
});

test('C3: symlinked file pointing outside is rejected', (t) => {
  const ws = setup(t);
  if (!tryLink(t, path.join(ws.outside, 'secret.txt'), path.join(ws.root, 'linked-file.txt'), 'file')) return;
  assertRejectedPath(check(ws, 'linked-file.txt'));
});

test('C3: junction pointing outside is rejected', (t) => {
  if (process.platform !== 'win32') {
    t.skip('junctions exist only on Windows');
    return;
  }
  const ws = setup(t);
  if (!tryLink(t, ws.outside, path.join(ws.root, 'junction-dir'), 'junction')) return;
  assertRejectedPath(check(ws, 'junction-dir/secret.txt'));
  assertRejectedPath(check(ws, 'junction-dir'));
});

test('C3: link pointing to a target inside the workspace is accepted and resolved', (t) => {
  const ws = setup(t);
  if (!tryLink(t, path.join(ws.root, 'a.txt'), path.join(ws.root, 'inner-link.txt'), 'file')) return;
  const result = check(ws, 'inner-link.txt');
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(path.basename(result.request.paths[0]), 'a.txt');
});

test('C3: an accepted path is returned as the resolved existing file', (t) => {
  const ws = setup(t);
  const result = check(ws, 'a.txt');
  assert.equal(result.ok, true);
  assert.equal(path.basename(result.request.paths[0]), 'a.txt');
  assert.ok(fs.existsSync(result.request.paths[0]));
});

test('C3: a root given in other casing still accepts an inside path (realpath normalizes)', (t) => {
  if (process.platform !== 'win32') {
    t.skip('case-insensitive file system lookups are a Windows behavior');
    return;
  }
  const ws = setup(t);
  const result = validateRequest(JSON.stringify(validRequest({ paths: ['a.txt'] })), ws.root.toUpperCase());
  assert.equal(result.ok, true, JSON.stringify(result));
});

test('C3: final containment is a case-sensitive comparison of canonical paths', () => {
  const sep = path.sep;
  const root = `${sep}data${sep}ws`;
  assert.equal(isInsideExact(root, root), true);
  assert.equal(isInsideExact(root, `${root}${sep}a.txt`), true);
  assert.equal(isInsideExact(root, `${sep}data${sep}WS${sep}a.txt`), false);
  assert.equal(isInsideExact(root, `${root}2${sep}a.txt`), false);
  assert.equal(isInsideExact(root, `${sep}data`), false);
});

test('C3: a sibling directory that differs only in case is outside the root', (t) => {
  const ws = setup(t);
  const upper = path.join(ws.base, 'WORKSPACE');
  try {
    fs.mkdirSync(upper);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    t.skip('this machine resolves a name differing only in case to the same directory (EEXIST)');
    return;
  }
  fs.writeFileSync(path.join(upper, 'secret.txt'), 's');
  if (!tryLink(t, path.join(upper, 'secret.txt'), path.join(ws.root, 'case-link.txt'), 'file')) return;
  assertRejectedPath(check(ws, 'case-link.txt'));
});
