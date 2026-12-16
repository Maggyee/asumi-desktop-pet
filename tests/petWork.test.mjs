import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import work from '../electron/petWork.cjs';
import prefs from '../electron/petPreferences.cjs';
import { WorkMotion } from '../src/engine/petCompanion.ts';
import { createDefaultParams } from '../src/types/live2d.ts';

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pet-link-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('work link persists both ways without persisting credentials or assistant chat', t => {
  const dir = temp(t);
  const store = prefs.preferenceStore(dir);
  assert.equal(store.load().workLink, false);
  for (const workLink of [true, false]) {
    store.save({ workLink, token: 'secret', assistant: true, webcamActive: true, audioActive: true });
    store.flush();
    assert.equal(prefs.preferenceStore(dir).load().workLink, workLink);
    assert.doesNotMatch(fs.readFileSync(path.join(dir, 'pet-preferences.json'), 'utf8'), /secret|assistant|webcam|audio/);
  }
  assert.equal(prefs.preferences({ workLink: 'true' }).workLink, false);
});

function fixture() {
  const frames = [];
  const tracker = new work.WorkTracker(frame => frames.push(frame));
  const send = (event, now, source = 'codex', key = '0123456789abcdef') => tracker.event({ source, key, event }, now);
  return { tracker, frames, send, last: () => frames.at(-1) };
}

test('automatic work validates metadata, avoids duplicate updates and times out stale jobs', () => {
  const { tracker, frames, send, last } = fixture();
  assert.equal(send('tool', 1, 'constructor'), false);
  assert.equal(send('tool', 1, 'codex', 'sensitive text'), false);
  assert.equal(send('other', 1), false);
  assert.equal(frames.length, 0);
  send('think', 100);
  send('think', 110);
  assert.equal(frames.length, 1);
  send('tool', 120);
  send('after', 135);
  assert.equal(last().phase, 'working');
  tracker.tick(1400);
  assert.equal(last().phase, 'thinking');
  tracker.tick(601000);
  assert.equal(last().phase, 'idle');
  assert.equal(tracker.jobs.size, 0);
});

test('approval takes priority across assistants and finishing restores the other job', () => {
  const { tracker, send, last } = fixture();
  send('tool', 10);
  send('approval', 20);
  send('think', 30, 'agy');
  assert.equal(last().phase, 'waiting');
  assert.equal(last().text, 'Codex  🔵 等你确认\nAGY  🟣 正在思考');
  send('after', 50);
  send('stop', 60);
  assert.equal(last().phase, 'thinking');
  assert.equal(last().text, 'Codex  ✓ 本轮结束\nAGY  🟣 正在思考');
  tracker.tick(4500);
  assert.match(last().text, /AGY.*思考/);
  send('background', 4510, 'agy');
  assert.equal(last().phase, 'background');
  send('error', 4520, 'agy');
  assert.equal(last().phase, 'error');
  tracker.clear();
  assert.equal(last().text, '');
});

test('two concurrent turns of the same assistant are independent', () => {
  const { tracker, send, last } = fixture();
  send('think', 0);
  send('tool', 1, 'codex', '123456789abcdef0');
  assert.equal(last().text, 'Codex · 正在处理 · 2 项');
  send('interrupt', 2);
  assert.equal(last().phase, 'working');
  tracker.tick(5000);
  assert.equal(last().phase, 'working');
  tracker.clear();
  tracker.tick(6000);
  assert.equal(last().phase, 'idle');
});

test('both assistants have stable rows and only the last completion triggers celebration', () => {
  const { tracker, frames, send, last } = fixture();
  send('think', 0, 'agy');
  send('tool', 10);
  assert.equal(last().text, 'Codex  🔵 正在处理\nAGY  🟣 正在思考');
  const count = frames.length;
  send('think', 20, 'agy');
  send('after', 30);
  send('think', 35, 'agy');
  assert.equal(frames.length, count);
  send('background', 40, 'agy');
  send('stop', 50);
  assert.equal(last().phase, 'background');
  assert.equal(last().text, 'Codex  ✓ 本轮结束\nAGY  🟣 后台任务进行中');
  send('stop', 80, 'agy');
  assert.equal(last().text, 'Codex  ✓ 本轮结束\nAGY  ✓ 本轮结束');
  assert.equal(frames.filter(frame => frame.phase === 'done').length, 1);
  tracker.tick(4400);
  assert.equal(last().phase, 'idle');
});

test('approval outranks errors and concurrent work, notifications expire independently', () => {
  const { tracker, send, last } = fixture();
  send('approval', 0, 'agy');
  send('approval', 10);
  assert.equal(last().text, 'Codex  🔵 等你确认\nAGY  🟣 等你确认');
  send('error', 15, 'agy');
  assert.equal(last().phase, 'waiting');
  assert.match(last().text, /AGY  🟣 需要检查/);
  send('tool', 20);
  assert.equal(last().phase, 'error');
  tracker.tick(4400);
  assert.equal(last().phase, 'working');
  send('stop', 6800);
  assert.match(last().text, /用时 7 秒，调用工具 1 次/);
  send('think', 6900, 'agy');
  assert.equal(last().text, 'AGY · 正在思考');
});

test('no false celebration when an error expires or the other job times out', () => {
  const { tracker, send, last } = fixture();
  send('think', 0);
  send('think', 1, 'agy');
  send('error', 100);
  send('stop', 4000, 'agy');
  assert.equal(last().phase, 'error');
  tracker.tick(4500);
  assert.notEqual(last().phase, 'done');
  send('think', 5500);
  send('think', 600000, 'agy');
  tracker.tick(606000);
  assert.equal(last().text, 'AGY · 正在思考');
  send('stop', 607000, 'agy');
  assert.notEqual(last().phase, 'done');
  send('think', 608000);
  send('stop', 610000);
  assert.equal(last().phase, 'done');
});

test('wave and stretch protect active head, eyelid and microphone inputs', () => {
  const motion = new WorkMotion();
  const base = createDefaultParams();
  for (const phase of ['waiting', 'working', 'done', 'error']) {
    const p = { ...base };
    motion.apply(p, phase, 0.2, false, false, true);
    for (const k of ['ParamAngleY', 'ParamAngleZ', 'ParamEyeLOpen', 'ParamEyeROpen', 'ParamMouthForm', 'ParamMouthOpenY']) {
      assert.equal(p[k], base[k]);
    }
    if (phase === 'waiting') assert.ok(p.ParamArmR > base.ParamArmR);
  }
  const p = { ...base };
  for (let i = 0; i < 1960; i++) motion.apply(i === 1959 ? p : { ...base }, 'working', 0.05, true, true, true);
  assert.ok(p.ParamMouthOpenY > 0.4 && p.ParamArmR > 0.5);
  assert.equal(p.ParamEyeLOpen, base.ParamEyeLOpen);
});

test('install and remove event hooks preserve other handlers and avoid duplicate registration',
  { skip: process.platform !== 'linux' || !fs.existsSync('/usr/bin/python3') }, t => {
    const dir = temp(t);
    const codex = path.join(dir, '.codex/hooks.json');
    const agy = path.join(dir, '.gemini/config/hooks.json');
    const other = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'existing' }] }] } };
    fs.mkdirSync(path.dirname(codex), { recursive: true });
    fs.writeFileSync(codex, JSON.stringify(other));
    function setup(...args) {
      const out = spawnSync('/usr/bin/python3', ['-I', 'scripts/setup-pet-hooks.py', 'both', ...args], { env: { HOME: dir } });
      assert.equal(out.status, 0, out.stderr.toString());
    }
    setup();
    setup();
    assert.equal(JSON.parse(fs.readFileSync(codex)).hooks.Stop.length, 2);
    assert.equal(JSON.parse(fs.readFileSync(agy))['asumi-pet'].PreInvocation.length, 1);
    setup('--remove');
    assert.deepEqual(JSON.parse(fs.readFileSync(codex)), other);
    assert.deepEqual(JSON.parse(fs.readFileSync(agy)), {});
  });

test('AGY PreToolUse defers to normal permissions and only anonymous status reaches the pet',
  { skip: process.platform !== 'linux' || !fs.existsSync('/usr/bin/python3') }, async t => {
    const { exec } = await import('node:child_process');
    const { once } = await import('node:events');
    const { startAgent } = await import('../electron/petAgent.cjs');
    const dir = temp(t);
    const env = { HOME: dir, XDG_RUNTIME_DIR: dir };
    const setup = spawnSync('/usr/bin/python3', ['-I', 'scripts/setup-pet-hooks.py', 'agy'], { env });
    assert.equal(setup.status, 0, setup.stderr.toString());
    const hooks = JSON.parse(fs.readFileSync(path.join(dir, '.gemini/config/hooks.json')))['asumi-pet'];
    const run = async (name, fields = {}) => {
      const handler = hooks[name][0];
      const { command } = handler.hooks?.[0] ?? handler;
      const child = exec(command, { env, timeout: 2000 });
      let output = '', errors = '';
      child.stdout.on('data', data => { output += data; });
      child.stderr.on('data', data => { errors += data; });
      child.stdin.end(JSON.stringify({ hookEventName: name, conversationId: 'test-conversation', lastUserInput: 'private', ...fields }));
      const [code] = await once(child, 'close');
      assert.equal(code, 0, errors);
      assert.equal(errors, '');
      assert.deepEqual(JSON.parse(output), name === 'PreToolUse' ? { decision: 'allow' } : {});
    };
    await run('PreInvocation'); // offline
    await run('PreToolUse', { toolCall: { name: 'read_file', args: { TargetFile: 'private' } } });
    const file = path.join(dir, 'asumi-desktop-pet/session.json');
    const events = [];
    const agent = startAgent({ file, onWork: data => { events.push(data); return true; }, onError: assert.fail });
    t.after(() => agent.close());
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(fs.existsSync(file));
    await run('PreInvocation');
    await run('PreToolUse', { toolName: 'call_mcp_tool', toolInput: { ServerName: 'asumi-pet' } });
    await run('PreToolUse', { toolCall: { name: 'call_mcp_tool', args: { ServerName: 'asumi-pet' } } });
    await run('PreToolUse', { toolCall: { name: 'read_file', args: { TargetFile: 'private' } } });
    await run('PostToolUse', { toolCall: { name: 'read_file' }, result: 'private' });
    await run('PreToolUse', { toolCall: { name: 'update_focus' } });
    await run('PostToolUse', { toolCall: { name: 'update_focus' } });
    await run('Stop', { fullyIdle: false });
    await run('Stop', { fullyIdle: true });
    await run('Stop', { terminationReason: 'USER_CANCELED' });
    await run('Stop', { terminationReason: 'ERROR' });
    const key = events[0]?.key;
    assert.match(key, /^[0-9a-f]{16}$/);
    assert.deepEqual(events, ['think', 'tool', 'after', 'tool', 'after', 'background', 'stop', 'interrupt', 'error']
      .map(event => ({ source: 'agy', event, key })));
  });
