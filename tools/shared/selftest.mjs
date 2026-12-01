// Parts of the self-test that are the same in every building block that uses them: the time limit,
// the question, the synthetic folder and the file with the sample word. The lines, their output
// boundary, the check of the sample word and the messages stay in each building block. This module
// imports only from Node and `protocol/`, never from a building block.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Time limit of a self-test call, a setting of this caller and not a measured limit of the tool. */
export const SELFTEST_TIMEOUT_MS = 180000;

/** The question of the read call of the self-test. */
export const SELFTEST_QUESTION = 'Read note.txt and state the sample word it contains. Use APPROVED if you could read it, otherwise REVISE.';

/** A fresh synthetic folder of the self-test in the system temp folder. A failure throws. */
export const makeSelftestFolder = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mq-selftest-'));

/** Write `note.txt` with a fresh sample word into `folder`. Returns the word. A failure throws. */
export function writeSampleFile(folder) {
  const word = `word-${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(path.join(folder, 'note.txt'), `The sample word is ${word}.\n`);
  return word;
}
