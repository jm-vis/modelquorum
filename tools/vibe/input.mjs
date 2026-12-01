// Taking over what a caller hands in: the one way every entry of this building block reads an input
// object. Each named field is read exactly once, each with its own error handling, into a plain
// snapshot; a field whose read throws (a getter, a proxy) is listed as unreadable instead. The entries
// then work on the snapshot only. The rule of the evaluations: all readable sources are first looked
// at for red evidence; an unreadable field afterwards blocks green (`open`, or an error of the
// self-test), never before. Nothing here throws.

/**
 * @param {unknown} value the input object
 * @param {readonly string[]} fields the names of the fields to take over
 * @returns {{snapshot: object, unreadable: string[]}} `snapshot`: the own fields that could be read
 *   (a field that is not there is left out); `unreadable`: the names whose read threw
 */
export function takeInput(value, fields) {
  const snapshot = {};
  const unreadable = [];
  let isObject = false;
  try {
    isObject = value !== null && typeof value === 'object' && !Array.isArray(value);
  } catch {
    isObject = false;
  }
  for (const field of fields) {
    if (!isObject) continue;
    try {
      if (Object.hasOwn(value, field)) snapshot[field] = value[field];
    } catch {
      unreadable.push(field);
    }
  }
  return { snapshot, unreadable };
}

/** The reason text for unreadable fields. */
export const unreadableReason = (what, unreadable) => `${what} not readable: ${unreadable.join(', ')}`;
