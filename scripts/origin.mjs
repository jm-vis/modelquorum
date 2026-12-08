// The field `origin` of `ask` and `panel`: which session of which tool started the call, and on which
// computer. Standard library only.
//
//   { state, tool, session_id, source, host, host_label }
//
// `state` is `given` (the option `--origin <tool>:<id>`), `observed` (read from the first set variable of
// `ORIGIN_SOURCES`) or `unknown`; nothing is ever estimated. `host` is a checksum of the device id of the
// operating system (`hostOf`), never the device id itself; `host_label` is a name for display only, from
// `MODELQUORUM_HOST_LABEL`. The device id is read by a source the caller binds (`readMachineId` for the
// entry; a test binds its own), at most once per `ask` and once per whole `panel` (`resolveOrigin`).
//
// Origin detection reads the session variables and host label. readMachineId also reads SystemRoot to
// locate reg.exe and returns the raw device ID to its caller. Only the derived host value enters the
// result. `origin` never reaches the text for the guest.
//
// A handed-off call (the Codex hook of `ask --handoff`) carries the origin of the handing session as an
// origin record (`recordOf`, the origin without `host`): `checkOriginRecord` reads it by the same rules,
// and `fromRecord` marks its source with `handoff:`, since this process did not observe it itself.
//
// Limit: `origin` states the honest call path, it is no proof of authenticity. A caller on the same
// computer can set the option, the origin record or a variable freely, as it can write the run log.

import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { RESERVED_KEYS } from '../protocol/contract.mjs';
import { parseStrictJson } from '../protocol/strict-json.mjs';
import { isPlainObject, ownField } from '../tools/shared/objects.mjs';

/** The tools an origin can name. */
export const ORIGIN_TOOLS = Object.freeze(['claude', 'codex', 'vibe']);

/** The three states of an origin; there is no state for an estimate. */
export const ORIGIN_STATES = Object.freeze(['observed', 'given', 'unknown']);

/**
 * The fixed sources of an observed origin, in the order they are read: the first variable that is set
 * (a text that is not empty) decides. Mistral Vibe gives its commands no session id; a Vibe session
 * names itself through its hook (`tools/vibe/hooks/pretool-origin.mjs`), as a given origin.
 */
export const ORIGIN_SOURCES = Object.freeze([
  Object.freeze({ tool: 'claude', variable: 'CLAUDE_CODE_SESSION_ID' }),
  Object.freeze({ tool: 'codex', variable: 'CODEX_THREAD_ID' }),
]);

/** The source of a given origin. */
export const OPTION_SOURCE = 'option';

/** The prefix of the source of an origin handed over in an origin record. */
export const HANDOFF_SOURCE_PREFIX = 'handoff:';

/**
 * A session id of an origin: 1 to 128 characters A-Z, a-z, 0-9, `.`, `_` and `-`, not starting with `-`.
 * So an id never holds a character with a meaning in a shell, and never reads as an option.
 */
export const ORIGIN_ID = /^[A-Za-z0-9._][A-Za-z0-9._-]{0,127}$/;

/** The fixed reason of a refused `--origin`. */
export const ORIGIN_OPTION_REASON = 'must be <tool>:<id> with the tool claude, codex or vibe and an id of 1 to 128 characters A-Z, a-z, 0-9, ., _ and -, not starting with -';

/** The fixed reason of a refused `--origin-record`. */
export const ORIGIN_RECORD_REASON = 'not a valid origin record';

/** The variable of the display name of the computer. */
export const HOST_LABEL_VARIABLE = 'MODELQUORUM_HOST_LABEL';

/** A display name after `trim`: 1 to 64 printable ASCII characters (U+0020 to U+007E). */
export const HOST_LABEL = /^[\x20-\x7e]{1,64}$/;

/** The prefix of a host value; the number says the version of the rule of `hostOf`. */
export const HOST_PREFIX = 'h1-';

/** The fixed text in front of the device id in the checksum of `hostOf`. */
export const HOST_DOMAIN = 'modelquorum-host-v1\n';

/** The number of hexadecimal digits of the checksum a host value keeps. */
export const HOST_HEX_LENGTH = 32;

/** The form of a host value. */
export const HOST_FORM = /^h1-[0-9a-f]{32}$/;

/** The keys of an origin, in their order. */
export const ORIGIN_KEYS = Object.freeze(['state', 'tool', 'session_id', 'source', 'host', 'host_label']);

/** The keys of an origin record (an origin without `host`), in their order. */
export const ORIGIN_RECORD_KEYS = Object.freeze(['state', 'tool', 'session_id', 'source', 'host_label']);

/** The longest text of `--origin-record`, in UTF-16 code units (a valid record has fewer than 400). */
export const MAX_ORIGIN_RECORD_LENGTH = 1024;

/** The registry key and value of the device id on Windows. */
export const WINDOWS_MACHINE_KEY = 'HKLM\\SOFTWARE\\Microsoft\\Cryptography';
export const WINDOWS_MACHINE_VALUE = 'MachineGuid';

/** The files of the device id on Linux, in the order they are read (the second is the fallback). */
export const LINUX_MACHINE_FILES = Object.freeze(['/etc/machine-id', '/var/lib/dbus/machine-id']);

/** The program and the arguments that name the device id on macOS. */
export const MACOS_IOREG = '/usr/sbin/ioreg';
export const MACOS_IOREG_ARGS = Object.freeze(['-rd1', '-c', 'IOPlatformExpertDevice']);

/** The time limit of the one program start that reads the device id (Windows, macOS). */
export const HOST_READ_TIMEOUT_MS = 5000;

/** The host source of a caller that binds none: no device id, so `host` is null. */
export const NO_HOST_SOURCE = () => null;

/**
 * The host value of a device id: `h1-` and the first 32 hexadecimal digits of SHA-256 over the UTF-8
 * bytes of `HOST_DOMAIN` and the id after `trim`, in lower case. Null for a value that is not text or
 * is empty after `trim`.
 */
export function hostOf(raw) {
  if (typeof raw !== 'string') return null;
  const value = raw.trim().toLowerCase();
  if (value === '') return null;
  return `${HOST_PREFIX}${crypto.createHash('sha256').update(`${HOST_DOMAIN}${value}`, 'utf8').digest('hex').slice(0, HOST_HEX_LENGTH)}`;
}

/** The host value of one call of `source` (a function that returns the device id or null); a source that throws gives null. */
export function hostFromSource(source) {
  let raw;
  try {
    raw = typeof source === 'function' ? source() : null;
  } catch {
    raw = null;
  }
  return hostOf(raw);
}

/** The display name of `MODELQUORUM_HOST_LABEL` after `trim` when it passes `HOST_LABEL`, otherwise null. */
export function hostLabelOf(env) {
  const value = ownField(env, HOST_LABEL_VARIABLE);
  if (typeof value !== 'string') return null;
  const label = value.trim();
  return HOST_LABEL.test(label) ? label : null;
}

/** `{tool, session_id}` of a value of `--origin` (`<tool>:<id>`), or null. */
export function parseOriginOption(value) {
  if (typeof value !== 'string') return null;
  const colon = value.indexOf(':');
  if (colon === -1) return null;
  const tool = value.slice(0, colon);
  const id = value.slice(colon + 1);
  if (!ORIGIN_TOOLS.includes(tool) || !ORIGIN_ID.test(id)) return null;
  return { tool, session_id: id };
}

/**
 * The origin of a call in this process. `option` is the value of `--origin` (undefined without it; the
 * caller has checked its form), `env` the environment of the call, `host` the host value. The option
 * comes first (`given`); then the first set variable of `ORIGIN_SOURCES` (`observed` when its value
 * passes `ORIGIN_ID`, `unknown` when not: a later variable is not read then); otherwise `unknown`.
 */
export function originOf({ option, env, host = null }) {
  const label = hostLabelOf(env);
  const unknown = { state: 'unknown', tool: null, session_id: null, source: null, host, host_label: label };
  if (option !== undefined) {
    const given = parseOriginOption(option);
    return given === null ? unknown : { state: 'given', tool: given.tool, session_id: given.session_id, source: OPTION_SOURCE, host, host_label: label };
  }
  for (const { tool, variable } of ORIGIN_SOURCES) {
    const value = ownField(env, variable);
    if (typeof value !== 'string' || value === '') continue;
    return ORIGIN_ID.test(value) ? { state: 'observed', tool, session_id: value, source: variable, host, host_label: label } : unknown;
  }
  return unknown;
}

/** The origin record of an origin: its fields without `host`, in the order of `ORIGIN_RECORD_KEYS`. */
export const recordOf = (origin) => ({ state: origin.state, tool: origin.tool, session_id: origin.session_id, source: origin.source, host_label: origin.host_label });

/**
 * A copy of an origin record when it passes every rule, otherwise null: exactly the keys of
 * `ORIGIN_RECORD_KEYS`; `unknown` with `tool`, `session_id` and `source` null; `observed` with a variable
 * of `ORIGIN_SOURCES` as `source` and its tool; `given` with the source `option` and a tool of
 * `ORIGIN_TOOLS`; a session id by `ORIGIN_ID`; `host_label` null or a display name by `HOST_LABEL`
 * without outer white space. Never throws.
 */
export function checkOriginRecord(value) {
  try {
    if (!isPlainObject(value)) return null;
    const keys = Object.keys(value);
    if (keys.length !== ORIGIN_RECORD_KEYS.length || !ORIGIN_RECORD_KEYS.every((key) => Object.hasOwn(value, key))) return null;
    const { state, tool, session_id: sessionId, source, host_label: label } = value;
    if (!(label === null || (typeof label === 'string' && HOST_LABEL.test(label) && label === label.trim()))) return null;
    if (state === 'unknown') {
      if (tool !== null || sessionId !== null || source !== null) return null;
    } else if (state === 'observed') {
      const named = ORIGIN_SOURCES.find((entry) => entry.variable === source);
      if (named === undefined || named.tool !== tool) return null;
    } else if (state === 'given') {
      if (source !== OPTION_SOURCE || !ORIGIN_TOOLS.includes(tool)) return null;
    } else {
      return null;
    }
    if (state !== 'unknown' && !(typeof sessionId === 'string' && ORIGIN_ID.test(sessionId))) return null;
    return { state, tool, session_id: sessionId, source, host_label: label };
  } catch {
    return null;
  }
}

/** The checked origin record of the text of `--origin-record` (read with the strict JSON reader of the protocol), or null. */
export function parseOriginRecord(text) {
  if (typeof text !== 'string' || text.length > MAX_ORIGIN_RECORD_LENGTH) return null;
  let value;
  try {
    value = parseStrictJson(text, RESERVED_KEYS);
  } catch {
    return null;
  }
  return checkOriginRecord(value);
}

/**
 * The origin of a handed-off call: `state`, `tool`, `session_id` and `host_label` of the record unchanged,
 * `source` with the prefix `handoff:` (null stays null), and the host value of this process.
 */
export const fromRecord = (record, host) => ({ state: record.state, tool: record.tool, session_id: record.session_id, source: record.source === null ? null : `${HANDOFF_SOURCE_PREFIX}${record.source}`, host, host_label: record.host_label });

/**
 * The origin of one `ask` or one whole `panel`: from the origin record of `--origin-record` (`recordText`)
 * when given, otherwise by `originOf` with `--origin` (`option`). The host source is called exactly once.
 * The caller has checked both texts already.
 */
export function resolveOrigin({ option, recordText, env, hostSource = NO_HOST_SOURCE }) {
  const host = hostFromSource(hostSource);
  if (recordText !== undefined) {
    const record = parseOriginRecord(recordText);
    if (record !== null) return fromRecord(record, host);
    return originOf({ option: undefined, env: {}, host });
  }
  return originOf({ option, env, host });
}

/** The text line of an origin: `origin: <state> - <tool> <session id>, host <host>`, or `origin: unknown, host <host>`; `none` for a host value null. */
export function originLine(origin) {
  const host = origin.host ?? 'none';
  if (origin.state === 'unknown') return `origin: unknown, host ${host}`;
  return `origin: ${origin.state} - ${origin.tool} ${origin.session_id}, host ${host}`;
}

/** The text after `trim`, or null for a value that is not text or is empty. */
const nonEmpty = (value) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null);

/** The default read of a file of the device id. */
const defaultReadFile = (file) => fs.readFileSync(file, 'utf8');

/** The default start of a program that names the device id: no shell, no window, stdout only, a time limit. */
const defaultRunFile = (command, args) => execFileSync(command, args, { encoding: 'utf8', shell: false, windowsHide: true, timeout: HOST_READ_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1024 * 1024 });

/**
 * The absolute path of `reg.exe`: `System32\reg.exe` below `systemRoot` when it is an absolute path with
 * a drive (`X:\...`), otherwise below `C:\Windows`. The program is never looked up on the search path.
 */
export function registryProgram(systemRoot) {
  const base = typeof systemRoot === 'string' && /^[A-Za-z]:\\/.test(systemRoot) ? systemRoot : 'C:\\Windows';
  return path.win32.join(base, 'System32', 'reg.exe');
}

/**
 * The device id of the operating system, or null when it cannot be read. Windows: the value
 * `MachineGuid` of `HKLM\SOFTWARE\Microsoft\Cryptography`, through `reg.exe query` (`registryProgram`,
 * without a shell); Linux: `/etc/machine-id`, otherwise `/var/lib/dbus/machine-id`; macOS:
 * `IOPlatformUUID` of `ioreg -rd1 -c IOPlatformExpertDevice`; any other platform: null. `readFile` and
 * `runFile` are the reads of a file and of a program output (a test binds its own). The value is only
 * returned, never printed or written. Never throws.
 */
export function readMachineId({ platform = process.platform, systemRoot = process.env.SystemRoot, readFile = defaultReadFile, runFile = defaultRunFile } = {}) {
  try {
    if (platform === 'win32') {
      const output = runFile(registryProgram(systemRoot), ['query', WINDOWS_MACHINE_KEY, '/v', WINDOWS_MACHINE_VALUE]);
      const match = typeof output === 'string' ? /^[ \t]*MachineGuid[ \t]+REG_SZ[ \t]+(\S[^\r\n]*)$/m.exec(output) : null;
      return match === null ? null : nonEmpty(match[1]);
    }
    if (platform === 'linux') {
      for (const file of LINUX_MACHINE_FILES) {
        try {
          const value = nonEmpty(readFile(file));
          if (value !== null) return value;
        } catch {
          // not readable: the next file
        }
      }
      return null;
    }
    if (platform === 'darwin') {
      const output = runFile(MACOS_IOREG, [...MACOS_IOREG_ARGS]);
      const match = typeof output === 'string' ? /"IOPlatformUUID"[ \t]*=[ \t]*"([^"\r\n]+)"/.exec(output) : null;
      return match === null ? null : nonEmpty(match[1]);
    }
    return null;
  } catch {
    return null;
  }
}
