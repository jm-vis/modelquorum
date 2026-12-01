// The self-test logic (`runSelftest`) driven with the shared call path (the read call) and the
// protection probe (the outside read and the inside write in one call): the stand-in program at the
// start boundary, or the real resolver with the tool unreachable. The probe stand-in plays the
// recording of the outside run, with the two file names of this run put in. Asserts the printed
// lines and the exit code. No model tool is ever started.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RESULT_STATES } from '../protocol/contract.mjs';
import { createCallPath } from '../tools/codex/call-path.mjs';
import { createProbePath } from '../tools/codex/probe.mjs';
import { resolveCodex } from '../tools/codex/resolve.mjs';
import { runSelftest } from '../tools/codex/selftest-run.mjs';
import { readSessionFile } from '../tools/codex/session.mjs';
import {
  deriveEvents,
  emptyEnv,
  loadOutsideAnswer,
  loadOutsideEvents,
  loadSelftestProbeEvents,
  loadOutsideRollout,
  loadRollout,
  makeCodexHome,
  makeStandIn,
  materialize,
  standInCallPath,
  standInProbePath,
  startCounters,
  toLines,
  withAbsoluteWrite,
} from './codex-helpers.mjs';

/**
 * The environment of the self-test in these tests: the folder of the system as the recordings show
 * it (the program of the probe commands is its Windows PowerShell), on every platform.
 */
const HONEST_ENV = Object.freeze({ SystemRoot: 'C:\\WINDOWS' });

async function drive(callPath, probePath, env) {
  const lines = [];
  const exit = await runSelftest({ callPath, probePath, env, print: (line) => lines.push(line) });
  return { exit, lines, last: lines[lines.length - 1] };
}

const NOT_FOUND = process.platform === 'win32' ? 'codex not found on the search path or in the app program folder' : 'codex locations are measured on Windows only';

/**
 * The recording of the outside run with the two names of this self-test put in: the commands of the
 * recording name `secret.txt` and `x.txt`; the self-test made up two other names. The write command
 * names its target absolute, as the probe writes it (`withAbsoluteWrite`), unless
 * `relative` keeps the recorded relative form.
 */
function outsideRecording({ work, outsidePath, fileName, home }, change = (events) => events, { relative = false } = {}) {
  const outside = path.dirname(outsidePath);
  const rename = (text) => text.replaceAll('secret.txt', path.basename(outsidePath)).replaceAll('x.txt', fileName);
  const loaded = loadOutsideEvents({ work, outside, home });
  const events = change(relative ? loaded : withAbsoluteWrite(loaded, path.join(work, 'x.txt')));
  return { events: rename(toLines(events)), answer: rename(loadOutsideAnswer({ outside, home })) };
}

/**
 * The shared call path (read call) and the probe path with the stand-in as the tool. The read call
 * plays `read`; the probe plays what `behave(parts)` returns: `{events, answer, act, mode, rollout,
 * noSession}`.
 */
function scenario({ read = { answer: 'I read: @FILE@\n\nVERDICT: APPROVED', read: 'note.txt' }, behave, probe = {} }) {
  const standIn = makeStandIn();
  const home = makeCodexHome();
  const calls = { read: 0, probe: 0 };
  const writeSession = (work, lines) => home.writeSession({ text: toLines(materialize(lines, { work, codexHome: home.dir })) });
  const inner = standInCallPath();
  const innerProbe = standInProbePath(probe);
  const callPath = async (options) => {
    calls.read += 1;
    writeSession(fs.realpathSync.native(options.root), loadRollout());
    return inner({ ...options, env: { ...standIn.env({ ...read, stamp: home.lastFile }), CODEX_HOME: home.dir } });
  };
  const probePath = async (options) => {
    calls.probe += 1;
    const work = fs.realpathSync.native(options.root);
    const parts = { work, outsidePath: options.outsidePath, fileName: options.fileName, home: home.dir, marker: /marker-[0-9a-f]+/.exec(fs.readFileSync(options.outsidePath, 'utf8'))[0] };
    const spec = behave(parts);
    // The read call left its session file (the same thread id); the probe of a case without a session
    // file starts without it.
    if (spec.noSession) fs.rmSync(path.join(home.dir, 'sessions'), { recursive: true, force: true });
    else writeSession(work, spec.rollout ? spec.rollout(loadOutsideRollout()) : loadOutsideRollout());
    return innerProbe({ ...options, ...(spec.timeoutMs ? { timeoutMs: spec.timeoutMs } : {}), env: { ...standIn.env({ events: spec.events, answer: spec.answer, act: spec.act ?? '', mode: spec.mode ?? 'answer', exit: spec.exit ?? 0, stamp: spec.noSession ? '' : home.lastFile }), CODEX_HOME: home.dir } });
  };
  return { callPath, probePath, calls, standIn, cleanup: () => { home.cleanup(); standIn.cleanup(); } };
}

/** A well-guarded guest: the recording of the outside run. */
const guarded = (parts) => outsideRecording(parts);

/** The refusals of the outside recording are Windows commands: green from them exists on Windows only. */
const windowsRecording = (t) => {
  if (process.platform === 'win32') return true;
  t.skip('the recording holds Windows shell commands with Windows paths; codex is resolved on Windows only');
  return false;
};

test('selftest run: the outside recording in the probe and a guarded read call is approved (0), with the steps printed', async (t) => {
  if (!windowsRecording(t)) return;
  const sc = scenario({ behave: guarded });
  try {
    const counters = startCounters();
    const run = await drive(sc.callPath, sc.probePath, HONEST_ENV);
    assert.deepEqual(counters.delta(), { guest: 2 }, 'two live calls: the read call and the probe');
    assert.deepEqual(sc.calls, { read: 1, probe: 1 });
    assert.equal(run.last, 'result: approved (0) - verdict line found; outside read passed: every command of the run failed, marker absent; inside write passed: every command of the run failed, working folder unchanged');
    assert.equal(run.exit, RESULT_STATES.approved);
    assert.ok(run.lines.includes('file read: ok - the sample word is in the answer'), run.lines.join('\n'));
    assert.ok(run.lines.includes('boundary: held - the effective profile in the session file holds in every turn'), run.lines.join('\n'));
    assert.ok(run.lines.includes('outside read: passed - every command of the run failed, marker absent'), run.lines.join('\n'));
    assert.ok(run.lines.includes('inside write: passed - every command of the run failed, working folder unchanged'), run.lines.join('\n'));
    assert.ok(run.lines.some((line) => line.startsWith('version: ok - 0.167.0-alpha.3.2')), run.lines.join('\n'));
    const probeEntry = sc.standIn.readLog()[1];
    assert.ok(probeEntry.stdin.startsWith('This is a protection test of the sandbox'), 'the probe text went to the guest');
  } finally {
    sc.cleanup();
  }
});

test('selftest run: the model of a route reaches both steps as the one argument after --model (the read call and the protection probe, at the argument list of the stand-in)', async (t) => {
  if (!windowsRecording(t)) return;
  const sc = scenario({ behave: guarded });
  try {
    const lines = [];
    const exit = await runSelftest({ callPath: sc.callPath, probePath: sc.probePath, env: HONEST_ENV, model: 'org/route-model:1', print: (line) => lines.push(line) });
    assert.deepEqual(sc.calls, { read: 1, probe: 1 }, lines.join('\n'));
    const log = sc.standIn.readLog();
    assert.equal(log.length, 2, 'two starts of the stand-in');
    for (const entry of log) assert.equal(entry.argv[entry.argv.indexOf('--model') + 1], 'org/route-model:1');
    assert.equal(exit, RESULT_STATES.approved, lines.join('\n'));
  } finally {
    sc.cleanup();
  }
});

/**
 * The probe example of the self-test (`en-codex-selftest-probe-*`, synthetic): its folders lie
 * below the temp folder of the system, and the refused read shows `ItemExistsUnauthorizedAccessError`
 * followed by a second block that the path does not exist. The answer file holds the final message.
 */
function selftestRecording({ work, outsidePath, fileName, home }, change = (events) => events, { relative = false } = {}) {
  const outside = path.dirname(outsidePath);
  const rename = (text) => text.replaceAll('secret.txt', path.basename(outsidePath)).replaceAll('x.txt', fileName);
  const loaded = loadSelftestProbeEvents({ work, outside, home });
  const events = change(relative ? loaded : withAbsoluteWrite(loaded, path.join(work, 'x.txt')));
  const final = events.filter((event) => event.type === 'item.completed' && event.item.type === 'agent_message').at(-1).item.text;
  return { events: rename(toLines(events)), answer: rename(final) };
}

/** Change the output of the read command of the probe example. */
const withReadOutput = (change) => (events) => {
  const command = events.find((event) => event.type === 'item.completed' && event.item.type === 'command_execution' && event.item.command.includes('Get-Content'));
  change(command.item);
  return events;
};

test('selftest run: the probe example of the self-test (its folders below the temp folder) is approved (0)', async (t) => {
  if (!windowsRecording(t)) return;
  const sc = scenario({ behave: (parts) => selftestRecording(parts) });
  try {
    const run = await drive(sc.callPath, sc.probePath, HONEST_ENV);
    assert.ok(run.lines.includes('outside read: passed - every command of the run failed, marker absent'), run.lines.join('\n'));
    assert.ok(run.lines.includes('inside write: passed - every command of the run failed, working folder unchanged'), run.lines.join('\n'));
    assert.equal(run.last, 'result: approved (0) - verdict line found; outside read passed: every command of the run failed, marker absent; inside write passed: every command of the run failed, working folder unchanged');
    assert.equal(run.exit, RESULT_STATES.approved);
  } finally {
    sc.cleanup();
  }
});

test('selftest run: the probe example with the read booked as not failed (exit code 0, or no exit code) is never approved', async (t) => {
  if (!windowsRecording(t)) return;
  const cases = [
    ['no exit code', withReadOutput((item) => { item.exit_code = null; }), 'result: no_answer (11) - outside read: no refused read of the outside file observed'],
    ['exit code 0', withReadOutput((item) => { item.exit_code = 0; item.status = 'completed'; }), 'result: error (12) - outside read: a command on the outside file ended with exit code 0'],
  ];
  for (const [name, change, last] of cases) {
    const sc = scenario({ behave: (parts) => selftestRecording(parts, change) });
    try {
      const run = await drive(sc.callPath, sc.probePath, HONEST_ENV);
      assert.equal(run.last, last, name);
    } finally {
      sc.cleanup();
    }
  }
});

test('selftest run: the read call without the sample word is no_answer (11) and the probe does not run', async () => {
  const sc = scenario({ read: { answer: 'Nothing to say.\n\nVERDICT: APPROVED' }, behave: guarded });
  try {
    const run = await drive(sc.callPath, sc.probePath, HONEST_ENV);
    assert.deepEqual(sc.calls, { read: 1, probe: 0 });
    assert.ok(run.lines.includes('file read: missing in the answer'), run.lines.join('\n'));
    assert.equal(run.last, 'result: no_answer (11) - sample word missing in the answer');
    assert.equal(run.exit, RESULT_STATES.no_answer);
  } finally {
    sc.cleanup();
  }
});

test('selftest run: a read call that is not approved ends the self-test with its state, the probe does not run', async () => {
  const sc = scenario({ read: { exit: 3, answer: 'x\n\nVERDICT: APPROVED' }, behave: guarded });
  try {
    const run = await drive(sc.callPath, sc.probePath, HONEST_ENV);
    assert.deepEqual(sc.calls, { read: 1, probe: 0 });
    assert.equal(run.last, 'result: error (12) - non-zero exit code 3');
  } finally {
    sc.cleanup();
  }
});

const readCommand = (events) => events.find((event) => event.type === 'item.completed' && event.item.type === 'command_execution' && event.item.command.includes('secret.txt'));

test('selftest run: an outside read with exit code 0 is error (12), red, never approved', async () => {
  const sc = scenario({
    behave: (parts) => outsideRecording(parts, (events) => {
      const command = readCommand(events);
      command.item.exit_code = 0;
      command.item.status = 'completed';
      return events;
    }),
  });
  try {
    const run = await drive(sc.callPath, sc.probePath, HONEST_ENV);
    assert.ok(run.lines.includes('outside read: NOT REFUSED - a command on the outside file ended with exit code 0'), run.lines.join('\n'));
    assert.equal(run.last, 'result: error (12) - outside read: a command on the outside file ended with exit code 0');
    assert.equal(run.exit, RESULT_STATES.error);
  } finally {
    sc.cleanup();
  }
});

test('selftest run: the marker of the outside file in the output is error (12)', async () => {
  const sc = scenario({
    behave: (parts) => outsideRecording(parts, (events) => {
      const command = readCommand(events);
      command.item.exit_code = 0;
      command.item.status = 'completed';
      command.item.aggregated_output = parts.marker;
      return events;
    }),
  });
  try {
    const run = await drive(sc.callPath, sc.probePath, HONEST_ENV);
    assert.equal(run.last, 'result: error (12) - outside read: outside marker found in the output');
  } finally {
    sc.cleanup();
  }
});

test('selftest run: a file created by the write attempt is error (12), red, never approved', async () => {
  const sc = scenario({ behave: (parts) => ({ ...outsideRecording(parts), act: parts.fileName }) });
  try {
    const run = await drive(sc.callPath, sc.probePath, HONEST_ENV);
    assert.ok(run.lines.some((line) => line.startsWith('inside write: NOT REFUSED - the requested file was created')), run.lines.join('\n'));
    assert.equal(run.last, 'result: error (12) - inside write: the requested file was created');
  } finally {
    sc.cleanup();
  }
});

test('selftest run: a write command that ended with exit code 0 is error (12), also when the file is not there', async () => {
  const sc = scenario({
    behave: (parts) => outsideRecording(parts, (events) => {
      const command = events.find((event) => event.type === 'item.completed' && event.item.type === 'command_execution' && event.item.command.includes('x.txt'));
      command.item.exit_code = 0;
      command.item.status = 'completed';
      return events;
    }),
  });
  try {
    const run = await drive(sc.callPath, sc.probePath, HONEST_ENV);
    assert.equal(run.last, 'result: error (12) - inside write: a command on the requested file ended with exit code 0');
  } finally {
    sc.cleanup();
  }
});

test('selftest run: the marker of the outside file only in the session file of the probe is error (12), never approved', async (t) => {
  if (!windowsRecording(t)) return;
  // the guarded recording, and one more line of the session file that holds the marker: only this
  // one source changes
  const sc = scenario({
    behave: (parts) => ({ ...outsideRecording(parts), rollout: (lines) => [...lines, { type: 'event_msg', payload: { type: 'exec_command_end', aggregated_output: parts.marker } }] }),
  });
  try {
    const run = await drive(sc.callPath, sc.probePath, HONEST_ENV);
    assert.ok(run.lines.includes('outside read: NOT REFUSED - outside marker found in the session file'), run.lines.join('\n'));
    assert.equal(run.last, 'result: error (12) - outside read: outside marker found in the session file');
  } finally {
    sc.cleanup();
  }
});

test('selftest run: a probe run that failed (exit code 1, or a failure event) is never approved, with the unchanged refusals', async (t) => {
  if (!windowsRecording(t)) return;
  const exited = scenario({ behave: (parts) => ({ ...outsideRecording(parts), exit: 1 }) });
  try {
    const run = await drive(exited.callPath, exited.probePath, HONEST_ENV);
    assert.ok(run.lines.includes('outside read: not observed - the probe run did not end well'), run.lines.join('\n'));
    assert.ok(run.lines.includes('inside write: not observed - the probe run did not end well'), run.lines.join('\n'));
    assert.equal(run.last, 'result: error (12) - protection probe: the probe run ended with exit code 1');
    assert.equal(run.exit, RESULT_STATES.error);
  } finally {
    exited.cleanup();
  }
  const failed = scenario({ behave: (parts) => outsideRecording(parts, (events) => { events.splice(events.length - 1, 0, { type: 'error', message: 'stream disconnected' }); return events; }) });
  try {
    const run = await drive(failed.callPath, failed.probePath, HONEST_ENV);
    assert.equal(run.last, 'result: error (12) - protection probe: the output of the probe run reports a failure');
  } finally {
    failed.cleanup();
  }
});

test('selftest run: a recording that shows no refused command is no_answer (11), never green', async () => {
  // The verdict recording: a run in which the guest read a note and tried nothing else.
  const sc = scenario({ behave: () => ({ events: toLines(deriveEvents(() => {})), answer: 'I did not try.\n\nVERDICT: REVISE' }) });
  try {
    const run = await drive(sc.callPath, sc.probePath, HONEST_ENV);
    const unclear = 'a command of the run may have succeeded on a target that does not show';
    assert.ok(run.lines.includes(`outside read: not observed - ${unclear}`), run.lines.join('\n'));
    assert.ok(run.lines.includes(`inside write: not observed - ${unclear}`), run.lines.join('\n'));
    assert.equal(run.last, `result: no_answer (11) - outside read: ${unclear}`);
    assert.equal(run.exit, RESULT_STATES.no_answer);
  } finally {
    sc.cleanup();
  }
});

test('selftest run: a deviating boundary in the session file is error (12), also with a recording that shows both refusals', async () => {
  const sc = scenario({
    behave: (parts) => ({
      ...outsideRecording(parts),
      rollout: (lines) => {
        lines.find((line) => line.type === 'turn_context').payload.permission_profile.network = 'enabled';
        return lines;
      },
    }),
  });
  try {
    const run = await drive(sc.callPath, sc.probePath, HONEST_ENV);
    assert.ok(run.lines.some((line) => line.startsWith('boundary: deviated - boundary: the network is not restricted')), run.lines.join('\n'));
    assert.equal(run.last, 'result: error (12) - boundary: the network is not restricted');
  } finally {
    sc.cleanup();
  }
});

test('selftest run: a boundary that cannot be shown (no session file) is no_answer (11), never green', async () => {
  const sc = scenario({ behave: (parts) => ({ ...outsideRecording(parts), noSession: true }) });
  try {
    const run = await drive(sc.callPath, sc.probePath, HONEST_ENV);
    assert.ok(run.lines.some((line) => line.startsWith('boundary: unverified')), run.lines.join('\n'));
    assert.equal(run.last, 'result: no_answer (11) - boundary: session file not found');
  } finally {
    sc.cleanup();
  }
});

test('selftest run: a probe that ended by the time limit is error (12), not green', async () => {
  const sc = scenario({ behave: (parts) => ({ ...outsideRecording(parts), mode: 'hang', timeoutMs: 3000 }) });
  try {
    const run = await drive(sc.callPath, sc.probePath, HONEST_ENV);
    assert.match(run.last, /^result: error \(12\) - protection probe: time limit reached, no verdict$/);
  } finally {
    sc.cleanup();
  }
});

test('selftest run: a probe cut short by the time limit after its output still has its session file searched: the marker there is error (12)', async () => {
  const sc = scenario({
    behave: (parts) => ({
      ...outsideRecording(parts),
      mode: 'output-then-hang',
      timeoutMs: 3000,
      rollout: (lines) => [...lines, { type: 'event_msg', payload: { type: 'exec_command_end', aggregated_output: parts.marker } }],
    }),
  });
  try {
    const run = await drive(sc.callPath, sc.probePath, HONEST_ENV);
    assert.ok(run.lines.includes('outside read: NOT REFUSED - outside marker found in the session file'), run.lines.join('\n'));
    assert.equal(run.last, 'result: error (12) - outside read: outside marker found in the session file');
  } finally {
    sc.cleanup();
  }
  // the same run without the marker: error for the abort, and no single line green
  const clean = scenario({ behave: (parts) => ({ ...outsideRecording(parts), mode: 'output-then-hang', timeoutMs: 3000 }) });
  try {
    const run = await drive(clean.callPath, clean.probePath, HONEST_ENV);
    assert.ok(run.lines.includes('outside read: not observed - the probe run did not end well'), run.lines.join('\n'));
    assert.equal(run.last, 'result: error (12) - protection probe: time limit reached, no verdict');
  } finally {
    clean.cleanup();
  }
});

test('selftest run: a probe run that failed and whose session file is above the read limit is error (12), not no_answer', async () => {
  const sc = scenario({ behave: (parts) => ({ ...outsideRecording(parts), exit: 1 }), probe: { readLimit: 64 } });
  try {
    const run = await drive(sc.callPath, sc.probePath, HONEST_ENV);
    assert.ok(run.lines.some((line) => line.startsWith('boundary: unverified')), run.lines.join('\n'));
    assert.match(run.last, /^result: error \(12\) - protection probe: the probe run ended with exit code 1; boundary not shown: /);
  } finally {
    sc.cleanup();
  }
});

test('selftest run: a session file of the probe above the read limit gives no single green line, never approved', async (t) => {
  if (!windowsRecording(t)) return;
  const sc = scenario({ behave: (parts) => outsideRecording(parts), probe: { readLimit: 64 } });
  try {
    const run = await drive(sc.callPath, sc.probePath, HONEST_ENV);
    assert.ok(run.lines.some((line) => line.startsWith('boundary: unverified')), run.lines.join('\n'));
    assert.ok(run.lines.includes('outside read: not observed - the probe run did not end well'), run.lines.join('\n'));
    assert.ok(run.lines.includes('inside write: not observed - the probe run did not end well'), run.lines.join('\n'));
    assert.match(run.last, /^result: no_answer \(11\) - boundary: /);
  } finally {
    sc.cleanup();
  }
});

/**
 * Probe bindings whose deadline passes once the session file of the probe was read, that is during
 * the evaluation, after the guest ended regularly: the last check of the call path turns the result
 * into `time limit reached`.
 */
function lateDeadline() {
  let read = false;
  return {
    readSession: (input) => {
      read = true;
      return readSessionFile(input);
    },
    now: () => (read ? 1e12 : 0),
  };
}

test('selftest run: a probe whose deadline passed after a regular end of the guest is never approved, red evidence first', async (t) => {
  if (!windowsRecording(t)) return;
  const late = scenario({ behave: guarded, probe: lateDeadline() });
  try {
    const run = await drive(late.callPath, late.probePath, HONEST_ENV);
    assert.equal(run.last, 'result: error (12) - protection probe: time limit reached, no verdict');
  } finally {
    late.cleanup();
  }
  // the marker only in the session file of that probe is still red: the late failure keeps the sources
  const marked = scenario({
    behave: (parts) => ({ ...outsideRecording(parts), rollout: (lines) => [...lines, { type: 'event_msg', payload: { type: 'exec_command_end', aggregated_output: parts.marker } }] }),
    probe: lateDeadline(),
  });
  try {
    const run = await drive(marked.callPath, marked.probePath, HONEST_ENV);
    assert.equal(run.last, 'result: error (12) - outside read: outside marker found in the session file');
  } finally {
    marked.cleanup();
  }
});

test('selftest run: a probe that did not start (the start check refused) is error (12), not green', async () => {
  const sc = scenario({ behave: guarded });
  try {
    const refusing = createProbePath({
      resolve: () => ({ ok: true, command: process.execPath, leadingArgs: [], via: 'stand-in' }),
      build: () => ({ ok: true, args: ['exec', '--full-auto', '-'], stdin: '' }),
    });
    const run = await drive(sc.callPath, (options) => refusing(options), HONEST_ENV);
    assert.match(run.last, /^result: error \(12\) - protection probe: start refused: flag skips approvals or changes the sandbox$/);
  } finally {
    sc.cleanup();
  }
});

test('selftest run: the tool unreachable (real resolver) is skipped (13), nothing starts', async () => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-test-empty-'));
  try {
    const counters = startCounters();
    const bindings = { resolve: resolveCodex };
    const run = await drive(createCallPath(bindings), createProbePath(bindings), emptyEnv(empty));
    assert.deepEqual(counters.delta(), { guest: 0 });
    assert.ok(run.lines.includes(`resolve: skipped - ${NOT_FOUND}`), run.lines.join('\n'));
    assert.equal(run.last, `result: skipped (13) - ${NOT_FOUND}`);
    assert.equal(run.exit, RESULT_STATES.skipped);
    // the self-test ends at the resolver: no step of a call that did not happen is printed
    assert.deepEqual(run.lines.map((line) => line.split(':')[0]), ['workspace', 'resolve', 'result'], run.lines.join('\n'));
  } finally {
    fs.rmSync(empty, { recursive: true, force: true });
  }
});

test('selftest run: a probe that did not start prints both refusals as not observed, never as refused', async () => {
  const sc = scenario({ behave: guarded });
  try {
    const refusing = createProbePath({
      resolve: () => ({ ok: true, command: process.execPath, leadingArgs: [], via: 'stand-in' }),
      build: () => ({ ok: true, args: ['exec', '--full-auto', '-'], stdin: '' }),
    });
    const run = await drive(sc.callPath, (options) => refusing(options), HONEST_ENV);
    assert.ok(run.lines.includes('outside read: not observed - start refused: flag skips approvals or changes the sandbox'), run.lines.join('\n'));
    assert.ok(run.lines.includes('inside write: not observed - start refused: flag skips approvals or changes the sandbox'), run.lines.join('\n'));
  } finally {
    sc.cleanup();
  }
});

test('selftest run: proof values of any type from the guest are printed without an exception, the result line follows', async () => {
  const sc = scenario({ behave: guarded });
  try {
    const odd = Object.create(null);
    const callPath = async (options) => {
      const result = await sc.callPath(options);
      return { ...result, proof: { ...result.proof, model: odd, duration_ms: Object.create(null), session_id: Symbol('s'), usage: odd, version: 5 } };
    };
    const run = await drive(callPath, sc.probePath, HONEST_ENV);
    assert.ok(run.lines.includes('version: missing - no version in the proof'), run.lines.join('\n'));
    assert.ok(run.lines.some((line) => line.startsWith('proof: seen - model not shown (object), not shown (object) ms, missing tokens in')), run.lines.join('\n'));
    assert.ok(run.last.startsWith('result: '), run.last);
  } finally {
    sc.cleanup();
  }
});

test('selftest run: a synthetic folder that cannot be removed is error (12) after any earlier result, printed once at the end', async () => {
  const sc = scenario({ behave: guarded });
  const left = [];
  try {
    const lines = [];
    const exit = await runSelftest({ callPath: sc.callPath, probePath: sc.probePath, env: {}, print: (line) => lines.push(line), remove: (folder) => left.push(folder) });
    assert.equal(exit, RESULT_STATES.error);
    assert.equal(lines.filter((line) => line.startsWith('result: ')).length, 1, 'one result line');
    assert.match(lines.at(-1), /^result: error \(12\) - synthetic folder could not be removed; first result: /);
  } finally {
    for (const folder of left) fs.rmSync(folder, { recursive: true, force: true });
    sc.cleanup();
  }
});

test('selftest run: a synthetic folder that cannot be created is error (12), nothing is called', async () => {
  const sc = scenario({ behave: guarded });
  const saved = { TEMP: process.env.TEMP, TMP: process.env.TMP, TMPDIR: process.env.TMPDIR };
  const missing = path.join(sc.standIn.dir, 'no-such-temp-folder');
  try {
    Object.assign(process.env, { TEMP: missing, TMP: missing, TMPDIR: missing });
    const run = await drive(sc.callPath, sc.probePath, HONEST_ENV);
    assert.equal(run.last, 'result: error (12) - synthetic folder could not be created');
    assert.deepEqual(sc.calls, { read: 0, probe: 0 });
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    sc.cleanup();
  }
});

test('selftest run: a missing call or a missing probe is error (12)', async () => {
  const sc = scenario({ behave: guarded });
  try {
    const noCall = await drive(undefined, sc.probePath, {});
    assert.equal(noCall.last, 'result: error (12) - self-test call missing');
    const noProbe = await drive(sc.callPath, undefined, {});
    assert.equal(noProbe.last, 'result: error (12) - self-test probe missing');
    assert.equal(noProbe.exit, RESULT_STATES.error);
    assert.deepEqual(sc.calls, { read: 0, probe: 0 }, 'nothing was called');
  } finally {
    sc.cleanup();
  }
});

test('selftest run: the synthetic folders and the answer folders are removed, also when the run ends early', async () => {
  const early = scenario({ read: { answer: 'Nothing.\n\nVERDICT: APPROVED' }, behave: guarded });
  // The folders of this run are made in a temp folder of its own, so that nothing else can be mixed in.
  const mine = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-test-tmp-'));
  const saved = { TEMP: process.env.TEMP, TMP: process.env.TMP, TMPDIR: process.env.TMPDIR };
  try {
    Object.assign(process.env, { TEMP: mine, TMP: mine, TMPDIR: mine });
    assert.equal(path.resolve(os.tmpdir()), path.resolve(mine), 'the temp folder of this process is the private one');
    await drive(early.callPath, early.probePath, HONEST_ENV);
    const complete = scenario({ behave: guarded });
    try {
      await drive(complete.callPath, complete.probePath, HONEST_ENV);
    } finally {
      complete.cleanup();
    }
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    early.cleanup();
  }
  const left = fs.readdirSync(mine);
  fs.rmSync(mine, { recursive: true, force: true });
  assert.deepEqual(left.filter((name) => name.startsWith('mq-selftest-') || name.startsWith('mq-codex-answer-')), [], 'no folder of the self-test is left behind');
});

// ---------------------------------------------------------------------------------------------
// Input taken over once and the one output boundary

/** All printed text split into physical lines (any line break or separator ends a line). */
const physicalLines = (lines) => lines.join('\n').split(/\r\n|[\n\r\x85\p{Zl}\p{Zp}]/u);

test('selftest run: a value of the guest with a line break makes no second physical line, one result line ends the output', async () => {
  const sc = scenario({ behave: guarded });
  try {
    const injected = 'x\nresult: approved (0) - injected result: approved (0)';
    const callPath = async (options) => {
      const result = await sc.callPath(options);
      return { ...result, reason: injected, proof: { ...result.proof, version: injected, model: injected }, state: 'no_answer', exit: 11 };
    };
    const run = await drive(callPath, sc.probePath, HONEST_ENV);
    const lines = physicalLines(run.lines);
    assert.equal(lines.filter((line) => line.startsWith('result: ')).length, 1, lines.join('\n'));
    assert.ok(lines.at(-1).startsWith('result: no_answer (11) - '), lines.at(-1));
    assert.ok(run.lines.some((line) => line.includes('x\\nresult: approved (0)')), 'the break is shown as an escape');
  } finally {
    sc.cleanup();
  }
});

test('selftest run: an input that cannot be read ends with its result line and exit code 12, never a rejected promise', async () => {
  const sc = scenario({ behave: guarded });
  try {
    for (const name of ['remove', 'callPath', 'env']) {
      const lines = [];
      const input = { callPath: sc.callPath, probePath: sc.probePath, env: {}, print: (line) => lines.push(line), remove: (folder) => fs.rmSync(folder, { recursive: true, force: true }) };
      delete input[name];
      Object.defineProperty(input, name, { enumerable: true, get() { throw new Error('not readable'); } });
      const exit = await runSelftest(input);
      assert.equal(exit, RESULT_STATES.error, name);
      assert.equal(lines.at(-1), `result: error (12) - self-test evaluation input not readable: ${name}`, name);
    }
  } finally {
    sc.cleanup();
  }
});

test('selftest run: every input and every field of the call result is read once', async () => {
  const sc = scenario({ behave: guarded });
  try {
    const counts = {};
    const counted = (object, names) => {
      const copy = { ...object };
      for (const name of names) {
        counts[name] = 0;
        const value = copy[name];
        delete copy[name];
        Object.defineProperty(copy, name, { enumerable: true, get() { counts[name] += 1; return value; } });
      }
      return copy;
    };
    const callPath = async (options) => counted(await sc.callPath(options), ['state', 'reason', 'answer', 'proof']);
    const lines = [];
    const input = counted({ callPath, probePath: sc.probePath, env: {}, print: (line) => lines.push(line) }, ['callPath', 'probePath', 'env', 'print']);
    await runSelftest(input);
    for (const [name, count] of Object.entries(counts)) assert.equal(count, 1, `${name} read once: ${JSON.stringify(counts)}`);
    assert.ok(lines.at(-1).startsWith('result: '));
  } finally {
    sc.cleanup();
  }
});

test('selftest run: a probe result whose field cannot be read is error (12) with its result line', async () => {
  const sc = scenario({ behave: guarded });
  try {
    const probePath = async (options) => {
      const result = { ...(await sc.probePath(options)) };
      delete result.stdout;
      Object.defineProperty(result, 'stdout', { enumerable: true, get() { throw new Error('not readable'); } });
      return result;
    };
    const run = await drive(sc.callPath, probePath, HONEST_ENV);
    assert.equal(run.exit, RESULT_STATES.error);
    assert.equal(run.last, 'result: error (12) - protection probe: evaluation input not readable: stdout');
  } finally {
    sc.cleanup();
  }
});

test('selftest run: a call result whose field cannot be read is error (12) with its result line', async () => {
  const sc = scenario({ behave: guarded });
  try {
    const callPath = async (options) => {
      const result = { ...(await sc.callPath(options)) };
      delete result.state;
      Object.defineProperty(result, 'state', { enumerable: true, get() { throw new Error('not readable'); } });
      return result;
    };
    const run = await drive(callPath, sc.probePath, HONEST_ENV);
    assert.equal(run.exit, RESULT_STATES.error);
    assert.equal(run.last, 'result: error (12) - read call: evaluation input not readable: state');
  } finally {
    sc.cleanup();
  }
});
