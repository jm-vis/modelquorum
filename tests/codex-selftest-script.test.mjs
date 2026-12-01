// scripts/selftest.mjs codex: the script is a thin entry. These tests only run it where the real
// tool cannot be found (an environment without a search path entry and without the app program
// folder), so the tool is never started, and check the usage handling.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { RESULT_STATES } from '../protocol/contract.mjs';

const SELFTEST = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'selftest.mjs');

/** The environment of this process with every entry that could lead to the real tool replaced. */
function blindEnv(dir) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!['PATH', 'LOCALAPPDATA', 'APPDATA', 'CODEX_HOME'].includes(key.toUpperCase())) env[key] = value;
  }
  // `APPDATA` leads to the npm prefix, a location of the resolver.
  return { ...env, PATH: dir, Path: dir, LOCALAPPDATA: dir, APPDATA: dir, CODEX_HOME: dir };
}

const NOT_FOUND = process.platform === 'win32' ? 'codex not found on the search path or in the app program folder' : 'codex locations are measured on Windows only';

test('selftest codex: a missing tool is skipped with its reason, exit code 13, never green', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-test-blind-'));
  try {
    const run = spawnSync(process.execPath, [SELFTEST, 'codex'], { env: blindEnv(dir), encoding: 'utf8', timeout: 60000 });
    assert.equal(run.status, RESULT_STATES.skipped, run.stderr);
    assert.ok(run.stdout.includes(`resolve: skipped - ${NOT_FOUND}`), run.stdout);
    assert.ok(run.stdout.trimEnd().endsWith(`result: skipped (13) - ${NOT_FOUND}`), run.stdout);
    assert.ok(!run.stdout.includes('approved'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('selftest: the usage line names the three tools, a second argument or another tool is a usage error', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-test-blind-'));
  try {
    //`vibe` is a tool of the script; a name no tool carries stands in its place.
    for (const args of [[], ['no-such-tool'], ['codex', 'extra'], ['claude', 'codex'], ['constructor'], ['toString']]) {
      const run = spawnSync(process.execPath, [SELFTEST, ...args], { env: blindEnv(dir), encoding: 'utf8', timeout: 60000 });
      assert.equal(run.status, 2, args.join(' '));
      assert.equal(run.stdout.trimEnd(), 'usage: node scripts/selftest.mjs claude|codex|vibe', run.stdout);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
