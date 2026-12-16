'use strict';
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

class ChatError extends Error {}
const maxReply = 6000;
const maxBytes = 2 * 1024 * 1024;

function apiConfig(raw, previous) {
  let url;
  try { url = new URL(String(raw?.url || '').trim()); }
  catch { throw new ChatError('请填写完整的接口地址。'); }
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) ||
      url.username || url.password || url.search || url.hash || url.href.length > 1024) {
    throw new ChatError('请使用不含密钥和查询参数的 HTTPS 地址。本机接口可用 HTTP。');
  }
  const root = url.pathname.replace(/\/+$/, '') || '/v1';
  url.pathname = root.endsWith('/chat/completions') ? root : root + '/chat/completions';
  const model = typeof raw.model === 'string' ? raw.model.trim() : '';
  if (!model || model.length > 150 || /[\r\n]/.test(model)) throw new ChatError('请填写正确的模型名称。');
  // Never forward a previously entered secret to a different endpoint.
  const key = (typeof raw.key === 'string' ? raw.key.trim() : '') ||
    (previous?.url === url.href ? previous.key : '');
  if ((!key && !local) || /[^\x21-\x7e]/.test(key) || key.length > 2048) throw new ChatError('请填写有效的 API 密钥。');
  return { url: url.href, model, key, stream: raw.stream !== false };
}

function apiError(status) {
  if ([401, 403].includes(status)) return '密钥无效或模型未授权，请检查接口设置。';
  if ([402, 429].includes(status)) return '请求限流或额度不足，请稍后再试。';
  if (status === 404) return '接口或模型不存在，请检查地址和模型名。';
  if (status >= 500) return '服务暂时不可用，请稍后再试。';
  return '接口拒绝了请求（HTTP ' + status + '），请检查模型和流式设置。';
}

function content(data) {
  const choice = data?.choices?.[0];
  if (data?.error) throw new ChatError('接口返回错误，请检查配置或额度。');
  if (choice?.finish_reason === 'content_filter') throw new ChatError('服务未返回可显示的内容。');
  const message = choice?.delta ?? choice?.message;
  if (message?.tool_calls || message?.function_call || choice?.finish_reason === 'tool_calls') {
    throw new ChatError('聊天仅支持文字，没有执行工具请求。');
  }
  return typeof message?.content === 'string' ? message.content : '';
}

async function requestApi(config, messages, signal, receive, send = fetch) {
  if (!config) throw new ChatError('请先配置纯文字 API。');
  const headers = { 'Content-Type': 'application/json' };
  if (config.key) headers.Authorization = 'Bearer ' + config.key;
  const res = await send(config.url, {
    method: 'POST', redirect: 'error', credentials: 'omit', signal, headers,
    body: JSON.stringify({ model: config.model, messages, stream: config.stream }),
  });
  if (!res.ok) {
    await res.body?.cancel();
    throw new ChatError(apiError(res.status));
  }
  const sse = res.headers.get('content-type')?.includes('text/event-stream');
  let buffer = '', bytes = 0, finished = false;
  const decoder = new TextDecoder();
  function parse(line) {
    if (!line.startsWith('data:')) return;
    const value = line.slice(5).trim();
    if (!value) return;
    if (value === '[DONE]') { finished = true; return; }
    const data = JSON.parse(value);
    const text = content(data);
    if (text) receive(text);
    if (data.choices?.[0]?.finish_reason) finished = true;
  }
  if (!res.body) throw new ChatError('接口没有返回正文。');
  for await (const chunk of res.body) {
    if (signal.aborted) return;
    bytes += chunk.byteLength;
    if (bytes > maxBytes) throw new ChatError('回复过长，请换个简短的问题。');
    buffer += decoder.decode(chunk, { stream: true });
    if (!sse) continue;
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      parse(line);
      if (finished) return;
    }
  }
  buffer += decoder.decode();
  if (!sse) receive(content(JSON.parse(buffer)));
  else {
    parse(buffer);
    if (!finished) throw new ChatError('回复中断，请重试。');
  }
}

function cliSpec(provider, messages) {
  const prompt = messages.length === 1 ? messages[0].content : messages.map(m => ({ system: '对话设定', user: '用户', assistant: '桌宠' })[m.role] + '：' + m.content).join('\n');
  if (provider === 'agy') {
    const deny = ['command', 'read_file', 'write_file', 'read_url', 'execute_url', 'mcp'].map(k => k + '(*)');
    return {
      args: ['--input-format', 'stream-json', '--output-format', 'stream-json',
        '--print-timeout', '85s', '--mode', 'plan', '--disable-slash-commands',
        '--settings', JSON.stringify({ toolPermission: 'strict', permissions: { deny } })],
      input: JSON.stringify({ event: 'user', message: { content: prompt } }) + '\n',
    };
  }
  if (provider !== 'codex') throw new ChatError('请选择聊天来源。');
  const disabled = ['shell_tool', 'unified_exec', 'apps', 'plugins', 'hooks', 'browser_use', 'computer_use',
    'view_image', 'multi_agent', 'multi_agent_v2', 'goals', 'image_generation', 'memories', 'remote_plugin',
    'in_app_browser', 'code_mode', 'sleep_tool'];
  return {
    args: ['exec', '--ignore-user-config', '--skip-git-repo-check', '--ephemeral', '--sandbox', 'read-only',
      '--json', '--color', 'never', '-c', 'approval_policy="never"', '-c', 'project_doc_max_bytes=0',
      '-c', 'web_search="disabled"', '-c', 'history.persistence="none"', '--enable', 'skip_host_skill_discovery',
      ...disabled.flatMap(flag => ['--disable', flag]), '-'],
    input: prompt,
  };
}

function cliError(text) {
  if (/quota|429|rate.limit|insufficient|usage.limit|resource.exhausted/i.test(text)) return '助手额度不足或限流，请稍后重试。';
  if (/401|403|login|log in|sign in|authenticat|unauthorized|credential/i.test(text)) return '请先在终端登录这个助手，再重试。';
  if (/timeout|timed out|connect|network|fetch|dns/i.test(text)) return '助手连接失败，请检查网络。';
  return '助手没有完成回复，请检查登录、版本与网络。';
}

function parseCli(provider, output) {
  let text = '', error = '', done = false;
  for (const line of output.split('\n')) {
    if (!line.startsWith('{')) continue;
    let event;
    try { event = JSON.parse(line); } catch { continue; }
    if (provider === 'codex') {
      if (event.type === 'item.completed' && event.item?.type === 'agent_message') text = event.item.text;
      if (event.type === 'turn.completed') done = true;
      if (event.type === 'turn.failed' || event.type === 'error') error = event.error?.message || event.message || 'failed';
    } else if (event.event === 'result') {
      if (event.result?.status === 'SUCCESS') { done = true; text = event.result.response; }
      else error = line;
    }
  }
  if (!done || typeof text !== 'string' || !text.trim()) throw new ChatError(cliError(error || output));
  return text;
}

async function requestCli(provider, messages, signal, receive) {
  const spec = cliSpec(provider, messages);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pet-chat-'));
  const binary = path.join(os.homedir(), '.local', 'bin', provider);
  // Do not inherit the pet's desktop control sockets, API keys or debug flags.
  const env = { ASUMI_PET_CHAT: '1' };
  for (const key of ['HOME', 'PATH', 'LANG', 'USER', 'SHELL', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME',
    'CODEX_HOME', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'DBUS_SESSION_BUS_ADDRESS', 'SystemRoot', 'USERPROFILE', 'APPDATA']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  try {
    const output = await new Promise((resolve, reject) => {
      const child = spawn(fs.existsSync(binary) ? binary : provider, spec.args, {
        shell: false, windowsHide: true, cwd: dir, env, detached: process.platform !== 'win32',
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let stdout = '', stderr = '', tooLarge = false;
      function stop() {
        try {
          if (child.pid && process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL');
          else child.kill('SIGKILL');
        } catch { /* already exited */ }
      }
      child.once('error', () => reject(new ChatError('未能启动助手，请检查本机安装。')));
      child.stdin.on('error', () => {});
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', chunk => {
        if (stdout.length + chunk.length > maxBytes) { tooLarge = true; stop(); }
        else stdout += chunk;
      });
      child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-4096); });
      child.once('close', code => {
        signal.removeEventListener('abort', stop);
        if (tooLarge) reject(new ChatError('助手输出过长，已停止。'));
        else if (code !== 0) reject(new ChatError(cliError(stderr + stdout)));
        else resolve(stdout);
      });
      signal.addEventListener('abort', stop, { once: true });
      if (signal.aborted) stop();
      else child.stdin.end(spec.input);
    });
    if (!signal.aborted) receive(parseCli(provider, output));
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

class ChatSession {
  constructor(emit, transport = requestCli, timeout = 90000) {
    this.emit = emit;
    this.transport = transport;
    this.timeout = timeout;
    this.history = [];
  }

  clear() {
    this.cancel();
    this.history = [];
  }

  cancel(reason = '已停止') {
    const job = this.job;
    if (!job) return;
    this.job = null;
    clearTimeout(job.timer);
    job.controller.abort();
    this.emit({ type: 'cancel', text: reason });
  }

  async send({ provider, text, context, privateTurn }, character, config, systemPrompt) {
    if (this.job || typeof text !== 'string' || !text.trim() || text.length > 2000) return;
    const controller = new AbortController();
    const job = this.job = { provider, controller, timer: setTimeout(() => this.cancel('等待超时，请重试。'), this.timeout) };
    const current = { role: 'user', content: text.trim() };
    const messages = [{ role: 'system', content: systemPrompt || '你是桌宠' + character +
      '，正在与用户轻松聊天。用自然、温柔、简短的中文直接回应，不写舞台说明。仅用纯文字回答，禁止调用任何工具、读写文件、执行任务或命令。' },
      ...(context && this.provider === provider ? this.history : []), current];
    this.emit({ type: 'start', text: current.content });
    let answer = '';
    const receive = part => {
      if (this.job !== job || !part) return;
      if (typeof part !== 'string' || answer.length + part.length > maxReply) throw new ChatError('回复过长，请要求简短回答。');
      answer += part;
      this.emit({ type: 'delta', text: part });
    };
    try {
      if (provider === 'api') await requestApi(config, messages, controller.signal, receive);
      else await this.transport(provider, messages, controller.signal, receive);
      if (this.job !== job) return;
      if (!answer.trim()) throw new ChatError('没有收到文字回复，请检查模型与接口格式。');
      // The assistant can echo attached notes. Keep that entire turn out of
      // optional automatic history, even when the user enabled context.
      const previous = this.provider === provider ? this.history : [];
      this.history = privateTurn ? previous : [...previous, current, { role: 'assistant', content: answer }].slice(-12);
      this.provider = provider;
      this.emit({ type: 'done', text: answer });
    } catch (err) {
      if (this.job !== job) return;
      controller.abort();
      this.emit({ type: 'error', text: err instanceof ChatError ? err.message :
        err instanceof SyntaxError ? '返回格式不兼容，请检查接口地址。' : '连接失败，请检查网络和接口地址。' });
    } finally {
      clearTimeout(job.timer);
      if (this.job === job) this.job = null;
    }
  }
}

module.exports = { ChatSession, ChatError, apiConfig, requestApi, cliSpec, parseCli, requestCli };
