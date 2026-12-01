// The links of the request paths, checked in the Codex entry before the shared request check
// (tools/codex/request-links.mjs): a request path that passes
// through a link of the reviewed folder (a symbolic link, on Windows also a junction) is refused with
// its reason. The walk looks at every segment with lstat and follows nothing; nothing starts. No
// model tool is ever started.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { LINK_TEXT, UNCHECKED_TEXT, requestLinkRefusal } from '../tools/codex/request-links.mjs';
import { makeRig, standInCallPath, startCounters } from './codex-helpers.mjs';
import { tryLink } from './helpers.mjs';

const ON_WINDOWS = process.platform === 'win32';
const DIR_LINK = ON_WINDOWS ? 'junction' : 'dir';
const request = (paths) => JSON.stringify({ type: 'review', tool: 'codex', question: 'q', paths });

/** The same path, or a path below it, compared as the platform compares paths. */
const atOrBelow = (entry, prefix) => {
  const a = path.resolve(entry);
  const b = path.resolve(prefix);
  return ON_WINDOWS ? a.toLowerCase() === b.toLowerCase() || a.toLowerCase().startsWith(`${b.toLowerCase()}${path.sep}`) : a === b || a.startsWith(`${b}${path.sep}`);
};

/**
 * Record every call of a file system function that follows or reads a link, on a path at or below
 * `prefix`: the resolving and opening functions, and `readlink` (its target is never read). Looking
 * at the link itself with `lstat` follows nothing and is not counted. The originals are kept.
 */
function watchFollowing(t, prefix) {
  const seen = [];
  const names = ['realpathSync', 'statSync', 'existsSync', 'openSync', 'accessSync', 'readdirSync', 'readFileSync', 'opendirSync', 'readlinkSync'];
  for (const name of names) {
    const original = fs[name];
    t.mock.method(fs, name, (...args) => {
      if (typeof args[0] === 'string' && atOrBelow(args[0], prefix)) seen.push(`${name} ${args[0]}`);
      return original(...args);
    });
  }
  const native = fs.realpathSync.native;
  t.mock.method(fs.realpathSync, 'native', (...args) => {
    if (typeof args[0] === 'string' && atOrBelow(args[0], prefix)) seen.push(`realpathSync.native ${args[0]}`);
    return native(...args);
  });
  return seen;
}

/**
 * Play the result of `lstat` for some paths, which the machine need not be able to create: `plays`
 * maps a path to `'link'` (a link is reported) or to an error code (that error is thrown). Every other
 * path goes to the real function.
 */
function playLstat(t, plays) {
  const lstat = fs.lstatSync;
  t.mock.method(fs, 'lstatSync', (entry, ...rest) => {
    const key = typeof entry === 'string' ? Object.keys(plays).find((name) => path.resolve(name).toLowerCase() === path.resolve(entry).toLowerCase()) : undefined;
    if (key === undefined) return lstat(entry, ...rest);
    if (plays[key] === 'link') return { isSymbolicLink: () => true, isFile: () => false, isDirectory: () => false };
    throw Object.assign(new Error(`played ${plays[key]}`), { code: plays[key] });
  });
}

test('request links: a request path through a link of the reviewed folder is refused, the link is neither followed nor read, nothing starts', async (t) => {
  const rig = makeRig();
  try {
    const link = path.join(rig.work, 'share-link');
    playLstat(t, { [link]: 'link' });
    const seen = watchFollowing(t, link);
    const counters = startCounters();
    const result = await standInCallPath()(rig.options({ request: { paths: [path.join('share-link', 'x.txt')] } }));
    assert.deepEqual(counters.delta(), { guest: 0 });
    assert.equal(result.state, 'error');
    assert.equal(result.started, false);
    assert.equal(result.reason, `request refused: paths[0]: ${LINK_TEXT}`);
    assert.equal(LINK_TEXT, 'passes through a link of the reviewed folder; links are not followed, name the real path', 'the reason text shared with the other building blocks');
    assert.deepEqual(seen, [], 'no access that follows or reads the link');
  } finally {
    rig.cleanup();
  }
});

test('request links: a real file link to a UNC target is refused without reading its target', async (t) => {
  if (!ON_WINDOWS) {
    t.skip('a UNC target is a Windows form; the rule itself is checked on every platform by the other tests');
    return;
  }
  const rig = makeRig();
  try {
    const link = path.join(rig.ws.root, 'unc.txt');
    if (!tryLink(t, '\\\\nonexistent.invalid\\share\\folder\\x.txt', link, 'file')) return;
    const seen = watchFollowing(t, link);
    const counters = startCounters();
    const result = await standInCallPath()(rig.options({ request: { paths: ['unc.txt'] } }));
    assert.deepEqual(counters.delta(), { guest: 0 });
    assert.equal(result.reason, `request refused: paths[0]: ${LINK_TEXT}`);
    assert.deepEqual(seen, [], 'no access that follows or reads the link');
  } finally {
    rig.cleanup();
  }
});

test('request links: a link inside to a folder outside and a link inside to the reviewed folder itself are both refused; the real path is accepted', async (t) => {
  const rig = makeRig();
  try {
    const out = path.join(rig.ws.root, 'out');
    if (!tryLink(t, rig.ws.outside, out, DIR_LINK)) return;
    const back = path.join(rig.ws.root, 'back');
    if (!tryLink(t, rig.ws.root, back, DIR_LINK)) return;
    const seen = watchFollowing(t, out);
    const counters = startCounters();
    const outside = await standInCallPath()(rig.options({ request: { paths: [path.join('out', 'secret.txt')] } }));
    assert.equal(outside.reason, `request refused: paths[0]: ${LINK_TEXT}`);
    assert.deepEqual(seen, [], 'no access that follows or reads the link');
    const inside = await standInCallPath()(rig.options({ request: { paths: ['a.txt', path.join('back', 'a.txt')] } }));
    assert.equal(inside.reason, `request refused: paths[1]: ${LINK_TEXT}`, 'also a link that leads back into the reviewed folder');
    assert.deepEqual(counters.delta(), { guest: 0 });
    // the user names the real path instead
    t.mock.restoreAll();
    rig.writeSession();
    const real = await standInCallPath()(rig.options({ request: { paths: ['a.txt'] } }));
    assert.equal(real.state, 'approved', real.reason);
  } finally {
    rig.cleanup();
  }
});

test('request links: an absolute path through a link is refused as well; plain paths, outside paths and an unreadable request are left to the shared check', (t) => {
  const rig = makeRig();
  try {
    const link = path.join(rig.work, 'link');
    playLstat(t, { [link]: 'link' });
    assert.deepEqual(requestLinkRefusal(request(['a.txt', path.join(link, 'x.txt')]), rig.work), { field: 'paths[1]', reason: LINK_TEXT }, 'absolute below the canonical root');
    assert.equal(requestLinkRefusal(request(['a.txt', path.join('missing', 'x.txt')]), rig.work), null, 'a plain and a missing path');
    assert.equal(requestLinkRefusal(request([path.join(rig.ws.outside, 'secret.txt'), '']), rig.work), null, 'outside and empty: the shared check refuses them');
    assert.equal(requestLinkRefusal('not json', rig.work), null, 'an unreadable request');
  } finally {
    rig.cleanup();
  }
});

test('request links: with the root given through a folder alias, an absolute request path under the alias through a link inside is refused, nothing starts', async (t) => {
  const rig = makeRig();
  try {
    const alias = path.join(rig.ws.outside, 'alias-root');
    if (!tryLink(t, rig.ws.root, alias, DIR_LINK)) return;
    const back = path.join(rig.ws.root, 'back');
    if (!tryLink(t, rig.ws.root, back, DIR_LINK)) return;
    const counters = startCounters();
    const result = await standInCallPath()(rig.options({ root: alias, request: { paths: [path.join(alias, 'back', 'a.txt')] } }));
    assert.deepEqual(counters.delta(), { guest: 0 });
    assert.equal(result.reason, `request refused: paths[0]: ${LINK_TEXT}`);
    assert.equal(requestLinkRefusal(request([path.join(alias, 'a.txt')]), rig.work, alias), null, 'a plain path under the alias');
  } finally {
    rig.cleanup();
  }
});

test('request links: a segment that lstat cannot look at is refused as unchecked; a missing segment is left to the shared check', (t) => {
  const rig = makeRig();
  try {
    const locked = path.join(rig.work, 'locked');
    playLstat(t, { [locked]: 'EACCES', [path.join(rig.work, 'missing')]: 'ENOENT' });
    assert.deepEqual(requestLinkRefusal(request([path.join('locked', 'x.txt')]), rig.work), { field: 'paths[0]', reason: UNCHECKED_TEXT });
    assert.equal(requestLinkRefusal(request([path.join('missing', 'x.txt')]), rig.work), null);
  } finally {
    rig.cleanup();
  }
});
