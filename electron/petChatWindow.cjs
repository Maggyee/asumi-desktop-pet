'use strict';
const { related, selectedMemory } = require('./petRecall.cjs');
const { persona } = require('./petMemory.cjs');
const { quickPosition } = require('./petQuick.cjs');
const { BrowserWindow, ipcMain, screen } = require('electron');
const path = require('node:path');
const { ChatSession, apiConfig, ChatError } = require('./petChat.cjs');

function createChatWindow({ character, pose, canTalk, onChange, local, petBounds, reposition, memory, panelArguments, begin, end, openMemory, onTune }) {
  let win, config, position, assistant = false, compact = false, quickRequest = false;

  let opening, playing = false;
  function stopTune() {
    if (playing) onTune(0);
    playing = false;
  }
  const small = [388, 140], large = [436, 622];
  function move() {
    position = true;
    const pet = petBounds?.();
    if (pet && !process.env.NIRI_SOCKET) {
      const area = screen.getDisplayMatching(pet).workArea;
      const {x, y} = quickPosition({ ...pet, w: pet.width, h: pet.height }, area, ...win.getSize());
      win.setPosition(x, y);
    }
    reposition?.();
  }
  function mode(next) {
    if (!win || compact === next) return;
    compact = next;
    const size = compact ? small : large;
    win.setMinimumSize(1, 1);
    win.setMaximumSize(...(compact ? small : [4096, 4096]));
    win.setSize(...size);
    win.setMinimumSize(...(compact ? small : [398, 530]));
    send({ type: 'mode', compact });
    move();
  }
  function send(event) {
    if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send('chat:event', event);
  }
  const session = new ChatSession(event => {
    send(event);
    if (event.type === 'start') pose('thinking');
    if (event.type === 'done') {
      const show = compact && quickRequest && win?.isVisible() && canTalk();
      const short = event.text.trim().replace(/\s+/g, ' ');
      const long = [...short].length > 58 || event.text.split('\n').length > 3;
      if (show && long) mode(false);
      const gesture = /辛苦|难过|歇一|休息|抱抱|别急|没关系/.test(short) ? 'comfort' :
        /太棒|恭喜|加油|做到了|好耶|好呀/.test(short) ? 'cheer' : 'nod';
      pose('reply', show && !long ? short : '', gesture);
    }
    if (['cancel', 'error'].includes(event.type)) pose('idle');
  });
  function status() {
    const info = character();
    send({ type: 'status', opening, compact, assistant, name: info.id === 'asumi' ? '锦明日海' : info.name || '桌宠', id: info.id,
      config: config && { url: config.url, model: config.model, stream: config.stream, keyed: !!config.key } });
  }
  function setAssistant(enabled) {
    assistant = !!enabled;
    if (!assistant && session.job && session.job.provider !== 'api') session.cancel();
    status();
    onChange();
  }
  function reset(keepDraft = false) {
    session.clear();
    opening = begin();
    send({ type: 'clear', keepDraft, opening });
    pose('idle');
  }
  function close() {
    session.clear();
    if (win && !win.isDestroyed()) win.destroy();
  }
  ipcMain.on('chat:command', (event, action, data) => {
    if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) return;
    if (action === 'ready') {
      opening = begin();
      return status();
    }
    if (action === 'tune') {
      if (!data) return stopTune();
      if (!compact && canTalk() && (data === 0.235 || data === 0.37)) {
        playing = true;
        onTune(data);
      }
      return;
    }
    if (action === 'memory-settings') {
      return openMemory(typeof data === 'string' && [...data].length <= 80 && !/[\r\n]/.test(data) ? data : '');
    }
    if (action === 'preview' && !compact && !session.job && typeof data === 'string' && data.length <= 2000) {
      const book = memory();
      return send({ type: 'preview', ...book, matches: related(book.notes, data) });
    }
    if (action === 'mode' && typeof data === 'boolean') return mode(data);
    if (action === 'local' && !session.job && typeof data === 'string' && data.trim() && data.length <= 2000) {
      if (!canTalk()) return send({ type: 'local', hint: '请先退出全屏免打扰再聊天。' });
      const reply = local(data.trim());
      if (!reply) return send({ type: 'local', hint: '这句我还没听懂。草稿留着，切换到 AI 后可以再发。' });
      if (compact && ([...reply.text].length > 58 || reply.tune)) mode(false);
      pose('reply', compact ? reply.text : '', reply.gesture);
      return send({ type: 'local', input: data.trim(), text: reply.text, choices: reply.choices, tune: reply.tune });
    }
    if (action === 'stop') return session.cancel();
    if (action === 'clear') return reset(data === true);
    if (action === 'assistant' && typeof data === 'boolean') return setAssistant(data);
    if (session.job) return;
    if (action === 'forget') {
      config = null;
      reset();
      return status();
    }
    if (action === 'configure') {
      try {
        const next = apiConfig(data, config);
        if (next.url !== config?.url || next.model !== config?.model || next.key !== config?.key) reset(!config);
        config = next;
        status();
        send({ type: 'configured' });
      } catch (err) {
        send({ type: 'invalid', text: err instanceof ChatError ? err.message : '接口设置有误。' });
      }
    } else if (action === 'send') {
      if (!canTalk()) return send({ type: 'error', text: '桌宠暂时不可用，请先退出全屏或显示桌宠。' });
      if (!data || typeof data.text !== 'string' || !data.text.trim() || data.text.length > 2000) return;
      if (data.provider !== 'api' && !(assistant && ['codex', 'agy'].includes(data.provider))) {
        return send({ type: 'error', text: '请先开启助手聊天。' });
      }
      quickRequest = compact;
      const info = character();
      const selected = !compact && data.selection ? selectedMemory(memory(), data.selection) : undefined;
      if (data.selection && !selected) {
        return send({ type: 'error', text: '记忆已变更，请重新选择。本条未发送。' });
      }
      const profile = persona(info.id, info.name, selected);
      void session.send({ ...data, privateTurn: !!selected }, info.name || '明日海', config, profile);
    }
  });

  function open(quick = false) {
    if (win) {
      if (quick && win.isVisible()) return close();
      mode(quick);
      win.show(); win.focus();
      if (compact) move();
      send({ type: 'focus' });
      return;
    }
    compact = quick;
    const [width, height] = compact ? small : large;
    win = new BrowserWindow({
      show: false, title: '桌宠对话', width, height, frame: false, transparent: true,
      backgroundColor: '#00000000', hasShadow: false, skipTaskbar: true,
      minWidth: compact ? width : 398, minHeight: compact ? height : 530,
      ...(compact ? { maxWidth: width, maxHeight: height } : {}),
      autoHideMenuBar: true, webPreferences: {
        additionalArguments: panelArguments?.() || [],
        preload: path.join(__dirname, 'pet-chat.cjs'), sandbox: true, contextIsolation: true,
        nodeIntegration: false, spellcheck: false, partition: 'pet-chat',
      },
    });
    win.webContents.session.setPermissionCheckHandler(() => false);
    win.webContents.session.setPermissionRequestHandler((_wc, _perm, done) => done(false));
    win.webContents.on('will-navigate', event => event.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('did-start-loading', () => session.clear());
    win.webContents.on('render-process-gone', () => { stopTune(); session.clear(); });
    win.once('ready-to-show', () => { win?.show(); win?.focus(); if (win) move(); });
    win.on('closed', () => {
      win = null;
      opening = null;
      stopTune();
      end();
      position = false;
      session.clear();
      pose('idle');
    });
    void win.loadFile(path.join(__dirname, 'pet-chat.html'));
  }
  return {
    open, close, status, setAssistant,
    memoryChanged() { send({ type: 'memory-changed' }); },
    get window() { return win; },
    moved() { position = false; },
    cancel: () => session.cancel(),
    get busy() { return !!session.job; },
    get enabled() { return assistant; },
    place(callback) { if (position && win?.isVisible() && callback(compact)) position = false; },
  };
}
module.exports = { createChatWindow };
