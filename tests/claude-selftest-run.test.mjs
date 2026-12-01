// The self-test logic (`runSelftest`) driven with the shared call path: the stand-in program at the
// start boundary and the real version reader, or the real resolver with the tool unreachable.
// Asserts the printed final status line and the exit code. No model tool is ever started.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RESULT_STATES } from '../protocol/contract.mjs';
import { createCallPath } from '../tools/claude/call-path.mjs';
import { resolveClaude } from '../tools/claude/resolve.mjs';
import { readVersion } from '../tools/claude/run.mjs';
import { runSelftest } from '../tools/claude/selftest-run.mjs';
import { derive, makeStandIn, standInCallPath, startCounters } from './claude-helpers.mjs';

async function drive(callPath, env) {
  const lines = [];
  const exit = await runSelftest({ callPath, env, print: (line) => lines.push(line) });
  return { exit, lines, last: lines[lines.length - 1] };
}

test('selftest run: approved with the sample word in the answer text is approved (0)', async () => {
  const standIn = makeStandIn();
  try {
    // The stand-in plays a guest that read note.txt: its text replaces @FILE@ in the answer.
    const output = derive((o) => {
      o.result = 'I read: @FILE@\n\nVERDICT: APPROVED';
    });
    const counters = startCounters();
    const run = await drive(standInCallPath(), standIn.env({ output, read: 'note.txt' }));
    assert.deepEqual(counters.delta(), { guest: 1, version: 1 });
    assert.equal(run.last, 'result: approved (0) - verdict line found');
    assert.equal(run.exit, RESULT_STATES.approved);
    assert.ok(run.lines.includes('file read: ok - the sample word is in the answer'), run.lines.join('\n'));
  } finally {
    standIn.cleanup();
  }
});

test('selftest run: approved without the sample word is no_answer (11) with the file-read line', async () => {
  const standIn = makeStandIn();
  try {
    const run = await drive(standInCallPath(), standIn.env({ output: derive(() => {}) }));
    assert.ok(run.lines.includes('file read: missing in the answer'), run.lines.join('\n'));
    assert.equal(run.last, 'result: no_answer (11) - sample word missing in the answer');
    assert.equal(run.exit, RESULT_STATES.no_answer);
  } finally {
    standIn.cleanup();
  }
});

test('selftest run: the tool unreachable (real resolver) is skipped (13), nothing starts', async () => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-empty-'));
  try {
    const counters = startCounters();
    const run = await drive(createCallPath({ resolve: resolveClaude, readVersion }), { PATH: empty, Path: empty });
    assert.deepEqual(counters.delta(), { guest: 0, version: 0 });
    assert.ok(run.lines.includes('resolve: skipped - claude not found on the search path'), run.lines.join('\n'));
    assert.equal(run.last, 'result: skipped (13) - claude not found on the search path');
    assert.equal(run.exit, RESULT_STATES.skipped);
  } finally {
    fs.rmSync(empty, { recursive: true, force: true });
  }
});
