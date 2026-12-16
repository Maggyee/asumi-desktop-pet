import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import prefs from '../electron/petPreferences.cjs';
import bridge from '../electron/petAgent.cjs';
import { AgentDriverEngine } from '../src/engine/agentDriver.ts';
import { createDefaultParams } from '../src/types/live2d.ts';

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pet-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('preferences survive restart, reject invalid values and omit device and agent activation', t => {
  const dir = temp(t);
  const store = prefs.preferenceStore(dir);
  store.save({ eyeSensitivity: 1.6, powerSave: true, smoothing: 4, autoLids: 'true',
    petBlinkThreshold: -1, agent: true, webcamActive: true, audioActive: true, cameraLabel: 'private' });
  store.flush();
  assert.deepEqual(prefs.preferenceStore(dir).load(), { ...prefs.defaults, eyeSensitivity: 1.6,
    powerSave: true, smoothing: 0.9, petBlinkThreshold: 0.12 });
  const file = path.join(dir, 'pet-preferences.json');
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /private|webcam|agent|audio/);
  fs.writeFileSync(file, 'broken');
  assert.deepEqual(store.load(), prefs.defaults);
});

test('standalone action validation accepts preset names only', () => {
  for (const args of [{ action: 'nod', speech: {} }, { action: 'path' }, { keyframes: [] },
    { action: 'nod', record: {} }, [], null]) assert.equal(bridge.command('avatar_perform', args), null);
  assert.equal(bridge.command('avatar_set_state', { state: 'speaking' }), null);
  assert.equal(bridge.command('avatar_toggle_props'), null);
  assert.equal(bridge.command('avatar_perform', { action: 'nod' }).kind, 'perform');
});

test('agent preserves face and mouth when body-only animation is required', () => {
  const engine = new AgentDriverEngine({ role: 'pet' });
  engine.runPetCommand({ kind: 'state', requestId: '1', state: 'thinking' });
  const face = { ...createDefaultParams(), ParamAngleX: 14, ParamEyeBallY: 0.37, ParamMouthOpenY: 0.6 };
  engine.samplePet(face, 0.05, false);
  assert.notEqual(face.ParamBodyAngleX, 0);
  assert.equal(face.ParamAngleX, 14);
  assert.equal(face.ParamEyeBallY, 0.37);
  assert.equal(face.ParamMouthOpenY, 0.6);
  engine.runPetCommand({ kind: 'stop' });
  for (let i = 0; i < 10; i++) engine.samplePet(createDefaultParams(), 0.05, true);
  assert.equal(engine.isActive(), false);
  engine.dispose();
});

test('local session enforces single ownership, ignores stale results and rotates credentials', {timeout: 6000}, async t => {
  const file = path.join(temp(t), 'session.json');
  const sent = [];
  let visible = true;
  async function launch() {
    const server = bridge.startAgent({ file, send: cmd => sent.push(cmd), available: () => visible,
      onError: () => assert.fail('unexpected listen failure') });
    t.after(() => server.close());
    for (let i = 0; i < 100 && !fs.existsSync(file); i++) await delay(10);
    if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    return { server, ...JSON.parse(fs.readFileSync(file)) };
  }
  const { server, port, token } = await launch();
  const open = (port, token) => {
    const socket = net.createConnection(port, '127.0.0.1');
    t.after(() => socket.destroy());
    const input = createInterface({ input: socket })[Symbol.asyncIterator]();
    let id = 0;
    return {
      socket,
      async call(name, args = {}) {
        socket.write(JSON.stringify({ id: ++id, name: 'avatar_' + name, args, token }) + '\n');
        const { value } = await input.next();
        return value && JSON.parse(value);
      },
    };
  };
  const a = open(port, token), b = open(port, token);
  const first = a.call('perform', { action: 'nod' });
  for (let i = 0; i < 50 && !sent.length; i++) await delay(10);
  assert.ok((await b.call('set_state', { state: 'working' })).error);
  const second = a.call('perform', { action: 'celebrate' });
  assert.equal((await first).status, 'interrupted');
  server.complete(sent[0].requestId, 'done');
  assert.equal((await b.call('get_capabilities')).busy, true);
  const cancel = a.call('interrupt');
  assert.equal((await second).status, 'interrupted');
  assert.equal((await cancel).status, 'stopped');
  assert.equal((await b.call('get_capabilities')).busy, false);
  const run = async () => {
    const before = sent.length;
    const owner = a.call('perform', { action: 'nod' });
    for (let i = 0; i < 50 && sent.length === before; i++) await delay(10);
    assert.equal(sent.at(-1).action, 'nod');
    const queued = b.call('perform', { action: 'tilt' });
    await delay(35);
    assert.equal(sent.length, before + 1);
    return { owner, queued, id: sent.at(-1).requestId };
  };
  const both = await run();
  server.complete(both.id, 'done');
  assert.equal((await both.owner).status, 'done');
  assert.equal(sent.at(-1).action, 'tilt');
  server.complete(sent.at(-1).requestId, 'done');
  assert.equal((await both.queued).status, 'done');
  const cancelled = await run();
  const stopWaiting = b.call('interrupt');
  assert.equal((await cancelled.queued).status, 'interrupted');
  assert.equal((await stopWaiting).status, 'stopped');
  server.complete(cancelled.id, 'done');
  assert.equal((await cancelled.owner).status, 'done');
  const expired = await run();
  assert.equal((await expired.queued).status, 'interrupted');
  server.complete(expired.id, 'done');
  assert.equal((await expired.owner).status, 'done');
  assert.equal(sent.at(-1).action, 'nod');
  const hidden = await run();
  visible = false;
  server.complete(hidden.id, 'done');
  assert.equal((await hidden.owner).status, 'done');
  assert.equal((await hidden.queued).status, 'interrupted');
  assert.ok((await a.call('perform', { action: 'nod' })).error);
  const closed = once(a.socket, 'close');
  server.close();
  await closed;
  assert.equal(fs.existsSync(file), false);
  const next = await launch();
  assert.notEqual(next.token, token);
  assert.equal(await open(next.port, token).call('get_capabilities'), undefined);
});
