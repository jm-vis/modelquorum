// Taking over the fields of an input object of an exported evaluation: every field is read exactly
// once, each read on its own, so that a field that cannot be read (a getter that throws) costs only
// that field. The caller works on the snapshot only; a field that could not be read counts as absent
// for red evidence and blocks every positive result afterwards. Nothing here throws.

export { isCallerPath } from '../shared/request-links.mjs';

/**
 * @param {unknown} input the input object
 * @param {readonly string[]} names the fields to take over
 * @returns {{values: object, unreadable: string[]}} `values`: one entry per name (undefined when the
 *   field is not an own field or could not be read); `unreadable`: the names whose read threw
 */
export function readFields(input, names) {
  const values = {};
  const unreadable = [];
  let isObject = false;
  try {
    isObject = input !== null && typeof input === 'object' && !Array.isArray(input);
  } catch {
    isObject = false;
  }
  for (const name of names) {
    values[name] = undefined;
    if (!isObject) continue;
    try {
      if (Object.hasOwn(input, name)) values[name] = input[name];
    } catch {
      unreadable.push(name);
    }
  }
  return { values, unreadable };
}

// `isCallerPath`, the rule for a path of the caller, is the same in the Claude block and lives in
// `tools/shared/request-links.mjs`; it is re-exported above.

/** The reason for a positive result that an unreadable field blocks, or null. */
export const unreadableReason = (unreadable) => (unreadable.length === 0 ? null : `evaluation input not readable: ${unreadable.join(', ')}`);
