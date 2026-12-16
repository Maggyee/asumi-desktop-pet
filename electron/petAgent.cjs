'use strict';
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomBytes, randomUUID } = require('node:crypto');

const actions = ['nod', 'tilt', 'celebrate'];
const states = ['idle', 'thinking', 'working', 'listening', 'error'];
// MCP clients can filter XDG_RUNTIME_DIR from the child environment.
const runDir = process.platform === 'linux' ? '/run/user/' + process.getuid() : null;
const sessionFile = path.join(process.env.XDG_RUNTIME_DIR ||
  (runDir && fs.existsSync(runDir) ? runDir : path.join(os.homedir(), '.cache')),
  'asumi-desktop-pet', 'session.json');

function command(name, args = {}) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return null;
  const keys = Object.keys(args);
  if (!keys.length && name === 'avatar_get_capabilities') return { kind: 'capabilities' };
  if (!keys.length && name === 'avatar_interrupt') return { kind: 'stop' };
  if (keys.length === 1 && name === 'avatar_show_message' && typeof args.text === 'string' &&
      args.text.trim() && args.text.length <= 160) {
    return { kind: 'message', text: args.text.trim().replace(/\s+/g, ' ') };
  }
  if (keys.length === 1 && name === 'avatar_perform' && actions.includes(args.action)) {
    return { kind: 'perform', action: args.action };
  }
  if (keys.length === 1 && name === 'avatar_set_state' && states.includes(args.state)) {
    return { kind: 'state', state: args.state };
  }
  return null;
}

// Only short preset clips may wait for another client's clip to finish.
// One slot and a 1.2s wait leave room for the 3.5s lease within MCP's 5s timeout.
// A fresh session file is published only after listen succeeds.
function startAgent({ send, available, onError, onWork, file = sessionFile }) {
  let owner, pending, lease, queued, closed = false;
  const token = randomBytes(32).toString('hex');
  const clients = new Set();
  function reply(client, id, data) {
    if (!client.destroyed) client.write(JSON.stringify({ id, ...data }) + '\n');
  }
  function release() {
    clearTimeout(lease);
    if (pending) reply(owner, pending.id, { status: 'interrupted' });
    if (owner) send({ kind: 'stop' });
    owner = pending = null;
  }
  function cancelQueued() {
    if (!queued) return;
    clearTimeout(queued.timer);
    reply(queued.client, queued.id, { status: 'interrupted' });
    queued = null;
  }
  function stop() {
    cancelQueued();
    release();
  }
  function start(client, id, cmd) {
    owner = client;
    const requestId = randomUUID();
    pending = { id, requestId, kind: cmd.kind, state: cmd.state };
    lease = setTimeout(stop, 3500);
    send({ ...cmd, requestId });
  }
  function next() {
    if (!queued) return;
    const { client, id, cmd, timer } = queued;
    if (closed || client.destroyed || !available()) return cancelQueued();
    clearTimeout(timer);
    queued = null;
    start(client, id, cmd);
  }
  function complete(requestId, status) {
    if (!pending || pending.requestId !== requestId || !['done', 'state', 'interrupted'].includes(status)) return;
    reply(owner, pending.id, { status });
    const hold = status === 'state' && pending.state !== 'idle';
    pending = null;
    clearTimeout(lease);
    if (hold) lease = setTimeout(stop, 60000);
    else {
      owner = null;
      if (status === 'done') next();
      else cancelQueued();
    }
  }
  function handle(client, msg) {
    if (closed || msg?.token !== token || !Number.isSafeInteger(msg.id)) return client.destroy();
    client.setTimeout(0);
    const { id } = msg;
    if (msg.name === 'work_event' && onWork) {
      const accepted = onWork(msg.args);
      return reply(client, id, { status: accepted ? 'received' : 'ignored' });
    }
    const cmd = command(msg.name, msg.args);
    if (!cmd) return reply(client, id, { error: '不支持的指令或参数' });
    if (cmd.kind === 'capabilities') return reply(client, id, { actions, states, busy: !!owner, available: available() });
    if (owner && owner !== client) {
      if (cmd.kind === 'stop' && queued?.client === client) {
        cancelQueued();
        return reply(client, id, { status: 'stopped' });
      }
      if (cmd.kind === 'perform' && pending?.kind === 'perform' && !queued && available()) {
        queued = { client, id, cmd, timer: setTimeout(cancelQueued, 1200) };
        return;
      }
      return reply(client, id, { error: '另一位助手正在控制动作' });
    }
    if (cmd.kind === 'stop') {
      release();
      send({ kind: 'dismiss' });
      next();
      return reply(client, id, { status: 'stopped' });
    }
    if (!available()) return reply(client, id, { error: '桌宠隐藏、拖动中或尚未就绪' });
    if (cmd.kind === 'message') {
      send(cmd);
      return reply(client, id, { status: 'displayed' });
    }
    release();
    if (cmd.kind !== 'perform') cancelQueued();
    start(client, id, cmd);
  }
  const server = net.createServer(client => {
    clients.add(client);
    client.setEncoding('utf8');
    client.setTimeout(2000, () => client.destroy());
    client.on('error', () => client.destroy());
    client.on('close', () => {
      clients.delete(client);
      if (queued?.client === client) cancelQueued();
      if (owner === client) {
        release();
        next();
      }
    });
    let buffer = '';
    client.on('data', chunk => {
      buffer += chunk;
      if (buffer.length > 16384) return client.destroy();
      let end;
      while ((end = buffer.indexOf('\n')) >= 0 && !client.destroyed) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        try { handle(client, JSON.parse(line)); }
        catch { client.destroy(); }
      }
    });
  });
  server.maxConnections = 12;
  function close() {
    if (closed) return;
    closed = true;
    stop();
    for (const client of clients) client.destroy();
    if (server.listening) server.close();
    try {
      if (JSON.parse(fs.readFileSync(file, 'utf8')).token === token) fs.unlinkSync(file);
    } catch { /* No published session. */ }
  }
  function fail() {
    if (closed) return;
    close();
    onError();
  }
  server.on('error', fail);
  server.listen(0, '127.0.0.1', () => {
    if (closed) return server.close();
    try {
      fs.mkdirSync(path.dirname(file), { mode: 0o700, recursive: true });
      const tmp = file + '.' + randomUUID();
      fs.writeFileSync(tmp, JSON.stringify({ port: server.address().port, token }), { mode: 0o600, flag: 'wx' });
      fs.renameSync(tmp, file);
    } catch { fail(); }
  });
  return { close, complete, stop };
}

module.exports = { startAgent, command, actions, states, sessionFile };
