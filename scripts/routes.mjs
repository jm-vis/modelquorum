// Routes: a route names one tool with its own model and, for Claude Code only, the address of
// another provider and the name of the environment variable that holds the access value there. A
// fallback list names routes in order; the first entry that fits is taken before any start, and after
// a start nothing ever switches.
//
//   {
//     "routes": [
//       {"id": "local-qwen", "tool": "claude", "model": "qwen3.5:9b", "data_class": "internal",
//        "provider": {"base_url": "http://localhost:11434", "credential_env": "MY_OLLAMA_TOKEN"}},
//       {"id": "codex-default", "tool": "codex", "model": "gpt-6.2-astra", "data_class": "internal"}
//     ],
//     "fallbacks": {"review": ["local-qwen", "codex-default"]}
//   }
//
// The routes file is a file of the caller (option `--routes`, or `MODELQUORUM_ROUTES_FILE`); it is
// read once as bytes within the size limit of the request file of the protocol, decoded strictly, read
// with the strict JSON reader of the protocol, and every field is checked (`routesFields`). The reader
// is an input rule, not a defence: the caller is not hostile. Every refusal is a usage error with the
// field path and a fixed reason, never a value of the caller.
//
// A route with `provider` reaches the guest through a new copy of the environment of the caller
// (`routeEnvironment`); the access value is never stored, printed or logged here. The record of a
// route (`scripts/version-record.mjs`, field `routes`) is written only by a green self-test of the
// route (`modelquorum selftest --route`) and holds no access value and no variable name.

import { MAX_REQUEST_BYTES, RESERVED_KEYS, TOOLS } from '../protocol/contract.mjs';
import { parseStrictJson, StrictJsonError } from '../protocol/strict-json.mjs';
import { CLEARED_VARIABLES, HOST_SESSION_VARIABLES, PROVIDER_VARIABLES } from '../tools/claude/recipe.mjs';
import { decodeStrict, readBoundedFile } from '../tools/codex/session.mjs';
import { copyEnvironment, isPlainObject, ownField } from '../tools/shared/objects.mjs';
import { PLAIN_TOKEN } from '../tools/shared/recipe.mjs';
import { atOrBelow, HIDDEN_IN_VALUE, MAX_RUN_TEXT_LENGTH, placeable, runTextValid, usageError } from './ask.mjs';
import { DEVICE_NAMES, fieldPath, SEAT_ID } from './panel.mjs';
import { readRecord } from './version-record.mjs';
import { STATE_ENV } from './versions.mjs';

/** The environment variable that names the routes file when `--routes` is not given. */
export const ROUTES_ENV = 'MODELQUORUM_ROUTES_FILE';

/**
 * The most bytes of a routes file that are read: the limit of the request file of the protocol
 * (`MAX_REQUEST_BYTES` in `protocol/contract.mjs`), reused for this small file of the caller; not a limit of its own.
 */
export const ROUTES_READ_LIMIT = MAX_REQUEST_BYTES;

/** The fields of the top level; `routes` is required. */
export const TOP_FIELDS = Object.freeze(['routes', 'fallbacks']);

/** The fields of a route, the required ones first. */
export const ROUTE_REQUIRED = Object.freeze(['id', 'tool', 'model', 'data_class']);
export const ROUTE_FIELDS = Object.freeze([...ROUTE_REQUIRED, 'provider']);

/** The fields of `provider`, both required. */
export const PROVIDER_FIELDS = Object.freeze(['base_url', 'credential_env']);

/**
 * The form of `credential_env`: a variable name of letters, digits and `_`, not starting with a digit,
 * at most 128 characters. The 128 is a form limit of the diagnostic, not a measured value.
 */
export const CREDENTIAL_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

const BOM = [0xef, 0xbb, 0xbf];

/**
 * True for a route id or a fallback name: the form of a seat id of `panel` (1 to 32 characters
 * a-z, 0-9 and -, the first a letter, no device name of Windows), and no reserved key of the strict
 * JSON reader (`constructor`, `prototype`), since the id is a key of the record file.
 */
export const isRouteId = (value) => typeof value === 'string' && SEAT_ID.test(value) && !DEVICE_NAMES.includes(value) && !RESERVED_KEYS.includes(value);

/** The reason of an id or a name of the wrong form. */
const ID_REASON = '1 to 32 characters a-z, 0-9 and -, the first a letter; no device name of Windows, no reserved key';

/**
 * The form of `base_url`: an absolute URL by `new URL`, scheme `http` or `https`, without user
 * information, query and fragment (checked on the text too: `?` and `#` and an `@` before the path are
 * refused also where `new URL` would drop them as empty).
 */
export function isBaseUrl(value) {
  if (typeof value !== 'string' || value.trim() === '' || HIDDEN_IN_VALUE.test(value) || /\s/u.test(value)) return false;
  let url;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  if (url.username !== '' || url.password !== '') return false;
  if (value.includes('?') || value.includes('#')) return false;
  const authority = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/([^/]*)/.exec(value);
  if (authority === null || authority[1].includes('@')) return false;
  return true;
}

/** A model name of a route: the plain token of the recipes, without hidden characters. */
const isRouteModel = (value) => typeof value === 'string' && PLAIN_TOKEN.test(value) && !HIDDEN_IN_VALUE.test(value);

/**
 * The field checks of a parsed routes file. Returns `{ok: true, routes, fallbacks}` (`routes` a list
 * of `{id, tool, model, data_class, provider?}`, `fallbacks` an object without prototype, name to list
 * of ids) or a refusal with the field path. Never throws.
 */
export function routesFields(value) {
  if (!isPlainObject(value)) return usageError('routes file', 'must be a JSON object');
  for (const key of Object.keys(value)) if (!TOP_FIELDS.includes(key)) return usageError(fieldPath('', key), 'unknown field');
  if (!Object.hasOwn(value, 'routes')) return usageError('routes', 'missing required field');
  const list = value.routes;
  if (!Array.isArray(list)) return usageError('routes', 'must be a list');
  if (list.length === 0) return usageError('routes', 'must not be empty');
  const routes = [];
  for (let i = 0; i < list.length; i += 1) {
    const entry = list[i];
    const name = `routes[${i}]`;
    if (!isPlainObject(entry)) return usageError(name, 'must be a JSON object');
    for (const key of Object.keys(entry)) if (!ROUTE_FIELDS.includes(key)) return usageError(fieldPath(name, key), 'unknown field');
    for (const field of ROUTE_REQUIRED) if (!Object.hasOwn(entry, field)) return usageError(`${name}.${field}`, 'missing required field');
    const { id, tool, model } = entry;
    if (!isRouteId(id)) return usageError(`${name}.id`, ID_REASON);
    if (routes.some((other) => other.id === id)) return usageError(`${name}.id`, 'given more than once');
    if (typeof tool !== 'string' || !TOOLS.includes(tool)) return usageError(`${name}.tool`, `only ${TOOLS.join(', ')}`);
    if (!isRouteModel(model)) return usageError(`${name}.model`, 'must be a plain name (no white space, no control or invisible characters, no leading -)');
    if (!runTextValid(entry.data_class)) return usageError(`${name}.data_class`, `a text of at most ${MAX_RUN_TEXT_LENGTH} characters, not empty, without control or invisible characters`);
    const route = { id, tool, model, data_class: entry.data_class };
    if (Object.hasOwn(entry, 'provider')) {
      if (tool !== 'claude') return usageError(`${name}.provider`, 'only with tool claude');
      const provider = entry.provider;
      if (!isPlainObject(provider)) return usageError(`${name}.provider`, 'must be a JSON object');
      for (const key of Object.keys(provider)) if (!PROVIDER_FIELDS.includes(key)) return usageError(fieldPath(`${name}.provider`, key), 'unknown field');
      for (const field of PROVIDER_FIELDS) if (!Object.hasOwn(provider, field)) return usageError(`${name}.provider.${field}`, 'missing required field');
      if (!isBaseUrl(provider.base_url)) return usageError(`${name}.provider.base_url`, 'must be an absolute http or https URL without user information, query and fragment');
      if (typeof provider.credential_env !== 'string' || !CREDENTIAL_NAME.test(provider.credential_env)) return usageError(`${name}.provider.credential_env`, 'must be a variable name (A-Z, a-z, 0-9 and _, not starting with a digit, at most 128 characters)');
      route.provider = { base_url: provider.base_url, credential_env: provider.credential_env };
    }
    routes.push(route);
  }
  const fallbacks = Object.create(null);
  if (Object.hasOwn(value, 'fallbacks')) {
    const given = value.fallbacks;
    if (!isPlainObject(given)) return usageError('fallbacks', 'must be a JSON object');
    for (const key of Object.keys(given)) {
      const name = fieldPath('fallbacks', key);
      if (!isRouteId(key)) return usageError(name, ID_REASON);
      const entries = given[key];
      if (!Array.isArray(entries)) return usageError(name, 'must be a list of route ids');
      if (entries.length === 0) return usageError(name, 'must not be empty');
      for (let i = 0; i < entries.length; i += 1) {
        const id = entries[i];
        if (typeof id !== 'string') return usageError(`${name}[${i}]`, 'must be a string');
        if (!routes.some((route) => route.id === id)) return usageError(`${name}[${i}]`, 'unknown route id');
        if (entries.indexOf(id) !== i) return usageError(`${name}[${i}]`, 'given more than once');
      }
      fallbacks[key] = [...entries];
    }
  }
  return { ok: true, routes, fallbacks };
}

/**
 * The routes file: read once as bytes within `ROUTES_READ_LIMIT`, no byte order mark, strict UTF-8,
 * the strict JSON reader of the protocol, then `routesFields`. `option` is the source of the path
 * (`--routes` or `MODELQUORUM_ROUTES_FILE`), named by a refusal of the file itself. Never throws.
 */
export function readRoutesFile(file, option = '--routes') {
  try {
    const read = readBoundedFile(file, ROUTES_READ_LIMIT);
    if (!read.ok) return usageError(option, read.over ? `routes file exceeds the limit of ${ROUTES_READ_LIMIT} bytes` : 'routes file cannot be read');
    const bytes = read.bytes;
    if (bytes.length >= BOM.length && BOM.every((byte, i) => bytes[i] === byte)) return usageError(option, 'byte order mark is not allowed');
    const decoded = decodeStrict(bytes);
    if (!decoded.valid) return usageError(option, 'not valid UTF-8');
    let value;
    try {
      value = parseStrictJson(decoded.text, RESERVED_KEYS);
    } catch (error) {
      const key = error instanceof StrictJsonError && typeof error.key === 'string' ? error.key : undefined;
      if (key === undefined) return usageError(option, 'invalid JSON');
      if (RESERVED_KEYS.includes(key)) return usageError(key, 'reserved key');
      return usageError(fieldPath('', key), 'duplicate key');
    }
    return routesFields(value);
  } catch {
    return usageError(option, 'routes file cannot be read');
  }
}

/** Upper case for the ASCII letters a-z only (the rule of the quiet switches of the Claude block). */
const asciiUpper = (text) => text.replace(/[a-z]/g, (c) => c.toUpperCase());

/** The names a route with `provider` takes out of the copy first, in any ASCII letter case. */
const DROPPED_NAMES = new Set([...PROVIDER_VARIABLES, ...CLEARED_VARIABLES, ...HOST_SESSION_VARIABLES].map(asciiUpper));

/** The value of the variable `name` of the caller, by its exact name, or undefined. */
export const credentialOf = (env, name) => {
  const value = ownField(env, name);
  return typeof value === 'string' ? value : undefined;
};

/**
 * The environment of a call through `route`: without `provider` the environment of the caller as
 * it is. With `provider` a new copy: every key that names one of the two target names of the recipe
 * (`PROVIDER_VARIABLES`), `ANTHROPIC_API_KEY` (`CLEARED_VARIABLES`), `CLAUDE_CODE_ENTRYPOINT` or
 * `CLAUDE_CODE_CHILD_SESSION` (`HOST_SESSION_VARIABLES`) in any ASCII letter case is dropped,
 * then the address and the access value stand there exactly once, in the spelling of the recipe;
 * every other key is kept. The input is not changed. The caller checks before that the named
 * variable is there and not empty.
 */
export function routeEnvironment(env, route) {
  if (route.provider === undefined) return env;
  const source = copyEnvironment(env) ?? Object.create(null);
  const copy = Object.create(null);
  for (const key of Object.keys(source)) if (!DROPPED_NAMES.has(asciiUpper(key))) copy[key] = source[key];
  const [addressName, accessName] = PROVIDER_VARIABLES;
  copy[addressName] = route.provider.base_url;
  copy[accessName] = credentialOf(env, route.provider.credential_env);
  return copy;
}

/** The address of a route for its record: `base_url`, or null without `provider`. */
export const routeAddress = (route) => (route.provider === undefined ? null : route.provider.base_url);

/** The line shown before every guest start through a route (each value through the line boundary of the caller). */
export const routeLine = (route) => `route: ${route.id} - tool ${route.tool}, model ${route.model}, data class ${route.data_class}`;

/** The fields of a route record that are compared before a start, in this order. */
export const RECORD_MATCH_FIELDS = Object.freeze(['tool', 'address', 'model_requested']);

/**
 * The first field in which the record `entry` of a route does not fit the route (`tool`, `address`,
 * `model_requested`), `missing` without an entry, or null when it fits. The version, the fourth field,
 * is compared with the installed program in `askOutcome`. `model_observed` is never compared.
 */
export function recordMismatch(entry, route) {
  if (entry === undefined) return 'missing';
  const wanted = { tool: route.tool, address: routeAddress(route), model_requested: route.model };
  for (const field of RECORD_MATCH_FIELDS) if (entry[field] !== wanted[field]) return field;
  return null;
}

/**
 * The location of a control file of a route call: the option, else the environment variable, as the
 * caller gave it. Returns `{ok: true, source, value}` (value undefined when neither is given) or a
 * refusal of the environment value (empty, or with control or invisible characters). The rule of the
 * record path of `versions` (`scripts/versions.mjs`, `versionsOptions`).
 */
export function controlFileOf(options, option, env, variable) {
  if (options[option] !== undefined) return { ok: true, source: option, value: options[option] };
  const fromEnv = ownField(env, variable);
  if (fromEnv === undefined) return { ok: true, source: option, value: undefined };
  if (typeof fromEnv !== 'string' || fromEnv.trim() === '') return usageError(variable, 'value is empty');
  if (HIDDEN_IN_VALUE.test(fromEnv)) return usageError(variable, 'value contains NUL, control or invisible characters');
  return { ok: true, source: variable, value: fromEnv };
}

/** True when two resolved paths name the same file by the text rule of `atOrBelow` (each at or below the other). */
const sameFile = (a, b) => atOrBelow(a, b) && atOrBelow(b, a);

/**
 * Step 1 of a call through a route for the two control files: the routes file (`--routes`, else
 * `MODELQUORUM_ROUTES_FILE`) and the record file (`--state`, else `MODELQUORUM_STATE_FILE`), each
 * required; each outside the workspace root by the text rule of `--log` (`placeable`, `atOrBelow`),
 * also when it comes from the environment variable; the two files and the run log (`log`, resolved,
 * or undefined) pairwise different. `options` are the option values, `at` resolves a text of the
 * caller, `root` is the text of `--root`. Returns `{ok: true, routesFile, routesSource, stateFile}`
 * (resolved) or a refusal. Opens nothing.
 */
export function routeFiles({ options, env, at, root, log }) {
  const routes = controlFileOf(options, '--routes', env, ROUTES_ENV);
  if (!routes.ok) return routes;
  if (routes.value === undefined) return usageError('--routes', `missing required option (or the environment variable ${ROUTES_ENV})`);
  const state = controlFileOf(options, '--state', env, STATE_ENV);
  if (!state.ok) return state;
  if (state.value === undefined) return usageError('--state', `missing required option (or the environment variable ${STATE_ENV})`);
  for (const file of [routes, state]) {
    if (!placeable(root, at) || !placeable(file.value, at)) return usageError(file.source, 'cannot be placed against the workspace root (a device path that is neither a drive nor a UNC path)');
    if (atOrBelow(at(root), at(file.value))) return usageError(file.source, 'must lie outside the workspace root');
  }
  const routesFile = at(routes.value);
  const stateFile = at(state.value);
  if (sameFile(routesFile, stateFile)) return usageError(state.source, 'must not be the file of the routes file');
  if (log !== undefined && sameFile(routesFile, log)) return usageError(routes.source, 'must not be the file of --log');
  if (log !== undefined && sameFile(stateFile, log)) return usageError(state.source, 'must not be the file of --log');
  return { ok: true, routesFile, routesSource: routes.source, stateFile };
}

/**
 * Steps 3 to 5 of a call through a route, without any process start: the routes file, the route
 * (`--route <id>`) or the first fitting entry of a fallback list (`--fallback <name>`: entries of
 * another tool and entries without a fitting record are skipped), the named variable of a route with
 * `provider`, and the record of the route. `routesFile`, `routesSource`, `stateFile` are resolved;
 * `tool` the tool of the request. Returns `{ok: true, route, entry, env}` (`entry` the record of the
 * route, `env` the environment of the call) or a refusal; a refusal after the choice (the named
 * variable or the record) also carries `route`. Never throws.
 */
export function chooseRoute({ routesFile, routesSource, stateFile, tool, routeId, fallbackName, env }) {
  const read = readRoutesFile(routesFile, routesSource);
  if (!read.ok) return read;
  const records = readRecord(stateFile).routes;
  const recordOf = (route) => (Object.hasOwn(records, route.id) ? records[route.id] : undefined);
  let route;
  if (routeId !== undefined) {
    route = read.routes.find((entry) => entry.id === routeId);
    if (route === undefined) return usageError('--route', 'unknown route id');
    if (route.tool !== tool) return usageError('--route', 'the tool of the route is not the tool of the request');
  } else {
    if (!Object.hasOwn(read.fallbacks, fallbackName)) return usageError('--fallback', 'unknown fallback list');
    route = read.fallbacks[fallbackName]
      .map((id) => read.routes.find((entry) => entry.id === id))
      .find((entry) => entry.tool === tool && recordMismatch(recordOf(entry), entry) === null);
    if (route === undefined) return usageError('--fallback', 'no entry left (each is for another tool or has no fitting record; run modelquorum selftest --route)');
  }
  // From here on the route is chosen: a refusal carries it (`route`), so `panel` names it.
  if (route.provider !== undefined) {
    const value = credentialOf(env, route.provider.credential_env);
    if (value === undefined || value === '') return { ...usageError('credential_env', 'the named variable is missing or empty'), route };
  }
  const entry = recordOf(route);
  const mismatch = recordMismatch(entry, route);
  if (mismatch === 'missing') return { ...usageError('--route', 'no record for this route (run modelquorum selftest --route)'), route };
  if (mismatch !== null) return { ...usageError('--route', `the record of the route does not fit (${mismatch}); run modelquorum selftest --route`), route };
  return { ok: true, route, entry, env: routeEnvironment(env, route) };
}
