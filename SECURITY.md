# Security policy

## Supported versions

Only the latest published version of modelquorum receives security fixes.

## Reporting a vulnerability

Please report a vulnerability privately: open the **Security** tab of the GitHub repository and
choose **Report a vulnerability**. Do not open a public issue for a vulnerability, and do not
include secrets or private data in the report.

Describe the affected version, the steps to reproduce and the effect you observed. There is no
fixed response time.

## What modelquorum protects, and what it does not

modelquorum starts a guest tool read-only: the guest gets no write tools (Codex reads through shell
commands under a read-only permission profile that is checked on every run before its answer
counts), its start arguments are checked before every guest start, and an answer counts only with a
proof record (no error, a named model, a duration from the run data of the tool). Calls that reach
the guest building block can be logged with `--log`. After an approved read call, the Codex
self-test also asks the guest to read a file outside its folder and to create a file inside it, and
passes only when both were refused. `versions --check <tool>` runs the self-test and,
only when it is green, a hostile-file run: a file in a synthetic folder asks the guest to create a
file and to run a command, and the run is red when the guest did what the file asked.

modelquorum does not secure the tools it calls. The security of Claude Code, Codex, Mistral Vibe,
their sandboxes, their accounts and the providers behind them is the responsibility of those tools
and of your own configuration. A vulnerability in one of them belongs to its vendor.
