// Call recipe for Claude Code as a read-only guest: the argument list for a validated request, the
// request text for stdin, and the start check that runs on the effective argument list just
// before the process starts.
//
// No shell line is ever built: the arguments are a list, and the request text is never part of
// it. Nothing here throws for bad input; a refusal is a result with a fixed reason text.

import { ownField } from '../shared/objects.mjs';
import { PLAIN_QUESTION, PLAIN_TOKEN, buildPrompt, listedPaths, refuse, requestFields } from '../shared/recipe.mjs';

/**
 * Tools a guest may be given: the read tool, the only built-in tool measured on 2026-11-20 with
 * Claude Code 2.1.319 (`--tools Read`).
 */
export const ALLOWED_READ_SET = Object.freeze(['Read']);

/** Default model name. A setting the user may change; the recipe always passes a model. */
export const DEFAULT_MODEL = 'claude-fable-5-2';

/**
 * The two environment variables through which a route with `provider` (`scripts/routes.mjs`) hands
 * another provider to Claude Code, in this order: the address, then the access value. Confirmed for
 * local Ollama (2026-11-30, Claude Code 2.1.332). Set only on the copy of the
 * environment of one call.
 */
export const PROVIDER_VARIABLES = Object.freeze(['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN']);

/**
 * The variable a route with `provider` takes out of that copy as well: an Anthropic
 * key of the caller must neither reach the other provider nor override the access value.
 */
export const CLEARED_VARIABLES = Object.freeze(['ANTHROPIC_API_KEY']);

/**
 * The two variables a route with `provider` takes out of that copy too: a tool session of the
 * Claude desktop app sets them, and with them the guest would send the session's own sign-in instead
 * of the access value of the route (measured 2026-12-02, Claude Code 2.1.333). A call without
 * `provider` keeps them, since it needs the sign-in of the caller.
 */
export const HOST_SESSION_VARIABLES = Object.freeze(['CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_CHILD_SESSION']);

/**
 * The thinking levels of the caller this recipe passes to Claude Code as `--effort <level>`
 * (`--thinking <level>` of `ask`): the five levels Claude Code names as valid (measured 2026-12-04 with
 * Claude Code 2.1.333: `low` and `high` ran; the invalid value `quatsch` gave a warning and used
 * the default level). Any other level is refused. There is no default: without a level the argument list carries
 * no `--effort`.
 */
export const THINKING_LEVELS = Object.freeze(['low', 'medium', 'high', 'xhigh', 'max']);

/**
 * The environment variable that takes precedence over `--effort` in Claude Code. When the argument
 * list carries a level, the call path takes it out of the copy of the environment of that one call.
 */
export const EFFORT_VARIABLE = 'CLAUDE_CODE_EFFORT_LEVEL';

const LEVEL_TEXT = `thinking level must be one of ${THINKING_LEVELS.join(', ')}`;

/**
 * Build the call for a validated request (the `request` of a successful `validateRequest`).
 * @param {{request: object, root: string, maxTurns: number, model?: string, sessionId?: string, thinking?: string}} input
 *   `root`: canonical workspace root; paths are listed relative to it (the guest runs there).
 *   `maxTurns`: turn limit set by the caller, a positive whole number, no default.
 *   `model`: model alias or name, `DEFAULT_MODEL` when not given.
 *   `sessionId`: session reference from the previous round; used only by `plan_discussion`.
 *   `thinking`: thinking level of the caller, one of `THINKING_LEVELS`; passed as `--effort <level>`
 *   at the end of the list. A resumed session gets no level.
 * @returns {{ok: true, args: string[], stdin: string} | {ok: false, reason: string}}
 */
export function buildCall(input) {
  try {
    const request = ownField(input, 'request');
    const modelInput = ownField(input, 'model');
    const sessionId = ownField(input, 'sessionId');
    const root = ownField(input, 'root');
    const maxTurns = ownField(input, 'maxTurns');
    const thinking = ownField(input, 'thinking');

    const fields = requestFields(request);
    if (fields === null) return refuse('request is not a validated request');
    const { type, tool, question, paths } = fields;
    if (tool !== 'claude') return refuse('request is for another tool');

    const listing = listedPaths(root, paths);
    if (!listing.ok) return listing;
    const { listed } = listing;

    if (!Number.isSafeInteger(maxTurns) || maxTurns < 1) return refuse('max turns must be a positive whole number');

    const model = modelInput === undefined ? DEFAULT_MODEL : modelInput;
    if (typeof model !== 'string' || !PLAIN_TOKEN.test(model)) return refuse('model must be a plain name');
    if (thinking !== undefined && !THINKING_LEVELS.includes(thinking)) return refuse(LEVEL_TEXT);

    const args = ['-p', '--restricted', '--strict-mcp-config', '--tools', ALLOWED_READ_SET.join(','), '--model', model, '--output-format', 'json', '--max-turns', String(maxTurns)];
    let resumed = false;
    if (type === 'plan_discussion' && sessionId !== undefined) {
      if (typeof sessionId !== 'string' || !PLAIN_TOKEN.test(sessionId)) return refuse('session reference must be a plain token');
      args.push('--resume', sessionId);
      resumed = true;
    }
    if (thinking !== undefined && !resumed) args.push('--effort', thinking);
    // A plain_question request: the text for the guest is the question of the request alone.
    return { ok: true, args, stdin: type === PLAIN_QUESTION ? question : buildPrompt(type, question, listed) };
  } catch {
    return refuse('request is not a validated request');
  }
}

// ---------------------------------------------------------------------------------------------
// Start check (B6)

const PLAIN_FLAGS = new Set(['-p', '--restricted', '--strict-mcp-config']);
const VALUE_FLAGS = new Set(['--model', '--output-format', '--resume', '--max-turns', '--effort']);
const TOOL_FLAGS = new Set(['--tools', '--allowedTools', '--allowed-tools']);
const SKIP_FLAGS = new Set(['--dangerously-skip-permissions', '--allow-dangerously-skip-permissions', '--permission-mode']);

/**
 * Check the effective argument list just before the process starts. Allowed are exactly the flags
 * of the recipe. The whole tool permission (every `--tools` / `--allowedTools` value, also from a
 * repeated flag) must lie inside `ALLOWED_READ_SET`; the read restriction, the MCP restriction and
 * an explicit model must be present; at most one `--effort`, with a level of `THINKING_LEVELS` and
 * never together with `--resume`; a flag that skips permission checks or any other flag blocks the
 * start.
 * @param {string[]} args arguments after the program, without the request text
 * @returns {{ok: true} | {ok: false, reason: string}}
 */
export function checkStartArguments(args) {
  try {
    if (!Array.isArray(args)) return refuse('start refused: argument list is not a list of text');
    const list = [...args];
    if (!list.every((entry) => typeof entry === 'string')) return refuse('start refused: argument list is not a list of text');

    const seen = new Set();
    const values = new Map();
    const toolValues = [];
    const allowedValues = [];

    for (let i = 0; i < list.length; i += 1) {
      const token = list[i];
      if (!token.startsWith('-')) return refuse('start refused: unexpected argument');
      const equals = token.startsWith('--') ? token.indexOf('=') : -1;
      const name = equals === -1 ? token : token.slice(0, equals);
      const inline = equals === -1 ? undefined : token.slice(equals + 1);

      if (SKIP_FLAGS.has(name)) return refuse('start refused: flag skips permission checks');
      if (PLAIN_FLAGS.has(name) && inline === undefined) {
        seen.add(name);
        continue;
      }
      if (VALUE_FLAGS.has(name) || TOOL_FLAGS.has(name)) {
        let value = inline;
        if (value === undefined) {
          if (i + 1 >= list.length) return refuse('start refused: value missing');
          i += 1;
          value = list[i];
        }
        if (name === '--tools') {
          toolValues.push(value);
        } else if (TOOL_FLAGS.has(name)) {
          allowedValues.push(value);
        } else {
          if (values.has(name)) return refuse('start refused: flag repeated');
          values.set(name, value);
        }
        continue;
      }
      return refuse('start refused: flag not in the call recipe');
    }

    if (!seen.has('--restricted')) return refuse('start refused: restriction missing (--restricted)');
    if (!seen.has('--strict-mcp-config')) return refuse('start refused: restriction missing (--strict-mcp-config)');

    // `--tools` is the restriction and must be present; its merged value must equal the allowed read
    // set. `--allowedTools` only adds permissions and may stay inside the set, never replace it.
    const splitTools = (list) => list.flatMap((value) => value.split(/[\s,]+/).filter((entry) => entry !== ''));
    const tools = splitTools(toolValues);
    const allowed = splitTools(allowedValues);
    if (tools.length === 0) return refuse('start refused: tool permission missing (--tools)');
    if (![...tools, ...allowed].every((tool) => ALLOWED_READ_SET.includes(tool))) return refuse('start refused: tool outside the allowed read set');
    if (!ALLOWED_READ_SET.every((tool) => tools.includes(tool))) return refuse('start refused: tool permission missing (--tools)');

    const model = values.get('--model');
    if (model === undefined || model.trim() === '') return refuse('start refused: explicit model missing (--model)');
    if (values.get('--output-format') !== 'json') return refuse('start refused: output format must be json');
    const turns = values.get('--max-turns');
    if (turns === undefined) return refuse('start refused: turn limit missing (--max-turns)');
    if (!/^[1-9][0-9]*$/.test(turns) || !Number.isSafeInteger(Number(turns))) {
      return refuse('start refused: turn limit must be a positive whole number');
    }
    if (values.has('--effort')) {
      if (!THINKING_LEVELS.includes(values.get('--effort'))) return refuse(`start refused: ${LEVEL_TEXT}`);
      if (values.has('--resume')) return refuse('start refused: thinking level with resume (a resumed session gets no level)');
    }
    return { ok: true };
  } catch {
    return refuse('start refused: argument list could not be checked');
  }
}
