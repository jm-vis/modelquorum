// `modelquorum ask --handoff` checks the Vibe call as before a start,
// writes one envelope below the working folder and starts nothing. No model tool is ever started.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RESULT_STATES } from '../protocol/contract.mjs';
import { ASK_USAGE, ENVELOPE_FIELDS, HANDOFF_FOLDER, HANDOFF_MAX_TIMEOUT_MS, handoffRootRefusal, runAsk } from '../scripts/ask.mjs';
import { askArguments, checkEnvelope } from '../tools/codex/hooks/posttool-vibe-handoff-run.mjs';
import { guestStartCounter } from '../tools/vibe/run.mjs';
import { validRequest } from './helpers.mjs';

const ON_WINDOWS = process.platform === 'win32';
const MODEL = 'model-under-test';
const LINE = /^handoff: \.modelquorum-handoff\/(handoff-[0-9a-f]{24})\/envelope\.json$/;

/** A working folder with a root `ws` below it (with `a.txt`) and a request folder outside both. */
function makeRig() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-handoff-'));
  const cwd = path.join(base, 'work');
  const root = path.join(cwd, 'ws');
  const files = path.join(base, 'files');
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(files);
  fs.writeFileSync(path.join(root, 'a.txt'), 'a');
  fs.writeFileSync(path.join(base, 'secret.txt'), 's');
  let n = 0;
  return {
    base,
    cwd,
    root,
    request(content) {
      n += 1;
      const file = path.join(files, `request-${n}.json`);
      fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
      return file;
    },
    handoffFolder: () => path.join(cwd, HANDOFF_FOLDER),
    /** Every entry below the handoff folder, relative, sorted. */
    listing() {
      const folder = path.join(cwd, HANDOFF_FOLDER);
      if (!fs.existsSync(folder)) return [];
      const out = [];
      for (const name of fs.readdirSync(folder)) {
        out.push(name);
        const inner = path.join(folder, name);
        if (fs.statSync(inner).isDirectory()) for (const file of fs.readdirSync(inner)) out.push(`${name}/${file}`);
      }
      return out.sort();
    },
    cleanup: () => fs.rmSync(base, { recursive: true, force: true }),
  };
}

const vibeRequest = (over = {}) => validRequest({ tool: 'vibe', ...over });

/** A source of random bytes that gives the listed hex texts in turn (each 24 digits). */
const randomSequence = (...hex) => {
  let i = 0;
  return () => Buffer.from(hex[Math.min(i++, hex.length - 1)], 'hex');
};

/** `ask` with `--handoff` in this process; a call path that is reached fails the test. */
async function handoff(args, { cwd, platform = 'win32', randomBytes, handoffWrite, checkVibe } = {}) {
  const lines = [];
  const reached = { count: 0 };
  const fail = async () => {
    reached.count += 1;
    throw new Error('no call path may be reached with --handoff');
  };
  const guests = guestStartCounter.count;
  const exit = await runAsk({
    args: [...args, '--handoff'],
    callPaths: { claude: fail, codex: fail, vibe: fail },
    env: {},
    print: (line) => lines.push(line),
    printError: (line) => lines.push(`stderr: ${line}`),
    cwd,
    platform,
    ...(randomBytes ? { randomBytes } : {}),
    ...(handoffWrite ? { handoffWrite } : {}),
    ...(checkVibe ? { checkVibe } : {}),
  });
  assert.equal(reached.count, 0, 'no call path reached');
  assert.equal(guestStartCounter.count - guests, 0, 'no guest start');
  return { exit, lines, last: lines[lines.length - 1] };
}

function assertUsage(result, option, reason) {
  assert.equal(result.exit, 2, result.lines.join('\n'));
  assert.deepEqual(result.lines, [ASK_USAGE, `usage error: ${option}: ${reason}`]);
}

async function withRig(fn) {
  const rig = makeRig();
  try {
    await fn(rig);
  } finally {
    rig.cleanup();
  }
}

test('the good case writes one envelope and prints exactly the handoff line', () =>
  withRig(async (rig) => {
    const requestText = JSON.stringify(vibeRequest());
    const r = await handoff(['--request', rig.request(requestText), '--root', rig.root, '--model', MODEL], { cwd: rig.cwd });
    assert.equal(r.exit, 0, r.lines.join('\n'));
    assert.equal(r.lines.length, 1);
    const match = LINE.exec(r.lines[0]);
    assert.ok(match !== null, r.lines[0]);
    assert.deepEqual(rig.listing(), [match[1], `${match[1]}/envelope.json`]);
    const envelope = JSON.parse(fs.readFileSync(path.join(rig.handoffFolder(), match[1], 'envelope.json'), 'utf8'));
    assert.deepEqual(Object.keys(envelope), ['format_version', 'request_base64', 'root', 'model', 'max_turns', 'timeout_ms', 'origin']);
    assert.equal(envelope.format_version, 2);
    // no origin in the environment of this call: the record of unknown, without host
    assert.deepEqual(envelope.origin, { state: 'unknown', tool: null, session_id: null, source: null, host_label: null });
    assert.equal(Buffer.from(envelope.request_base64, 'base64').toString('utf8'), requestText);
    assert.equal(envelope.root, rig.root);
    assert.equal(envelope.model, MODEL);
    assert.equal(envelope.max_turns, 20);
    assert.equal(envelope.timeout_ms, HANDOFF_MAX_TIMEOUT_MS);
  }));

test('without --model the envelope names the default model zai-glm-5-3-flash, and the host command of the hook passes it as --model', () =>
  withRig(async (rig) => {
    const r = await handoff(['--request', rig.request(vibeRequest()), '--root', rig.root], { cwd: rig.cwd });
    assert.equal(r.exit, 0, r.lines.join('\n'));
    const id = LINE.exec(r.lines[0])[1];
    const bytes = fs.readFileSync(path.join(rig.handoffFolder(), id, 'envelope.json'));
    assert.equal(JSON.parse(bytes.toString('utf8')).model, 'zai-glm-5-3-flash');
    const checked = checkEnvelope(bytes, rig.cwd);
    assert.equal(checked.ok, true, JSON.stringify(checked));
    const args = askArguments({ entry: 'entry.mjs', requestFile: 'request.json', root: checked.root, answerFile: 'answer.md', model: checked.model, thinking: checked.thinking, maxTurns: checked.maxTurns, timeoutMs: checked.timeoutMs });
    assert.equal(args[args.indexOf('--model') + 1], 'zai-glm-5-3-flash');
  }));

test('--thinking, --max-turns and --timeout-ms 540000 go into the envelope', () =>
  withRig(async (rig) => {
    const r = await handoff(['--request', rig.request(vibeRequest()), '--root', rig.root, '--model', MODEL, '--thinking', 'high', '--max-turns', '7', '--timeout-ms', '540000'], { cwd: rig.cwd });
    assert.equal(r.exit, 0, r.lines.join('\n'));
    const id = LINE.exec(r.lines[0])[1];
    const envelope = JSON.parse(fs.readFileSync(path.join(rig.handoffFolder(), id, 'envelope.json'), 'utf8'));
    assert.deepEqual(Object.keys(envelope), ENVELOPE_FIELDS);
    assert.equal(envelope.thinking, 'high');
    assert.equal(envelope.max_turns, 7);
    assert.equal(envelope.timeout_ms, 540000);
  }));

test('outside Windows --handoff is a usage error and writes nothing', () =>
  withRig(async (rig) => {
    const r = await handoff(['--request', rig.request(vibeRequest()), '--root', rig.root, '--model', MODEL], { cwd: rig.cwd, platform: 'linux' });
    assertUsage(r, '--handoff', 'only on Windows');
    assert.equal(fs.existsSync(rig.handoffFolder()), false);
  }));

test('--handoff for another guest is a usage error', () =>
  withRig(async (rig) => {
    for (const tool of ['claude', 'codex']) {
      const r = await handoff(['--request', rig.request(validRequest({ tool })), '--root', rig.root, '--model', MODEL], { cwd: rig.cwd });
      assertUsage(r, '--handoff', 'only for tool vibe');
    }
    assert.equal(fs.existsSync(rig.handoffFolder()), false);
  }));

for (const [option, extra] of [['--session', ['--session', 'abc']], ['--json', ['--json']], ['--answer', ['--answer', 'x.md']], ['--log', ['--log', 'x.log']], ['--origin-record', ['--origin-record', '{"state":"unknown","tool":null,"session_id":null,"source":null,"host_label":null}']]]) {
  test(`--handoff with ${option} is a usage error before anything is written`, () =>
    withRig(async (rig) => {
      const r = await handoff(['--request', rig.request(vibeRequest()), '--root', rig.root, '--model', MODEL, ...extra], { cwd: rig.cwd });
      assertUsage(r, option, 'not with --handoff');
      assert.equal(fs.existsSync(rig.handoffFolder()), false);
    }));
}

test('--handoff with a plain_question request for vibe is a usage error: no check of the call, no envelope, no guest start', () =>
  withRig(async (rig) => {
    const checks = { count: 0 };
    const checkVibe = () => {
      checks.count += 1;
      return { ok: true };
    };
    const r = await handoff(['--request', rig.request(vibeRequest({ type: 'plain_question', paths: [] })), '--root', rig.root, '--model', MODEL], { cwd: rig.cwd, checkVibe });
    assertUsage(r, '--handoff', 'not available for plain_question');
    assert.equal(checks.count, 0, 'the call is not checked');
    assert.equal(fs.existsSync(rig.handoffFolder()), false);
    // the same call with a second_opinion request writes its envelope
    const control = await handoff(['--request', rig.request(vibeRequest({ type: 'second_opinion', paths: [] })), '--root', rig.root, '--model', MODEL], { cwd: rig.cwd });
    assert.equal(control.exit, 0, control.lines.join('\n'));
    assert.ok(LINE.test(control.lines[0]));
  }));

test('--timeout-ms above 540000 is a usage error', () =>
  withRig(async (rig) => {
    const r = await handoff(['--request', rig.request(vibeRequest()), '--root', rig.root, '--model', MODEL, '--timeout-ms', '540001'], { cwd: rig.cwd });
    assertUsage(r, '--timeout-ms', 'at most 540000 with --handoff');
    assert.equal(fs.existsSync(rig.handoffFolder()), false);
  }));

test('an unknown request field is refused by the block check, no envelope', () =>
  withRig(async (rig) => {
    const r = await handoff(['--request', rig.request({ ...vibeRequest(), extra: 1 }), '--root', rig.root, '--model', MODEL], { cwd: rig.cwd });
    assert.equal(r.exit, RESULT_STATES.error);
    assert.equal(r.lines.length, 1);
    assert.ok(r.last.startsWith('result: error (12) - request refused: '), r.last);
    assert.deepEqual(rig.listing(), []);
  }));

test('a read path outside the root is refused by the block check, no envelope', () =>
  withRig(async (rig) => {
    const r = await handoff(['--request', rig.request(vibeRequest({ paths: ['../../secret.txt'] })), '--root', rig.root, '--model', MODEL], { cwd: rig.cwd });
    assert.equal(r.exit, RESULT_STATES.error);
    assert.ok(r.last.startsWith('result: error (12) - request refused: paths'), r.last);
    assert.deepEqual(rig.listing(), []);
  }));

test('a root with a project configuration of Vibe is refused, no envelope', () =>
  withRig(async (rig) => {
    fs.mkdirSync(path.join(rig.root, '.vibe'));
    const r = await handoff(['--request', rig.request(vibeRequest()), '--root', rig.root, '--model', MODEL], { cwd: rig.cwd });
    assert.equal(r.exit, RESULT_STATES.error);
    assert.ok(r.last.includes('project configuration of Vibe'), r.last);
    assert.deepEqual(rig.listing(), []);
  }));

test('the root equal to the working folder is a usage error', () =>
  withRig(async (rig) => {
    const r = await handoff(['--request', rig.request(vibeRequest()), '--root', rig.cwd, '--model', MODEL], { cwd: rig.cwd });
    assertUsage(r, '--root', 'must not be the working folder');
  }));

test('a root that contains the handoff folder (above the working folder) is a usage error', () =>
  withRig(async (rig) => {
    const r = await handoff(['--request', rig.request(vibeRequest()), '--root', path.dirname(rig.cwd), '--model', MODEL], { cwd: rig.cwd });
    assertUsage(r, '--root', 'must lie below the working folder');
    // the rule on its own: a root that contains the handoff folder is refused in either reading
    assert.notEqual(handoffRootRefusal(rig.cwd, path.dirname(rig.cwd)), null);
    assert.notEqual(handoffRootRefusal(rig.cwd, rig.cwd), null);
  }));

test('a root in the handoff folder is a usage error', () =>
  withRig(async (rig) => {
    const inside = path.join(rig.handoffFolder(), 'review');
    fs.mkdirSync(inside, { recursive: true });
    const r = await handoff(['--request', rig.request(vibeRequest()), '--root', inside, '--model', MODEL], { cwd: rig.cwd });
    assertUsage(r, '--root', 'must not lie in the handoff folder');
  }));

test('a root below .MODELQUORUM-HANDOFF counts as the handoff folder on Windows', { skip: ON_WINDOWS ? false : 'Windows path rule' }, () =>
  withRig(async (rig) => {
    const upper = path.join(rig.cwd, '.MODELQUORUM-HANDOFF', 'review');
    fs.mkdirSync(upper, { recursive: true });
    const r = await handoff(['--request', rig.request(vibeRequest()), '--root', upper, '--model', MODEL], { cwd: rig.cwd });
    assertUsage(r, '--root', 'must not lie in the handoff folder');
    assert.equal(handoffRootRefusal(rig.cwd, upper.replaceAll('\\', '/')), 'must not lie in the handoff folder');
  }));

test('a failed write leaves no .tmp file and no folder of this handoff', () =>
  withRig(async (rig) => {
    const r = await handoff(['--request', rig.request(vibeRequest()), '--root', rig.root, '--model', MODEL], { cwd: rig.cwd, handoffWrite: () => 0 });
    assert.equal(r.exit, RESULT_STATES.error);
    assert.equal(r.last, 'result: error (12) - envelope could not be written');
    assert.deepEqual(rig.listing(), []);
  }));

test('an existing folder of the same id gives a new random part', () =>
  withRig(async (rig) => {
    const first = 'a'.repeat(24);
    const second = 'b'.repeat(24);
    fs.mkdirSync(path.join(rig.handoffFolder(), `handoff-${first}`), { recursive: true });
    const r = await handoff(['--request', rig.request(vibeRequest()), '--root', rig.root, '--model', MODEL], { cwd: rig.cwd, randomBytes: randomSequence(first, second) });
    assert.equal(r.exit, 0, r.lines.join('\n'));
    assert.equal(r.lines[0], `handoff: .modelquorum-handoff/handoff-${second}/envelope.json`);
    assert.deepEqual(rig.listing(), [`handoff-${first}`, `handoff-${second}`, `handoff-${second}/envelope.json`]);
  }));
