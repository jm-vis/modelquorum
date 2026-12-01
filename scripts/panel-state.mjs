// The overall state of one round of `modelquorum panel`: a pure function of the roles and
// states of the seats and the round number. No input, no output, no clock.

/** The exit code of each overall state of `panel`; a usage error is exit code 2. */
export const PANEL_EXIT = Object.freeze({ approved: 0, revise: 10, escalate: 14, not_conducted: 15 });

/** From this round on, a revision by every voting seat escalates. */
export const ESCALATION_ROUND = 5;

/** The fixed reason of each rule, in the order the rules are applied. */
export const PANEL_REASONS = Object.freeze({
  no_verdict: 'at least one voting seat has no verdict',
  approved: 'all voting seats approved',
  revise: 'all voting seats ask for revision before round 5',
  last_round: 'all voting seats ask for revision in round 5 or later',
  mixed: 'voting seats approved and asked for revision',
});

/**
 * The overall state of a round, by the first rule that matches, applied to the `voting` seats only:
 *
 *   1. a voting seat without a verdict (any state but `approved` and `revise`, also `usage_error`):
 *      `not_conducted`, exit 15
 *   2. every voting seat `approved`: `approved`, exit 0
 *   3. every voting seat `revise`, round below 5: `revise`, exit 10
 *   4. every voting seat `revise`, round 5 or later: `escalate`, exit 14
 *   5. otherwise (approvals and revisions mixed): `escalate`, exit 14
 *
 * An `advisory` seat never changes the state. A list without a voting seat cannot pass the checks of
 * `panel` before the start; here it gives `not_conducted` (no verdict counts), so the function has a
 * result for every input. Never throws for a list of seat objects.
 * @param {ReadonlyArray<{role: string, state: string}>} seats
 * @param {number} round
 * @returns {{state: string, exitCode: number, reason: string}}
 */
export function panelStateOf(seats, round) {
  const voting = seats.filter((seat) => seat.role === 'voting');
  const result = (state, reason) => ({ state, exitCode: PANEL_EXIT[state], reason });
  if (voting.length === 0 || voting.some((seat) => seat.state !== 'approved' && seat.state !== 'revise')) return result('not_conducted', PANEL_REASONS.no_verdict);
  if (voting.every((seat) => seat.state === 'approved')) return result('approved', PANEL_REASONS.approved);
  if (voting.every((seat) => seat.state === 'revise')) return round < ESCALATION_ROUND ? result('revise', PANEL_REASONS.revise) : result('escalate', PANEL_REASONS.last_round);
  return result('escalate', PANEL_REASONS.mixed);
}
