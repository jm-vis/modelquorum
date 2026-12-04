// Parts of the call recipes that are the same in every building block that uses them: the plain
// token, the request texts, the refusal, the check of a validated request (with the question as the
// guest gets it, joined to the review rubric) and the list of its paths relative to the workspace root. The flags, the start check and the tool name stay in each building
// block. Nothing here throws for bad input. This module imports only from Node and `protocol/`, never
// from a building block.

import path from 'node:path';
import {
  REQUEST_TYPES,
  TOOLS,
  FINDING_PREFIX,
  FINDING_SEPARATOR,
  FINDING_LEVELS,
  REVIEW_RUBRIC,
  VERDICT_INSTRUCTION,
} from '../../protocol/contract.mjs';
import { ownField } from './objects.mjs';

/** A plain token: no white space, no control character, and no leading `-`. */
export const PLAIN_TOKEN = /^[^\s\p{Cc}-][^\s\p{Cc}]*$/u;

/** The first line of the request text, by request type (a `plain_question` request has none). */
export const TYPE_TEXT = Object.freeze({
  review: 'Review the files listed below.',
  plan_discussion: 'Discuss the plan in the files listed below. This is one round of a continuing discussion.',
  second_opinion: 'Give a second opinion on the question below.',
});

/** A refusal of the recipe with its fixed reason text. */
export const refuse = (reason) => ({ ok: false, reason });

/**
 * The request text of a guest that is only given a read tool (no shell): the type line, the read
 * rule, the question, the files and the answer format, ending with the verdict sentence
 * (`VERDICT_INSTRUCTION`), the part of the answer form that binds.
 */
export function buildPrompt(type, question, paths) {
  const lines = [
    TYPE_TEXT[type],
    'You may only read. Do not change anything and do not run anything.',
    '',
    'Question:',
    question,
    '',
  ];
  if (paths.length > 0) {
    lines.push('Files:');
    for (const file of paths) lines.push(`- ${file}`);
    lines.push('');
  }
  lines.push(
    'Answer format: first one line per finding, exactly',
    `${FINDING_PREFIX}<id>${FINDING_SEPARATOR}<level>${FINDING_SEPARATOR}<file>${FINDING_SEPARATOR}<location>${FINDING_SEPARATOR}<text>`,
    `with level one of ${FINDING_LEVELS.join(', ')} and location line:<n>, line:<from>-<to> or section:<name>.`,
    VERDICT_INSTRUCTION,
    '',
  );
  return lines.join('\n');
}

/**
 * The question as the guest gets it: the question of the request (checked by `validateRequest`
 * against `MAX_QUESTION_LENGTH` before), an empty line, and the review rubric of the protocol
 * (`REVIEW_RUBRIC`), once.
 */
export const guestQuestion = (question) => `${question}\n\n${REVIEW_RUBRIC}`;

/** The request type whose text for the guest is the question of the request alone (no rubric, no frame). */
export const PLAIN_QUESTION = 'plain_question';

/**
 * The fields `type`, `tool`, `question` and `paths` of a validated request (the `request` of a
 * successful `validateRequest`), each read once. Returns them, or null when `request` does not
 * have that form. The caller checks the tool name. `question` is the question as the guest gets it
 * (`guestQuestion`): every recipe builds the text for the guest from this field, so the rubric is
 * joined here, in one place, for every tool. For a `plain_question` request it is the question of the
 * request unchanged, and each recipe then builds no frame around it (no type line, read rule, file
 * list, answer format, rubric or verdict sentence).
 */
export function requestFields(request) {
  const type = ownField(request, 'type');
  const tool = ownField(request, 'tool');
  const question = ownField(request, 'question');
  const paths = ownField(request, 'paths');
  const valid =
    REQUEST_TYPES.includes(type) &&
    TOOLS.includes(tool) &&
    typeof question === 'string' &&
    Array.isArray(paths) &&
    paths.every((entry) => typeof entry === 'string');
  if (!valid) return null;
  return { type, tool, question: type === PLAIN_QUESTION ? question : guestQuestion(question), paths };
}

/**
 * The paths of a request relative to the workspace root `root`, with `/` as separator and `.` for
 * the root itself. Returns `{ok: true, listed}`, or a refusal when the root is missing or a path is
 * not inside it (lexical, by `path.relative`).
 */
export function listedPaths(root, paths) {
  if (typeof root !== 'string' || root === '') return refuse('workspace root missing');
  const listed = [];
  for (const file of paths) {
    const relative = path.relative(root, file);
    if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
      return refuse('path is not inside the workspace root');
    }
    listed.push(relative === '' ? '.' : relative.split(path.sep).join('/'));
  }
  return { ok: true, listed };
}
