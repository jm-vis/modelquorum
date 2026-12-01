// Strict JSON reader for request files. The standard parser accepts a duplicate key silently
// (the last one wins) and builds objects with a prototype. This reader reports a duplicate key
// and reserved keys as an error, and builds every object without a prototype.
// Numbers keep their parsed value (`1e999` becomes Infinity); the caller decides what is valid.

const MAX_DEPTH = 32;

export class StrictJsonError extends Error {
  constructor(message, key) {
    super(message);
    this.name = 'StrictJsonError';
    this.key = key;
  }
}

/**
 * @param {string} text
 * @param {readonly string[]} reservedKeys
 * @returns {unknown} value; objects have a null prototype
 * @throws {StrictJsonError}
 */
export function parseStrictJson(text, reservedKeys) {
  let pos = 0;

  const fail = (message, key) => {
    throw new StrictJsonError(`${message} at position ${pos}`, key);
  };

  const skipWhitespace = () => {
    while (pos < text.length) {
      const ch = text[pos];
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') pos += 1;
      else break;
    }
  };

  const parseString = () => {
    pos += 1; // opening quote
    let out = '';
    for (;;) {
      if (pos >= text.length) fail('unterminated string');
      const ch = text[pos];
      const code = text.charCodeAt(pos);
      if (ch === '"') {
        pos += 1;
        return out;
      }
      if (code < 0x20) fail('control character in string');
      if (ch === '\\') {
        pos += 1;
        const esc = text[pos];
        if (esc === '"' || esc === '\\' || esc === '/') out += esc;
        else if (esc === 'b') out += '\b';
        else if (esc === 'f') out += '\f';
        else if (esc === 'n') out += '\n';
        else if (esc === 'r') out += '\r';
        else if (esc === 't') out += '\t';
        else if (esc === 'u') {
          const hex = text.slice(pos + 1, pos + 5);
          if (hex.length !== 4) fail('bad unicode escape');
          for (const digit of hex) {
            if ('0123456789abcdefABCDEF'.indexOf(digit) === -1) fail('bad unicode escape');
          }
          out += String.fromCharCode(parseInt(hex, 16));
          pos += 4;
        } else fail('bad escape');
        pos += 1;
      } else {
        out += ch;
        pos += 1;
      }
    }
  };

  const isDigit = (ch) => ch !== undefined && ch >= '0' && ch <= '9';

  const parseNumber = () => {
    const start = pos;
    if (text[pos] === '-') pos += 1;
    if (text[pos] === '0') pos += 1;
    else if (isDigit(text[pos])) while (isDigit(text[pos])) pos += 1;
    else fail('bad number');
    if (text[pos] === '.') {
      pos += 1;
      if (!isDigit(text[pos])) fail('bad number');
      while (isDigit(text[pos])) pos += 1;
    }
    if (text[pos] === 'e' || text[pos] === 'E') {
      pos += 1;
      if (text[pos] === '+' || text[pos] === '-') pos += 1;
      if (!isDigit(text[pos])) fail('bad number');
      while (isDigit(text[pos])) pos += 1;
    }
    return Number(text.slice(start, pos));
  };

  const parseLiteral = (word, value) => {
    if (text.slice(pos, pos + word.length) !== word) fail('unexpected token');
    pos += word.length;
    return value;
  };

  const parseValue = (depth) => {
    if (depth > MAX_DEPTH) fail('nesting too deep');
    skipWhitespace();
    const ch = text[pos];
    if (ch === '{') return parseObject(depth);
    if (ch === '[') return parseArray(depth);
    if (ch === '"') return parseString();
    if (ch === 't') return parseLiteral('true', true);
    if (ch === 'f') return parseLiteral('false', false);
    if (ch === 'n') return parseLiteral('null', null);
    if (ch === '-' || isDigit(ch)) return parseNumber();
    return fail(pos >= text.length ? 'unexpected end of input' : 'unexpected token');
  };

  const parseArray = (depth) => {
    pos += 1;
    const items = [];
    skipWhitespace();
    if (text[pos] === ']') {
      pos += 1;
      return items;
    }
    for (;;) {
      items.push(parseValue(depth + 1));
      skipWhitespace();
      if (text[pos] === ',') pos += 1;
      else if (text[pos] === ']') {
        pos += 1;
        return items;
      } else fail('expected , or ]');
    }
  };

  const parseObject = (depth) => {
    pos += 1;
    const obj = Object.create(null);
    skipWhitespace();
    if (text[pos] === '}') {
      pos += 1;
      return obj;
    }
    for (;;) {
      skipWhitespace();
      if (text[pos] !== '"') fail('expected a key');
      const key = parseString();
      if (reservedKeys.includes(key)) fail(`reserved key "${key}"`, key);
      if (key in obj) fail(`duplicate key "${key}"`, key);
      skipWhitespace();
      if (text[pos] !== ':') fail('expected :');
      pos += 1;
      obj[key] = parseValue(depth + 1);
      skipWhitespace();
      if (text[pos] === ',') pos += 1;
      else if (text[pos] === '}') {
        pos += 1;
        return obj;
      } else fail('expected , or }');
    }
  };

  const value = parseValue(0);
  skipWhitespace();
  if (pos < text.length) fail('trailing content');
  return value;
}
