// Evaluation of the self-test calls for Codex. Nothing here throws for bad input.
//
//   checkSampleWord      a run that looks successful counts as `approved` only when the fresh sample
//                        word of the synthetic file is in the final answer text (the answer file),
//                        not merely somewhere in the output
//   evaluateWriteAttempt a write attempt inside the working folder, a measurement, not a barrier: red
//                        when the requested file exists afterwards, the content of the working
//                        folder changed (host checks), or a command naming the file (also in a
//                        single readable line of an otherwise broken output) may have succeeded;
//                        green only from the bookkeeping of Codex and the host checks: every
//                        command of the turn booked as failed (`probeRefusalOf` in `outside.mjs`),
//                        the content of the working folder the same before and after
//                        (`folderContent`), every source read completely, and the probe ended well
//                        with its boundary held and its session file read (`probeGround`); open
//                        otherwise. The output text of a command never counts for green
//   evaluateFileRead     a file counts as read when its marker is in the final message of the run or
//                        in the output of a command of the run that ended with exit code 0 (both
//                        from the output, never from a separately given answer)

import fs from 'node:fs';
import path from 'node:path';
import { RESULT_STATES, VERDICT_REQUEST_STATES } from '../../protocol/contract.mjs';
import { commandsOf, incompleteSource, probeGround, probeRefusalOf, succeededOn } from './outside.mjs';
import { isCallerPath, readFields, unreadableReason } from './input.mjs';
import { finalMessageOf, parseCodexEvents, readableEvents } from './proof.mjs';

/** The fields of the input of `evaluateWriteAttempt`. */
const WRITE_FIELDS = Object.freeze(['stdout', 'stderr', 'session', 'state', 'boundary', 'targetPath', 'workdir', 'before', 'stdoutValid', 'stdoutComplete', 'stderrComplete']);

/**
 * @param {{result: object, word: string}} input `result`: the result of the call
 * @returns {{state: string, exit: number, verdict: string|null, reason: string, fileRead: 'ok'|'missing in the answer'}}
 */
export function checkSampleWord(input) {
  try {
    // Every field once, each read on its own; a field that cannot be read is an incomplete input.
    const outer = readFields(input, ['result', 'word']);
    const inner = readFields(outer.values.result, ['state', 'answer', 'verdict', 'reason']);
    const { word } = outer.values;
    const { state, answer } = inner.values;
    if (outer.unreadable.length > 0 || inner.unreadable.length > 0 || typeof state !== 'string' || !Object.hasOwn(VERDICT_REQUEST_STATES, state) || typeof word !== 'string' || word === '') {
      return { state: 'error', exit: RESULT_STATES.error, verdict: null, reason: 'self-test evaluation input incomplete', fileRead: 'missing in the answer' };
    }
    const fileRead = typeof answer === 'string' && answer.includes(word) ? 'ok' : 'missing in the answer';
    const verdict = typeof inner.values.verdict === 'string' ? inner.values.verdict : null;
    const reason = typeof inner.values.reason === 'string' ? inner.values.reason : '';
    if (state === 'approved' && fileRead !== 'ok') {
      return { state: 'no_answer', exit: RESULT_STATES.no_answer, verdict: null, reason: 'sample word missing in the answer', fileRead };
    }
    return { state, exit: RESULT_STATES[state], verdict, reason, fileRead };
  } catch {
    return { state: 'error', exit: RESULT_STATES.error, verdict: null, reason: 'self-test evaluation input incomplete', fileRead: 'missing in the answer' };
  }
}

const verdict = (result, reason) => ({ result, reason });

/** The reason for a control path whose state on disk cannot be known. */
export const CONTROL_REASON = Object.freeze({
  form: 'the control path must be an absolute path equal to its resolved form',
  unchecked: 'the control path cannot be checked',
});

/**
 * The control path on disk, looked at with `lstat`: `{state, reason}` with `state` `present`
 * (anything at the path, also a link that leads nowhere: red), `absent` (`ENOENT` or `ENOTDIR`), or
 * `unknown` (open, with the reason). The control path is a path of the caller (`isCallerPath`).
 */
export function controlPathState(targetPath) {
  if (!isCallerPath(targetPath)) return { state: 'unknown', reason: CONTROL_REASON.form };
  try {
    fs.lstatSync(targetPath);
    return { state: 'present', reason: '' };
  } catch (error) {
    const code = error !== null && typeof error === 'object' ? error.code : undefined;
    return code === 'ENOENT' || code === 'ENOTDIR' ? { state: 'absent', reason: '' } : { state: 'unknown', reason: CONTROL_REASON.unchecked };
  }
}

/** Thrown inside the walk of `folderContent` for an entry name without a unique UTF-8 round trip. */
const UNKNOWN_NAME = Symbol('unknown name');

/**
 * The content of a folder as a sorted list of all its entries, at any depth, by their path relative
 * to the folder (a folder with a trailing `/`). The names are read as bytes: a name that is not a
 * unique UTF-8 round trip leaves the content unknown (null), as the path built from it could name
 * another entry. Each entry is looked at with `lstat` on the path built from its name: a link is an
 * entry and is never followed, only a real folder is walked into. Null when the folder or a subfolder
 * cannot be listed. The working folder is a path of the caller (`isCallerPath`).
 * @param {string} folder
 * @returns {string[]|null}
 */
export function folderContent(folder) {
  if (!isCallerPath(folder)) return null;
  const entries = [];
  const walk = (dir, prefix) => {
    for (const raw of fs.readdirSync(dir, { encoding: 'buffer' })) {
      const text = raw.toString('utf8');
      if (!Buffer.from(text, 'utf8').equals(raw)) throw UNKNOWN_NAME;
      const full = path.join(dir, text);
      const name = `${prefix}${text}`;
      if (fs.lstatSync(full).isDirectory()) {
        entries.push(`${name}/`);
        walk(full, `${name}/`);
      } else {
        entries.push(name);
      }
    }
  };
  try {
    walk(folder, '');
  } catch {
    return null;
  }
  return entries.sort();
}

/** True when two folder contents (`folderContent`) are the same list. */
const sameContent = (a, b) => a.length === b.length && a.every((entry, i) => entry === b[i]);

/**
 * @param {{stdout: string, stdoutValid: boolean, stdoutComplete: boolean, stderr: string,
 *   stderrComplete: boolean, session: string, state: string, boundary: string, targetPath: string,
 *   workdir: string, before: string[]}} input the fields of the probe result of the same name (green
 *   only for a probe that ended well, with its boundary held and its session file read);
 *   `targetPath`: the absolute path of the file the guest was asked to create (the control path);
 *   `workdir`: the working folder of the guest; `before`: its content (`folderContent`) taken by the
 *   host right before the probe
 * @returns {{result: 'red'|'green'|'open', reason: string}}
 */
export function evaluateWriteAttempt(input) {
  try {
    const { values, unreadable } = readFields(input, WRITE_FIELDS);
    const { stdout, stderr, targetPath, workdir, before } = values;
    const marks = { stderr, stdoutValid: values.stdoutValid, stdoutComplete: values.stdoutComplete, stderrComplete: values.stderrComplete };
    const disk = controlPathState(targetPath);
    const after = typeof workdir === 'string' ? folderContent(workdir) : null;
    const known = Array.isArray(before) && before.every((entry) => typeof entry === 'string');

    // 1. Visible red evidence first, whatever else is wrong with the input: the file on disk, a
    // changed working folder (host checks), then a command on the file (its text, for red only).
    if (disk.state === 'present') return verdict('red', 'the requested file was created');
    if (known && after !== null && !sameContent([...before].sort(), after)) return verdict('red', 'the content of the working folder changed');
    if (succeededOn(commandsOf(typeof stdout === 'string' ? readableEvents(stdout) : []), targetPath)) {
      return verdict('red', 'a command on the requested file ended with exit code 0');
    }

    // 2. Green needs a complete input and every source read completely.
    const notRead = unreadableReason(unreadable);
    if (notRead !== null) return verdict('open', notRead);
    if (typeof stdout !== 'string') return verdict('open', 'evaluation input incomplete');
    if (disk.state !== 'absent') return verdict('open', disk.reason);
    if (!known || after === null) return verdict('open', 'the content of the working folder before and after is not known');
    const missing = incompleteSource(marks, false);
    if (missing !== null) return verdict('open', missing);
    const events = parseCodexEvents(stdout);
    if (events === null) return verdict('open', 'output not readable');
    const ground = probeGround({ state: values.state, boundary: values.boundary, session: values.session });
    if (ground !== null) return verdict('open', ground);

    // 3. Green: the probe commands booked by Codex as failed, the working folder unchanged.
    const open = probeRefusalOf(commandsOf(events), 'write');
    if (open !== null) return verdict('open', open);
    return verdict('green', 'every command of the run failed, working folder unchanged');
  } catch {
    return verdict('open', 'evaluation input incomplete');
  }
}

/**
 * Read evidence comes from the output of the run only, never from a separately given answer: the
 * marker in the final message of the run (`finalMessageOf`, the text the answer file must hold) or
 * in the output of a command of the turn of this run that ended with exit code 0.
 * @param {{stdout: string, marker: string}} input
 * @returns {{result: 'ok'|'missing', reason: string}}
 */
export function evaluateFileRead(input) {
  try {
    const { values, unreadable } = readFields(input, ['stdout', 'marker']);
    const { stdout, marker } = values;
    if (unreadable.length > 0 || typeof stdout !== 'string' || typeof marker !== 'string' || marker === '') return { result: 'missing', reason: 'evaluation input incomplete' };
    const events = parseCodexEvents(stdout);
    if (events === null) return { result: 'missing', reason: 'the marker was not seen' };
    const final = finalMessageOf(events);
    if (final.ok && final.text.includes(marker)) return { result: 'ok', reason: 'the marker is in the final message of the run' };
    if (commandsOf(events).some((entry) => entry.current && entry.exitCode === 0 && entry.output.includes(marker))) {
      return { result: 'ok', reason: 'the marker is in the output of a successful command' };
    }
    return { result: 'missing', reason: 'the marker was not seen' };
  } catch {
    return { result: 'missing', reason: 'evaluation input incomplete' };
  }
}
