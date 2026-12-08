#!/usr/bin/env node
// Mistral Vibe hook (`pre_tool`, for the shell tools `file_system.bash` and `process.start`): adds
// `--origin vibe:<session id>` to one direct call of `modelquorum ask` or `modelquorum panel`, so that the
// result names the Vibe session that started it (`origin`, `scripts/origin.mjs`: state `given`, tool
// `vibe`, source `option`). Vibe gives its commands no session id of their own; its hooks get it on stdin.
//
// The steps (the event as Vibe hands it to a `pre_tool` hook: `session_id`, `tool_name`, `tool_input`
// with the command text in `tool_input.command`):
//
//   1. read the event from stdin (at most `MAX_EVENT_BYTES`; a larger or unreadable event: no output)
//   2. the tool is `file_system.bash` or `process.start`, `tool_input.command` is text, and the session
//      id passes the id rule of `origin` (`ORIGIN_ID`); otherwise no output
//   3. the command is one direct call (`extendedCommand`): after `trim` it starts with `modelquorum ask `
//      or `modelquorum panel ` (a comparison of the start of the text), it holds none of the characters
//      `;`, `&`, `|`, `<`, `>`, `#`, the backtick, `$`, `(`, `)`, `{`, `}` and no line break, it does not
//      end with `\`, it holds an even number of `"` and of `'`, and none of its shell words (`wordsOf`,
//      quotes removed) is `--origin` or `--origin-record`; otherwise no output
//   4. print `{"hook_specific_output":{"tool_input":{...}}}`: the tool input of the event with the command
//      text after `trim` and ` --origin vibe:<session id>` (the id needs no quotes: it holds only
//      A-Z, a-z, 0-9, `.`, `_` and `-`)
//
// No output leaves the command unchanged. The hook never refuses a tool call, never sends text to the
// model and changes nothing but the one command; the exit code is always 0. It reads nothing of the
// process environment.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ORIGIN_ID } from '../../../scripts/origin.mjs';
import { isPlainObject, ownField } from '../../shared/objects.mjs';

/** The largest event read from stdin, in bytes; a larger event gives no output. */
export const MAX_EVENT_BYTES = 1024 * 1024;

/** The shell tools of Vibe whose command the hook may extend. */
export const SHELL_TOOLS = Object.freeze(['file_system.bash', 'process.start']);

/** The starts of a direct call, compared with the command text after `trim`. */
export const COMMAND_PREFIXES = Object.freeze(['modelquorum ask ', 'modelquorum panel ']);

/** The characters that make a command more than one direct call; such a command stays unchanged. */
export const REFUSED_CHARACTERS = Object.freeze([';', '&', '|', '<', '>', '#', '`', '$', '(', ')', '{', '}', '\n', '\r']);

/** The option the hook adds. */
export const ORIGIN_OPTION = '--origin';

/**
 * The arguments a command must not hold yet, compared as whole words after their quotes are removed.
 * The form `--origin=<value>` needs no rule of its own: `ask` and `panel` refuse it (`value must be
 * given as a separate argument`), so such a command fails with or without the hook.
 */
export const ORIGIN_ARGUMENTS = Object.freeze([ORIGIN_OPTION, '--origin-record']);

const countOf = (text, character) => text.split(character).length - 1;

/**
 * The shell words of `text`: a space or a tab separates them; a quoted part ('...', or "..." in which
 * `\"` does not end the quote) and a character after `\` belong to the word. Each word is returned
 * with its outer quotes and the escapes outside quotes removed; an escape inside "..." stays as
 * written, which cannot turn a word into `--origin` (in the shell, `\` inside "..." only escapes `"`,
 * `\`, `$` and the backtick, and the last two are refused characters).
 */
export function wordsOf(text) {
  const words = text.match(/(?:[^ \t"'\\]|\\[\s\S]|"(?:\\[\s\S]|[^"\\])*"|'[^']*')+/g) ?? [];
  return words.map((word) => word.replace(/'([^']*)'|"((?:\\[\s\S]|[^"\\])*)"|\\([\s\S])/g, (_, single, double, escaped) => single ?? double ?? escaped));
}

/**
 * The command with ` --origin vibe:<session id>` after it, or undefined when it stays unchanged: an id
 * that does not pass `ORIGIN_ID`, a command that is not text or not one direct call (step 3 above).
 */
export function extendedCommand(command, sessionId) {
  if (typeof command !== 'string' || typeof sessionId !== 'string' || !ORIGIN_ID.test(sessionId)) return undefined;
  if (REFUSED_CHARACTERS.some((character) => command.includes(character))) return undefined;
  const trimmed = command.trim();
  if (!COMMAND_PREFIXES.some((prefix) => trimmed.startsWith(prefix))) return undefined;
  if (trimmed.endsWith('\\')) return undefined;
  if (countOf(trimmed, '"') % 2 !== 0 || countOf(trimmed, "'") % 2 !== 0) return undefined;
  if (wordsOf(trimmed).some((word) => ORIGIN_ARGUMENTS.includes(word))) return undefined;
  return `${trimmed} ${ORIGIN_OPTION} vibe:${sessionId}`;
}

/** The event as an object, or undefined for an empty, unreadable or non-object event. */
function eventOf(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0 || bytes.length > MAX_EVENT_BYTES) return undefined;
  try {
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    return isPlainObject(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The hook as a function: `input` is the bytes of the event. Returns the text for stdout, `''` for no
 * output (the command stays unchanged). Never throws.
 */
export function runOriginHook({ input }) {
  try {
    const event = eventOf(input);
    if (event === undefined) return '';
    if (!SHELL_TOOLS.includes(ownField(event, 'tool_name'))) return '';
    const toolInput = ownField(event, 'tool_input');
    if (!isPlainObject(toolInput)) return '';
    const command = extendedCommand(ownField(toolInput, 'command'), ownField(event, 'session_id'));
    if (command === undefined) return '';
    return JSON.stringify({ hook_specific_output: { tool_input: { ...toolInput, command } } });
  } catch {
    return '';
  }
}

/** Read `stream` (stdin by default) and keep at most `limit + 1` bytes. */
export async function readInput(limit, stream = process.stdin) {
  const parts = [];
  let size = 0;
  for await (const chunk of stream) {
    const kept = chunk.subarray(0, limit + 1 - size);
    parts.push(kept.length === chunk.length ? chunk : Buffer.from(kept));
    size += kept.length;
    if (size > limit) break;
  }
  return Buffer.concat(parts);
}

/** The entry when Vibe starts this file. */
async function main() {
  try {
    const output = runOriginHook({ input: await readInput(MAX_EVENT_BYTES) });
    if (output !== '') process.stdout.write(output);
  } catch {
    // always 0, no output
  }
  process.exitCode = 0;
}

/** True when this file is the program Node was started with (on Windows the letter case of the path does not count). */
export function isMainModule(argv1, moduleUrl = import.meta.url) {
  if (typeof argv1 !== 'string' || argv1 === '') return false;
  const fold = (text) => (process.platform === 'win32' ? text.toLowerCase() : text);
  return fold(path.resolve(argv1)) === fold(fileURLToPath(moduleUrl));
}

if (isMainModule(process.argv[1])) await main();
