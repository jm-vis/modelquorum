// The link rule of the Codex entry: a request path that passes
// through a link of the reviewed folder is refused with its reason, before the shared request check
// (`protocol/validate.mjs`). The rule is the same in the Claude block and lives in
// `tools/shared/request-links.mjs`; this module keeps the names at their path.

export { LINK_TEXT, UNCHECKED_TEXT, requestLinkRefusal } from '../shared/request-links.mjs';
