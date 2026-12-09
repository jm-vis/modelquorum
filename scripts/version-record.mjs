// The record file of `modelquorum versions`: per tool the version that the last green check (B2 and
// B3) carried, and the date of that check. Nothing else: no path, no model answer, no environment value.
// It lies outside the repository and outside every workspace root (`scripts/versions.mjs`).
//
//   {"claude": {"version": "2.1.319", "checked": "2026-11-25"}, ...,
//    "routes": {"local-qwen": {"tool": "claude", "address": "http://localhost:11434",
//      "model_requested": "qwen3.5:9b", "model_observed": "qwen3.5:9b", "version": "2.1.332",
//      "checked": "2026-11-30"}}}
//
// The field `routes` holds per route id the record of its last green self-test
// (`modelquorum selftest --route`): exactly `tool`, `address` (the `base_url` of the route or null),
// `model_requested`, `model_observed` (the model of the proof record), `version` (the version of the
// proof record) and `checked`. No access value and no variable name.
//
// Reading: the bytes once within the size limit of the request file of the protocol, decoded strictly
// (invalid UTF-8 and a byte order mark are refused), the strict JSON reader of the protocol (a
// duplicate key and a reserved key are refused) and a fixed field list: the top level is an object
// whose keys are tool names, each entry an object with exactly `version` (text without white space,
// control or invisible characters) and `checked` (a calendar date `YYYY-MM-DD`), and the optional key
// `routes`, an object whose keys are route ids (the form of `isRouteId`, `scripts/routes.mjs`), each
// entry with exactly the fields of `ROUTE_RECORD_FIELDS`. Any other form, also an invalid field
// `routes`, is a refused record, which counts as missing; nothing here throws.
//
// Writing (`writeRecord`), one sequence: a sibling file in the same folder (created anew, never an
// existing file), the whole text written, brought to the disk (`fsync`), closed, then renamed onto the
// record file. Until the rename the old record is the record. A text larger than the read limit (the
// own reader would refuse it; checked before the sibling file is opened), a failed open, a short write,
// a failed `fsync`, a failed close or a failed rename is a failed record: the old record stays, the
// sibling file is removed, and the result names the step. The file functions are injected, so that a
// test can interrupt every step.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { MAX_REQUEST_BYTES, RESERVED_KEYS, TOOLS } from '../protocol/contract.mjs';
import { parseStrictJson } from '../protocol/strict-json.mjs';
import { decodeStrict, readBoundedFile } from '../tools/codex/session.mjs';
import { isPlainObject } from '../tools/shared/objects.mjs';
import { HIDDEN_IN_VALUE } from './ask.mjs';
import { isRouteId } from './routes.mjs';

/** The fields of one entry, in the order they are written. */
export const RECORD_FIELDS = Object.freeze(['version', 'checked']);

/**
 * The most bytes of a record file that are read: the limit of the request file of the protocol
 * (`MAX_REQUEST_BYTES` in `protocol/contract.mjs`), reused for this other small file of the caller; not a limit of its own.
 * A larger file is a refused record.
 */
export const RECORD_READ_LIMIT = MAX_REQUEST_BYTES;

const BOM = [0xef, 0xbb, 0xbf];

/** A calendar date in the form `YYYY-MM-DD` that exists. */
export function isRecordDate(value) {
  if (typeof value !== 'string' || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** A version text that can be recorded: not empty, without white space, control or invisible characters. */
export function isRecordVersion(value) {
  return typeof value === 'string' && value !== '' && !/\s/u.test(value) && !HIDDEN_IN_VALUE.test(value);
}

/** The key of the route records, next to the tool entries. */
export const ROUTES_KEY = 'routes';

/** The fields of one route record, in the order they are written. */
export const ROUTE_RECORD_FIELDS = Object.freeze(['tool', 'address', 'model_requested', 'model_observed', 'version', 'checked']);

/**
 * A text of a route record: not empty after `trim`, without control or invisible characters. The
 * writer of a route record (`modelquorum selftest --route`) checks the observed model with it, so that
 * it never writes a record its own reader refuses.
 */
export const isRouteText = (value) => typeof value === 'string' && value.trim() !== '' && !HIDDEN_IN_VALUE.test(value);

/** The route records of a parsed value of `routes`, or null when one is not exactly of the fixed form. */
function routesOf(value) {
  if (!isPlainObject(value)) return null;
  const routes = Object.create(null);
  for (const id of Object.keys(value)) {
    if (!isRouteId(id)) return null;
    const entry = value[id];
    if (!isPlainObject(entry)) return null;
    const keys = Object.keys(entry);
    if (keys.length !== ROUTE_RECORD_FIELDS.length || !ROUTE_RECORD_FIELDS.every((field) => keys.includes(field))) return null;
    if (!TOOLS.includes(entry.tool)) return null;
    if (entry.address !== null && !isRouteText(entry.address)) return null;
    if (!isRouteText(entry.model_requested) || !isRouteText(entry.model_observed)) return null;
    if (!isRecordVersion(entry.version) || !isRecordDate(entry.checked)) return null;
    const copy = {};
    for (const field of ROUTE_RECORD_FIELDS) copy[field] = entry[field];
    routes[id] = copy;
  }
  return routes;
}

/**
 * The entries of a parsed value of the record file, or null when it is not exactly of the fixed form.
 * The route records under `routes` are returned apart (`entries.routes` is never a tool entry).
 */
function entriesOf(value) {
  if (!isPlainObject(value)) return null;
  const entries = Object.create(null);
  let routes = Object.create(null);
  for (const tool of Object.keys(value)) {
    if (tool === ROUTES_KEY) {
      routes = routesOf(value[tool]);
      if (routes === null) return null;
      continue;
    }
    if (!TOOLS.includes(tool)) return null;
    const entry = value[tool];
    if (!isPlainObject(entry)) return null;
    const keys = Object.keys(entry);
    if (keys.length !== RECORD_FIELDS.length || !RECORD_FIELDS.every((field) => keys.includes(field))) return null;
    if (!isRecordVersion(entry.version) || !isRecordDate(entry.checked)) return null;
    entries[tool] = { version: entry.version, checked: entry.checked };
  }
  return { entries, routes };
}

/**
 * Read the record file. `status` is `read` (the entries by tool, and the route records by route id),
 * `missing` (no file at the path) or `refused` (any other form, also an invalid field `routes`; it
 * counts as missing, the entries and the route records are empty). Never throws.
 * @param {string} file the resolved path of the record file
 * @returns {{status: 'read'|'missing'|'refused', entries: object, routes: object}}
 */
export function readRecord(file) {
  const empty = (status) => ({ status, entries: Object.create(null), routes: Object.create(null) });
  const refused = () => empty('refused');
  try {
    if (typeof file !== 'string' || file === '') return refused();
    try {
      fs.lstatSync(file);
    } catch (error) {
      if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return empty('missing');
      return refused();
    }
    const read = readBoundedFile(file, RECORD_READ_LIMIT);
    if (!read.ok) return refused();
    const bytes = read.bytes;
    if (bytes.length >= BOM.length && BOM.every((byte, i) => bytes[i] === byte)) return refused();
    const decoded = decodeStrict(bytes);
    if (!decoded.valid) return refused();
    let value;
    try {
      value = parseStrictJson(decoded.text, RESERVED_KEYS);
    } catch {
      return refused();
    }
    const parsed = entriesOf(value);
    return parsed === null ? refused() : { status: 'read', entries: parsed.entries, routes: parsed.routes };
  } catch {
    return refused();
  }
}

/**
 * The text of a record: the tools in the order of the protocol, each with exactly the fixed fields;
 * then, when there is at least one, the route records under `routes` in the order of their ids, each
 * with exactly `ROUTE_RECORD_FIELDS`.
 */
export function recordText(entries, routes) {
  const record = {};
  for (const tool of TOOLS) {
    const entry = isPlainObject(entries) && Object.hasOwn(entries, tool) ? entries[tool] : undefined;
    if (entry === undefined) continue;
    record[tool] = { version: entry.version, checked: entry.checked };
  }
  const ids = isPlainObject(routes) ? Object.keys(routes).sort() : [];
  if (ids.length > 0) {
    record[ROUTES_KEY] = {};
    for (const id of ids) {
      const copy = {};
      for (const field of ROUTE_RECORD_FIELDS) copy[field] = routes[id][field];
      record[ROUTES_KEY][id] = copy;
    }
  }
  return `${JSON.stringify(record, null, 2)}\n`;
}

/** The real file functions of the write sequence. */
export const RECORD_FILE_OPS = Object.freeze({
  open: (file) => fs.openSync(file, 'wx', 0o600),
  write: (fd, bytes) => fs.writeSync(fd, bytes, 0, bytes.length, 0),
  fsync: (fd) => fs.fsyncSync(fd),
  close: (fd) => fs.closeSync(fd),
  rename: (from, to) => fs.renameSync(from, to),
  unlink: (file) => fs.unlinkSync(file),
});

/**
 * Write the record in the one sequence described above. Returns `{ok: true}` after the rename, or
 * `{ok: false, step}` with the step that failed (`size`: the text is larger than `RECORD_READ_LIMIT`,
 * nothing is opened; `open`, `write`, `fsync`, `close`, `rename`); the old
 * record then stays and the sibling file is removed (that removal is best effort and changes no
 * result). Never throws.
 * @param {string} file the resolved path of the record file
 * @param {object} entries the entries by tool
 * @param {{open: Function, write: Function, fsync: Function, close: Function, rename: Function,
 *   unlink: Function}} [ops] the file functions (default: `RECORD_FILE_OPS`)
 * @param {object} [routes] the route records by route id (the writer of a tool entry hands in the
 *   route records it read again, so they survive; the writer of a route record the tool entries)
 */
export function writeRecord(file, entries, ops = RECORD_FILE_OPS, routes = undefined) {
  return writeFileSequence(file, () => recordText(entries, routes), ops);
}

/**
 * The write sequence of `writeRecord` for any small text file of the caller (also the run file and the
 * entry files of `modelquorum crosscheck`, `scripts/crosscheck.mjs`): a sibling file in the same folder
 * (`.<name>.<16 hex digits>.tmp`, created anew), the text of `textOf()` written, brought to the disk,
 * closed, renamed onto `file`. The same steps, results and limit as described above (`size` for a text
 * larger than `RECORD_READ_LIMIT`, checked before the sibling file is opened). Never throws.
 * @param {string} file the resolved path of the file
 * @param {() => string} textOf the text of the file
 * @param {{open: Function, write: Function, fsync: Function, close: Function, rename: Function,
 *   unlink: Function}} [ops] the file functions (default: `RECORD_FILE_OPS`)
 */
export function writeFileSequence(file, textOf, ops = RECORD_FILE_OPS) {
  const failed = (step) => ({ ok: false, step });
  let sibling;
  try {
    sibling = path.join(path.dirname(file), `.${path.basename(file)}.${crypto.randomBytes(8).toString('hex')}.tmp`);
  } catch {
    return failed('open');
  }
  const removeSibling = () => {
    try {
      ops.unlink(sibling);
    } catch {
      // best effort: a sibling file that stays is never read as the record
    }
  };
  // A record the own reader would refuse is never published: the bytes are checked against the read
  // limit before the sibling file is opened.
  let bytes;
  try {
    bytes = Buffer.from(textOf(), 'utf8');
  } catch {
    return failed('write');
  }
  if (bytes.length > RECORD_READ_LIMIT) return failed('size');
  let fd;
  try {
    fd = ops.open(sibling);
  } catch {
    return failed('open');
  }
  let step = 'write';
  try {
    if (ops.write(fd, bytes) !== bytes.length) throw new Error('short write');
    step = 'fsync';
    ops.fsync(fd);
  } catch {
    try {
      ops.close(fd);
    } catch {
      // the step that failed first is the one reported
    }
    removeSibling();
    return failed(step);
  }
  try {
    ops.close(fd);
  } catch {
    removeSibling();
    return failed('close');
  }
  try {
    ops.rename(sibling, file);
  } catch {
    removeSibling();
    return failed('rename');
  }
  return { ok: true };
}
