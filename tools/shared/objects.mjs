// Reading and copying plain values, the same in every building block. Nothing here throws for bad
// input. This module imports only from Node and `protocol/`, never from a building block.

/** True for an object that is not null and not a list. */
export const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** The own field `key` of a plain object, or undefined (one read). */
export const ownField = (object, key) => (isPlainObject(object) && Object.hasOwn(object, key) ? object[key] : undefined);

/** Copy a list of text once, one read per index. Returns the copy, or null when not a list of text. */
export function copyStrings(list) {
  if (!Array.isArray(list)) return null;
  const length = list.length;
  const copy = [];
  for (let i = 0; i < length; i += 1) {
    const value = list[i];
    if (typeof value !== 'string') return null;
    copy.push(value);
  }
  return copy;
}

/**
 * Copy the own enumerable text fields of an environment once, one read per key, into an object
 * without a prototype (so a key such as `__proto__` stays an own key). Returns null when it is not
 * an object.
 */
export function copyEnvironment(env) {
  if (!isPlainObject(env)) return null;
  const copy = Object.create(null);
  for (const key of Object.keys(env)) {
    const value = env[key];
    if (typeof value === 'string') copy[key] = value;
  }
  return copy;
}

/** True when any decoded key or string value, at any depth, contains the text. */
export function decodedContains(root, text) {
  const stack = [root];
  while (stack.length > 0) {
    const value = stack.pop();
    if (typeof value === 'string') {
      if (value.includes(text)) return true;
    } else if (Array.isArray(value)) {
      for (const item of value) stack.push(item);
    } else if (isPlainObject(value)) {
      for (const key of Object.keys(value)) {
        if (key.includes(text)) return true;
        stack.push(value[key]);
      }
    }
  }
  return false;
}
