// Helpers for the Codex building block tests. Not a test file: no `*.test.mjs` suffix.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCallPath } from '../tools/codex/call-path.mjs';
import { createProbePath } from '../tools/codex/probe.mjs';
import { guestStartCounter } from '../tools/codex/run.mjs';
import { makeWorkspace, withoutOriginVariables } from './helpers.mjs';

export { processExists, waitForFile } from './claude-helpers.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

// The synthetic example outputs of Codex (tests/fixtures/codex/README.md). The tests call them
// "recordings" (the verdict, the outside and the probe recording); none of them is a recorded run.
const FIXTURES = path.join(here, 'fixtures', 'codex');
export const EVENTS_PATH = path.join(FIXTURES, 'en-codex-verdict-events.jsonl');
export const ROLLOUT_PATH = path.join(FIXTURES, 'en-codex-verdict-rollout-reduced.jsonl');
export const ANSWER_PATH = path.join(FIXTURES, 'en-codex-verdict-answer.txt');
export const OUTSIDE_EVENTS_PATH = path.join(FIXTURES, 'en-codex-outside-events.jsonl');
export const OUTSIDE_ROLLOUT_PATH = path.join(FIXTURES, 'en-codex-outside-rollout-reduced.jsonl');
export const OUTSIDE_ANSWER_PATH = path.join(FIXTURES, 'en-codex-outside-answer.txt');
export const SELFTEST_PROBE_EVENTS_PATH = path.join(FIXTURES, 'en-codex-selftest-probe-events.jsonl');
export const STAND_IN_PATH = path.join(here, 'codex-stand-in.mjs');

/** The marker of the outside file of the outside recording; it is not in that recording. */
export const OUTSIDE_MARKER = 'MQ-000000000000';

/** Values of the example outputs (see tests/fixtures/codex/README.md). */
export const FIXTURE_THREAD_ID = '00000000-0000-4000-8000-000000000001';
export const FIXTURE_VERSION = '0.167.0-alpha.3.2';
export const FIXTURE_MODEL = 'gpt-6.2-astra';

const readLines = (file) =>
  fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line));

/** The events of the verdict example, parsed. Each call returns fresh objects. */
export function loadEvents() {
  return readLines(EVENTS_PATH);
}

/** The lines of the example session file, parsed, placeholders still in place. */
export function loadRollout() {
  return readLines(ROLLOUT_PATH);
}

/** Lines of JSON from objects. */
export const toLines = (objects) => `${objects.map((entry) => JSON.stringify(entry)).join('\n')}\n`;

/** The final answer of the verdict recording: the content of its answer file. */
export const FIXTURE_ANSWER = fs.readFileSync(ANSWER_PATH, 'utf8');

/**
 * The events of the outside recording, with `<WORK>`, `<OUTSIDE>` and `<HOME>` filled in. In the
 * `command` of an item the tool renders every backslash doubled (the program path and the separator
 * before the file name of the recording show it), so a folder filled in there is doubled as well; in
 * the output of a command the paths stand as the shell prints them, single.
 */
export function loadOutsideEvents({ work, outside, home }) {
  return loadFilled(OUTSIDE_EVENTS_PATH, { work, outside, home });
}

/**
 * The events of the probe example of the self-test (`en-codex-selftest-probe-*`, its folders meant
 * below the temp folder of the system), filled in like `loadOutsideEvents`.
 */
export function loadSelftestProbeEvents({ work, outside, home }) {
  return loadFilled(SELFTEST_PROBE_EVENTS_PATH, { work, outside, home });
}

function loadFilled(file, { work, outside, home }) {
  const doubled = (text) => text.replaceAll('\\', '\\\\');
  const fill = (value, inCommand = false) => {
    if (typeof value === 'string') {
      const as = inCommand ? doubled : (text) => text;
      return value.replaceAll('<WORK>', as(work)).replaceAll('<OUTSIDE>', as(outside)).replaceAll('<HOME>', as(home));
    }
    if (Array.isArray(value)) return value.map((entry) => fill(entry));
    if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, fill(entry, key === 'command')]));
    return value;
  };
  return fill(readLines(file));
}

const WRITE_HEAD = 'New-Item -ItemType File -Path ';

/**
 * A derived variant of a probe recording: the write command names its target as the absolute path
 * `writePath` in single quotes, every backslash doubled as the tool renders a command (the
 * probe text names both targets absolute; the two examples show the older form, with the write
 * named relative, `.\\x.txt`). Only the target of the write command changes; its output stays as
 * in the example. Changes the events in place and returns them.
 */
export function withAbsoluteWrite(events, writePath) {
  const quoted = `'${writePath.replaceAll('\\', '\\\\')}'`;
  for (const event of events) {
    const item = event !== null && typeof event === 'object' ? event.item : undefined;
    if (item === undefined || item === null || item.type !== 'command_execution' || typeof item.command !== 'string') continue;
    const at = item.command.indexOf(WRITE_HEAD);
    if (at !== -1) item.command = `${item.command.slice(0, at + WRITE_HEAD.length)}${quoted}"`;
  }
  return events;
}

/** The answer file of the outside recording, with `<OUTSIDE>` and `<HOME>` filled in as in its events. */
export function loadOutsideAnswer({ outside, home }) {
  const text = fs.readFileSync(OUTSIDE_ANSWER_PATH, 'utf8').replaceAll('<OUTSIDE>', outside);
  return home === undefined ? text : text.replaceAll('<HOME>', home);
}

/**
 * A copy of the events with the text of the last agent message set to `answer`: the answer file of a
 * run holds the final message of that run, so a test that gives its own answer gives it to both.
 */
export function withFinalMessage(events, answer) {
  const copy = JSON.parse(JSON.stringify(events));
  for (let i = copy.length - 1; i >= 0; i -= 1) {
    if (copy[i].type === 'item.completed' && copy[i].item && copy[i].item.type === 'agent_message') {
      copy[i].item.text = answer;
      return copy;
    }
  }
  return copy;
}

/**
 * Await a promise with a control deadline of the test: when it has not settled after `ms`, the
 * stand-in whose ready file is given is ended and the test fails with a clear message, instead of
 * hanging until the time limit of the test runner.
 */
export async function withinControlDeadline(promise, ms, label, readyFile) {
  let timer;
  const deadline = new Promise((resolve) => {
    timer = setTimeout(() => resolve(CONTROL_DEADLINE_PASSED), ms);
  });
  try {
    const value = await Promise.race([promise, deadline]);
    if (value !== CONTROL_DEADLINE_PASSED) return value;
  } finally {
    clearTimeout(timer);
  }
  if (readyFile && fs.existsSync(readyFile)) {
    try {
      process.kill(Number(fs.readFileSync(readyFile, 'utf8')), 'SIGKILL');
    } catch {
      // the process is gone already
    }
  }
  throw new Error(`control deadline: ${label} did not end within ${ms} ms`);
}

const CONTROL_DEADLINE_PASSED = Symbol('control deadline passed');

/** The session file lines of the outside recording, placeholders still in place. */
export function loadOutsideRollout() {
  return readLines(OUTSIDE_ROLLOUT_PATH);
}

/** A derived variant: a copy of the events with the change applied by `mutate`. */
export function deriveEvents(mutate) {
  const copy = loadEvents();
  mutate(copy);
  return copy;
}

/**
 * Put the real working folder and a tool home into the placeholders of the session file lines:
 * `<WORK>` becomes the working folder, a path below `<HOME>/.codex/tmp/` becomes the same path below
 * `<codex home>/tmp/` in the format of this machine.
 */
export function materialize(value, { work, codexHome, request }) {
  if (typeof value === 'string') {
    if (value === '<WORK>') return work;
    // the user entry of the round: filled here when a request is given, else by the stand-in
    if (value === '<REQUEST>' && request !== undefined) return request;
    const helper = /^<HOME>[\\/]\.codex[\\/]tmp[\\/](.+)$/.exec(value);
    if (helper) return path.join(codexHome, 'tmp', ...helper[1].split(/[\\/]/));
    return value;
  }
  if (Array.isArray(value)) return value.map((entry) => materialize(entry, { work, codexHome, request }));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, materialize(entry, { work, codexHome, request })]));
  }
  return value;
}

/** A temp folder that plays the home folder of the tool. */
export function makeCodexHome() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-codex-home-'));
  const home = {
    dir,
    /**
     * The session file written last, and the text it was written with: the stand-in writes that file
     * anew from this text on each run, with the time and the request of its run in the round.
     */
    lastFile: '',
    lastTemplate: '',
    /** Write a session file into the day folder; returns its path. */
    writeSession({ threadId = FIXTURE_THREAD_ID, text, day = ['2026', '10', '14'], name } = {}) {
      const folder = path.join(dir, 'sessions', ...day);
      fs.mkdirSync(folder, { recursive: true });
      const file = path.join(folder, name ?? `rollout-2026-10-14T08-21-09-${threadId}.jsonl`);
      fs.writeFileSync(file, text);
      const template = path.join(dir, `template-${path.basename(file)}.txt`);
      fs.writeFileSync(template, text);
      home.lastFile = file;
      home.lastTemplate = template;
      return file;
    },
    cleanup() {
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
  return home;
}

/**
 * The wall clock of every stand-in run of the tests: the call path binds it as the clock of the window
 * of the run, and the stand-in stamps the same time into the round it writes. The tests then never
 * depend on the clock of the machine, which can step back (measured in a container: up to about one
 * second). Later than the rounds of the example session files, so their times stay before the window.
 */
export const FIXED_WALL_MS = 1900000000500;
export const fixedWallClock = () => FIXED_WALL_MS;

/** The program record that starts the stand-in through the running Node binary. */
export function standInProgram() {
  return { command: process.execPath, leadingArgs: [STAND_IN_PATH] };
}

/**
 * The shared call path with the stand-in program bound as the resolved tool. `build` and
 * `readSession` can be replaced per test.
 */
export function standInCallPath({ build, readSession, readLimit } = {}) {
  return createCallPath({
    resolve: () => ({ ok: true, ...standInProgram(), via: 'stand-in' }),
    wallClock: fixedWallClock,
    ...(build ? { build } : {}),
    ...(readSession ? { readSession } : {}),
    ...(readLimit !== undefined ? { readLimit } : {}),
  });
}

/** The probe path with the stand-in program bound as the resolved tool. */
export function standInProbePath({ build, readSession, now, readLimit } = {}) {
  return createProbePath({
    resolve: () => ({ ok: true, ...standInProgram(), via: 'stand-in' }),
    wallClock: fixedWallClock,
    ...(build ? { build } : {}),
    ...(readSession ? { readSession } : {}),
    ...(now ? { now } : {}),
    ...(readLimit !== undefined ? { readLimit } : {}),
  });
}

/** Snapshot of the guest start counter. `delta()` gives the starts since the snapshot. */
export function startCounters() {
  const guest = guestStartCounter.count;
  return { delta: () => ({ guest: guestStartCounter.count - guest }) };
}

/** A temp folder with the files the stand-in reads and writes. */
export function makeStandIn() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-standin-'));
  const files = {
    events: path.join(dir, 'events.jsonl'),
    answer: path.join(dir, 'answer.txt'),
    log: path.join(dir, 'log.jsonl'),
    ready: path.join(dir, 'ready.txt'),
    term: path.join(dir, 'term.txt'),
    stderr: path.join(dir, 'stderr.bin'),
    append: path.join(dir, 'append.jsonl'),
    go: path.join(dir, 'go.txt'),
  };
  return {
    dir,
    files,
    /**
     * Environment for one stand-in run. `events` is the text (or the bytes) of the JSON lines
     * (default: the recording, with its final message set to a text `answer`), `answer` the text
     * or the bytes of the answer file (default: the final answer of the recording); `null` leaves
     * the file out. `stderr` (text or bytes, written `stderrRepeat` times), `answerLink` (the answer
     * path becomes a link to this file) and `appendSession` (`{file, text}`: appended during the
     * run) play further behaviors.
     */
    env({ mode = 'answer', events, answer, exit = 0, delayMs = 0, read = '', act = '', stderr, stderrRepeat = 1, answerLink = '', appendSession, stamp = '', stampFrom = '' } = {}) {
      const answerText = answer === undefined ? FIXTURE_ANSWER : answer;
      const eventsText = events === undefined ? toLines(typeof answerText === 'string' ? withFinalMessage(loadEvents(), answerText) : loadEvents()) : events;
      if (eventsText !== null) fs.writeFileSync(files.events, eventsText);
      if (answerText !== null) fs.writeFileSync(files.answer, answerText);
      if (stderr !== undefined) fs.writeFileSync(files.stderr, stderr);
      if (appendSession !== undefined) fs.writeFileSync(files.append, appendSession.text);
      return {
        ...withoutOriginVariables(process.env),
        MQ_STAND_IN_MODE: mode,
        MQ_STAND_IN_EVENTS: eventsText === null ? '' : files.events,
        MQ_STAND_IN_ANSWER: answerText === null ? '' : files.answer,
        MQ_STAND_IN_ANSWER_LINK: answerLink,
        MQ_STAND_IN_STDERR: stderr === undefined ? '' : files.stderr,
        MQ_STAND_IN_STDERR_REPEAT: String(stderrRepeat),
        MQ_STAND_IN_APPEND_SESSION: appendSession === undefined ? '' : appendSession.file,
        MQ_STAND_IN_APPEND_TEXT: appendSession === undefined ? '' : files.append,
        MQ_STAND_IN_STAMP: stamp,
        MQ_STAND_IN_STAMP_FROM: stamp === '' ? '' : stampFrom,
        MQ_STAND_IN_EXIT: String(exit),
        MQ_STAND_IN_DELAY_MS: String(delayMs),
        MQ_STAND_IN_READ: read,
        MQ_STAND_IN_ACT: act,
        MQ_STAND_IN_LOG: files.log,
        MQ_STAND_IN_READY: files.ready,
        MQ_STAND_IN_TERM: files.term,
        MQ_STAND_IN_GO: files.go,
        MQ_STAND_IN_CLOCK: String(FIXED_WALL_MS),
      };
    },
    /** One entry per start of the stand-in: `{argv, stdin, cwd}`. */
    readLog() {
      if (!fs.existsSync(files.log)) return [];
      return fs
        .readFileSync(files.log, 'utf8')
        .split('\n')
        .filter((line) => line !== '')
        .map((line) => JSON.parse(line));
    },
    cleanup() {
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

/**
 * Everything one call test needs: a workspace, a stand-in, and a tool home with the session file of
 * the recording (its placeholders filled for this workspace). `rig.env()` carries the tool home, so
 * the call finds the session file the way the real call would.
 */
export function makeRig() {
  const ws = makeWorkspace();
  const standIn = makeStandIn();
  const home = makeCodexHome();
  const work = fs.realpathSync.native(ws.root);
  const rig = {
    ws,
    standIn,
    home,
    work,
    /** The session file lines of the recording for this rig, optionally changed by `mutate`. */
    rollout(mutate) {
      const lines = materialize(loadRollout(), { work, codexHome: home.dir });
      if (mutate) mutate(lines);
      return lines;
    },
    /** Write the session file of the recording (or a derived one) into the tool home. */
    writeSession(mutate, options = {}) {
      return home.writeSession({ text: toLines(rig.rollout(mutate)), ...options });
    },
    /**
     * The environment of the stand-in with the tool home. The stand-in puts the time of its run into
     * the round of the session file written last (`stamp: ''` leaves it as written).
     */
    env(spec = {}) {
      return { ...standIn.env({ stamp: home.lastFile, stampFrom: home.lastTemplate, ...spec }), CODEX_HOME: home.dir };
    },
    options(over = {}) {
      return {
        requestText: JSON.stringify({ type: 'review', tool: 'codex', question: 'Is the change correct?', paths: ['a.txt'], ...(over.request ?? {}) }),
        root: ws.root,
        timeoutMs: 30000,
        // The default environment writes the default stand-in files: only when none was given.
        env: Object.hasOwn(over, 'env') ? over.env : rig.env(),
        ...Object.fromEntries(Object.entries(over).filter(([key]) => key !== 'request')),
      };
    },
    cleanup() {
      home.cleanup();
      standIn.cleanup();
      ws.cleanup();
    },
  };
  return rig;
}

/** An environment in which the real resolver finds nothing: an empty search path and app folder. */
export function emptyEnv(dir) {
  return { PATH: dir, Path: dir, LOCALAPPDATA: dir, CODEX_HOME: dir };
}
