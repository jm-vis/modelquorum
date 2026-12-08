// Helpers for the Claude building block tests. Not a test file: no `*.test.mjs` suffix.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCallPath } from '../tools/claude/call-path.mjs';
import { guestStartCounter, readVersion as realReadVersion, versionStartCounter } from '../tools/claude/run.mjs';
import { withoutOriginVariables } from './helpers.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * The synthetic example output of Claude Code (tests/fixtures/claude/README.md). The tests call it
 * "the recording"; it is not a recorded run.
 */
export const RECORDING_PATH = path.join(here, 'fixtures', 'claude', 'claude-review-approved.json');
/** Tool version the tests pass in for the example output (see tests/fixtures/claude/README.md). */
export const RECORDING_VERSION = '2.1.319';
export const STAND_IN_PATH = path.join(here, 'stand-in-guest.mjs');

/** The example output, parsed. Each call returns a fresh object. */
export function loadRecording() {
  return JSON.parse(fs.readFileSync(RECORDING_PATH, 'utf8'));
}

/** A derived variant: a copy of the example output with the change applied by `mutate`. */
export function derive(mutate) {
  const copy = loadRecording();
  mutate(copy);
  return copy;
}

/** The program record that starts the stand-in through the running Node binary. */
export function standInProgram() {
  return { command: process.execPath, leadingArgs: [STAND_IN_PATH] };
}

/**
 * The shared call path with the stand-in program bound as the resolved tool. By default the
 * REAL version reader reads the version from that same stand-in program (a start of its own).
 * `readVersion` and `build` can be replaced per test.
 */
export function standInCallPath({ readVersion, build } = {}) {
  return createCallPath({
    resolve: () => ({ ok: true, ...standInProgram(), via: 'stand-in' }),
    readVersion: readVersion ?? realReadVersion,
    ...(build ? { build } : {}),
  });
}

/**
 * Snapshot of the two start counters. `delta()` gives the starts since the snapshot, separately
 * for the guest and for the version read.
 */
export function startCounters() {
  const guest = guestStartCounter.count;
  const version = versionStartCounter.count;
  return {
    delta: () => ({ guest: guestStartCounter.count - guest, version: versionStartCounter.count - version }),
  };
}

/** A temp folder with the files the stand-in reads and writes. */
export function makeStandIn() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-standin-'));
  const files = {
    output: path.join(dir, 'output.txt'),
    log: path.join(dir, 'log.json'),
    ready: path.join(dir, 'ready.txt'),
    term: path.join(dir, 'term.txt'),
    versionLog: path.join(dir, 'version-log.json'),
    versionReady: path.join(dir, 'version-ready.txt'),
  };
  return {
    dir,
    files,
    /**
     * Environment for one stand-in run. `output` is an object (written as JSON) or a text.
     * `version`: behavior of the version start, `{mode, delayMs}` (default: answers at once).
     */
    env({ mode = 'answer', output, exit = 0, delayMs = 0, read = '', act = '', version = {} } = {}) {
      if (output !== undefined) {
        fs.writeFileSync(files.output, typeof output === 'string' ? output : JSON.stringify(output));
      }
      return {
        ...withoutOriginVariables(process.env),
        MQ_STAND_IN_MODE: mode,
        MQ_STAND_IN_OUTPUT: output === undefined ? '' : files.output,
        MQ_STAND_IN_EXIT: String(exit),
        MQ_STAND_IN_DELAY_MS: String(delayMs),
        MQ_STAND_IN_READ: read,
        MQ_STAND_IN_ACT: act,
        MQ_STAND_IN_LOG: files.log,
        MQ_STAND_IN_READY: files.ready,
        MQ_STAND_IN_TERM: files.term,
        MQ_STAND_IN_VERSION_MODE: version.mode ?? 'ok',
        MQ_STAND_IN_VERSION_DELAY_MS: String(version.delayMs ?? 0),
        MQ_STAND_IN_VERSION_LOG: files.versionLog,
        MQ_STAND_IN_VERSION_READY: files.versionReady,
      };
    },
    readLog() {
      return JSON.parse(fs.readFileSync(files.log, 'utf8'));
    },
    readVersionLog() {
      return JSON.parse(fs.readFileSync(files.versionLog, 'utf8'));
    },
    cleanup() {
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** Wait until a file exists (readiness of a child process), with a deadline. */
export async function waitForFile(file, deadlineMs = 15000) {
  const end = Date.now() + deadlineMs;
  while (Date.now() < end) {
    if (fs.existsSync(file)) {
      const text = fs.readFileSync(file, 'utf8');
      if (text !== '') return text;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`file did not appear: ${path.basename(file)}`);
}

/** True while a process with this id exists. */
export function processExists(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
