// A model the tool does not know, for the self-test only: the one place that reads the output of a
// failed self-test call for the words of an unknown model, and the reason that names the requested
// model, the models the tool listed and how to choose another.
//
// Red and display only: it replaces the reason of a call that already ended as `error` with the
// generic reason of a non-zero exit code, never the state. Text of the guest never makes anything
// green. The texts are read within fixed bounds (characters, see `MODEL_SCAN_LIMIT`); the model names shown are a bounded list of plain
// ASCII names, read only from a plain source (printable ASCII, tab, CR and LF); a source that is not
// plain shows no list, and no character is removed or replaced on the way to the list. Nothing here
// throws.

import { parseVibeExport } from './proof.mjs';
import { isModelName } from './recipe.mjs';
import { ownField } from '../shared/objects.mjs';

/** The generic reason of the protocol for a non-zero exit code (`protocol/validate.mjs`). */
const NON_ZERO_EXIT = /^non-zero exit code -?\d+$/;

/**
 * The most characters of each source that are read: characters as JavaScript counts them (UTF-16
 * code units), not bytes. The run record is parsed whole before its error message is cut to this
 * bound; its size is bounded by the caller, which reads the export within its own limit of 256 KiB
 * (`call-path.mjs`). stdout and stderr come bounded by the capture limits of the run.
 */
export const MODEL_SCAN_LIMIT = 16 * 1024;
/** The most characters (UTF-16 code units) of one line that the words of an unknown model are looked for in. */
const LINE_SCAN_LIMIT = 512;
/** The most model names shown, and the longest name shown; a longer name is left out. */
export const MAX_SHOWN_MODELS = 20;
export const MAX_MODEL_NAME_LENGTH = 64;
/** The most lines after the start of the list that are read as entries of the list. */
const MAX_LIST_LINES = 200;

/** A regular expression that matches `text` as literal text. */
const literal = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/**
 * The source `text` with each of its letters in any case (`a` as `[aA]`); an escape such as `\s` or
 * `\b` stays as it is. `text` has no character class of its own.
 */
const anyCase = (text) => text.replace(/\\.|[a-z]/g, (part) => (part.length === 2 ? part : `[${part}${part.toUpperCase()}]`));
/**
 * The end of the name: no further character of a name, and a `.` or `:` only before no character
 * that a model name may hold (by the rule of the recipe, `PLAIN_TOKEN` in `tools/shared/recipe.mjs`:
 * anything but white space and control characters), that is before white space or the end of the line.
 * A `%` is a further character of a name as well (`zai-glm-5-3%beta` is not `zai-glm-5-3`).
 */
const NAME_END = "(?![A-Za-z0-9_/@+%'\"`-]|[.:][^\\s\\x00-\\x1f\\x7f-\\x9f])";

/**
 * The expression of a line that says the requested model itself is not known, in one of three
 * forms; NAME is the requested model as literal text, alone or in one pair of `'`, `"` or backticks,
 * and between the word `model` and NAME stands white space or one `:`:
 *   `unknown model NAME`, `invalid model NAME`, `unsupported model NAME`
 *   `model NAME`, then `not found`, `not available`, `not supported`, `not known`, `not recognized`,
 *   `not valid` (each with or without `is`), `is unknown`, `is invalid`, `is unsupported`, `does not
 *   exist` or `doesn't exist`
 *   `model not found NAME`
 * NAME must end there: no further character of a name may follow, and `.` or `:` only when white
 * space or the end of the line follows them (the end of a sentence), so `zai-glm-5-3` is not found in
 * a message about `zai-glm-5-3-flash` or `zai-glm-5-3._beta`. Without the requested name nothing matches: `invalid model configuration` and
 * `Model configuration is not valid` are no such lines. The words are matched in any case, the name
 * as it is (no flag `i`: the words are written in any case letter by letter).
 */
function notKnownExpression(model) {
  const exact = literal(model);
  const name = `(?:'${exact}'|"${exact}"|\`${exact}\`|${exact})${NAME_END}`;
  const gap = '(?:\\s*:\\s*|\\s+)';
  const phrase = anyCase("(?:(?:is\\s+)?not\\s+(?:found|available|supported|known|recogni(?:s|z)ed|valid)|is\\s+(?:unknown|invalid|unsupported)|does\\s+not\\s+exist|doesn't\\s+exist)\\b");
  const forms = [
    `\\b${anyCase('(?:unknown|invalid|unsupported)\\s+model')}${gap}${name}`,
    `\\b${anyCase('model')}${gap}${name}\\s+${phrase}`,
    `\\b${anyCase('model\\s+not\\s+found')}${gap}${name}`,
  ];
  return new RegExp(forms.join('|'));
}

/** The start of the list of models in one line (`listedModels`): `available`, a few characters, then `:` or `[`. */
const LIST_START = /\bavailable\b[^:[]{0,40}[:[]/i;
/** A model name as shown: plain ASCII, starting with a letter or a digit. */
const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]*$/;
/** Escape sequences of a terminal (CSI), then every control character other than a line break. */
const TERMINAL_ESCAPE = new RegExp(`${String.fromCodePoint(0x1b)}\\[[0-9;?]*[ -/]*[@-~]`, 'g');
const CONTROL = /[^\P{Cc}\n\r]/gu;

/** The hint how to choose another model; `--model` is the option of `scripts/selftest.mjs vibe`. */
export const MODEL_OVERRIDE_HINT = 'choose another with --model <name>';

/** A source as bounded text without control characters (line breaks kept), or '' when it is no text. */
function bounded(value) {
  if (typeof value !== 'string') return '';
  return value.slice(0, MODEL_SCAN_LIMIT).replace(TERMINAL_ESCAPE, '').replace(CONTROL, '');
}

/** A plain text: every character printable ASCII (U+0020 to U+007E), a tab, CR or LF. */
const PLAIN_TEXT = /^[\x20-\x7e\t\r\n]*$/;

/**
 * A source as the text the list of models is read from (`listedModels`): its first `MODEL_SCAN_LIMIT`
 * characters, unchanged, when they are plain (`PLAIN_TEXT`); else null, and no list is shown. No
 * character is removed or replaced on the way to the list: a text whose display is unclear (a control
 * or format character, a separator other than CR and LF, a terminal sequence) is not shown at all. The
 * search for the words of an unknown model keeps `bounded`.
 */
function plainSource(value) {
  if (typeof value !== 'string') return null;
  const text = value.slice(0, MODEL_SCAN_LIMIT);
  return PLAIN_TEXT.test(text) ? text : null;
}

/** The error message of a run record (`error` as text, or `error.message`), or ''. */
function recordMessage(exportText) {
  const record = parseVibeExport(exportText);
  if (record === null) return '';
  const error = ownField(record, 'error');
  if (typeof error === 'string') return error;
  const message = ownField(error, 'message');
  return typeof message === 'string' ? message : '';
}

/** The model names of one line of the list: the parts between commas, cleaned of quotes, brackets and bullets. */
function namesOf(line) {
  const names = [];
  for (const part of line.split(/[,;|]/)) {
    const name = part.trim().replace(/^(?:[-*]\s+)/, '').replace(/^[\s'"`[(]+|[\s'"`\])]+$/g, '').replace(/\.$/, '');
    if (name.length <= MAX_MODEL_NAME_LENGTH && MODEL_NAME.test(name)) names.push(name);
  }
  return names;
}

/** A following line of the list: an explicit list marker (`-` or `*`, then a space) and exactly one name. */
const MARKED_LINE = /^[ \t]*[-*] ([^\s]+)[ \t]*$/;

/**
 * The models the text lists after its list start. The text is cut into lines first, once, at CR LF, CR
 * or LF, and the list start (`LIST_START`) is searched in each line on its own, so a match never runs
 * across a line end. The header line is the first line with a list start; its names are what follows
 * the match in that same line. Then each following line that carries an explicit list marker and
 * exactly one name (`MARKED_LINE`); the first line without a marker (also a blank line) ends the list,
 * so a bare line of other text after the header is never shown as a model. Unique, in order.
 */
function listedModels(text) {
  const lines = text.split(/\r\n|\r|\n/);
  const at = lines.findIndex((line) => LIST_START.test(line));
  if (at === -1) return [];
  const start = LIST_START.exec(lines[at]);
  const [header, ...following] = [lines[at].slice(start.index + start[0].length), ...lines.slice(at + 1)].slice(0, MAX_LIST_LINES);
  const found = [];
  const take = (name) => {
    if (!found.includes(name)) found.push(name);
  };
  for (const name of namesOf(header)) take(name);
  for (const line of following) {
    const marked = MARKED_LINE.exec(line);
    if (marked === null) break;
    const name = marked[1];
    if (name.length > MAX_MODEL_NAME_LENGTH || !MODEL_NAME.test(name)) break;
    take(name);
  }
  return found;
}

/** True when one line of the text says the requested model is not known. */
function saysNotKnown(text, model) {
  const notKnown = notKnownExpression(model);
  return text.split(/\r\n|\r|\n/).some((line) => notKnown.test(line.slice(0, LINE_SCAN_LIMIT)));
}

/**
 * @param {{model: string, state: unknown, started: unknown, reason: unknown, stdout?: unknown,
 *   stderr?: unknown, exportText?: unknown}} input `model`: the model the self-test asked for;
 *   the other fields: the snapshot of the call result
 * @returns {string|null} the reason for a model the tool does not know, or null when the call result
 *   is anything else (the reason of the call then stays as it is)
 */
export function unknownModelReason(input) {
  try {
    const { model, state, started, reason, stdout, stderr, exportText } = input;
    if (state !== 'error' || started !== true || typeof reason !== 'string' || !NON_ZERO_EXIT.test(reason)) return null;
    // Only the requested model, a plain name (the rule of the recipe), can be named as unknown.
    if (!isModelName(model)) return null;
    // A name longer than a read line can never be found whole in one; no expression is built for it.
    if (model.length > LINE_SCAN_LIMIT) return null;
    // The first source that says so: the error message of the run record, then stderr, then stdout.
    // The list is read from the same source, only when it is plain (`plainSource`).
    const source = [recordMessage(exportText), stderr, stdout].find((value) => saysNotKnown(bounded(value), model));
    if (source === undefined) return null;
    const plain = plainSource(source);
    const listed = plain === null ? [] : listedModels(plain);
    const more = listed.length > MAX_SHOWN_MODELS ? ` (and ${listed.length - MAX_SHOWN_MODELS} more)` : '';
    const list = listed.length > 0
      ? `available models reported by vibe: ${listed.slice(0, MAX_SHOWN_MODELS).join(', ')}${more}`
      : 'vibe reported no list of available models that could be read';
    return `model "${model}" not known to vibe (${reason}); ${list}; ${MODEL_OVERRIDE_HINT}`;
  } catch {
    return null;
  }
}
