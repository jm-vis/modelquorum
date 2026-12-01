// The link rule of the Claude entry and the one rule for a path of the caller: a request path that passes through a link of the reviewed folder is refused with its
// reason, before the shared request check (`protocol/validate.mjs`). The rule is the same in the Codex
// block and lives in `tools/shared/request-links.mjs`; this module keeps the names at their path.

export { LINK_TEXT, UNCHECKED_TEXT, isCallerPath, requestLinkRefusal } from '../shared/request-links.mjs';
