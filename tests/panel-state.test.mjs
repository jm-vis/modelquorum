import assert from 'node:assert/strict';
import { test } from 'node:test';

import { PANEL_EXIT, PANEL_REASONS, panelStateOf } from '../scripts/panel-state.mjs';

const voting = (state) => ({ role: 'voting', state });
const advisory = (state) => ({ role: 'advisory', state });
const votes = (...states) => states.map(voting);

function expectResult(result, state, exitCode, reasonKey) {
  assert.deepStrictEqual(result, { state, exitCode, reason: PANEL_REASONS[reasonKey] });
  assert.equal(result.exitCode, PANEL_EXIT[state]);
}

test('exit codes are the literal numbers 0, 10, 14, 15', () => {
  assert.equal(PANEL_EXIT.approved, 0);
  assert.equal(PANEL_EXIT.revise, 10);
  assert.equal(PANEL_EXIT.escalate, 14);
  assert.equal(PANEL_EXIT.not_conducted, 15);
});

// Rule 2: all voting approved.
for (const n of [1, 2, 3]) {
  test(`rule 2: ${n} voting seat(s) all approved gives approved, exit 0`, () => {
    expectResult(panelStateOf(votes(...Array(n).fill('approved')), 1), 'approved', 0, 'approved');
  });
}

// Rule 3: all voting revise, round < 5.
for (const n of [1, 2, 3]) {
  test(`rule 3: ${n} voting seat(s) all revise in round 1 gives revise, exit 10`, () => {
    expectResult(panelStateOf(votes(...Array(n).fill('revise')), 1), 'revise', 10, 'revise');
  });
}

// Rule 4: all voting revise, round >= 5.
for (const n of [1, 2, 3]) {
  test(`rule 4: ${n} voting seat(s) all revise in round 5 gives escalate, exit 14`, () => {
    expectResult(panelStateOf(votes(...Array(n).fill('revise')), 5), 'escalate', 14, 'last_round');
  });
}

// Rule 5: mixed, only with two or three voting seats.
test('rule 5: two voting seats, approved and revise, give escalate, exit 14', () => {
  expectResult(panelStateOf(votes('approved', 'revise'), 1), 'escalate', 14, 'mixed');
});

test('rule 5: two voting seats, revise and approved, give escalate, exit 14', () => {
  expectResult(panelStateOf(votes('revise', 'approved'), 1), 'escalate', 14, 'mixed');
});

test('rule 5: three voting seats, two approved and one revise, give escalate, exit 14', () => {
  expectResult(panelStateOf(votes('approved', 'approved', 'revise'), 1), 'escalate', 14, 'mixed');
});

test('rule 5: three voting seats, one approved and two revise, give escalate, exit 14', () => {
  expectResult(panelStateOf(votes('approved', 'revise', 'revise'), 1), 'escalate', 14, 'mixed');
});

test('rule 5: mixed in a late round stays escalate with the mixed reason', () => {
  expectResult(panelStateOf(votes('approved', 'revise'), 6), 'escalate', 14, 'mixed');
});

// Rule 1: each no-verdict state, with one, two and three voting seats.
for (const state of ['no_answer', 'error', 'skipped', 'usage_error']) {
  test(`rule 1: one voting seat in state ${state} gives not_conducted, exit 15`, () => {
    expectResult(panelStateOf(votes(state), 1), 'not_conducted', 15, 'no_verdict');
  });
  test(`rule 1: two voting seats, approved and ${state}, give not_conducted, exit 15`, () => {
    expectResult(panelStateOf(votes('approved', state), 1), 'not_conducted', 15, 'no_verdict');
  });
  test(`rule 1: three voting seats, two revise and one ${state}, give not_conducted, exit 15`, () => {
    // three voting seats, one without verdict: 1 of 3 -> rule 1
    expectResult(panelStateOf(votes('revise', 'revise', state), 1), 'not_conducted', 15, 'no_verdict');
  });
}

test('rule 1: three voting seats approved, revise, no_answer give not_conducted, exit 15', () => {
  // three voting seats, one without verdict: 1 of 3 -> rule 1
  expectResult(panelStateOf(votes('approved', 'revise', 'no_answer'), 1), 'not_conducted', 15, 'no_verdict');
});

test('rule 1 beats rule 4: all other voting seats revise in round 5 and one has no answer', () => {
  expectResult(panelStateOf(votes('revise', 'revise', 'no_answer'), 5), 'not_conducted', 15, 'no_verdict');
});

// Advisory seats.
test('an advisory revise beside a voting approved gives approved', () => {
  expectResult(panelStateOf([voting('approved'), advisory('revise')], 1), 'approved', 0, 'approved');
});

test('an advisory approved beside a voting revise gives revise', () => {
  expectResult(panelStateOf([voting('revise'), advisory('approved')], 1), 'revise', 10, 'revise');
});

for (const failed of ['error', 'usage_error', 'no_answer', 'skipped']) {
  test(`a failed advisory seat (${failed}) beside voting approved changes nothing`, () => {
    expectResult(panelStateOf([voting('approved'), voting('approved'), advisory(failed)], 1), 'approved', 0, 'approved');
  });
  test(`a failed advisory seat (${failed}) beside voting revise changes nothing`, () => {
    expectResult(panelStateOf([voting('revise'), advisory(failed)], 1), 'revise', 10, 'revise');
  });
}

test('a failed advisory seat does not hide a mixed vote', () => {
  expectResult(panelStateOf([voting('approved'), voting('revise'), advisory('error')], 1), 'escalate', 14, 'mixed');
});

// Rounds.
test('all revise: round 4 gives revise, round 5 and 6 give escalate', () => {
  expectResult(panelStateOf(votes('revise', 'revise'), 4), 'revise', 10, 'revise');
  expectResult(panelStateOf(votes('revise', 'revise'), 5), 'escalate', 14, 'last_round');
  expectResult(panelStateOf(votes('revise', 'revise'), 6), 'escalate', 14, 'last_round');
});

test('all revise: round 99 gives escalate', () => {
  expectResult(panelStateOf(votes('revise'), 99), 'escalate', 14, 'last_round');
});

test('all revise: round 1 gives revise', () => {
  expectResult(panelStateOf(votes('revise', 'revise', 'revise'), 1), 'revise', 10, 'revise');
});

test('all approved: the round does not matter', () => {
  expectResult(panelStateOf(votes('approved', 'approved'), 99), 'approved', 0, 'approved');
});

test('the order of the seats does not matter', () => {
  const a = panelStateOf([advisory('error'), voting('revise'), voting('approved')], 2);
  const b = panelStateOf([voting('approved'), advisory('error'), voting('revise')], 2);
  assert.deepStrictEqual(a, b);
});

test('a list without a voting seat gives not_conducted', () => {
  expectResult(panelStateOf([advisory('approved')], 1), 'not_conducted', 15, 'no_verdict');
});
