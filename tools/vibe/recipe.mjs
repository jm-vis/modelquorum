// Call recipe for Mistral Vibe as a read-only guest: the argument list for a validated request, the
// request text for the request file, and the start check that runs on the effective argument list
// just before the process starts.
//
// No shell line is ever built: the arguments are a list. Unlike the other building blocks, the
// request text does not go to stdin: it is written to a request file that lies outside the
// workspace, and the argument list only names that file. Nothing here throws for bad input; a
// refusal is a result with a fixed reason text.

import path from 'node:path';
import { ownField } from '../shared/objects.mjs';
import { isInside as isInsideLexical } from '../shared/paths.mjs';
import { PLAIN_QUESTION, PLAIN_TOKEN, buildPrompt, listedPaths, refuse, requestFields } from '../shared/recipe.mjs';

/**
 * Tools a guest may be given: the read tool, the only tool measured on 2026-11-20 with
 * mistral-vibe 3.1.3 (`--enabled-tools read_file`).
 */
export const ALLOWED_READ_SET = Object.freeze(['read_file']);

/**
 * The one rule for a model name of this building block: a plain token (no white space, no control
 * character, no leading `-`). The recipe and the self-test both use it.
 */
export const isModelName = (value) => typeof value === 'string' && PLAIN_TOKEN.test(value);

/**
 * Default model of this building block, the one value for every caller (`modelquorum ask`, a panel
 * seat, the handoff, `versions --check vibe`, `crosscheck` and the self-test). A setting the caller
 * may change with the option `model`. It is in the list of available models that mistral-vibe 3.1.4
 * printed for an unknown model (2026-11-24); this exact value was not run. The recipe always passes
 * the model as an explicit argument of a fresh session: without `--model` the tool picks a model of
 * its own (measured 2026-11-20, mistral-vibe 3.1.3).
 */
export const DEFAULT_MODEL = 'zai-glm-5-3-flash';

/** The longest thinking level accepted, in characters (a setting of this building block). */
export const MAX_THINKING_LENGTH = 32;

/** One word of 1 to 32 characters a-z, A-Z, 0-9, `-`, `_`, `.`, not starting with `-`. */
const THINKING_WORD = /^[A-Za-z0-9._][A-Za-z0-9._-]{0,31}$/;

/**
 * The one form rule for a thinking level of the caller (`--thinking <level>`): a single word
 * (`THINKING_WORD`). This building block holds no list of levels: the help text of mistral-vibe
 * 3.1.5 names off, low, medium, high, xhigh, max "or a level the model lists", for new sessions
 * only. A statement of the caller, checked for form only.
 */
export const isThinkingLevel = (value) => typeof value === 'string' && THINKING_WORD.test(value);

export const THINKING_REASON = 'thinking level must be a single word (a-z, A-Z, 0-9, -, _, ., at most 32 characters, no leading -)';

/**
 * Build the call for a validated request (the `request` of a successful `validateRequest`).
 * @param {{request: object, root: string, maxTurns: number, model?: string, thinking?: string,
 *   sessionId?: string, requestFile: string, outputDir: string}} input
 *   `root`: canonical workspace root; paths are listed relative to it (the guest works there).
 *   `maxTurns`: turn limit set by the caller, a positive whole number, no default.
 *   `model`: model name, `DEFAULT_MODEL` when not given; passed as an explicit argument of a fresh
 *   session.
 *   `thinking`: optional thinking level of the caller (`isThinkingLevel`); passed next to `--model`
 *   for a fresh session, not passed for a resumed one.
 *   `sessionId`: session reference from the previous round; used only by `plan_discussion`.
 *   `requestFile`, `outputDir`: absolute paths outside the root; the caller creates them.
 * @returns {{ok: true, args: string[], promptText: string, resumed: boolean} | {ok: false, reason: string}}
 *   `resumed`: the session is continued; the arguments then carry `--resume` and no `--model` or `--thinking`
 */
export function buildCall(input) {
  try {
    const request = ownField(input, 'request');
    const modelInput = ownField(input, 'model');
    const thinking = ownField(input, 'thinking');
    const sessionId = ownField(input, 'sessionId');
    const root = ownField(input, 'root');
    const maxTurns = ownField(input, 'maxTurns');
    const requestFile = ownField(input, 'requestFile');
    const outputDir = ownField(input, 'outputDir');

    const fields = requestFields(request);
    if (fields === null) return refuse('request is not a validated request');
    const { type, tool, question, paths } = fields;
    if (tool !== 'vibe') return refuse('request is for another tool');

    const listing = listedPaths(root, paths);
    if (!listing.ok) return listing;
    const { listed } = listing;

    if (!Number.isSafeInteger(maxTurns) || maxTurns < 1) return refuse('max turns must be a positive whole number');

    const model = modelInput === undefined ? DEFAULT_MODEL : modelInput;
    if (!isModelName(model)) return refuse('model must be a plain name');
    if (thinking !== undefined && !isThinkingLevel(thinking)) return refuse(THINKING_REASON);

    for (const scratch of [requestFile, outputDir]) {
      if (typeof scratch !== 'string' || scratch === '' || !path.isAbsolute(scratch) || scratch.startsWith('-')) {
        return refuse('request file and output folder must be absolute paths');
      }
      if (isInsideLexical(root, scratch)) return refuse('request file and output folder must lie outside the workspace root');
    }

    // A resumed session keeps its model: `--model` with `--resume` ends the tool with a usage error
    // (measured 2026-11-22, mistral-vibe 3.1.3). The model of the call (the option, or
    // `DEFAULT_MODEL` without it) is compared with the model named in the run record of a resumed
    // session (`resumedModel` of the call path). The thinking level
    // follows the model: a resumed session gets none (the help text of mistral-vibe 3.1.5 says new
    // sessions only; how the tool treats `--thinking` with `--resume` is not measured). The level is
    // not compared with the run record: whether the record names it is not measured.
    const resumed = type === 'plan_discussion' && sessionId !== undefined;
    if (resumed && (typeof sessionId !== 'string' || !PLAIN_TOKEN.test(sessionId))) return refuse('session reference must be a plain token');
    const args = [
      '--workdir', root,
      '--prompt-file', requestFile,
      '--output', 'json',
      '--output-dir', outputDir,
      '--enabled-tools', ALLOWED_READ_SET.join(','),
      ...(resumed ? [] : ['--model', model, ...(thinking === undefined ? [] : ['--thinking', thinking])]),
      '--max-turns', String(maxTurns),
    ];
    if (resumed) args.push('--resume', sessionId);
    // A plain_question request: the question of the request and one line end; the call path appends
    // the call reference line (`CALL_REFERENCE_PREFIX` of `call-path.mjs`) once, as for every type.
    return { ok: true, args, promptText: type === PLAIN_QUESTION ? `${question}\n` : buildPrompt(type, question, listed), resumed };
  } catch {
    return refuse('request is not a validated request');
  }
}

// ---------------------------------------------------------------------------------------------
// Start check (B6)

// The recipe has no flag without a value, so every flag that is not a value flag is refused.
const VALUE_FLAGS = new Set(['--workdir', '--prompt-file', '--output', '--output-dir', '--model', '--thinking', '--max-turns', '--resume']);
const TOOL_FLAG = '--enabled-tools';
// Names that skip or automate approvals. Not measured as flags of the tool: they only give a
// sharper reason. Every flag outside the recipe is refused by the general rule in any case.
const SKIP_FLAGS = new Set([
  '--trust',
  '--auto-approve',
  '--yolo',
  '--bypass-tool-permissions',
  '--dangerously-skip-permissions',
  '--allow-dangerously-skip-permissions',
  '--permission-mode',
]);

/**
 * Check the effective argument list just before the process starts. Allowed are exactly the flags
 * of the recipe. The whole tool permission (every `--enabled-tools` value, also from a repeated
 * flag) must equal `ALLOWED_READ_SET`; an explicit model (but none with `--resume`, nor a `--thinking`), the working directory, the output folder,
 * the request file, the JSON output and the turn limit must be present; the output folder and the
 * request file must lie outside the working directory; a flag that skips or automates approvals,
 * or any other flag, blocks the start.
 * @param {string[]} args arguments after the program
 * @returns {{ok: true} | {ok: false, reason: string}}
 */
export function checkStartArguments(args) {
  try {
    if (!Array.isArray(args)) return refuse('start refused: argument list is not a list of text');
    const list = [...args];
    if (!list.every((entry) => typeof entry === 'string')) return refuse('start refused: argument list is not a list of text');

    const values = new Map();
    const toolValues = [];

    for (let i = 0; i < list.length; i += 1) {
      const token = list[i];
      if (!token.startsWith('-')) return refuse('start refused: unexpected argument');
      const equals = token.startsWith('--') ? token.indexOf('=') : -1;
      const name = equals === -1 ? token : token.slice(0, equals);
      const inline = equals === -1 ? undefined : token.slice(equals + 1);

      if (SKIP_FLAGS.has(name)) return refuse('start refused: flag skips or automates approvals');
      if (VALUE_FLAGS.has(name) || name === TOOL_FLAG) {
        let value = inline;
        if (value === undefined) {
          // The next entry is the value; one that reads as a flag is a missing value.
          if (i + 1 >= list.length || list[i + 1].startsWith('-')) return refuse('start refused: value missing');
          i += 1;
          value = list[i];
        }
        if (name === TOOL_FLAG) {
          toolValues.push(value);
        } else {
          if (values.has(name)) return refuse('start refused: flag repeated');
          values.set(name, value);
        }
        continue;
      }
      return refuse('start refused: flag not in the call recipe');
    }

    // The read set: the merged value must equal the allowed read set, nothing else, nothing less.
    const tools = toolValues.flatMap((value) => value.split(/[\s,]+/).filter((entry) => entry !== ''));
    if (tools.length === 0) return refuse(`start refused: tool permission missing (${TOOL_FLAG})`);
    if (!tools.every((tool) => ALLOWED_READ_SET.includes(tool))) return refuse('start refused: tool outside the allowed read set');
    if (!ALLOWED_READ_SET.every((tool) => tools.includes(tool))) return refuse(`start refused: tool permission missing (${TOOL_FLAG})`);

    // A fresh session needs an explicit model; a resumed one must not carry one (the tool refuses it).
    const model = values.get('--model');
    if (values.has('--resume')) {
      if (model !== undefined) return refuse('start refused: --model with --resume (a resumed session keeps its model)');
      if (values.has('--thinking')) return refuse('start refused: --thinking with --resume (a resumed session gets no level)');
    } else if (model === undefined || model.trim() === '') {
      return refuse('start refused: explicit model missing (--model)');
    }

    const workdir = values.get('--workdir');
    if (workdir === undefined || workdir.trim() === '') return refuse('start refused: working directory missing (--workdir)');
    const outputDir = values.get('--output-dir');
    if (outputDir === undefined || outputDir.trim() === '') return refuse('start refused: output folder missing (--output-dir)');
    const requestFile = values.get('--prompt-file');
    if (requestFile === undefined || requestFile.trim() === '') return refuse('start refused: request file missing (--prompt-file)');
    for (const [label, value] of [['--workdir', workdir], ['--output-dir', outputDir], ['--prompt-file', requestFile]]) {
      if (!path.isAbsolute(value)) return refuse(`start refused: path must be absolute (${label})`);
    }
    if (isInsideLexical(workdir, outputDir)) return refuse('start refused: output folder lies inside the working directory');
    if (isInsideLexical(workdir, requestFile)) return refuse('start refused: request file lies inside the working directory');

    if (values.get('--output') !== 'json') return refuse('start refused: output format must be json');
    const turns = values.get('--max-turns');
    if (turns === undefined) return refuse('start refused: turn limit missing (--max-turns)');
    if (!/^[1-9][0-9]*$/.test(turns) || !Number.isSafeInteger(Number(turns))) {
      return refuse('start refused: turn limit must be a positive whole number');
    }
    const session = values.get('--resume');
    if (session !== undefined && !PLAIN_TOKEN.test(session)) return refuse('start refused: session reference must be a plain token');
    return { ok: true };
  } catch {
    return refuse('start refused: argument list could not be checked');
  }
}
