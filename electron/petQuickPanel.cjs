'use strict';

const path = require('node:path');
const { quickPosition } = require('./petQuick.cjs');

const outfits = { asumi: '冬装', asumi_school: '校服', shiki: '雪景四季' };
const sources = ['codex', 'agy'];
const title = '桌宠快捷操作';

function panelState(state, quick, work, enabled) {
  const { phase, seconds, paused, hold } = state.companion;
  const available = id => state.characters.find(c => c.id === id);
  const drink = quick.waterReminder();
  return {
    current: state.characterId, full: state.fullBody,
    framing: !!available(state.characterId)?.supportsFullBody,
    outfits: Object.entries(outfits).filter(([id]) => available(id)),
    phase, seconds, paused, hold, minutes: state.focusMinutes,
    water: drink ? Math.max(1, Math.ceil((drink.at - quick.now()) / 1000)) : 0,
    limit: !drink && quick.reminders.length >= 8,
    attention: state.workAttention, enabled,
    tasks: enabled ? work.dashboard(performance.now()) : [],
  };
}

function dispatch(action, value, { state, quick, work, preference, timer, select, enable, lock, settings }) {
  const { phase, paused, hold } = state.companion;
  switch (action) {
    case 'character':
      if (typeof value === 'string' && Object.hasOwn(outfits, value) &&
          state.characters.some(c => c.id === value) && value !== state.characterId) select(value);
      break;
    case 'full':
      if (typeof value === 'boolean' && state.characters.some(c => c.id === state.characterId && c.supportsFullBody))
        preference({ fullBody: value });
      break;
    case 'duration':
      if (phase === 'idle' && [15, 25, 45].includes(value)) preference({ focusMinutes: value });
      break;
    case 'start':
      if (!hold && phase === 'idle') timer('start');
      break;
    case 'pause':
    case 'resume':
      if (!hold && phase !== 'idle' && paused === (action === 'resume')) timer(action);
      break;
    case 'stop':
      if (phase !== 'idle') timer('stop');
      break;
    case 'water':
      if (typeof value === 'boolean') quick.setWaterReminder(value);
      break;
    case 'attention':
      if (typeof value === 'boolean') preference({ workAttention: value });
      break;
    case 'watch':
    case 'unwatch':
      if (sources.includes(value)) work.watch(value, action === 'watch');
      break;
    case 'read':
      if (sources.includes(value)) work.read(value);
      break;
    case 'enable':
      enable(true);
      break;
    case 'lock':
      lock?.(true);
      break;
    case 'settings':
      settings?.();
      break;
  }
}

function createQuickPanel(deps) {
  const { BrowserWindow, ipcMain, screen } = require('electron');
  let panel, place, last;
  function refresh(force = false) {
    if (!panel || panel.isDestroyed()) return;
    const snapshot = panelState(deps.state, deps.quick, deps.work, deps.enabled());
    const height = Math.min(snapshot.enabled ? 386 : 330, screen.getPrimaryDisplay().workArea.height - 24);
    if (panel.getSize()[1] !== height) panel.setSize(panel.getSize()[0], height);
    const signature = JSON.stringify(snapshot);
    if (!force && signature === last) return;
    last = signature;
    panel.webContents.send('quick:state', snapshot);
  }
  ipcMain.on('quick:action', (event, action, value) => {
    if (!panel || event.sender !== panel.webContents || event.senderFrame !== event.sender.mainFrame) return;
    if (action !== 'ready') dispatch(action, value, deps);
    if (action === 'lock' || action === 'settings') return panel?.close();
    refresh(true);
  });
  function toggle() {
    if (panel) return panel.close();
    const area = screen.getPrimaryDisplay().workArea;
    const width = Math.min(386, area.width - 12), height = Math.min(deps.enabled() ? 386 : 330, area.height - 24);
    const pet = deps.bounds();
    const position = pet && quickPosition({ ...pet, w: pet.width, h: pet.height }, area, width, height);
    const current = panel = new BrowserWindow({
      title, width, height, ...position, frame: false, transparent: true, backgroundColor: '#00000000',
      resizable: false, autoHideMenuBar: true, hasShadow: false, show: false, skipTaskbar: true,
      alwaysOnTop: true, webPreferences: {
        sandbox: true, contextIsolation: true, nodeIntegration: false, partition: 'pet-quick',
        additionalArguments: deps.panelArguments(), preload: path.join(__dirname, 'pet-quick.cjs'),
      },
    });
    current.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    current.webContents.on('will-navigate', event => event.preventDefault());
    current.once('ready-to-show', () => {
      if (current.isDestroyed()) return;
      place = true;
      current.show();
      current.focus();
      deps.reposition();
    });
    current.once('closed', () => { panel = last = null; place = false; deps.onToggle?.(); });
    void current.loadFile(path.join(__dirname, 'pet-quick.html'));
  }
  return {
    toggle, refresh, get window() { return panel; },
    close() { panel?.close(); },
    moved() { place = false; },
    place(move) { if (panel && place && move(title)) place = false; },
  };
}

module.exports = { createQuickPanel, panelState, dispatch, title };
