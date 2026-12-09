// The record file of `modelquorum versions`: read with the strict JSON
// reader of the protocol and a fixed field list (a refused form counts as missing, never throws), and
// written in one sequence (sibling file, fsync, close, rename) whose every step can fail without
// touching the old record. The file functions are injected so that a test can interrupt each step.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MAX_REQUEST_BYTES } from '../protocol/contract.mjs';
import { readRecord, RECORD_FIELDS, RECORD_FILE_OPS, recordText, writeRecord } from '../scripts/version-record.mjs';

function stateDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-record-'));
  return { dir, file: path.join(dir, 'state.json'), cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

const VALID = { claude: { version: '2.1.319', checked: '2026-11-25' }, codex: { version: '0.167.0-alpha.3.2', checked: '2026-11-24' } };

/** The plain values of a read record, for comparison. */
const plain = (entries) => JSON.parse(JSON.stringify(entries));

test('record: a valid record is read with its entries; a missing file is missing', () => {
  const s = stateDir();
  try {
    assert.deepEqual(RECORD_FIELDS, ['version', 'checked']);
    assert.equal(readRecord(s.file).status, 'missing');
    fs.writeFileSync(s.file, JSON.stringify(VALID));
    const read = readRecord(s.file);
    assert.equal(read.status, 'read');
    assert.deepEqual(plain(read.entries), VALID);
    fs.writeFileSync(s.file, '{}');
    assert.deepEqual(plain(readRecord(s.file).entries), {}, 'an empty object is a record without entries');
  } finally {
    s.cleanup();
  }
});

/** The refused forms: each counts as missing (`refused`, no entries), never throws. */
const REFUSED_FORMS = [
  ['wrong type: a list', '[]'],
  ['wrong type: a text', '"2.1.319"'],
  ['wrong type: a number', '5'],
  ['null', 'null'],
  ['empty', ''],
  ['white space only', ' \n'],
  ['broken JSON', '{"claude":'],
  ['duplicate key at the top', '{"claude":{"version":"1","checked":"2026-11-25"},"claude":{"version":"1","checked":"2026-11-25"}}'],
  ['duplicate key in an entry', '{"claude":{"version":"1","version":"2","checked":"2026-11-25"}}'],
  ['unknown field in an entry', '{"claude":{"version":"1","checked":"2026-11-25","path":"C:\\\\x"}}'],
  ['unknown tool at the top', '{"other":{"version":"1","checked":"2026-11-25"}}'],
  ['reserved key at the top', '{"__proto__":{"version":"1","checked":"2026-11-25"}}'],
  ['reserved key in an entry', '{"claude":{"version":"1","checked":"2026-11-25","constructor":1}}'],
  ['missing field', '{"claude":{"version":"1"}}'],
  ['version of the wrong type', '{"claude":{"version":2,"checked":"2026-11-25"}}'],
  ['version empty', '{"claude":{"version":"","checked":"2026-11-25"}}'],
  ['entry of the wrong type', '{"claude":"2.1.319"}'],
  ['entry null', '{"claude":null}'],
  ['date not in the form YYYY-MM-DD', '{"claude":{"version":"1","checked":"25.11.2026"}}'],
  ['date that does not exist', '{"claude":{"version":"1","checked":"2026-02-30"}}'],
  ['invisible character in the version (zero width space)', '{"claude":{"version":"2.1.319\\u200b","checked":"2026-11-25"}}'],
  ['invisible character in the version (soft hyphen)', `{"claude":{"version":"2.1${String.fromCodePoint(0xad)}.319","checked":"2026-11-25"}}`],
  ['control character in the version', '{"claude":{"version":"2.1.319\\n","checked":"2026-11-25"}}'],
  ['NUL in the date', '{"claude":{"version":"1","checked":"2026-11-25\\u0000"}}'],
  ['white space in the version', '{"claude":{"version":"2.1 319","checked":"2026-11-25"}}'],
];

test('record: every refused form counts as missing, no exception', () => {
  const s = stateDir();
  try {
    for (const [label, text] of REFUSED_FORMS) {
      fs.writeFileSync(s.file, text);
      let read;
      assert.doesNotThrow(() => { read = readRecord(s.file); }, label);
      assert.equal(read.status, 'refused', label);
      assert.deepEqual(plain(read.entries), {}, label);
    }
    // bytes: invalid UTF-8 and a byte order mark
    fs.writeFileSync(s.file, Buffer.concat([Buffer.from('{"claude":{"version":"'), Buffer.from([0xc3, 0x28]), Buffer.from('","checked":"2026-11-25"}}')]));
    assert.equal(readRecord(s.file).status, 'refused', 'invalid UTF-8');
    fs.writeFileSync(s.file, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(JSON.stringify(VALID))]));
    assert.equal(readRecord(s.file).status, 'refused', 'byte order mark');
    // a folder at the path cannot be read as a file
    fs.rmSync(s.file);
    fs.mkdirSync(s.file);
    assert.equal(readRecord(s.file).status, 'refused', 'a folder');
    for (const bad of [undefined, null, 5, '']) assert.doesNotThrow(() => readRecord(bad));
  } finally {
    s.cleanup();
  }
});

test('record: a file above the read limit and a path that cannot be looked at are refused (count as missing); a path below a file is missing', (t) => {
  const s = stateDir();
  try {
    // valid JSON that is one byte above the limit of the request file (MAX_REQUEST_BYTES)
    const big = JSON.stringify({ claude: { version: '1', checked: '2026-11-25' } });
    fs.writeFileSync(s.file, `${big}${' '.repeat(MAX_REQUEST_BYTES + 1 - big.length)}`);
    assert.equal(fs.statSync(s.file).size, MAX_REQUEST_BYTES + 1);
    assert.equal(readRecord(s.file).status, 'refused');
    fs.writeFileSync(s.file, `${big}${' '.repeat(MAX_REQUEST_BYTES - big.length)}`);
    assert.equal(readRecord(s.file).status, 'read', 'exactly on the limit');
    assert.equal(readRecord(path.join(s.file, 'below.json')).status, 'missing', 'a path below a file');
    const lstat = fs.lstatSync;
    t.mock.method(fs, 'lstatSync', (entry, ...rest) => {
      if (entry === s.file) throw Object.assign(new Error('denied'), { code: 'EACCES' });
      return lstat(entry, ...rest);
    });
    assert.equal(readRecord(s.file).status, 'refused', 'a path that cannot be looked at');
  } finally {
    t.mock.restoreAll();
    s.cleanup();
  }
});

test('record: the text holds exactly the fixed fields per tool, in a fixed order, and reads back', () => {
  const s = stateDir();
  try {
    const text = recordText(VALID);
    assert.equal(text, '{\n  "claude": {\n    "version": "2.1.319",\n    "checked": "2026-11-25"\n  },\n  "codex": {\n    "version": "0.167.0-alpha.3.2",\n    "checked": "2026-11-24"\n  }\n}\n');
    fs.writeFileSync(s.file, text);
    assert.deepEqual(plain(readRecord(s.file).entries), VALID);
  } finally {
    s.cleanup();
  }
});

/** The real file functions, each wrapped so that its use is counted and a test can replace one. */
function ops(over = {}) {
  const used = [];
  const real = {
    open: (file) => fs.openSync(file, 'wx', 0o600),
    write: (fd, bytes) => fs.writeSync(fd, bytes, 0, bytes.length, 0),
    fsync: (fd) => fs.fsyncSync(fd),
    close: (fd) => fs.closeSync(fd),
    rename: (from, to) => fs.renameSync(from, to),
    unlink: (file) => fs.unlinkSync(file),
  };
  const wrapped = {};
  for (const name of Object.keys(real)) {
    wrapped[name] = (...args) => {
      used.push(name);
      return (over[name] ?? real[name])(...args, real[name]);
    };
  }
  return { ops: wrapped, used };
}

const OLD = { claude: { version: '2.1.300', checked: '2026-11-01' } };
const NEW = { claude: { version: '2.1.319', checked: '2026-11-25' } };

test('record write: the sequence is sibling file, write, fsync, close, rename; the old record is valid until the rename', () => {
  const s = stateDir();
  try {
    fs.writeFileSync(s.file, recordText(OLD));
    let seenAtRename;
    let sibling;
    const { ops: fileOps, used } = ops({
      rename: (from, to, real) => {
        sibling = from;
        // right before the rename the old record is still the record, and the sibling holds the new one
        seenAtRename = { old: plain(readRecord(to).entries), sibling: fs.readFileSync(from, 'utf8') };
        return real(from, to);
      },
    });
    assert.deepEqual(writeRecord(s.file, NEW, fileOps), { ok: true });
    assert.deepEqual(used, ['open', 'write', 'fsync', 'close', 'rename']);
    assert.deepEqual(seenAtRename.old, OLD);
    assert.equal(seenAtRename.sibling, recordText(NEW));
    assert.equal(path.dirname(sibling), s.dir, 'the sibling lies in the same folder');
    assert.notEqual(sibling, s.file);
    assert.deepEqual(plain(readRecord(s.file).entries), NEW);
    assert.deepEqual(fs.readdirSync(s.dir), ['state.json'], 'no sibling left behind');
    // the default file functions do the same
    assert.deepEqual(writeRecord(s.file, OLD), { ok: true });
    assert.deepEqual(plain(readRecord(s.file).entries), OLD);
    assert.deepEqual(fs.readdirSync(s.dir), ['state.json']);
  } finally {
    s.cleanup();
  }
});

test('record write: a short write, a failed fsync, a failed close, a failed rename or a failed open is a failed record; the old record stays', () => {
  // the failed step, its injected failure, and the steps that ran (a descriptor that was opened is
  // closed once, also after a failed write or fsync; nothing after the failed step but that close)
  const failures = [
    ['open', { open: () => { throw Object.assign(new Error('open failed'), { code: 'EACCES' }); } }, ['open']],
    ['write', { write: (fd, bytes) => fs.writeSync(fd, bytes, 0, bytes.length - 1, 0) }, ['open', 'write', 'close']],
    ['fsync', { fsync: () => { throw Object.assign(new Error('fsync failed'), { code: 'EIO' }); } }, ['open', 'write', 'fsync', 'close']],
    ['close', { close: (fd, real) => { real(fd); throw Object.assign(new Error('close failed'), { code: 'EIO' }); } }, ['open', 'write', 'fsync', 'close']],
    ['rename', { rename: () => { throw Object.assign(new Error('rename failed'), { code: 'EPERM' }); } }, ['open', 'write', 'fsync', 'close', 'rename']],
  ];
  for (const [step, over, ran] of failures) {
    const s = stateDir();
    try {
      const before = recordText(OLD);
      fs.writeFileSync(s.file, before);
      const { ops: fileOps, used } = ops(over);
      assert.deepEqual(writeRecord(s.file, NEW, fileOps), { ok: false, step }, step);
      assert.equal(fs.readFileSync(s.file, 'utf8'), before, `${step}: the old record is unchanged`);
      assert.deepEqual(plain(readRecord(s.file).entries), OLD, step);
      assert.deepEqual(fs.readdirSync(s.dir), ['state.json'], `${step}: the sibling file is removed`);
      assert.deepEqual(used.filter((name) => name !== 'unlink'), ran, step);
    } finally {
      s.cleanup();
    }
  }
});

test('record write: the sibling file is always created anew, never an existing file or link opened for writing', () => {
  const s = stateDir();
  try {
    const existing = path.join(s.dir, 'existing.tmp');
    fs.writeFileSync(existing, 'kept');
    assert.throws(() => RECORD_FILE_OPS.open(existing), { code: 'EEXIST' });
    assert.equal(fs.readFileSync(existing, 'utf8'), 'kept');
  } finally {
    s.cleanup();
  }
});

test('record write: without a record before, a failed step leaves no record and no sibling', () => {
  const s = stateDir();
  try {
    const { ops: fileOps } = ops({ rename: () => { throw new Error('rename failed'); } });
    assert.deepEqual(writeRecord(s.file, NEW, fileOps), { ok: false, step: 'rename' });
    assert.deepEqual(fs.readdirSync(s.dir), []);
    assert.equal(readRecord(s.file).status, 'missing');
  } finally {
    s.cleanup();
  }
});
