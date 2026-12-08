// `modelquorum panel` run end to end, with the shared
// call paths of the blocks bound to local stand-in programs: real child processes, never a model
// tool. The pure rules of the overall state and the baskets have their own files
// (`panel-state.test.mjs`, `panel-baskets.test.mjs`); the forms of the check before the start are in
// `panel-forms.test.mjs`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REVIEW_RUBRIC } from '../protocol/contract.mjs';
import * as askModule from '../scripts/ask.mjs';
import { COMMAND_USAGE, runCommand } from '../scripts/command.mjs';
import { PANEL_USAGE, runPanel } from '../scripts/panel.mjs';
import { PANEL_REASONS } from '../scripts/panel-state.mjs';
import { createCallPath as createClaudeCallPath } from '../tools/claude/call-path.mjs';
import { guestStartCounter as claudeGuests, readVersion } from '../tools/claude/run.mjs';
import { guestStartCounter as codexGuests } from '../tools/codex/run.mjs';
import { guestStartCounter as vibeGuests } from '../tools/vibe/run.mjs';
import { derive } from './claude-helpers.mjs';
import { makeRig as makeCodexRig, standInCallPath as codexStandInPath } from './codex-helpers.mjs';
import { answerEntry, deriveStdout, makeStandIn as makeVibeStandIn, standInCallPath as vibeStandInPath, TEST_MODEL } from './vibe-helpers.mjs';
import { assertSameList, makeWorkspace, UNKNOWN_ORIGIN_LINE, withoutOriginVariables } from './helpers.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PANEL_STAND_IN = path.join(here, 'panel-stand-in.mjs');
const NOW = Date.UTC(2026, 10, 29, 10, 0, 0);
const QUESTION = 'Is the change correct?';

/** The Claude call path with the panel stand-in as the resolved tool, and the real version reader. */
const claudePanelPath = () => createClaudeCallPath({ resolve: () => ({ ok: true, command: process.execPath, leadingArgs: [PANEL_STAND_IN], via: 'stand-in' }), readVersion });

/** Every guest start of the three blocks so far (the version start of Claude is not a guest start). */
const guestStarts = () => claudeGuests.count + codexGuests.count + vibeGuests.count;

/**
 * Every entry into the shared call path of `ask` so far (`askOutcome`, counted before its refusals).
 * Read through the module object: a state without the counter reads 0, so a count test is red there
 * with its own message instead of failing at the import.
 */
const askEntries = () => askModule.askEntryCounter?.count ?? 0;

/**
 * The call paths, each wrapped so that a call of the building block is counted. Three counts apart:
 * the entries into the call path of `ask` (`entries`), the calls of the building block behind the
 * refusals of `ask` (`calls`), and the guest starts of the blocks (`starts`).
 */
function counted(paths) {
  const calls = { claude: 0, codex: 0, vibe: 0 };
  const wrapped = {};
  for (const tool of Object.keys(calls)) {
    wrapped[tool] = async (options) => {
      calls[tool] += 1;
      if (typeof paths[tool] !== 'function') throw new Error(`no call path for ${tool} in this test`);
      return paths[tool](options);
    };
  }
  const before = guestStarts();
  const entriesBefore = askEntries();
  return { callPaths: wrapped, entries: () => askEntries() - entriesBefore, calls: () => calls.claude + calls.codex + calls.vibe, starts: () => guestStarts() - before };
}

/** The Claude result JSON of the recording with `result` set to `text` (null: without `result`). */
const claudeOutput = (text) => derive((o) => {
  if (text === null) delete o.result;
  else o.result = text;
});
const approved = (lines = []) => [...lines, 'VERDICT: APPROVED'].join('\n');
const revise = (lines = []) => [...lines, 'VERDICT: REVISE'].join('\n');

/** A rig for Claude seats: a workspace, the stand-in folder, a lineup file, `--out` and `--log`. */
function makePanelRig() {
  const ws = makeWorkspace();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-panel-'));
  const standIn = path.join(dir, 'stand-in');
  fs.mkdirSync(standIn);
  let n = 0;
  return {
    ws,
    dir,
    standIn,
    log: path.join(dir, 'runs.jsonl'),
    env: { ...withoutOriginVariables(process.env), MQ_PANEL_DIR: standIn },
    /** One seat of the stand-in: its model, its stdout text, optionally its exit code. */
    seat(model, output, exit) {
      fs.writeFileSync(path.join(standIn, `${model}.output.json`), typeof output === 'string' ? output : JSON.stringify(output));
      if (exit !== undefined) fs.writeFileSync(path.join(standIn, `${model}.exit`), String(exit));
    },
    standInFile: (name, text) => fs.writeFileSync(path.join(standIn, name), text),
    standInLog: (model) => JSON.parse(fs.readFileSync(path.join(standIn, `${model}.log.json`), 'utf8')),
    /** Clear the records of the stand-in starts (between two rounds). */
    clearStarts() {
      for (const name of fs.readdirSync(standIn)) if (/\.(started|ended|log\.json|checkpoint|checkpoint-ack|copy\.json)$/.test(name)) fs.rmSync(path.join(standIn, name));
    },
    lineup(content) {
      n += 1;
      const file = path.join(dir, `lineup-${n}.json`);
      fs.writeFileSync(file, JSON.stringify(content));
      return { file, out: path.join(dir, `out-${n}`) };
    },
    logLines: () => (fs.existsSync(path.join(dir, 'runs.jsonl')) ? fs.readFileSync(path.join(dir, 'runs.jsonl'), 'utf8').split('\n').filter((line) => line !== '').map((line) => JSON.parse(line)) : []),
    cleanup() {
      fs.rmSync(dir, { recursive: true, force: true });
      ws.cleanup();
    },
  };
}

const lineupOf = (seats, over = {}) => ({ type: 'review', question: QUESTION, paths: ['a.txt', 'b.txt'], mode: 'parallel', seats, ...over });
const claudeSeat = (id, role = 'voting') => ({ id, tool: 'claude', role, model: `model-${id}` });

/** Random bytes that differ per call, so every run id and the panel id differ (and repeat per test). */
function countingBytes() {
  let n = 0;
  return (size) => {
    n += 1;
    return Buffer.alloc(size, n);
  };
}

async function panel(rig, lineup, { round = 1, json = true, paths, env, writeSeatFile, logWrite } = {}) {
  const { file, out } = rig.lineup(lineup);
  const c = counted(paths ?? { claude: claudePanelPath() });
  const lines = [];
  const args = ['--request', file, '--root', rig.ws.root, '--out', out, '--log', rig.log, '--round', String(round), ...(json ? ['--json'] : [])];
  const exit = await runPanel({ args, callPaths: c.callPaths, env: env ?? rig.env, print: (line) => lines.push(line), now: () => NOW, randomBytes: countingBytes(), ...(writeSeatFile ? { writeSeatFile } : {}), ...(logWrite ? { logWrite } : {}) });
  return { exit, lines, out, json: json ? JSON.parse(lines[0]) : undefined, entries: c.entries(), calls: c.calls(), starts: c.starts() };
}

const withRig = (fn) => async () => {
  const rig = makePanelRig();
  try {
    await fn(rig);
  } finally {
    rig.cleanup();
  }
};

const seatOf = (result, id) => result.json.seats.find((seat) => seat.id === id);

// ---------------------------------------------------------------------------------------------
// Overall state through real runs; calls of the building block counted apart from guest starts

test('run state: one voting seat approved gives approved (0); one call, one guest start', withRig(async (rig) => {
  rig.seat('model-a', claudeOutput(approved()));
  const r = await panel(rig, lineupOf([claudeSeat('a')]));
  assert.equal(r.exit, 0);
  assert.equal(r.json.state, 'approved');
  // one seat with a regular start: 1 entry into the call path of ask, 1 call of the building block, 1 guest start
  assert.equal(r.entries, 1, 'entries into the call path of ask');
  assert.equal(r.calls, 1);
  assert.equal(r.starts, 1);
}));

test('run state: approved, revise and no_answer at three voting seats give not_conducted (15); every seat ran to its result', withRig(async (rig) => {
  rig.seat('model-a', claudeOutput(approved()));
  rig.seat('model-b', claudeOutput(revise()));
  rig.seat('model-c', claudeOutput('no verdict line here'));
  const r = await panel(rig, lineupOf([claudeSeat('a'), claudeSeat('b'), claudeSeat('c')]));
  assert.equal(r.exit, 15);
  assert.equal(r.json.state, 'not_conducted');
  assertSameList(r.json.seats.map((seat) => seat.state), ['approved', 'revise', 'no_answer'], 'the state of each seat');
  // three seats with a regular start: 3 entries into the call path of ask, 3 calls of the building block, 3 guest starts
  assert.equal(r.entries, 3, 'entries into the call path of ask');
  assert.equal(r.calls, 3);
  assert.equal(r.starts, 3);
}));

// Every rule of the overall state with every possible number of voting seats, through real runs at the
// local call path (rule 5, mixed, only with two and three voting seats). The count:
// 5 rules x 3 numbers of voting seats (1, 2, 3) - 1 (mixed with one seat) = 14 cases. Every seat has a
// regular start, so in every case entries into the call path of ask = calls of the building block =
// guest starts = number of seats (1, 2 or 3).
const OUTPUT_OF_STATE = Object.freeze({ approved: () => claudeOutput(approved()), revise: () => claudeOutput(revise()), no_answer: () => claudeOutput('An answer without a verdict line.') });
const STATE_MATRIX = [
  // [rule, round, seat states, overall state, exit]
  ['no_verdict', 1, ['no_answer'], 'not_conducted', 15],
  ['no_verdict', 1, ['approved', 'no_answer'], 'not_conducted', 15],
  ['no_verdict', 1, ['approved', 'revise', 'no_answer'], 'not_conducted', 15],
  ['approved', 1, ['approved'], 'approved', 0],
  ['approved', 1, ['approved', 'approved'], 'approved', 0],
  ['approved', 1, ['approved', 'approved', 'approved'], 'approved', 0],
  ['revise', 4, ['revise'], 'revise', 10],
  ['revise', 4, ['revise', 'revise'], 'revise', 10],
  ['revise', 4, ['revise', 'revise', 'revise'], 'revise', 10],
  ['last_round', 5, ['revise'], 'escalate', 14],
  ['last_round', 5, ['revise', 'revise'], 'escalate', 14],
  ['last_round', 5, ['revise', 'revise', 'revise'], 'escalate', 14],
  ['mixed', 1, ['approved', 'revise'], 'escalate', 14],
  ['mixed', 1, ['approved', 'approved', 'revise'], 'escalate', 14],
];
test('run state matrix: the table has 14 cases, each rule with 1 to 3 voting seats, mixed only with 2 and 3', () => {
  assert.equal(STATE_MATRIX.length, 14);
  for (const rule of Object.keys(PANEL_REASONS)) {
    const counts = STATE_MATRIX.filter(([r]) => r === rule).map(([, , states]) => states.length);
    assertSameList(counts, rule === 'mixed' ? [2, 3] : [1, 2, 3], `the numbers of voting seats of rule ${rule}`);
  }
});
for (const [rule, round, states, state, exit] of STATE_MATRIX) {
  test(`run state matrix: rule ${rule}, ${states.length} voting seat(s) (${states.join(', ')}), round ${round}, gives ${state} (${exit}); entries, calls and starts each ${states.length}`, withRig(async (rig) => {
    const ids = ['a', 'b', 'c'].slice(0, states.length);
    ids.forEach((id, i) => rig.seat(`model-${id}`, OUTPUT_OF_STATE[states[i]]()));
    const r = await panel(rig, lineupOf(ids.map((id) => claudeSeat(id))), { round });
    assertSameList(r.json.seats.map((seat) => seat.state), states, 'the state of each seat');
    assert.equal(r.exit, exit);
    assert.equal(r.json.state, state);
    assert.equal(r.json.reason, PANEL_REASONS[rule]);
    assert.equal(r.entries, states.length, 'entries into the call path of ask');
    assert.equal(r.calls, states.length, 'calls of the building block');
    assert.equal(r.starts, states.length, 'guest starts');
  }));
}

test('run state: an advisory revise beside a voting approved gives approved', withRig(async (rig) => {
  rig.seat('model-a', claudeOutput(approved()));
  rig.seat('model-b', claudeOutput(revise()));
  const r = await panel(rig, lineupOf([claudeSeat('a'), claudeSeat('b', 'advisory')]));
  assert.equal(r.exit, 0);
  assert.equal(seatOf(r, 'b').state, 'revise');
}));

test('run state: a failed advisory seat changes nothing (voting approved stays approved)', withRig(async (rig) => {
  rig.seat('model-a', claudeOutput(approved()));
  rig.seat('model-b', claudeOutput(approved()), 7);
  const r = await panel(rig, lineupOf([claudeSeat('a'), claudeSeat('b', 'advisory')]));
  assert.notEqual(seatOf(r, 'b').state, 'approved', 'the advisory seat failed');
  assert.equal(r.exit, 0);
  assert.equal(r.json.state, 'approved');
}));

for (const [round, state, exit] of [[4, 'revise', 10], [5, 'escalate', 14], [6, 'escalate', 14]]) {
  test(`run state: two voting seats revise in round ${round} give ${state} (${exit})`, withRig(async (rig) => {
    rig.seat('model-a', claudeOutput(revise()));
    rig.seat('model-b', claudeOutput(revise()));
    const r = await panel(rig, lineupOf([claudeSeat('a'), claudeSeat('b')]), { round });
    assert.equal(r.exit, exit);
    assert.equal(r.json.state, state);
    assert.equal(r.json.panel.round, round);
  }));
}

test('run state: approved and revise mixed at two voting seats in round 1 give escalate (14)', withRig(async (rig) => {
  rig.seat('model-a', claudeOutput(approved()));
  rig.seat('model-b', claudeOutput(revise()));
  const r = await panel(rig, lineupOf([claudeSeat('a'), claudeSeat('b')]));
  assert.equal(r.exit, 14);
  assert.equal(r.json.state, 'escalate');
}));

test('run state: --round 99 is accepted and the seats run', withRig(async (rig) => {
  rig.seat('model-a', claudeOutput(approved()));
  const r = await panel(rig, lineupOf([claudeSeat('a')]), { round: 99 });
  assert.equal(r.exit, 0);
  assert.equal(r.json.panel.round, 99);
  assert.equal(r.calls, 1);
}));

// ---------------------------------------------------------------------------------------------
// Baskets through real runs

const FINDINGS_A = ['FINDING: a1 | MUST | src/main.mjs | line:3-5 | first seat', 'FINDING: a2 | SHOULD | ./a.txt | section:Intro | text a2'];
const FINDINGS_B = ['FINDING: b1 | MUST | src\\main.mjs | line:5 | second seat', 'FINDING: b2 | MAY | a.txt | section:Intro | text b2'];

async function basketRun(rig, endsFirst) {
  rig.clearStarts();
  rig.seat('model-a', claudeOutput(revise(FINDINGS_A)));
  rig.seat('model-b', claudeOutput(revise(FINDINGS_B)));
  for (const name of ['model-a.wait-ended', 'model-b.wait-ended']) fs.rmSync(path.join(rig.standIn, name), { force: true });
  // the seat that ends second waits for the end of the other one
  rig.standInFile(endsFirst === 'a' ? 'model-b.wait-ended' : 'model-a.wait-ended', endsFirst === 'a' ? 'model-a' : 'model-b');
  return panel(rig, lineupOf([claudeSeat('a'), claudeSeat('b')]));
}

test('run baskets: findings of two seats are grouped by place; the output is the same whichever seat ends first', withRig(async (rig) => {
  const first = await basketRun(rig, 'a');
  const second = await basketRun(rig, 'b');
  const runA = seatOf(first, 'a').run_id;
  const runB = seatOf(first, 'b').run_id;
  const expected = [
    { kind: 'level_conflict', file: 'a.txt', location: 'section:Intro', seats: ['a', 'b'], levels: ['SHOULD', 'MAY'], finding_ids: [`${runA}-f002`, `${runB}-f002`] },
    { kind: 'shared', file: 'src/main.mjs', location: 'line:3-5', seats: ['a', 'b'], levels: ['MUST'], finding_ids: [`${runA}-f001`, `${runB}-f001`] },
  ];
  assert.deepStrictEqual(first.json.baskets, expected);
  assert.deepStrictEqual(second.json.baskets, first.json.baskets, 'the same baskets with the other end order');
  assert.deepStrictEqual(second.json.seats.map((s) => [s.id, s.run_id, s.state]), first.json.seats.map((s) => [s.id, s.run_id, s.state]));
}));

// ---------------------------------------------------------------------------------------------
// Independence

/** Every text a seat had as input: its request file, its start arguments and its stdin. */
function inputsOf(rig, out, id) {
  const log = rig.standInLog(`model-${id}`);
  return [fs.readFileSync(path.join(out, `${id}.request.json`), 'utf8'), log.argv.join('\n'), log.stdin];
}

/**
 * All file texts below a folder (the workspace root), read with node. A file that a guest removes
 * between the listing and the read has no text left to see and is skipped; any other read error fails.
 */
function textsBelow(folder) {
  const texts = [];
  for (const entry of fs.readdirSync(folder, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    try {
      texts.push(fs.readFileSync(path.join(entry.parentPath ?? entry.path, entry.name), 'utf8'));
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
  }
  return texts;
}

/**
 * The violations of independence of one round: a marker of a seat in an input of another seat (of
 * this round), and a marker of any seat in a file below the workspace root. `rootTexts` are the texts
 * seen below the root during the runs and after them.
 */
function independenceViolations({ rig, out, ids, markers, rootTexts, earlierMarkers = [] }) {
  const found = [];
  for (const id of ids) {
    for (const other of ids) {
      if (other === id) continue;
      if (inputsOf(rig, out, id).some((text) => text.includes(markers[other]))) found.push(`marker of ${other} in an input of ${id}`);
    }
    for (const marker of earlierMarkers) if (inputsOf(rig, out, id).some((text) => text.includes(marker))) found.push(`marker of an earlier round in an input of ${id}`);
  }
  for (const marker of [...Object.values(markers), ...earlierMarkers]) if (rootTexts.some((text) => text.includes(marker))) found.push('marker below the workspace root');
  return found;
}

/** The Claude call path that also reads every file below the root directly after each call of the block (while other seats may still run). */
function rootWatchingPath(rig, rootTexts) {
  const inner = claudePanelPath();
  return { claude: async (options) => {
    const result = await inner(options);
    rootTexts.push(...textsBelow(rig.ws.root));
    return result;
  } };
}

/**
 * Reads every file below the root while the guests run: at each checkpoint of a stand-in (written
 * after its barrier and its copy, while it waits), first the checkpoints are listed, then the root is
 * read, then those checkpoints are acknowledged, so each read happens while that guest is open and
 * before it goes on (readiness, not a sleep). Returns `stop()`, which gives the number of checkpoints
 * acknowledged.
 */
function watchRootDuringRuns(rig, rootTexts) {
  const acked = new Set();
  const tick = () => {
    const waiting = fs.readdirSync(rig.standIn).filter((name) => name.endsWith('.checkpoint') && !acked.has(name));
    if (waiting.length === 0) return;
    rootTexts.push(...textsBelow(rig.ws.root));
    for (const name of waiting) {
      fs.writeFileSync(path.join(rig.standIn, `${name}-ack`), 'ack');
      acked.add(name);
    }
  };
  const timer = setInterval(tick, 5);
  return () => {
    clearInterval(timer);
    return acked.size;
  };
}

async function markedRound(rig, { round, writeSeatFile } = {}) {
  rig.clearStarts();
  const ids = ['a', 'b', 'c'];
  const markers = Object.fromEntries(ids.map((id) => [id, `marker-${crypto.randomUUID()}`]));
  for (const id of ids) rig.seat(`model-${id}`, claudeOutput(approved([`The marker of this seat is ${markers[id]}.`])));
  rig.standInFile('barrier.json', JSON.stringify(ids.map((id) => `model-${id}`)));
  rig.standInFile('checkpoint.json', 'true');
  const duringRuns = [];
  const afterReturns = [];
  const stop = watchRootDuringRuns(rig, duringRuns);
  let r;
  let checkpoints;
  try {
    r = await panel(rig, lineupOf(ids.map((id) => claudeSeat(id))), { round, paths: rootWatchingPath(rig, afterReturns), writeSeatFile });
  } finally {
    checkpoints = stop();
  }
  const atEnd = textsBelow(rig.ws.root);
  return { r, ids, markers, checkpoints, duringRuns, afterReturns, rootTexts: [...duringRuns, ...afterReturns, ...atEnd] };
}

test('run independence: no marker of a seat in the request file, start arguments or stdin of another seat of this and the next round; nothing below the root', withRig(async (rig) => {
  const one = await markedRound(rig, { round: 1 });
  assert.equal(one.r.exit, 0);
  // the root was read while each of the 3 guests was open: 3 checkpoints acknowledged
  assert.equal(one.checkpoints, 3, 'reads of the root during the runs');
  for (const id of one.ids) assert.ok(fs.readFileSync(path.join(one.r.out, `${id}.answer.md`), 'utf8').includes(one.markers[id]), `the answer file of ${id} holds its marker`);
  assertSameList(independenceViolations({ rig, out: one.r.out, ids: one.ids, markers: one.markers, rootTexts: one.rootTexts }), [], 'round 1');
  const two = await markedRound(rig, { round: 2 });
  assertSameList(independenceViolations({ rig, out: two.r.out, ids: two.ids, markers: two.markers, rootTexts: two.rootTexts, earlierMarkers: Object.values(one.markers) }), [], 'round 2');
  // every file of the seats lies in --out, outside the root
  assert.ok(path.relative(rig.ws.root, one.r.out).startsWith('..'), '--out lies outside the root');
}));

test('run independence, counter run: a marker in a request file makes the check red', withRig(async (rig) => {
  const one = await markedRound(rig, { round: 1 });
  // the request file of seat b in round 2 carries a marker of round 1 (plays a panel that puts answer text into a request)
  const leaked = one.markers.a;
  const writeSeatFile = (file, text) => {
    const changed = path.basename(file) === 'b.request.json' ? text.replace(QUESTION, `${QUESTION} ${leaked}`) : text;
    fs.writeFileSync(file, changed, { flag: 'wx' });
    return true;
  };
  const two = await markedRound(rig, { round: 2, writeSeatFile });
  const found = independenceViolations({ rig, out: two.r.out, ids: two.ids, markers: two.markers, rootTexts: two.rootTexts, earlierMarkers: Object.values(one.markers) });
  assert.ok(found.includes('marker of an earlier round in an input of b'), 'the check finds the marker');
}));

test('run independence, counter run: a marked intermediate copy of an answer below the root, made and removed while another guest is open and before any block returns, makes the check red', withRig(async (rig) => {
  // seat a, after the barrier (all three started), writes its answer into the root and removes it again
  // after its checkpoint, before its output; b and c end only after a has ended, so both are open during
  // the whole life of the copy and no block returns while it exists
  const target = path.join(rig.ws.root, 'copy-of-answer.txt');
  rig.standInFile('copy-into.json', JSON.stringify({ model: 'model-a', target, remove: true }));
  rig.standInFile('model-b.wait-ended', 'model-a');
  rig.standInFile('model-c.wait-ended', 'model-a');
  const one = await markedRound(rig, { round: 1 });
  const copy = JSON.parse(fs.readFileSync(path.join(rig.standIn, 'model-a.copy.json'), 'utf8'));
  for (const other of ['model-b', 'model-c']) {
    assert.ok(copy.open_at_copy.includes(other), `${other} open when the copy was made`);
    assert.ok(copy.open_at_removal.includes(other), `${other} open when the copy was removed`);
  }
  assert.equal(fs.existsSync(target), false, 'the copy is gone at the end');
  assert.equal(one.afterReturns.some((text) => text.includes(one.markers.a)), false, 'no read after a return of a block sees the copy');
  assert.ok(one.duringRuns.some((text) => text.includes(one.markers.a)), 'a read during the runs sees the copy');
  const found = independenceViolations({ rig, out: one.r.out, ids: one.ids, markers: one.markers, rootTexts: one.rootTexts });
  assert.ok(found.includes('marker below the workspace root'), 'the check finds the intermediate copy');
}));

// ---------------------------------------------------------------------------------------------
// The same request at every guest input; overlap in parallel, none in sequential

/** The parts of the request that every guest input must hold, set here and not derived from panel. */
const EXPECTED_PARTS = Object.freeze({ type: 'Review the files listed below.', question: `Question:\n${QUESTION}\n\n${REVIEW_RUBRIC}\n`, paths: 'Files:\n- a.txt\n- b.txt\n\nAnswer format:' });

/** The parts of the request that an actual guest input (stdin of the stand-in) does not hold. */
const missingParts = (stdin, expected = EXPECTED_PARTS) => Object.entries(expected).filter(([, part]) => !stdin.includes(part)).map(([name]) => name);

test('run equality and overlap: parallel, three seats of the same tool: every guest input holds type, question with rubric and the ordered paths; every seat stays open until all starts are seen', withRig(async (rig) => {
  const ids = ['a', 'b', 'c'];
  for (const id of ids) rig.seat(`model-${id}`, claudeOutput(approved()));
  // readiness: each stand-in waits for the start files of all three before its output (a stand-in that
  // does not see them in time exits with code 3 and its seat has no verdict)
  rig.standInFile('barrier.json', JSON.stringify(ids.map((id) => `model-${id}`)));
  const r = await panel(rig, lineupOf(ids.map((id) => claudeSeat(id))));
  assert.equal(r.exit, 0, 'all three seats passed the barrier');
  for (const id of ids) assertSameList(missingParts(rig.standInLog(`model-${id}`).stdin), [], `guest input of ${id}`);
}));

test('run equality, counter run: a stale path list handed to all seats and a changed question at one seat are seen at every actual guest input', withRig(async (rig) => {
  const ids = ['a', 'b'];
  for (const id of ids) rig.seat(`model-${id}`, claudeOutput(approved()));
  // plays a panel with a stale path list: the request file of every seat gets only the first path; the
  // one of seat b also another question. The expected texts (EXPECTED_PARTS) stay as they are.
  const writeSeatFile = (file, text) => {
    let changed = text;
    if (file.endsWith('.request.json')) {
      const request = JSON.parse(text);
      request.paths = request.paths.slice(0, 1);
      if (path.basename(file) === 'b.request.json') request.question = 'Is the other change correct?';
      changed = JSON.stringify(request);
    }
    fs.writeFileSync(file, changed, { flag: 'wx' });
    return true;
  };
  await panel(rig, lineupOf(ids.map((id) => claudeSeat(id))), { writeSeatFile });
  for (const id of ids) {
    const stdin = rig.standInLog(`model-${id}`).stdin;
    assert.ok(stdin.includes('Files:\n- a.txt\n\nAnswer format:'), `the shortened path list reached the guest input of ${id}`);
    assert.ok(missingParts(stdin).includes('paths'), `stale path list seen at the guest input of ${id}`);
  }
  assertSameList(missingParts(rig.standInLog('model-a').stdin), ['paths'], 'seat a: the path list only');
  assertSameList(missingParts(rig.standInLog('model-b').stdin), ['question', 'paths'], 'seat b: the question and the path list');
}));

test('run overlap: sequential, no seat starts while another is open', withRig(async (rig) => {
  const ids = ['a', 'b', 'c'];
  for (const id of ids) rig.seat(`model-${id}`, claudeOutput(approved()));
  const r = await panel(rig, lineupOf(ids.map((id) => claudeSeat(id)), { mode: 'sequential' }));
  assert.equal(r.exit, 0);
  for (const id of ids) assertSameList(rig.standInLog(`model-${id}`).others_open, [], `no other seat open at the start of ${id}`);
}));

test('run overlap, counter run: sequential with the barrier gives no verdict (the barrier needs overlap)', withRig(async (rig) => {
  const ids = ['a', 'b'];
  for (const id of ids) rig.seat(`model-${id}`, claudeOutput(approved()));
  rig.standInFile('barrier.json', JSON.stringify(ids.map((id) => `model-${id}`)));
  const env = { ...rig.env, MQ_PANEL_BARRIER_MS: '300' };
  const r = await panel(rig, lineupOf(ids.map((id) => claudeSeat(id)), { mode: 'sequential' }), { env });
  assert.equal(r.exit, 15, 'without overlap the barrier is never passed');
}));

// ---------------------------------------------------------------------------------------------
// The thinking level of a Claude seat

test('run thinking: a Claude seat with thinking passes the level as --effort to its guest and logs it as requested; a Claude seat without thinking keeps the argument list of 0.2.0', withRig(async (rig) => {
  rig.seat('model-a', claudeOutput(approved()));
  rig.seat('model-b', claudeOutput(approved()));
  const r = await panel(rig, lineupOf([{ ...claudeSeat('a'), thinking: 'xhigh' }, claudeSeat('b')]));
  assert.equal(r.exit, 0, r.lines.join('\n'));
  assert.equal(r.starts, 2);
  assertSameList(rig.standInLog('model-a').argv.slice(-2), ['--effort', 'xhigh'], 'seat a: the level at the end of the list');
  assert.equal(rig.standInLog('model-b').argv.includes('--effort'), false, 'seat b: no level');
  assertSameList(rig.standInLog('model-b').argv, ['-p', '--restricted', '--strict-mcp-config', '--tools', 'Read', '--model', 'model-b', '--output-format', 'json', '--max-turns', '20'], 'seat b: the list of 0.2.0');
  const runOf = (id) => rig.logLines().find((entry) => entry.panel.seat === id).run;
  assert.deepStrictEqual(runOf('a').thinking_requested, { state: 'observed', value: 'xhigh' });
  assert.deepStrictEqual(runOf('b').thinking_requested, { state: 'not_requested', value: null });
}));

// ---------------------------------------------------------------------------------------------
// Evidence

test('run evidence: per seat one log line with run_id and panel id, seat, round; ask.json and ask.txt of the same run_id; text output lines', withRig(async (rig) => {
  rig.seat('model-a', claudeOutput(approved()));
  rig.seat('model-b', claudeOutput(revise(['FINDING: x | MUST | a.txt | line:1 | text'])));
  const r = await panel(rig, lineupOf([claudeSeat('a'), claudeSeat('b', 'advisory')]), { round: 3, json: false });
  const lines = rig.logLines();
  assert.equal(lines.length, 2);
  const panelId = /id (mqp-\d{8}T\d{9}Z-[0-9a-f]{8}),/.exec(r.lines[0])[1];
  for (const id of ['a', 'b']) {
    const line = lines.find((entry) => entry.panel.seat === id);
    assert.deepStrictEqual(line.panel, { id: panelId, seat: id, round: 3 });
    const askJson = JSON.parse(fs.readFileSync(path.join(r.out, `${id}.ask.json`), 'utf8'));
    assert.equal(askJson.run.id, line.run_id);
    const askText = fs.readFileSync(path.join(r.out, `${id}.ask.txt`), 'utf8');
    assert.ok(askText.includes(`run: started - id ${line.run_id},`));
    assert.ok(askText.endsWith('\n') && askText.split('\n').at(-2).startsWith('result: '));
  }
  const runOf = (id) => lines.find((entry) => entry.panel.seat === id).run_id;
  assertSameList(r.lines, [
    // format 3 (the line origin: after the line panel:); the lines of a seat without a route are unchanged
    `panel: started - id ${panelId}, round 3, mode parallel, seats 2, format 3`,
    UNKNOWN_ORIGIN_LINE,
    `seat a: approved (0) - tool claude, role voting, run ${runOf('a')}`,
    `seat b: revise (10) - tool claude, role advisory, run ${runOf('b')}`,
    `basket single: a.txt | line:1 | seats b | levels MUST | ${runOf('b')}-f001`,
    'result: approved (0) - all voting seats approved',
  ], 'the text output');
}));

test('run evidence: a seat with an answer without verdict has its answer file; a seat without a readable answer has answer_file null', withRig(async (rig) => {
  rig.seat('model-a', claudeOutput('An answer without a verdict line.'));
  rig.seat('model-b', claudeOutput(null));
  const r = await panel(rig, lineupOf([claudeSeat('a'), claudeSeat('b')]));
  assert.equal(seatOf(r, 'a').state, 'no_answer');
  assert.equal(fs.readFileSync(seatOf(r, 'a').answer_file, 'utf8'), 'An answer without a verdict line.');
  assert.equal(seatOf(r, 'b').answer_file, null);
  assert.equal(fs.existsSync(path.join(r.out, 'b.answer.md')), false);
  assert.equal(rig.logLines().length, 2);
}));

test('run evidence: a log write error at one seat stands in its ask.txt; the other seats write their line', withRig(async (rig) => {
  for (const id of ['a', 'b', 'c']) rig.seat(`model-${id}`, claudeOutput(approved()));
  const logWrite = (fd, bytes) => (bytes.toString('utf8').includes('"seat":"b"') ? 0 : fs.writeSync(fd, bytes));
  const r = await panel(rig, lineupOf(['a', 'b', 'c'].map((id) => claudeSeat(id))), { logWrite });
  assertSameList(rig.logLines().map((line) => line.panel.seat).sort(), ['a', 'c'], 'the lines of a and c');
  assert.ok(fs.readFileSync(path.join(r.out, 'b.ask.txt'), 'utf8').includes('log: error - run log could not be written'));
  assert.ok(fs.readFileSync(path.join(r.out, 'a.ask.txt'), 'utf8').includes('log: written - one entry'));
  assert.equal(seatOf(r, 'b').exit_code, 0, 'the exit code of the seat stays');
}));

test('run evidence: a usage error before the start writes no log line and creates no --out', withRig(async (rig) => {
  const r = await panel(rig, lineupOf([claudeSeat('a', 'advisory')]), { json: false });
  assert.equal(r.exit, 2);
  assertSameList(r.lines, [PANEL_USAGE, 'usage error: seats: at least one seat must be voting'], 'the two lines');
  assert.equal(fs.existsSync(r.out), false);
  assert.equal(fs.existsSync(rig.log), false);
}));

test('run evidence: a voting seat whose request file cannot be provided is usage_error (2), run_id null, no log line; the other voting seat approves; the panel is not_conducted (15)', withRig(async (rig) => {
  rig.seat('model-b', claudeOutput(approved()));
  const writeSeatFile = (file, text) => {
    if (path.basename(file) === 'a.request.json') return false;
    fs.writeFileSync(file, text, { flag: 'wx' });
    return true;
  };
  const r = await panel(rig, lineupOf([claudeSeat('a'), claudeSeat('b')]), { writeSeatFile });
  assert.deepStrictEqual([seatOf(r, 'a').state, seatOf(r, 'a').exit_code, seatOf(r, 'a').run_id, seatOf(r, 'a').ask_json_file, seatOf(r, 'a').ask_text_file], ['usage_error', 2, null, null, null]);
  assert.equal(seatOf(r, 'b').state, 'approved');
  assertSameList(rig.logLines().map((line) => line.panel.seat), ['b'], 'only the line of b');
  assert.equal(r.exit, 15);
  assert.equal(r.json.state, 'not_conducted');
  // seat a fails before the call path of ask; only seat b enters it: 1 entry, 1 call, 1 guest start
  assert.equal(r.entries, 1, 'entries into the call path of ask');
  assert.equal(r.calls, 1, 'calls of the building block');
  assert.equal(r.starts, 1, 'guest starts');
}));

test('run evidence: a seat that ask refuses before the building block is usage_error with the two lines of ask in its ask.txt and ask_json_file null', withRig(async (rig) => {
  rig.seat('model-b', claudeOutput(approved()));
  // the answer target of seat a is taken before its run, so `ask` refuses `--answer` before the block
  const writeSeatFile = (file, text) => {
    fs.writeFileSync(file, text, { flag: 'wx' });
    if (path.basename(file) === 'a.request.json') fs.writeFileSync(path.join(path.dirname(file), 'a.answer.md'), 'taken');
    return true;
  };
  const r = await panel(rig, lineupOf([claudeSeat('a'), claudeSeat('b')]), { writeSeatFile });
  const a = seatOf(r, 'a');
  assert.deepStrictEqual([a.state, a.exit_code, a.run_id, a.ask_json_file], ['usage_error', 2, null, null]);
  const lines = fs.readFileSync(a.ask_text_file, 'utf8').split('\n');
  assert.ok(lines[0].startsWith('usage: modelquorum ask '));
  assert.equal(lines[1], 'usage error: --answer: file already exists');
  assert.equal(lines.length, 3, 'two lines and the final line ending');
  // both seats enter the call path of ask (2), ask refuses seat a before the block: 1 call, 1 guest start
  assert.equal(r.entries, 2, 'entries into the call path of ask');
  assert.equal(r.calls, 1, 'only seat b reached the building block');
  assert.equal(r.starts, 1, 'guest starts');
}));

// ---------------------------------------------------------------------------------------------
// One seat alone, each tool through the same code

test('run one seat: claude alone', withRig(async (rig) => {
  rig.seat('model-a', claudeOutput(approved()));
  const r = await panel(rig, lineupOf([claudeSeat('a')], { mode: 'sequential' }));
  assert.equal(r.exit, 0);
  assert.ok(fs.existsSync(seatOf(r, 'a').ask_json_file) && fs.existsSync(seatOf(r, 'a').answer_file));
  assert.equal(rig.logLines().length, 1);
}));

test('run one seat: codex alone', async () => {
  const rig = makeCodexRig();
  const p = makePanelRig();
  try {
    rig.writeSession();
    fs.writeFileSync(path.join(rig.ws.root, 'b.txt'), 'b');
    const r = await panel({ ...p, ws: rig.ws }, lineupOf([{ id: 'a', tool: 'codex', role: 'voting' }], { mode: 'sequential' }), { paths: { codex: codexStandInPath() }, env: rig.env() });
    assert.equal(r.exit, 0);
    assert.equal(seatOf(r, 'a').state, 'approved');
    assert.equal(r.starts, 1);
    assert.ok(fs.existsSync(seatOf(r, 'a').answer_file));
  } finally {
    p.cleanup();
    rig.cleanup();
  }
});

test('run one seat: vibe alone', async () => {
  const standIn = makeVibeStandIn();
  const p = makePanelRig();
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-base-'));
  try {
    const stdout = deriveStdout((entries) => {
      answerEntry(entries).content = [{ type: 'text', text: approved(['Nothing to change.']) }];
    });
    const r = await panel(p, lineupOf([{ id: 'a', tool: 'vibe', role: 'voting', model: TEST_MODEL }], { mode: 'sequential' }), { paths: { vibe: vibeStandInPath({ tmpDir: () => base }) }, env: standIn.env({ stdout }) });
    assert.equal(r.exit, 0);
    assert.equal(seatOf(r, 'a').state, 'approved');
    assert.equal(r.starts, 1);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
    p.cleanup();
    standIn.cleanup();
  }
});

// ---------------------------------------------------------------------------------------------
// The entry

test('command: runCommand hands panel to runPanel; the usage line names panel', async () => {
  const lines = [];
  const exit = await runCommand({ argv: ['panel'], callPaths: {}, env: {}, print: (line) => lines.push(line) });
  assert.equal(exit, 2);
  assertSameList(lines, [PANEL_USAGE, 'usage error: --request: missing required option'], 'the two lines of panel');
  assert.ok(COMMAND_USAGE.includes('modelquorum panel --request <file> --root <folder> --out <folder> --log <file> --round <n> [--json]'));
});
