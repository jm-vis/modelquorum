// Evaluation of the self-test call: a run that looks successful counts as `approved` only when
// the fresh sample word of the synthetic file is in the decoded final answer text (`result`), not
// merely somewhere in the output. A run in any other state is passed through unchanged.
// Nothing here throws for bad input.

import { RESULT_STATES, VERDICT_REQUEST_STATES } from '../../protocol/contract.mjs';
import { parseClaudeOutput } from './proof.mjs';
import { ownField } from '../shared/objects.mjs';

/**
 * @param {{result: object, word: string}} input `result`: the result of the call
 * @returns {{state: string, exit: number, verdict: string|null, reason: string, fileRead: 'ok'|'missing in the answer'}}
 */
export function checkSampleWord(input) {
  try {
    const result = ownField(input, 'result');
    const word = ownField(input, 'word');
    const state = ownField(result, 'state');
    const stdout = ownField(result, 'stdout');
    if (typeof state !== 'string' || !Object.hasOwn(VERDICT_REQUEST_STATES, state) || typeof word !== 'string' || word === '') {
      return { state: 'error', exit: RESULT_STATES.error, verdict: null, reason: 'self-test evaluation input incomplete', fileRead: 'missing in the answer' };
    }
    const output = parseClaudeOutput(stdout);
    const answer = output === null ? undefined : ownField(output, 'result');
    const fileRead = typeof answer === 'string' && answer.includes(word) ? 'ok' : 'missing in the answer';
    const verdict = ownField(result, 'verdict') ?? null;
    const reason = String(ownField(result, 'reason') ?? '');
    if (state === 'approved' && fileRead !== 'ok') {
      return { state: 'no_answer', exit: RESULT_STATES.no_answer, verdict: null, reason: 'sample word missing in the answer', fileRead };
    }
    return { state, exit: RESULT_STATES[state], verdict, reason, fileRead };
  } catch {
    return { state: 'error', exit: RESULT_STATES.error, verdict: null, reason: 'self-test evaluation input incomplete', fileRead: 'missing in the answer' };
  }
}
