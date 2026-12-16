#!/usr/bin/env node
// Only the local, opt-in desktop-pet protocol. No Vite dependency or file/audio tools.
import net from 'node:net';
import fs from 'node:fs';
import readline from 'node:readline';
import bridge from '../electron/petAgent.cjs';

function tool(name, description, key, choices) {
  return { name, description, inputSchema: { type: 'object', additionalProperties: false,
    properties: key ? { [key]: { type: 'string', enum: choices } } : {}, required: key ? [key] : [] } };
}
const tools = [
  tool('avatar_get_capabilities', '查询桌宠可用动作、状态和是否忙碌'),
  { name: 'avatar_show_message', description: '在桌宠旁显示一条工作进度或简短回复。只发送适合在桌面公开显示的文字，最多 160 字。',
    inputSchema: { type: 'object', properties: { text: { type: 'string', minLength: 1, maxLength: 160 } },
      required: ['text'], additionalProperties: false } },
  tool('avatar_perform', '播放一次预设动作，等待完成。nod 点头、tilt 歪头、celebrate 庆祝', 'action', bridge.actions),
  tool('avatar_set_state', '设置桌宠状态，完成任务后请恢复 idle', 'state', bridge.states),
  tool('avatar_interrupt', '停止当前助手控制的动作并恢复待机'),
];
let session;
let nextId = 0;
const offline = '请启动独立版桌宠，并在桌宠设置的隐私页开启「工作联动」。';
function connect() {
  if (session && !session.socket.destroyed) return session;
  const { port, token } = JSON.parse(fs.readFileSync(bridge.sessionFile, 'utf8'));
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !/^[0-9a-f]{64}$/.test(token)) throw Error();
  const socket = net.createConnection(port, '127.0.0.1');
  const calls = new Map();
  socket.on('error', () => socket.destroy());
  socket.on('close', () => {
    for (const finish of calls.values()) finish({ error: offline });
    calls.clear();
  });
  const lines = readline.createInterface({ input: socket });
  lines.on('error', () => socket.destroy());
  lines.on('line', line => {
    try {
      const { id, ...data } = JSON.parse(line);
      calls.get(id)?.(data);
    } catch { socket.destroy(); }
  });
  return session = { socket, calls, token };
}
function call(name, args) {
  if (!bridge.command(name, args)) return { error: '不支持的指令或参数' };
  const { socket, calls, token } = connect();
  const id = ++nextId;
  return new Promise(resolve => {
    const timer = setTimeout(() => socket.destroy(), 5000);
    calls.set(id, data => { clearTimeout(timer); calls.delete(id); resolve(data); });
    socket.write(JSON.stringify({ token, id, name, args }) + '\n');
  });
}
function write(message) { process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n'); }
async function handle({ id, method, params }) {
  if (id == null) {
    if (method === 'notifications/cancelled') session?.socket.destroy();
    return;
  }
  let result;
  if (method === 'initialize') {
    result = { protocolVersion: params?.protocolVersion ?? '2024-11-05', capabilities: { tools: {} },
      serverInfo: { name: 'asumi-pet', version: '1.0.0' } };
  } else if (method === 'tools/list') result = { tools };
  else if (method === 'ping') result = {};
  else if (method === 'tools/call') {
    let value;
    try { value = await call(params.name, params.arguments); }
    catch { value = { error: offline }; }
    result = { isError: !!value.error, content: [{ type: 'text', text: value.error || JSON.stringify(value) }] };
  } else return write({ id, error: { code: -32601, message: 'Method not found' } });
  write({ id, result });
}
const input = readline.createInterface({ input: process.stdin });
input.on('line', line => {
  try { void handle(JSON.parse(line)).catch(() => write({ id: null, error: { code: -32600, message: 'Invalid request' } })); }
  catch { write({ id: null, error: { code: -32700, message: 'Parse error' } }); }
});
input.on('close', () => session?.socket.destroy());
