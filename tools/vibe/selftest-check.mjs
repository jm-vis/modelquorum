// Evaluation of the self-test call: a run that looks successful counts as `approved` only when
// the fresh sample word of the synthetic file is in the answer of the run (the `answer` of the call
// result, selected by `selectAnswer`), not merely somewhere in the output (the request of the user
// is in the output too). A run in any other state is passed through unchanged. Nothing here throws
// for bad input.

import { RESULT_STATES, VERDICT_REQUEST_STATES } from '../../protocol/contract.mjs';
import { takeInput, unreadableReason } from './input.mjs';

/**
 * @param {{result: object, word: string}} input `result`: the result of the call
 * @returns {{state: string, exit: number, verdict: string|null, reason: string, fileRead: 'ok'|'missing in the answer'}}
 */
export function checkSampleWord(input) {
  try {
    // The input and the result are each taken over once (`takeInput`).
    const outer = takeInput(input, ['result', 'word']);
    const inner = takeInput(outer.snapshot.result, ['state', 'answer', 'verdict', 'reason']);
    const unreadable = [...outer.unreadable, ...inner.unreadable];
    if (unreadable.length > 0) {
      return { state: 'error', exit: RESULT_STATES.error, verdict: null, reason: unreadableReason('self-test evaluation input', unreadable), fileRead: 'missing in the answer' };
    }
    const { word } = outer.snapshot;
    const { state, answer, verdict: verdictValue, reason: reasonValue } = inner.snapshot;
    if (typeof state !== 'string' || !Object.hasOwn(VERDICT_REQUEST_STATES, state) || typeof word !== 'string' || word === '') {
      return { state: 'error', exit: RESULT_STATES.error, verdict: null, reason: 'self-test evaluation input incomplete', fileRead: 'missing in the answer' };
    }
    const fileRead = typeof answer === 'string' && answer.includes(word) ? 'ok' : 'missing in the answer';
    const verdict = typeof verdictValue === 'string' ? verdictValue : null;
    const reason = typeof reasonValue === 'string' ? reasonValue : '';
    if (state === 'approved' && fileRead !== 'ok') {
      return { state: 'no_answer', exit: RESULT_STATES.no_answer, verdict: null, reason: 'sample word missing in the answer', fileRead };
    }
    return { state, exit: RESULT_STATES[state], verdict, reason, fileRead };
  } catch {
    return { state: 'error', exit: RESULT_STATES.error, verdict: null, reason: 'self-test evaluation input incomplete', fileRead: 'missing in the answer' };
  }
}
