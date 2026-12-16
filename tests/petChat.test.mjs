import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import chat from '../electron/petChat.cjs';
import agent from '../electron/petAgent.cjs';
import { ChatMotion } from '../src/engine/petCompanion.ts';
import { createDefaultParams } from '../src/types/live2d.ts';

const base = { url: 'https://example.invalid/v1/', model: 'test', key: 'dummy' };

test('API secrets can only be reused at the same endpoint', () => {
  const config = chat.apiConfig(base);
  assert.equal(config.url, 'https://example.invalid/v1/chat/completions');
  assert.equal(chat.apiConfig({ ...config, key: '' }, config).key, base.key);
  for (const url of ['https://elsewhere.invalid', 'https://example.invalid/proxy', 'https://example.invalid:8443/v1']) {
    assert.throws(() => chat.apiConfig({ url, model: 'new' }, config), /密钥/);
  }
  for (const url of ['file:///tmp', 'https://user:pass@example.invalid', 'http://example.invalid', base.url + '?key=a']) {
    assert.throws(() => chat.apiConfig({ ...base, url }));
  }
  assert.equal(chat.apiConfig({ url: 'http://127.0.0.1:1188', model: 'test' }, config).key, '');
});

const messages = [{ role: 'user', content: '早上好' }];
const signal = new AbortController().signal;
function stream(text) {
  const bytes = new TextEncoder().encode(text);
  return new Response(new ReadableStream({
    start(c) {
      for (const byte of bytes) c.enqueue(Uint8Array.of(byte));
      c.close();
    },
  }), { headers: { 'Content-Type': 'text/event-stream' } });
}

test('text API sends only text chat fields and decodes fragmented UTF-8', async () => {
  const parts = [];
  await chat.requestApi(chat.apiConfig(base), messages, signal, x => parts.push(x), async (_, opts) => {
    assert.equal(opts.redirect, 'error');
    assert.equal(opts.credentials, 'omit');
    assert.deepEqual(JSON.parse(opts.body), { model: base.model, stream: true, messages });
    assert.equal(opts.headers.Authorization, 'Bearer dummy');
    const chunk = content => 'data: ' + JSON.stringify({choices:[{delta:{content}}]}) + '\r\n\r\n';
    return stream(chunk('早') + chunk('安！') + 'data: [DONE]');
  });
  assert.deepEqual(parts, ['早', '安！']);
});

test('JSON responses, tool requests, interrupted streams and credential errors', async () => {
  const request = response => chat.requestApi(base, messages, signal, x => assert.equal(x, '你好'), async () => response);
  await request(Response.json({ choices: [{ message: { content: '你好' } }] }));
  await assert.rejects(request(Response.json({ choices: [{ message: { tool_calls: [{}] } }] })), /没有执行工具/);
  await assert.rejects(request(stream('data: {"choices":[]}\n')), /中断/);
  await assert.rejects(request(new Response('private server error', { status: 401 })),
    err => /密钥/.test(err.message) && !err.message.includes('private'));
});

test('CLI input stays on stdin and responses only include completed answers', () => {
  const codex = chat.cliSpec('codex', messages);
  const agy = chat.cliSpec('agy', messages);
  for (const spec of [codex, agy]) {
    assert.ok(spec.input.includes('早上好'));
    assert.ok(!spec.args.join(' ').includes('早上好'));
  }
  assert.ok(codex.args.includes('--ignore-user-config'));
  assert.ok(codex.args.includes('read-only'));
  assert.ok(agy.args.includes('--disable-slash-commands'));
  assert.ok(JSON.parse(agy.args.at(-1)).permissions.deny.includes('mcp(*)'));
  assert.throws(() => chat.cliSpec('other', messages));
  const answer = '{"type":"item.completed","item":{"type":"agent_message","text":"你好"}}';
  assert.throws(() => chat.parseCli('codex', answer));
  assert.equal(chat.parseCli('codex', answer + '\n{"type":"turn.completed"}'), '你好');
  assert.equal(chat.parseCli('agy', '{"event":"result","result":{"status":"SUCCESS","response":"收到"}}'), '收到');
  assert.throws(() => chat.parseCli('agy', '{"event":"result","result":{"status":"ERROR","message":"quota"}}'), /额度/);
});

test('history is opt-in, limited to six completed rounds and scoped to the provider', async () => {
  const calls = [];
  const session = new chat.ChatSession(() => {}, async (_, msgs, signal, receive) => {
    calls.push(msgs);
    receive('答');
  });
  const ask = (text, context, provider = 'codex') => session.send({ text, context, provider }, '宠物');
  for (let i = 0; i < 8; i++) await ask(String(i), false);
  assert.ok(calls.every(msgs => msgs.length === 2));
  await ask('继续', true);
  assert.equal(calls.at(-1).length, 14);
  assert.equal(calls.at(-1)[1].content, '2');
  await ask('新来源', true, 'agy');
  assert.equal(calls.at(-1).length, 2);
  session.clear();
  await ask('清空后', true, 'agy');
  assert.equal(calls.at(-1).length, 2);
});

test('cancellation aborts the transport and suppresses stale events during a new turn', async () => {
  const events = [], pending = [];
  const session = new chat.ChatSession(e => events.push(e), (_, msgs, signal, receive) =>
    new Promise(resolve => pending.push({ signal, finish(text) { receive(text); resolve(); } })));
  const request = () => session.send({ provider: 'agy', text: '问' }, '宠物');
  const first = request();
  await request();
  assert.equal(pending.length, 1);
  session.cancel();
  assert.ok(pending[0].signal.aborted);
  const second = request();
  pending[0].finish('过期');
  await first;
  pending[1].finish('完成');
  await second;
  assert.deepEqual(events.map(e => e.type), ['start', 'cancel', 'start', 'delta', 'done']);
  assert.equal(events.at(-1).text, '完成');
  assert.equal(session.history.length, 2);
});

test('timeout aborts the job and never stores a partial turn', async () => {
  const events = [];
  const session = new chat.ChatSession(e => events.push(e), async () => delay(30), 5);
  await session.send({ provider: 'codex', text: '等待' }, '宠物');
  assert.match(events.at(-1).text, /超时/);
  assert.equal(session.job, null);
  assert.deepEqual(session.history, []);
});

test('work messages accept a single bounded text field only', () => {
  const show = args => agent.command('avatar_show_message', args);
  assert.deepEqual(show({ text: ' 正在\n检查 ' }), { kind: 'message', text: '正在 检查' });
  for (const bad of [{ text: ' ' }, { text: 'x'.repeat(161) }, { text: 'x', command: 'open' }]) {
    assert.equal(show(bad), null);
  }
});

test('chat poses preserve camera tracking, eyelids and active microphone', () => {
  const pose = new ChatMotion();
  const base = createDefaultParams();
  const p = { ...base };
  pose.apply(p, 'thinking', 1, 0.25, false, false);
  assert.notEqual(p.ParamBodyAngleZ, base.ParamBodyAngleZ);
  assert.deepEqual({ ...p, ParamBodyAngleZ: base.ParamBodyAngleZ }, base);
  pose.apply(p, 'reply', 2, 0.25, true, false);
  assert.ok(p.ParamCheek > base.ParamCheek);
  for (const key of ['ParamEyeLOpen', 'ParamEyeROpen', 'ParamMouthForm', 'ParamMouthOpenY']) {
    assert.equal(p[key], base[key]);
  }
});
