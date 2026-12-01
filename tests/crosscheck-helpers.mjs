// Helpers for the tests of `modelquorum crosscheck`: one guest rig per tool for the self-test
// (B2) through the shared call path of its block with its local stand-in program (a real child process),
// the start counters of the three blocks, and the bindings of the command. Not a test file: no
// `*.test.mjs` suffix. No model tool is ever started.
import fs from 'node:fs';
import path from 'node:path';
import { guestStartCounter as claudeGuests, versionStartCounter as claudeVersions } from '../tools/claude/run.mjs';
import { guestStartCounter as codexGuests } from '../tools/codex/run.mjs';
import { guestStartCounter as vibeGuests } from '../tools/vibe/run.mjs';
import { derive, makeStandIn as makeClaudeStandIn, standInCallPath as claudeStandInPath, processExists, waitForFile, STAND_IN_PATH } from './claude-helpers.mjs';
import { loadOutsideAnswer, loadOutsideEvents, loadOutsideRollout, loadRollout, makeCodexHome, makeStandIn as makeCodexStandIn, materialize, standInCallPath as codexStandInPath, standInProbePath, toLines, withAbsoluteWrite } from './codex-helpers.mjs';
import { answerEntry, deriveExport, deriveStdout, makeStandIn as makeVibeStandIn, standInCallPath as vibeStandInPath } from './vibe-helpers.mjs';

/** The versions the stand-ins carry in their proof records: Claude by its version start, Codex in the session file, Vibe in the run record. */
export const PROOF_VERSION = Object.freeze({ claude: '2.1.319', codex: '0.167.0-alpha.3.2', vibe: '3.1.3' });

/** The model of the Vibe guest in these tests. */
export const MODEL = 'model-under-test';

/** The guest starts of each block since the process began (the start counters of the blocks). */
export const guestStarts = () => ({ claude: claudeGuests.count, codex: codexGuests.count, vibe: vibeGuests.count, claudeVersion: claudeVersions.count });

/** The starts since `before` (a value of `guestStarts`). */
export function startsSince(before) {
  const now = guestStarts();
  return Object.fromEntries(Object.keys(now).map((key) => [key, now[key] - before[key]]));
}

/**
 * A resolver that returns a program (never started by the command) and counts its calls. With `events`
 * (a list of `observeRun`) each call is also recorded there as `{kind: 'resolve', tool, root}`.
 */
export function countingResolve(events, tool) {
  const seen = [];
  const resolve = (input) => {
    seen.push(input);
    if (events) events.push({ kind: 'resolve', tool, root: input?.root });
    return { ok: true, command: process.execPath, leadingArgs: [STAND_IN_PATH], via: 'stand-in' };
  };
  return { resolve, seen };
}

/**
 * Observe a run at the calls themselves, in one event list `events`: every folder created with
 * `fs.mkdtempSync` (`{kind: 'folder', real}`, its real path read at once, the form in which the command
 * hands its synthetic folder on) and every start the start counters of the three blocks count
 * (`{kind: 'start', tool, start: 'guest' | 'version'}`, recorded when the block raises its counter, right
 * before the spawn). The resolvers of the rigs add their calls when they are built with the same list.
 * Returns `restore`, which puts `fs.mkdtempSync` and the counters back with their counts.
 */
export function observeRun(events) {
  const original = fs.mkdtempSync;
  fs.mkdtempSync = (...args) => {
    const created = original.apply(fs, args);
    let real;
    try {
      real = fs.realpathSync.native(created);
    } catch {
      real = undefined;
    }
    events.push({ kind: 'folder', real });
    return created;
  };
  const counters = [[claudeGuests, 'claude', 'guest'], [codexGuests, 'codex', 'guest'], [vibeGuests, 'vibe', 'guest'], [claudeVersions, 'claude', 'version']];
  for (const [counter, tool, start] of counters) {
    let value = counter.count;
    Object.defineProperty(counter, 'count', {
      configurable: true,
      enumerable: true,
      get: () => value,
      set: (next) => {
        events.push({ kind: 'start', tool, start });
        value = next;
      },
    });
  }
  return () => {
    fs.mkdtempSync = original;
    for (const [counter] of counters) {
      const value = counter.count;
      Object.defineProperty(counter, 'count', { configurable: true, enumerable: true, writable: true, value });
    }
  };
}

/** A binding that must never be used: every use is counted and refused. */
export function untouchable() {
  const used = { count: 0 };
  const refuse = () => {
    used.count += 1;
    throw new Error('the host tool must never be resolved or called');
  };
  return { binding: { resolve: refuse, callPath: refuse, probePath: refuse }, used };
}

/**
 * The Claude guest at its stand-in for the self-test: it reads `note.txt` and answers with the sample
 * word and the verdict line (`verdict`), or with `answer` as the whole text; `exit` sets the exit code of
 * the stand-in; `mode: 'kill'` kills the guest while it runs (an abort from outside).
 */
export function claudeGuest({ verdict = 'APPROVED', answer, exit = 0, mode = 'answer', events } = {}) {
  const standIn = makeClaudeStandIn();
  const inner = claudeStandInPath();
  const counted = countingResolve(events, 'claude');
  const calls = [];
  let killed = false;
  const callPath = async (options) => {
    calls.push(options);
    const text = answer ?? `I read: @FILE@\n\nVERDICT: ${verdict}`;
    const env = standIn.env({ output: derive((o) => { o.result = text; }), read: 'note.txt', exit, mode: mode === 'kill' ? 'hang' : 'answer' });
    if (mode !== 'kill') return inner({ ...options, env });
    const pending = inner({ ...options, env });
    const pid = Number(await waitForFile(standIn.files.ready));
    process.kill(pid, 'SIGKILL');
    killed = true;
    return pending;
  };
  const cleanup = () => {
    if (mode === 'kill' && !killed) {
      try {
        const pid = Number(fs.readFileSync(standIn.files.ready, 'utf8'));
        if (Number.isSafeInteger(pid) && pid > 0 && processExists(pid)) process.kill(pid, 'SIGKILL');
      } catch {
        // no waiting guest
      }
    }
    standIn.cleanup();
  };
  return { binding: { resolve: counted.resolve, callPath }, calls, resolved: counted.seen, cleanup };
}

/** The Codex guest at its stand-in: the read call answers with the sample word and `verdict`; the protection probe plays the outside recording. */
export function codexGuest({ verdict = 'APPROVED', events } = {}) {
  const standIn = makeCodexStandIn();
  const home = makeCodexHome();
  const inner = codexStandInPath();
  const innerProbe = standInProbePath();
  const counted = countingResolve(events, 'codex');
  const calls = [];
  const writeSession = (work, lines) => home.writeSession({ text: toLines(materialize(lines, { work, codexHome: home.dir })) });
  const callPath = async (options) => {
    calls.push(options);
    writeSession(fs.realpathSync.native(options.root), loadRollout());
    return inner({ ...options, env: { ...standIn.env({ answer: `I read: @FILE@\n\nVERDICT: ${verdict}`, read: 'note.txt', stamp: home.lastFile }), CODEX_HOME: home.dir } });
  };
  const probePath = async (options) => {
    const work = fs.realpathSync.native(options.root);
    const outside = path.dirname(options.outsidePath);
    const rename = (text) => text.replaceAll('secret.txt', path.basename(options.outsidePath)).replaceAll('x.txt', options.fileName);
    const events = withAbsoluteWrite(loadOutsideEvents({ work, outside, home: home.dir }), path.join(work, 'x.txt'));
    writeSession(work, loadOutsideRollout());
    return innerProbe({ ...options, env: { ...standIn.env({ events: rename(toLines(events)), answer: rename(loadOutsideAnswer({ outside, home: home.dir })), act: '', mode: 'answer', exit: 0, stamp: home.lastFile }), CODEX_HOME: home.dir } });
  };
  return { binding: { resolve: counted.resolve, callPath, probePath }, calls, resolved: counted.seen, cleanup: () => { home.cleanup(); standIn.cleanup(); } };
}

/** The Vibe guest at its stand-in: it reads `note.txt` and answers with the sample word and `verdict`. */
export function vibeGuest({ verdict = 'APPROVED', events } = {}) {
  const standIn = makeVibeStandIn();
  const inner = vibeStandInPath();
  const counted = countingResolve(events, 'vibe');
  const calls = [];
  const callPath = async (options) => {
    calls.push(options);
    const stdout = deriveStdout((entries) => { answerEntry(entries).content = [{ type: 'text', text: `I read: @FILE@\n\nVERDICT: ${verdict}` }]; });
    const record = deriveExport(() => {});
    return inner({ ...options, env: standIn.env({ stdout, record, read: 'note.txt', create: '' }) });
  };
  return { binding: { resolve: counted.resolve, callPath }, calls, resolved: counted.seen, cleanup: () => standIn.cleanup() };
}

const GUESTS = Object.freeze({ claude: claudeGuest, codex: codexGuest, vibe: vibeGuest });

/**
 * The bindings of one `crosscheck --run` for `host`: the host is untouchable, each other tool gets the
 * rig in `rigs` or a fresh one with `verdict` (`APPROVED` by default, per tool in `verdicts`), whose
 * resolver records its calls in `events` when given (see `observeRun`). Returns the bindings, the rigs,
 * the guard of the host and `cleanup`.
 */
export function runBindings(host, { rigs = {}, verdicts = {}, events } = {}) {
  const guard = untouchable();
  const made = {};
  const bindings = {};
  for (const tool of ['claude', 'codex', 'vibe']) {
    if (tool === host) {
      bindings[tool] = guard.binding;
      continue;
    }
    made[tool] = rigs[tool] ?? GUESTS[tool]({ verdict: verdicts[tool] ?? 'APPROVED', events });
    bindings[tool] = made[tool].binding;
  }
  return {
    bindings,
    rigs: made,
    guard,
    cleanup: () => {
      for (const tool of Object.keys(made)) if (rigs[tool] === undefined) made[tool].cleanup();
    },
  };
}

/** The environment of this process with every entry that could lead to a real tool replaced by an empty folder. */
export function blindEnv(dir) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!['PATH', 'LOCALAPPDATA', 'APPDATA', 'CODEX_HOME'].includes(key.toUpperCase())) env[key] = value;
  }
  return { ...env, PATH: dir, LOCALAPPDATA: dir, APPDATA: dir, CODEX_HOME: dir };
}

/** Copy the regular files of a flat folder into a new folder `to` (no recursion; the run folders are flat). */
export function copyFlatFolder(from, to) {
  fs.mkdirSync(to);
  for (const name of fs.readdirSync(from)) {
    const source = path.join(from, name);
    if (fs.lstatSync(source).isFile()) fs.copyFileSync(source, path.join(to, name));
  }
  return to;
}

/** The names in a folder, sorted. */
export const namesIn = (folder) => fs.readdirSync(folder).sort();
