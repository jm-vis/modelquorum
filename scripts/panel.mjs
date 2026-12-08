// The command `modelquorum panel`, as a function: one lineup file with one to three
// reviewer seats, each seat one run of `ask` (`askOutcome` in `scripts/ask.mjs`) with a request file
// of its own, one overall state of the round, and the baskets of the findings.
//
// The order, and what each step may do:
//
//   1. the check before the start (`panelPrecheck`): the option forms, the places of `--request`,
//      `--out` and `--log` against `--root` (the text rule of `--log` in `ask`), `--log` not in `--out`
//      and not the file of `--request`, `--out` not there and its parent folder there, the lineup file
//      (read once with the strict JSON reader of the protocol), and per seat the options of `ask` that
//      depend on the tool and the bytes of its future request file against the limits of the protocol.
//      Every refusal is a usage error (exit 2, the usage line and one line `usage error: <option or
//      field>: <reason>`): no seat starts, the run log gets no line, `--out` is not created, and a
//      folder that is already there stays as it was. Paths of the request and the link rule stay with
//      the building block of `ask`.
//   2. `--out` created exclusively (a failure is a usage error of `--out`, nothing starts); the request
//      file of every seat (`<seat id>.request.json`) before the first run of `ask`
//   3. the seats, `parallel` (all started in the order of the file, none waits for another) or
//      `sequential` (one after the other in that order); each seat runs to its own result, and writes
//      its own line of the run log through the writer of `ask` (synchronous: one seat at a time)
//   4. per seat `<seat id>.ask.json` and `<seat id>.ask.txt` from the one outcome of its run
//   5. the baskets (`basketsOf`), the overall state (`panelStateOf`), the output
//
// The origin of the panel (`origin`, `scripts/origin.mjs`) is determined once, after step 2 and before
// the first seat (the device id read at most once), and handed to every seat unchanged, `host` included.
//
// A usage error prints known names and fixed texts only, never a value of the caller; the one name of
// the caller it prints is the key of an unknown field (`fieldPath`), as a field path. The answers of
// the seats are never printed; each stays in its answer file in `--out`.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { MAX_PATHS, MAX_QUESTION_LENGTH, MAX_REQUEST_BYTES, RESERVED_KEYS, TOOLS } from '../protocol/contract.mjs';
import { parseStrictJson, StrictJsonError } from '../protocol/strict-json.mjs';
import { decodeStrict, readBoundedFile } from '../tools/codex/session.mjs';
import { isPlainObject } from '../tools/shared/objects.mjs';
import { lineSafe, shown } from '../tools/vibe/selftest-run.mjs';
import { askOutcome, atOrBelow, callOptionsFor, logPathRefusal, parseAskArguments, parseOptionForms, placeable, runIdOf, RUN_ID_RANDOM_BYTES, USAGE_EXIT, usageError, writeAnswerFile } from './ask.mjs';
import { NO_HOST_SOURCE, ORIGIN_OPTION_REASON, originLine, parseOriginOption, resolveOrigin } from './origin.mjs';
import { basketsOf, BASKET_STATES } from './panel-baskets.mjs';
import { panelStateOf } from './panel-state.mjs';
import { chooseRoute, routeFiles } from './routes.mjs';

/** The options of `panel` and their kind. Any other argument is an unknown option. */
export const PANEL_OPTIONS = Object.freeze({
  '--request': 'text',
  '--root': 'text',
  '--out': 'text',
  '--log': 'text',
  '--round': 'text',
  '--json': 'flag',
  '--routes': 'text',
  '--state': 'text',
  '--origin': 'text',
});

/** The options `panel` needs, in the order they are checked. */
export const PANEL_REQUIRED = Object.freeze(['--request', '--root', '--out', '--log', '--round']);

export const PANEL_USAGE = 'usage: modelquorum panel --request <file> --root <folder> --out <folder> --log <file> --round <n> [--json] [--routes <file>] [--state <file>] [--origin <tool>:<id>]';

/**
 * The version of the output of `panel` (the JSON object and the text lines). Version 2: the
 * field `route` of every seat in the JSON object and `, route <id>` at the end of the line `seat` of a
 * seat through a route. Version 3: the field `origin` after `panel` in the JSON object and the line
 * `origin:` after the line `panel:`; every other value is that of version 2.
 */
export const PANEL_FORMAT_VERSION = 3;

/** A round number: 1 to 99 in decimal digits, without sign and without leading zero. */
export const ROUND_FORM = /^[1-9][0-9]?$/;

/** The fields of a lineup file, all required, in the order they are checked. */
export const LINEUP_FIELDS = Object.freeze(['type', 'question', 'paths', 'mode', 'seats']);
export const LINEUP_TYPES = Object.freeze(['review']);
export const MODES = Object.freeze(['parallel', 'sequential']);
export const MIN_SEATS = 1;
export const MAX_SEATS = 3;

/** The fields of a seat: the required ones, then the optional ones with the option of `ask` each stands for. */
export const SEAT_REQUIRED = Object.freeze(['id', 'tool', 'role']);
export const SEAT_OPTION_OF_FIELD = Object.freeze({ model: '--model', thinking: '--thinking', timeout_ms: '--timeout-ms', max_turns: '--max-turns', route: '--route', fallback: '--fallback' });
export const ROLES = Object.freeze(['voting', 'advisory']);

/** A seat id: 1 to 32 characters a-z, 0-9 and -, the first a letter; compared by code units. */
export const SEAT_ID = /^[a-z][a-z0-9-]{0,31}$/;

/** The reserved device names of Windows that a seat id must not be (a file `<id>.request.json` would name the device). */
export const DEVICE_NAMES = Object.freeze(['con', 'prn', 'aux', 'nul', ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `com${n}`), ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `lpt${n}`)]);

/** The state of a seat that failed after the check before the start and before the call of its building block. */
export const SEAT_USAGE_ERROR = 'usage_error';

/**
 * The panel id: `mqp-`, the UTC time of `time` as `YYYYMMDDTHHMMSSmmmZ`, `-`, and the bytes as
 * lower-case hexadecimal digits; formed like the run id of `ask` (`runIdOf`).
 */
export const panelIdOf = (time, bytes) => `mqp-${runIdOf(time, bytes).slice('mq-'.length)}`;

/** The names of the files of a seat in `--out`. */
export const seatFiles = (out, id) => ({
  request: path.join(out, `${id}.request.json`),
  answer: path.join(out, `${id}.answer.md`),
  askJson: path.join(out, `${id}.ask.json`),
  askText: path.join(out, `${id}.ask.txt`),
});

/** The forms of the options of `panel`. Returns `{ok: true, options}` or a refusal. */
export function parsePanelArguments(args) {
  const parsed = parseOptionForms(args, PANEL_OPTIONS, 'panel');
  if (!parsed.ok) return parsed;
  for (const required of PANEL_REQUIRED) {
    if (!Object.hasOwn(parsed.options, required)) return usageError(required, 'missing required option');
  }
  if (!ROUND_FORM.test(parsed.options['--round'])) return usageError('--round', 'must be a whole number from 1 to 99 (decimal digits, no sign, no leading zero)');
  if (Object.hasOwn(parsed.options, '--origin') && parseOriginOption(parsed.options['--origin']) === null) return usageError('--origin', ORIGIN_OPTION_REASON);
  return parsed;
}

/**
 * The places of the files of `panel`, by the text rule of `--log` in `ask` (`placeable`, `atOrBelow`)
 * on the resolved texts: `--request`, `--out` and `--log` each outside `--root`, `--log` not at or
 * below `--out`, and `--log` not the file of `--request`. Then `--out` is not there (anything `lstat`
 * sees) and its parent folder is a folder. Returns null or a refusal.
 */
export function placeRefusal(options, at) {
  const root = options['--root'];
  for (const option of ['--request', '--out']) {
    if (!placeable(root, at) || !placeable(options[option], at)) return usageError(option, 'cannot be placed against the workspace root (a device path that is neither a drive nor a UNC path)');
    if (atOrBelow(at(root), at(options[option]))) return usageError(option, 'must lie outside the workspace root');
  }
  const log = logPathRefusal(root, options['--log'], at);
  if (log !== null) return log;
  if (atOrBelow(at(options['--out']), at(options['--log']))) return usageError('--log', 'must not lie in --out');
  const request = at(options['--request']);
  const logFile = at(options['--log']);
  if (atOrBelow(request, logFile) && atOrBelow(logFile, request)) return usageError('--log', 'must not be the file of --request');
  const out = at(options['--out']);
  try {
    fs.lstatSync(out);
    return usageError('--out', 'already exists');
  } catch (error) {
    // ENOTDIR (Linux, a part of the path is a file): `--out` is not there either; the parent check names it.
    if (!error || (error.code !== 'ENOENT' && error.code !== 'ENOTDIR')) return usageError('--out', 'location cannot be checked');
  }
  try {
    if (!fs.statSync(path.dirname(out)).isDirectory()) return usageError('--out', 'parent of --out is not a folder');
  } catch {
    return usageError('--out', 'parent folder does not exist');
  }
  return null;
}

/**
 * The lineup file: read once as bytes within `MAX_REQUEST_BYTES`, decoded strictly, read with the
 * strict JSON reader of the protocol (duplicate and reserved keys are refused; a byte order mark stays
 * in the decoded text and the reader refuses it), and every field checked. Returns `{ok: true,
 * lineup}` with `type`, `question`, `paths`, `mode` and `seats` (each `{id, tool, role}` and the
 * optional fields given), or a refusal. Never throws.
 */
export function readLineupFile(file) {
  try {
    const read = readBoundedFile(file, MAX_REQUEST_BYTES);
    if (!read.ok) return usageError('--request', read.over ? `lineup file exceeds the limit of ${MAX_REQUEST_BYTES} bytes` : 'lineup file cannot be read');
    const decoded = decodeStrict(read.bytes);
    if (!decoded.valid) return usageError('request', 'not valid UTF-8');
    let value;
    try {
      value = parseStrictJson(decoded.text, RESERVED_KEYS);
    } catch (error) {
      // Fixed reasons, never the message of the reader; the key the reader names is shown as its field
      // path, a known field and any other key alike.
      const key = error instanceof StrictJsonError && typeof error.key === 'string' ? error.key : undefined;
      if (key === undefined) return usageError('request', 'invalid JSON');
      if (RESERVED_KEYS.includes(key)) return usageError(key, 'reserved key');
      return usageError(fieldPath('', key), 'duplicate key');
    }
    return lineupFields(value);
  } catch {
    return usageError('--request', 'lineup file cannot be read');
  }
}

/**
 * A field name that stands as it is in a field path: one or more
 * of the characters A-Z, a-z, 0-9, `_` and `-`. Any other name, also one with a space or a colon,
 * stands in the bracket form, so the separator `: ` of the usage error line never appears in a name.
 */
const PLAIN_FIELD_NAME = /^[A-Za-z0-9_-]+$/;

/**
 * A field name as a JSON string for a line: every
 * UTF-16 code unit outside printable ASCII (U+0020 to U+007E) as the JSON escape `\uXXXX` in
 * lower-case hex, the quotation mark and the backslash as `\"` and `\\`, every other character as it
 * is. The text is printable ASCII only, so two different names never show alike, and `JSON.parse`
 * reads it back as the name.
 */
function shownName(key) {
  let text = '"';
  for (let i = 0; i < key.length; i += 1) {
    const unit = key.charCodeAt(i);
    if (unit === 0x22) text += '\\"';
    else if (unit === 0x5c) text += '\\\\';
    else if (unit >= 0x20 && unit <= 0x7e) text += key[i];
    else text += `\\u${unit.toString(16).padStart(4, '0')}`;
  }
  return `${text}"`;
}

/**
 * The field path of the key `key` below `parent` (`''` for the top level) in a usage error: a plain
 * name as `key` or `parent.key`, any other name as its JSON string (`shownName`) in brackets
 * (`["a.b"]`, `seats[0]["a \u200bb"]`, `["\u00e4"]`), so the path names exactly one key, stays one
 * line of printable ASCII and reads back as the key. The name only, never a value. The output
 * boundary `lineSafe` leaves such a path unchanged, since it holds no control character.
 */
export function fieldPath(parent, key) {
  if (PLAIN_FIELD_NAME.test(key)) return parent === '' ? key : `${parent}.${key}`;
  return `${parent}[${shownName(key)}]`;
}

/** The field checks of a lineup value. Returns `{ok: true, lineup}` or a refusal. */
export function lineupFields(value) {
  if (!isPlainObject(value)) return usageError('request', 'must be a JSON object');
  for (const key of Object.keys(value)) if (!LINEUP_FIELDS.includes(key)) return usageError(fieldPath('', key), 'unknown field');
  for (const field of LINEUP_FIELDS) if (!Object.hasOwn(value, field)) return usageError(field, 'missing required field');

  const { type, question, paths, mode, seats } = value;
  if (typeof type !== 'string') return usageError('type', 'must be a string');
  if (!LINEUP_TYPES.includes(type)) return usageError('type', 'only review is allowed');
  if (typeof question !== 'string') return usageError('question', 'must be a string');
  if (question.length > MAX_QUESTION_LENGTH) return usageError('question', `exceeds the limit of ${MAX_QUESTION_LENGTH} characters`);
  // The type of every entry first, then the number of entries, without resolving a path.
  if (!Array.isArray(paths)) return usageError('paths', 'must be a list of strings');
  for (let i = 0; i < paths.length; i += 1) if (typeof paths[i] !== 'string') return usageError(`paths[${i}]`, 'must be a string');
  if (paths.length > MAX_PATHS) return usageError('paths', `more than ${MAX_PATHS} entries`);
  if (typeof mode !== 'string') return usageError('mode', 'must be a string');
  if (!MODES.includes(mode)) return usageError('mode', 'only parallel or sequential');
  if (!Array.isArray(seats)) return usageError('seats', 'must be a list');
  if (seats.length < MIN_SEATS || seats.length > MAX_SEATS) return usageError('seats', `${MIN_SEATS} to ${MAX_SEATS} seats`);

  const checked = [];
  for (let i = 0; i < seats.length; i += 1) {
    const seat = seats[i];
    const name = `seats[${i}]`;
    if (!isPlainObject(seat)) return usageError(name, 'must be a JSON object');
    for (const key of Object.keys(seat)) if (!SEAT_REQUIRED.includes(key) && !Object.hasOwn(SEAT_OPTION_OF_FIELD, key)) return usageError(fieldPath(name, key), 'unknown field');
    for (const field of SEAT_REQUIRED) if (!Object.hasOwn(seat, field)) return usageError(`${name}.${field}`, 'missing required field');
    const { id, tool, role } = seat;
    if (typeof id !== 'string') return usageError(`${name}.id`, 'must be a string');
    if (!SEAT_ID.test(id)) return usageError(`${name}.id`, '1 to 32 characters a-z, 0-9 and -, the first a letter');
    if (DEVICE_NAMES.includes(id)) return usageError(`${name}.id`, 'reserved device name of Windows');
    if (checked.some((other) => other.id === id)) return usageError(`${name}.id`, 'given more than once');
    if (typeof tool !== 'string' || !TOOLS.includes(tool)) return usageError(`${name}.tool`, `only ${TOOLS.join(', ')}`);
    if (typeof role !== 'string' || !ROLES.includes(role)) return usageError(`${name}.role`, `only ${ROLES.join(' or ')}`);
    const entry = { id, tool, role };
    for (const field of ['model', 'thinking', 'route', 'fallback']) {
      if (!Object.hasOwn(seat, field)) continue;
      if (typeof seat[field] !== 'string') return usageError(`${name}.${field}`, 'must be a string');
      entry[field] = seat[field];
    }
    for (const field of ['timeout_ms', 'max_turns']) {
      if (!Object.hasOwn(seat, field)) continue;
      const number = seat[field];
      if (!Number.isSafeInteger(number) || number < 1) return usageError(`${name}.${field}`, 'must be a positive whole number');
      entry[field] = number;
    }
    checked.push(entry);
  }
  if (!checked.some((seat) => seat.role === 'voting')) return usageError('seats', 'at least one seat must be voting');
  return { ok: true, lineup: { type, question, paths: [...paths], mode, seats: checked } };
}

/** The text of the request file of a seat: keys `type`, `tool`, `question`, `paths`, no indent, no final line ending. */
export const seatRequestText = (lineup, seat) => JSON.stringify({ type: lineup.type, tool: seat.tool, question: lineup.question, paths: lineup.paths });

/** The arguments of the run of `ask` for a seat: only the optional fields it has, numbers in decimal digits. */
export function seatArguments({ seat, files, root, log, control }) {
  const args = ['--request', files.request, '--root', root, '--log', log, '--answer', files.answer];
  for (const [field, option] of Object.entries(SEAT_OPTION_OF_FIELD)) {
    if (Object.hasOwn(seat, field)) args.push(option, typeof seat[field] === 'number' ? String(seat[field]) : seat[field]);
  }
  // A seat through a route gets the two control files of the panel, resolved; no other seat does.
  if (control !== undefined && (Object.hasOwn(seat, 'route') || Object.hasOwn(seat, 'fallback'))) args.push('--routes', control.routesFile, '--state', control.stateFile);
  return args;
}

/** A refusal of an option of `ask` for a seat, named by the field of the seat when it stands for one. */
function seatRefusal(index, refusal) {
  const field = Object.keys(SEAT_OPTION_OF_FIELD).find((key) => SEAT_OPTION_OF_FIELD[key] === refusal.option);
  return usageError(field === undefined ? `seats[${index}]` : `seats[${index}].${field}`, refusal.reason);
}

/**
 * The whole check before the start (step 1). Returns `{ok: true, options, lineup, seats}` with per seat
 * its files, its request text and the arguments of its run, or a refusal. Creates nothing.
 */
export function panelPrecheck(args, at, env = {}) {
  const parsed = parsePanelArguments(args);
  if (!parsed.ok) return parsed;
  const { options } = parsed;
  const places = placeRefusal(options, at);
  if (places !== null) return places;
  const read = readLineupFile(at(options['--request']));
  if (!read.ok) return read;
  const { lineup } = read;
  const out = at(options['--out']);
  const root = at(options['--root']);
  const log = at(options['--log']);
  // Routes: the two control files only with a seat through a route; then they follow the
  // rules of `ask` once for the panel.
  const routeSeat = (seat) => Object.hasOwn(seat, 'route') || Object.hasOwn(seat, 'fallback');
  let control;
  if (lineup.seats.some(routeSeat)) {
    control = routeFiles({ options, env, at, root: options['--root'], log });
    if (!control.ok) return control;
  } else {
    for (const option of ['--routes', '--state']) if (options[option] !== undefined) return usageError(option, 'only with a seat that names a route or a fallback list');
  }
  const seats = [];
  for (let i = 0; i < lineup.seats.length; i += 1) {
    const seat = lineup.seats[i];
    const files = seatFiles(out, seat.id);
    const text = seatRequestText(lineup, seat);
    const seatArgs = seatArguments({ seat, files, root, log, control });
    // The rules of the options of `ask` (its forms, then the rules that depend on the tool), on the
    // arguments the seat will run with.
    const forms = parseAskArguments(seatArgs);
    if (!forms.ok) return seatRefusal(i, forms);
    // Steps 3 to 5 of a seat through a route, without a process start; the options are then checked
    // with the model of the chosen route. The version (step 6) is read by the run of the seat.
    let callOptions = forms.options;
    let route = null;
    if (routeSeat(seat)) {
      const chosen = chooseRoute({ ...control, tool: seat.tool, routeId: seat.route, fallbackName: seat.fallback, env });
      if (!chosen.ok) {
        if (chosen.option === '--route' || chosen.option === '--fallback') return seatRefusal(i, chosen);
        if (chosen.option === 'credential_env') return usageError(`seats[${i}]`, `credential_env: ${chosen.reason}`);
        return chosen;
      }
      callOptions = { ...forms.options, '--model': chosen.route.model };
      route = chosen.route;
    }
    const call = callOptionsFor({ tool: seat.tool, type: lineup.type, options: callOptions, text, root, env: {} });
    if (!call.ok) return seatRefusal(i, call);
    if (Buffer.byteLength(text, 'utf8') > MAX_REQUEST_BYTES) return usageError(`seats[${i}]`, `request file of the seat exceeds the limit of ${MAX_REQUEST_BYTES} bytes`);
    seats.push({ seat, files, text, args: seatArgs, route });
  }
  return { ok: true, options, lineup, seats, out, round: Number(options['--round']) };
}

/** Write a file of `panel` exclusively and completely (the writer of the answer file of `ask`). Returns true when written. */
const writeOwnFile = (file, text) => writeAnswerFile(file, text) === 'written';

/**
 * @param {{args: string[], callPaths: object, env: object, print?: (line: string) => void,
 *   now?: () => number, randomBytes?: (size: number) => Uint8Array, cwd?: string,
 *   logWrite?: Function, logClose?: Function, logRead?: Function, writeSeatFile?: (file: string, text: string) => boolean}} input
 *   as `runAsk`; `writeSeatFile` writes one file of a seat in `--out` (default: exclusive and complete);
 *   `hostSource`: the source of the device id, called at most once for the whole panel
 * @returns {Promise<number>} the exit code
 */
export async function runPanel({ args, callPaths, env, print = (line) => console.log(line), printError = (line) => console.error(line), now = () => Date.now(), randomBytes = (size) => crypto.randomBytes(size), cwd = process.cwd(), logWrite, logClose, logRead, writeSeatFile = writeOwnFile, installedVersion, hostSource = NO_HOST_SOURCE }) {
  const emit = (line) => print(lineSafe(line));
  const refuse = (refusal) => {
    emit(PANEL_USAGE);
    emit(`usage error: ${refusal.option}: ${refusal.reason}`);
    return USAGE_EXIT;
  };
  const at = (value) => path.resolve(cwd, value);
  let check;
  try {
    check = panelPrecheck(args, at, env);
  } catch {
    check = usageError('panel', 'arguments not readable');
  }
  if (!check.ok) return refuse(check);
  const { options, lineup, seats, out, round } = check;
  const json = options['--json'] === true;

  // Step 2: `--out`, exclusively; then the request file of every seat before the first run.
  try {
    fs.mkdirSync(out);
  } catch {
    return refuse(usageError('--out', 'cannot be created'));
  }
  const panelId = panelIdOf(now(), randomBytes(RUN_ID_RANDOM_BYTES));
  const ready = seats.map(({ files, text }) => {
    try {
      return writeSeatFile(files.request, text) === true;
    } catch {
      return false;
    }
  });
  // The origin of the whole panel, once before the first seat; every seat takes it unchanged.
  const origin = resolveOrigin({ option: options['--origin'], env, hostSource });
  if (!json) {
    emit(`panel: started - id ${panelId}, round ${round}, mode ${lineup.mode}, seats ${seats.length}, format ${PANEL_FORMAT_VERSION}`);
    emit(originLine(origin));
  }

  const writeQuiet = (file, text) => {
    try {
      return writeSeatFile(file, text) === true;
    } catch {
      return false;
    }
  };

  // Step 3 and 4: one run of `ask` per seat, its two outputs from its one outcome.
  // The line `route:` of a seat through a route, before its building block is called: with the seat id
  // in front, on stdout in text mode and on the error output with `--json`.
  // `onRoute` keeps the route of the line before it is printed, for a run that throws afterwards.
  const announceFor = (seatId, onRoute) => (line, _json, route) => {
    onRoute(route);
    const shownLine = lineSafe(`seat ${seatId} ${line}`);
    if (json) printError(shownLine);
    else print(shownLine);
  };

  const runSeat = async (index) => {
    const { seat, files, args: seatArgs, route } = seats[index];
    const record = { id: seat.id, tool: seat.tool, role: seat.role, model_requested: route === null ? (seat.model ?? null) : route.model, route: route === null ? null : route.id, state: SEAT_USAGE_ERROR, exit_code: USAGE_EXIT, verdict: null, run_id: null, request_file: null, ask_json_file: null, ask_text_file: null, answer_file: null };
    // A seat through a route whose run chose no route reports none (the check before the start does not count).
    const noRunRoute = () => {
      if (route !== null) {
        record.route = null;
        record.model_requested = null;
      }
    };
    if (!ready[index]) {
      noRunRoute();
      return { record, items: [] };
    }
    record.request_file = files.request;
    let outcome;
    let announced = null;
    try {
      outcome = await askOutcome({ args: seatArgs, callPaths, env, now, randomBytes, cwd, ...(logWrite ? { logWrite } : {}), ...(logClose ? { logClose } : {}), ...(logRead ? { logRead } : {}), ...(installedVersion ? { installedVersion } : {}), announce: announceFor(seat.id, (chosen) => { announced = chosen; }), panel: { id: panelId, seat: seat.id, round }, origin });
    } catch {
      outcome = undefined;
    }
    if (outcome === undefined) {
      // askOutcome threw before returning a result for this seat. The seat then has no result of its
      // own; it reports the route passed to announce, or null if announce was never called.
      if (route !== null) {
        record.route = announced?.id ?? null;
        record.model_requested = announced?.model ?? null;
      }
      record.state = 'error';
      record.exit_code = 12;
      return { record, items: [] };
    }
    if (outcome.refused) {
      // A refusal in the run of the seat names the route that run chose (null before or without a choice).
      if (route !== null) {
        record.route = outcome.route?.id ?? null;
        record.model_requested = outcome.route?.model ?? null;
      }
      if (writeQuiet(files.askText, `${outcome.usageLines.join('\n')}\n`)) record.ask_text_file = files.askText;
      return { record, items: [] };
    }
    const { summary } = outcome;
    // The route and the model the run of the seat chose itself (it reads the two control files again);
    // the check before the start only stands for them until the seat ran.
    if (route !== null) {
      record.route = summary.route;
      record.model_requested = summary.modelRequested;
    }
    record.state = summary.state;
    record.exit_code = summary.exitCode;
    record.verdict = summary.verdict;
    record.run_id = summary.runId;
    if (summary.answerFile === 'written') record.answer_file = files.answer;
    if (writeQuiet(files.askJson, `${outcome.json}\n`)) record.ask_json_file = files.askJson;
    if (writeQuiet(files.askText, `${outcome.textLines.join('\n')}\n`)) record.ask_text_file = files.askText;
    const items = BASKET_STATES.includes(summary.state) && summary.findings !== null ? summary.findings.items : [];
    return { record, items };
  };

  let results;
  if (lineup.mode === 'parallel') {
    results = await Promise.all(seats.map((_, index) => runSeat(index)));
  } else {
    results = [];
    for (let index = 0; index < seats.length; index += 1) results.push(await runSeat(index));
  }

  // Step 5: baskets, overall state, output.
  const records = results.map((entry) => entry.record);
  const baskets = basketsOf(results.map(({ record, items }) => ({ id: record.id, state: record.state, items })));
  const overall = panelStateOf(records, round);

  if (json) {
    print(JSON.stringify({ format_version: PANEL_FORMAT_VERSION, panel: { id: panelId, round, mode: lineup.mode }, origin, seats: records, baskets, state: overall.state, exit_code: overall.exitCode, reason: overall.reason }));
    return overall.exitCode;
  }
  for (const record of records) emit(`seat ${record.id}: ${record.state} (${record.exit_code}) - tool ${record.tool}, role ${record.role}, run ${record.run_id ?? 'none'}${record.route === null ? '' : `, route ${record.route}`}`);
  for (const basket of baskets) emit(`basket ${basket.kind}: ${shown(basket.file)} | ${shown(basket.location)} | seats ${basket.seats.join(',')} | levels ${basket.levels.join(',')} | ${basket.finding_ids.join(',')}`);
  emit(`result: ${overall.state} (${overall.exitCode}) - ${overall.reason}`);
  return overall.exitCode;
}
