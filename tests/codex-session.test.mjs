// The session file of Codex: where the tool home is, how one file is found by its name, that nothing
// else is read, and how the lines are classified. No tool is started.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { THREAD_ID, codexHomeOf, findSessionFile, readSessionFile, readSessionLines } from '../tools/codex/session.mjs';
import { FIXTURE_THREAD_ID, loadRollout, makeCodexHome, toLines } from './codex-helpers.mjs';
import { tryLink } from './helpers.mjs';

const text = () => toLines(loadRollout());

test('the thread id pattern: letters, digits and hyphens, not starting with a hyphen', () => {
  for (const good of [FIXTURE_THREAD_ID, 'abc', 'A1-b2', 'a'.repeat(128)]) assert.ok(THREAD_ID.test(good), good);
  for (const bad of ['', '-a', 'a/b', 'a\\b', '../a', 'a.b', 'a b', 'a\nb', 'a:b', 'a'.repeat(129)]) assert.ok(!THREAD_ID.test(bad), bad);
});

test('the tool home: CODEX_HOME when absolute, else the folder .codex in the home folder of the environment', () => {
  const windows = process.platform === 'win32';
  const homeKey = windows ? 'USERPROFILE' : 'HOME';
  const base = os.tmpdir();
  assert.equal(codexHomeOf({ CODEX_HOME: base }), path.resolve(base));
  assert.equal(codexHomeOf({ CODEX_HOME: base, [homeKey]: path.join(base, 'other') }), path.resolve(base), 'CODEX_HOME wins');
  assert.equal(codexHomeOf({ [homeKey]: base }), path.join(path.resolve(base), '.codex'));
  assert.equal(codexHomeOf({ CODEX_HOME: 'relative/home' }), null, 'a relative CODEX_HOME is not used');
  assert.equal(codexHomeOf({ CODEX_HOME: 'relative/home', [homeKey]: base }), null, 'and does not fall back');
  assert.equal(codexHomeOf({ [homeKey]: 'relative' }), null);
  assert.equal(codexHomeOf({ CODEX_HOME: '' }), null);
  assert.equal(codexHomeOf({}), null);
});

test('the tool home is read from the environment passed in, not from the running process', () => {
  const previous = process.env.CODEX_HOME;
  process.env.CODEX_HOME = path.join(os.tmpdir(), 'process-home-never-used');
  try {
    assert.equal(codexHomeOf({}), null);
    assert.equal(codexHomeOf({ CODEX_HOME: os.tmpdir() }), path.resolve(os.tmpdir()));
  } finally {
    if (previous === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previous;
  }
});

test('the tool home: the names of the entries are found in any letter case on Windows, case-sensitive elsewhere', () => {
  assert.equal(codexHomeOf({ Codex_Home: os.tmpdir() }, 'win32'), path.resolve(os.tmpdir()));
  assert.equal(codexHomeOf({ Codex_Home: os.tmpdir() }, 'linux'), null);
});

test('the tool home does not throw on bad input', () => {
  for (const bad of [undefined, null, 5, 'x', []]) assert.equal(codexHomeOf(bad), null);
});

test('one file is found by its name in the day folders, the content of other session files is never read', () => {
  const home = makeCodexHome();
  const original = { readFileSync: fs.readFileSync, openSync: fs.openSync };
  const reads = [];
  const restore = () => {
    fs.readFileSync = original.readFileSync;
    fs.openSync = original.openSync;
  };
  try {
    const wanted = home.writeSession({ text: text(), day: ['2026', '11', '22'] });
    home.writeSession({ threadId: '00000000-0000-4000-8000-0000000000bb', text: 'not json at all', day: ['2026', '11', '21'] });
    home.writeSession({ threadId: '00000000-0000-4000-8000-0000000000cc', text: 'not json at all', day: ['2025', '01', '02'] });
    fs.writeFileSync(path.join(home.dir, 'sessions', 'notes.txt'), 'x');
    fs.mkdirSync(path.join(home.dir, 'sessions', 'tmp'));
    // every way to read a file's content: the whole-file read and the opening of a file
    fs.readFileSync = (...args) => {
      reads.push(String(args[0]));
      return original.readFileSync(...args);
    };
    fs.openSync = (...args) => {
      reads.push(String(args[0]));
      return original.openSync(...args);
    };
    const result = readSessionFile({ codexHome: home.dir, threadId: FIXTURE_THREAD_ID });
    restore();
    assert.equal(result.ok, true);
    assert.equal(result.text, text());
    assert.deepEqual(reads, [wanted], 'only the file of the thread was read');
  } finally {
    restore();
    home.cleanup();
  }
});

test('the file is found in an older day folder (a resumed thread keeps its file)', () => {
  const home = makeCodexHome();
  try {
    home.writeSession({ text: text(), day: ['2025', '03', '09'] });
    assert.equal(findSessionFile({ codexHome: home.dir, threadId: FIXTURE_THREAD_ID }).ok, true);
  } finally {
    home.cleanup();
  }
});

test('a thread without a file is not found, also with a missing sessions folder', () => {
  const home = makeCodexHome();
  try {
    assert.deepEqual(findSessionFile({ codexHome: home.dir, threadId: FIXTURE_THREAD_ID }), { ok: false, reason: 'session file not found' });
    home.writeSession({ threadId: '00000000-0000-4000-8000-0000000000bb', text: text() });
    assert.deepEqual(findSessionFile({ codexHome: home.dir, threadId: FIXTURE_THREAD_ID }), { ok: false, reason: 'session file not found' });
  } finally {
    home.cleanup();
  }
});

test('two files for one thread are not one answer', () => {
  const home = makeCodexHome();
  try {
    home.writeSession({ text: text(), day: ['2026', '11', '22'] });
    home.writeSession({ text: text(), day: ['2026', '11', '21'] });
    assert.deepEqual(findSessionFile({ codexHome: home.dir, threadId: FIXTURE_THREAD_ID }), { ok: false, reason: 'more than one session file for the thread' });
  } finally {
    home.cleanup();
  }
});

test('only the file name pattern rollout-<time>-<thread id>.jsonl counts', () => {
  const home = makeCodexHome();
  try {
    for (const name of [`${FIXTURE_THREAD_ID}.jsonl`, `rollout-${FIXTURE_THREAD_ID}.jsonl`, `rollout-x-${FIXTURE_THREAD_ID}.jsonl.bak`, `other-x-${FIXTURE_THREAD_ID}.jsonl`, `rollout-x-${FIXTURE_THREAD_ID}.json`]) {
      home.writeSession({ text: text(), name });
    }
    assert.equal(findSessionFile({ codexHome: home.dir, threadId: FIXTURE_THREAD_ID }).ok, false);
    home.writeSession({ text: text(), name: `rollout-x-${FIXTURE_THREAD_ID}.jsonl` });
    assert.equal(findSessionFile({ codexHome: home.dir, threadId: FIXTURE_THREAD_ID }).ok, true);
  } finally {
    home.cleanup();
  }
});

test('only day folders of the form year, month, day are searched', () => {
  const home = makeCodexHome();
  try {
    home.writeSession({ text: text(), day: ['misc', '11', '22'] });
    home.writeSession({ text: text(), day: ['2026', 'x', '22'] });
    home.writeSession({ text: text(), day: ['2026', '11', 'archive'] });
    assert.equal(findSessionFile({ codexHome: home.dir, threadId: FIXTURE_THREAD_ID }).ok, false);
  } finally {
    home.cleanup();
  }
});

test('a thread id that is not a plain identifier is never searched for', () => {
  const home = makeCodexHome();
  try {
    home.writeSession({ text: text() });
    for (const bad of ['../x', 'a/b', '', '-x', 'a.b', 5, null, undefined]) {
      assert.deepEqual(findSessionFile({ codexHome: home.dir, threadId: bad }), { ok: false, reason: 'thread id is not a plain identifier' }, String(bad));
    }
    for (const bad of ['', undefined, 5, null]) {
      assert.deepEqual(findSessionFile({ codexHome: bad, threadId: FIXTURE_THREAD_ID }), { ok: false, reason: 'codex home not determined' }, String(bad));
    }
  } finally {
    home.cleanup();
  }
});

test('a link as the file or as a folder is not followed', (t) => {
  const home = makeCodexHome();
  const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-test-elsewhere-'));
  try {
    const real = path.join(elsewhere, `rollout-x-${FIXTURE_THREAD_ID}.jsonl`);
    fs.writeFileSync(real, text());
    const dayFolder = path.join(home.dir, 'sessions', '2026', '11', '22');
    fs.mkdirSync(dayFolder, { recursive: true });
    if (!tryLink(t, real, path.join(dayFolder, `rollout-x-${FIXTURE_THREAD_ID}.jsonl`), 'file')) return;
    assert.equal(findSessionFile({ codexHome: home.dir, threadId: FIXTURE_THREAD_ID }).ok, false, 'a linked file');
    fs.rmSync(path.join(home.dir, 'sessions'), { recursive: true, force: true });
    fs.mkdirSync(path.join(home.dir, 'sessions', '2026', '11'), { recursive: true });
    fs.mkdirSync(path.join(elsewhere, 'day'));
    fs.writeFileSync(path.join(elsewhere, 'day', `rollout-x-${FIXTURE_THREAD_ID}.jsonl`), text());
    if (!tryLink(t, path.join(elsewhere, 'day'), path.join(home.dir, 'sessions', '2026', '11', '22'), 'junction')) return;
    assert.equal(findSessionFile({ codexHome: home.dir, threadId: FIXTURE_THREAD_ID }).ok, false, 'a linked day folder');
  } finally {
    fs.rmSync(elsewhere, { recursive: true, force: true });
    home.cleanup();
  }
});

test('reading a session file changes nothing', () => {
  const home = makeCodexHome();
  try {
    const file = home.writeSession({ text: text() });
    const before = fs.readFileSync(file);
    const stat = fs.statSync(file);
    readSessionFile({ codexHome: home.dir, threadId: FIXTURE_THREAD_ID });
    assert.deepEqual(fs.readFileSync(file), before);
    assert.equal(fs.statSync(file).mtimeMs, stat.mtimeMs);
    assert.ok(fs.existsSync(file));
  } finally {
    home.cleanup();
  }
});

test('the session functions return a result on bad input instead of throwing', () => {
  for (const bad of [undefined, null, 5, {}, []]) {
    assert.doesNotThrow(() => findSessionFile(bad));
    assert.doesNotThrow(() => readSessionFile(bad));
    assert.equal(findSessionFile(bad).ok, false);
  }
});

test('the lines of a session file are sorted by kind, other lines and lines without a payload are skipped', () => {
  const lines = readSessionLines(text());
  assert.equal(lines.sessionMeta.length, 1);
  assert.equal(lines.turnContext.length, 1);
  assert.equal(lines.taskComplete.length, 1);
  assert.equal(lines.taskComplete[0].duration_ms, 8352);
  const other = readSessionLines(`{"type":"response_item","payload":{"a":1}}\n{"type":"session_meta"}\n\n{"type":"event_msg","payload":{"type":"token_count"}}\n`);
  assert.deepEqual(other, { sessionMeta: [], turnContext: [], taskComplete: [], userInput: [], kinds: [] });
  assert.deepEqual(lines.kinds, ['session_meta', 'turn_context', 'user_input', 'task_complete'], 'the kinds in file order');
  assert.equal(lines.userInput.length, 1, 'the user entry of the round');
});

test('the session file is decoded strictly: a byte that is not UTF-8 is no evidence', () => {
  const home = makeCodexHome();
  try {
    const bytes = Buffer.from(text().replace('gpt-6.2-astra', 'gpt-6.2-@stra'), 'utf8');
    bytes[bytes.indexOf('@')] = 0xff;
    home.writeSession({ text: bytes });
    assert.deepEqual(readSessionFile({ codexHome: home.dir, threadId: FIXTURE_THREAD_ID }), { ok: false, reason: 'session file is not valid UTF-8' });
  } finally {
    home.cleanup();
  }
});

test('a line that is not one JSON object makes the file unreadable', () => {
  for (const bad of ['not json', '[1]', '5', '"x"', 'null', '{"type":']) {
    assert.equal(readSessionLines(`${text()}${bad}\n`), null, bad);
  }
  assert.equal(readSessionLines(undefined), null);
  assert.equal(readSessionLines(5), null);
  assert.deepEqual(readSessionLines(''), { sessionMeta: [], turnContext: [], taskComplete: [], userInput: [], kinds: [] });
});

test('CRLF line endings are read like LF', () => {
  assert.equal(readSessionLines(text().replaceAll('\n', '\r\n')).turnContext.length, 1);
});
