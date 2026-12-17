'use strict';

const { app, BrowserWindow, Menu, Tray, clipboard, ipcMain, nativeImage, powerMonitor, screen, session } = require('electron');
const net = require('node:net');
const { execFileSync } = require('node:child_process');
const niriBounds = require('./petNiriBounds.cjs');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const {
  getDefaultBounds,
  scaleBoundsFromBottomCenter,
  scaleBoundsFromTopLeft,
  validateBoundsOnDisplays,
} = require('./petBounds.cjs');
const {
  createPlatformInput,
  resolveLockedPassthroughState,
  shouldForwardLockedMouseEvents,
} = require('./petInput.cjs');
const { Companion, bondStore, coversDisplay, badgeAnchor, choices } = require('./petCompanion.cjs');
const { createPlayback } = require('./petPlayback.cjs');
const { Moments } = require('./petMoments.cjs');
const { category } = require('./petRecall.cjs');
const { PetMemory } = require('./petMemory.cjs');
const { QuickCompanion, quickPosition } = require('./petQuick.cjs');
const { createQuickPanel, title: quickTitle } = require('./petQuickPanel.cjs');
const { createChatWindow } = require('./petChatWindow.cjs');
const { startAgent } = require('./petAgent.cjs');
const { WorkTracker } = require('./petWork.cjs');
const { defaults, limits, preferences, preferenceStore } = require('./petPreferences.cjs');
const { createLayer } = require('./petLayer.cjs');
const { petMenuTemplate } = require('./petMenu.cjs');
const { whenTrayReady } = require('./petTray.cjs');
const { createCameraFrameRate } = require('./cameraFrameRate.cjs');
const { createWaylandEvdevCursorWatcher } = require('./waylandEvdevCursor.cjs');

let platformInput = null;
let win32Api = null;
let lockedForwardFallback = false;

/**
 * Strip Windows 11 DWM non-client caption bar / border / rounded-corner artifacts
 * on transparent frameless Electron windows (forces WS_POPUP + DWMNCRP_DISABLED).
 */
function applyWin32FramelessFix(targetWin, forceDwm = false) {
  if (!win32Api || !targetWin || targetWin.isDestroyed()) return;
  try {
    const hwndBuf = targetWin.getNativeWindowHandle();
    const hwnd =
      hwndBuf.length === 8 ? hwndBuf.readBigUInt64LE(0) : BigInt(hwndBuf.readUInt32LE(0));

    const GWL_STYLE = -16;
    const GWL_EXSTYLE = -20;
    const WS_POPUP = 0x80000000;
    const REMOVE_STYLE = 0x00cf0000; // WS_CAPTION | WS_SYSMENU | WS_THICKFRAME | WS_MINIMIZEBOX | WS_MAXIMIZEBOX
    const WS_EX_TOOLWINDOW = 0x00000080;
    const WS_EX_APPWINDOW = 0x00040000;
    const WS_EX_NOACTIVATE = 0x08000000;

    const curStyle = win32Api.GetWindowLongW(hwnd, GWL_STYLE) >>> 0;
    const desiredStyle = ((curStyle & ~REMOVE_STYLE) | WS_POPUP) >>> 0;
    let styleChanged = false;
    if (curStyle !== desiredStyle) {
      win32Api.SetWindowLongW(hwnd, GWL_STYLE, desiredStyle | 0);
      styleChanged = true;
    }

    const curEx = win32Api.GetWindowLongW(hwnd, GWL_EXSTYLE) >>> 0;
    const desiredEx = ((curEx & ~WS_EX_APPWINDOW) | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE) >>> 0;
    if (curEx !== desiredEx) {
      win32Api.SetWindowLongW(hwnd, GWL_EXSTYLE, desiredEx | 0);
      styleChanged = true;
    }

    if (forceDwm || styleChanged) {
      win32Api.DwmSetWindowAttribute(hwnd, 2, [1], 4); // DWMWA_NCRENDERING_POLICY = DWMNCRP_DISABLED
      win32Api.DwmSetWindowAttribute(hwnd, 33, [1], 4); // DWMWA_WINDOW_CORNER_PREFERENCE = DWMWCP_DONOTROUND
      win32Api.DwmSetWindowAttribute(hwnd, 34, [0xfffffffe], 4); // DWMWA_BORDER_COLOR = DWMWA_COLOR_NONE
      win32Api.SetWindowPos(
        hwnd,
        0n,
        0,
        0,
        0,
        0,
        0x0020 | 0x0002 | 0x0001 | 0x0004 | 0x0010 // SWP_FRAMECHANGED | NOMOVE | NOSIZE | NOZORDER | NOACTIVATE
      );
    }
  } catch {
    // Ignore Win32 interop failures on unsupported platforms
  }
}

function getArgValue(prefix, fallback = '') {
  const match = process.argv.find((arg) => arg.startsWith(prefix));
  return match ? match.slice(prefix.length) : fallback;
}

const IS_LINUX_WAYLAND = process.platform === 'linux' && Boolean(process.env.WAYLAND_DISPLAY);
// Wayland GBM may reject NV12 scanout buffers for camera frames. Keep
// WebGL and MediaPipe accelerated, but use regular video frame storage.
if (IS_LINUX_WAYLAND) app.commandLine.appendSwitch('disable-gpu-memory-buffer-video-frames');
const cameraRate = process.platform === 'linux' ? createCameraFrameRate() : null;
if (process.platform === 'linux') {
  app.setName('asumi-desktop-pet');
  if (typeof app.setDesktopName === 'function') {
    app.setDesktopName('asumi-desktop-pet.desktop');
  }
}
const STANDALONE_MODE = process.argv.includes('--standalone');
let TARGET_URL = getArgValue('--url=', 'http://127.0.0.1:5173/?mode=pet');
let ALLOWED_ORIGIN = getArgValue('--origin=', 'http://127.0.0.1:5173');
const INITIAL_CHARACTER = getArgValue('--character=', 'asumi');
let standaloneServer = null;

const STATIC_MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.wasm': 'application/wasm',
  '.task': 'application/octet-stream',
  '.m4a': 'audio/mp4',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.webmanifest': 'application/manifest+json',
};

function startStandaloneDistServer() {
  const distRoot = path.resolve(__dirname, '..', 'dist');
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      try {
        const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
        let relPath = decodeURIComponent(reqUrl.pathname).replace(/^\/+/, '');
        if (!relPath) relPath = 'index.html';
        const fullPath = path.resolve(distRoot, relPath);
        if (!fullPath.startsWith(distRoot + path.sep)) {
          res.writeHead(403);
          res.end('Forbidden');
          return;
        }
        const target = fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()
          ? fullPath
          : path.join(distRoot, 'index.html');
        const ext = path.extname(target).toLowerCase();
        res.writeHead(200, {
          'Content-Type': STATIC_MIME[ext] || 'application/octet-stream',
          'Cache-Control': 'no-cache',
        });
        fs.createReadStream(target).pipe(res);
      } catch {
        res.writeHead(500);
        res.end('Internal Error');
      }
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      standaloneServer = server;
      resolve(`http://127.0.0.1:${port}`);
    });
  });
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
  process.exit(0);
}

// Cross-platform optional FFI via koffi (Win32 user32/dwmapi, macOS CoreGraphics, Linux X11)
platformInput = createPlatformInput();
win32Api = platformInput.win32Api;
lockedForwardFallback = shouldForwardLockedMouseEvents({
  platform: process.platform,
  hasNativeControlPolling: platformInput.hasControlPolling,
});

let win = null;
let tray = null;
let cancelTraySetup;
let cursorTimer = null;
let niriPollTimer = null;
let refreshNiri;
const layer = IS_LINUX_WAYLAND && process.env.NIRI_SOCKET && STANDALONE_MODE ?
  createLayer((channel, value) => {
    if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send(channel, value);
    // If the Wayland click-through layer ever exits unexpectedly while locked, restore the interactive window.
    if (channel === 'pet:layer-ready' && value === false && trayState.clickThroughLocked &&
        trayState.visible && !isQuitting && win && !win.isDestroyed() && !win.isVisible()) {
      setClickThroughLocked(false);
    }
  }) : null;
let evdevWatcher = null;
const useNiriBounds = IS_LINUX_WAYLAND && Boolean(process.env.NIRI_SOCKET);
let niriPlacement = null;
let lastNiriBounds = null;
let niriPetBox = null;
let niriAmbientGaze = null;
let gestureTimer = null;
let saveBoundsTimer = null;
let isQuitting = false;
let currentPassthrough = true;
let currentForward = true;
let lastCtrlUnlockArmed = false;

let dragState = null;
let resizeState = null;
let contextMenuOpen = false;
let cursorOverBubble = false;
let lastLayerState = { full: false, sameSpace: true, petFocused: false };

const trayState = {
  visible: true,
  clickThroughLocked: false,
  characterId: INITIAL_CHARACTER,
  characters: [],
  webcamActive: false,
  audioActive: false,
  ...defaults,
  cameraLabel: '',
  steadyActive: false,
};
let settingsWindow;
let settingsPage;
let pendingNote;
let positionSettings = false;
let store;
let agent;
const work = new WorkTracker(action => sendMainAction(action));
let agentError = '';
let chat, quickPanel;
const quick = new QuickCompanion({ state: () => trayState, control: updateCompanion });
let speechUntil = 0;
const moments = new Moments();
let musicMeterAt = 0;
let petReady = false;
const music = STANDALONE_MODE && process.platform === 'linux' ? createPlayback(data => {
  sendMainAction({ type: 'music', ...data });
  const now = performance.now();
  if (settingsWindow && now >= musicMeterAt) {
    musicMeterAt = now + 160;
    musicMeter('playing', data);
  }
}, status => {
  musicMeter(status);
  if (!isQuitting) rebuildTrayMenu();
}) : null;
function musicState(status) {
  return status === 'off' && trayState.musicFollow ? 'paused' : status;
}
function musicMeter(status, data) {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.webContents.send('settings:music', { state: musicState(status), ...data });
  }
}
function chatPose(phase, text = '', gesture, duration) {
  if (text) speechUntil = Date.now() + (duration ?? 9500);
  if (phase === 'idle') speechUntil = 0;
  sendMainAction({ type: 'chat-pose', phase, text, gesture, duration });
}
function busyForLine(state) {
  return !!(state.hold || state.phase === 'focus' || state.notice || state.overlay ||
    performance.now() - fullscreenAt < 2400 || work.last || quickPanel?.window || chat?.window || settingsWindow ||
    Date.now() < speechUntil || dragState || resizeState || !trayState.visible || win?.webContents.isLoading());
}
function openChat(compact = false) {
  if (!chat) return;
  if (!trayState.visible) setWindowVisible(true);
  chat.open(compact);
}

let companion;
let companionTimer;
let fullscreenAt = -Infinity;
const suspended = new Set();

function updateCompanion(command, focusOverride) {
  const now = performance.now();
  const previous = trayState.companion;
  const state = companion.update(now, new Date().getHours(),
    command === 'start' && Number.isInteger(focusOverride) ? { ...trayState, focusMinutes: focusOverride } : trayState, {
    fullscreen: now - fullscreenAt < 2400,
    layerSupported: !!layer?.supported,
    hidden: !trayState.visible,
    suspended: suspended.size > 0,
  }, command);
  trayState.companion = state;
  music?.set(petReady && !isQuitting && trayState.musicFollow && !trayState.companionPaused && !state.motionPaused, trayState.musicPlayersOnly);
  if (!trayState.visible || suspended.size) {
    work.clear();
    quickPanel?.close();
  }
  work.display(state.quiet, trayState.workAttention, now);
  if (state.quiet) quickPanel?.close();
  if (!state.hold && !chat?.busy && !work.needsAttention && Date.now() >= speechUntil) {
    const due = quick.takeDue();
    if (due) {
      chatPose('reply', '到时间啦，记得' + due + '。', 'nod');
    }
  }
  // Only ask the OS for idle time when a topic is actually due.
  const interval = trayState.conversationMinutes;
  const busy = interval && (busyForLine(state) || (now >= moments.nextTopic && powerMonitor.getSystemIdleTime() > 300));
  const invitation = moments.tick(now, trayState.characterId, interval, busy, state.period, state.rounds);
  if (invitation) chatPose('reply', invitation.text, invitation.gesture, 7000);
  quickPanel?.refresh();
  if (command !== 'ready' && previous && !Object.keys(state).some(k => state[k] !== previous[k])) return;
  if (state.motionPaused && !previous?.motionPaused) {
    agent?.stop();
    chat?.cancel();
    chatPose('idle');
  }
  sendMainAction({ type: 'companion', state });
  if (settingsWindow && !settingsWindow.isDestroyed()) settingsWindow.webContents.send('settings:companion', state);
  if (state.phase !== previous?.phase || state.paused !== previous?.paused || state.hold !== previous?.hold) {
    rebuildTrayMenu();
  }
}

function setupCompanion() {
  companion = new Companion(bondStore(app.getPath('userData')), trayState.rememberBond);
  updateCompanion();
  companionTimer = setInterval(updateCompanion, 1000);
  for (const [pause, resume] of [['suspend', 'resume'], ['lock-screen', 'unlock-screen']]) {
    powerMonitor.on(pause, () => { suspended.add(pause); layer?.update(null); updateCompanion(); });
    powerMonitor.on(resume, () => { suspended.delete(pause); updateCompanion(); syncWaylandLayer(); });
  }
}

function sendPreferences() {
  sendMainAction({ type: 'preferences', values: preferences(trayState) });
}

function refreshSettings(page) {
  if (!settingsWindow || settingsWindow.isDestroyed()) return;
  const memory = quick.memory.read(trayState.characterId);
  settingsWindow.webContents.send('settings:state', {
    page, defaults, limits, choices, companion: trayState.companion,
    noteDraft: page === '记忆' && pendingNote?.id === trayState.characterId ? pendingNote.text : undefined,
    characterId: trayState.characterId, memory, memoryError: quick.memory.error,
    categories: memory.notes.map(category),
    layerSupported: !!layer?.supported,
    fullscreenSupported: IS_LINUX_WAYLAND && !!process.env.NIRI_SOCKET,
    values: { ...preferences(trayState), agent: !!agent, assistant: !!chat?.enabled },
    camera: trayState.webcamActive, mic: trayState.audioActive,
    music: music ? { state: musicState(music.state) } : null,
    canCopy: process.platform !== 'win32' && STANDALONE_MODE,
    supportsRate: !!cameraRate, standalone: STANDALONE_MODE, error: agentError,
  });
}

function openSettings(page, note) {
  settingsPage = page;
  pendingNote = note ? { id: trayState.characterId, text: note } : undefined;
  if (settingsWindow) {
    if (!settingsWindow.webContents.isLoading()) { refreshSettings(page); pendingNote = undefined; }
    settingsWindow.show();
    settingsWindow.focus();
    return;
  }
  positionSettings = Boolean(process.env.NIRI_SOCKET);
  settingsWindow = new BrowserWindow({
    frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false,
    title: '桌宠设置', show: false, width: 460, height: 642, minWidth: 430, minHeight: Math.min(600, screen.getPrimaryDisplay().workArea.height - 60),
    autoHideMenuBar: true, webPreferences: {
      additionalArguments: panelArguments(),
      preload: path.join(__dirname, 'pet-settings.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false,
    },
  });
  settingsWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  settingsWindow.webContents.on('will-navigate', event => event.preventDefault());
  settingsWindow.once('ready-to-show', () => { settingsWindow?.show(); syncWaylandLayer(); refreshNiri?.(); });
  settingsWindow.on('closed', () => {
    positionSettings = false;
    pendingNote = undefined;
    settingsWindow = null;
    syncWaylandLayer();
    store.flush();
    if (win && !win.isDestroyed()) rebuildTrayMenu();
  });
  rebuildTrayMenu();
  void settingsWindow.loadFile(path.join(__dirname, 'pet-settings.html'));
}

function changeWorkLink(enabled) {
  if (!STANDALONE_MODE) return;
  trayState.workLink = enabled;
  store.save(trayState);
  store.flush();
  setAgentEnabled(enabled);
}

function setAgentEnabled(enabled) {
  agentError = '';
  if (!enabled) {
    work.clear();
    agent?.close();
    agent = null;
    if (!chat?.busy) chatPose('idle');
  } else if (STANDALONE_MODE && !agent) {
    agent = startAgent({
      // Finish events must still clear an active job during a drag or chat.
      onWork: event => {
        if (suspended.size || !trayState.visible || !win?.isVisible() || win.webContents.isLoading()) return false;
        const accepted = work.event(event, performance.now());
        if (accepted) quickPanel?.refresh();
        return accepted;
      },
      send: command => {
        if (command.kind === 'message') chatPose('message', command.text);
        else if (command.kind === 'dismiss') {
          // An MCP interrupt dismisses manual control only. Other jobs still run.
          if (!chat?.busy) chatPose('idle');
        } else sendMainAction({ type: 'agent', command });
      },
      available: () => !chat?.busy && !suspended.size && !trayState.companion.motionPaused && trayState.visible && !!win && !win.isDestroyed() && !win.webContents.isLoading() && !dragState && !resizeState,
      onError: () => {
        agent = null;
        work.clear();
        agentError = '本机联动启动失败，请尝试重新开启';
        rebuildTrayMenu();
        refreshSettings();
      },
    });
  }
  rebuildTrayMenu();
  refreshSettings();
  quickPanel?.refresh();
}

function changePreferences(patch) {
  if (typeof patch.assistant === 'boolean') return chat?.setAssistant(patch.assistant);
  if (typeof patch.agent === 'boolean') return changeWorkLink(patch.agent);
  const prev = preferences(trayState);
  const values = preferences({ ...prev, ...patch });
  const switchFrame = useNiriBounds && values.fullBody !== prev.fullBody;
  if (switchFrame) saveFinalBounds();
  Object.assign(trayState, values);
  if (switchFrame) {
    const saved = readNiriLayout(values.fullBody);
    const next = saved ?? niriBounds.fitOnDisplay(lastNiriBounds ?? win.getBounds(), screen.getPrimaryDisplay().size);
    lastNiriBounds = saved;
    niriPlacement = niriBounds.createPlacement(next);
    if (IS_LINUX_WAYLAND && layer?.supported && trayState.clickThroughLocked && win && !win.isDestroyed()) {
      win.setSize(next.width, next.height);
      niriPetBox = { x: next.x, y: next.y, w: next.width, h: next.height };
      syncWaylandLayer();
    }
    refreshNiri?.();
  }
  if (prev.steadyCamera !== values.steadyCamera) updateCameraRate();
  if (Object.keys(values).some(k => typeof values[k] === 'boolean' && prev[k] !== values[k])) rebuildTrayMenu();
  updateCompanion();
  if (values.focusMinutes !== prev.focusMinutes) rebuildTrayMenu();
  if (prev.gameOverlay !== values.gameOverlay || prev.fullscreenQuiet !== values.fullscreenQuiet ||
      prev.powerSave !== values.powerSave) refreshNiri?.();
  store.save(values);
  sendPreferences();
  refreshSettings();
}

function getBoundsFilePath(full = trayState.fullBody) {
  return path.join(app.getPath('userData'), useNiriBounds && full ? 'pet-full-bounds.json' : 'pet-bounds.json');
}

function readNiriLayout(full) {
  try {
    const parsed = JSON.parse(fs.readFileSync(getBoundsFilePath(full), 'utf8'));
    return niriBounds.savedBounds(parsed, screen.getPrimaryDisplay().size);
  } catch { return null; }
}

function getAllWorkAreas() {
  return screen.getAllDisplays().map((d) => d.workArea);
}

function loadValidatedBounds() {
  const primaryArea = screen.getPrimaryDisplay().workArea;
  try {
    if (useNiriBounds) {
      const saved = readNiriLayout(trayState.fullBody);
      if (!saved) return getDefaultBounds(primaryArea);
      lastNiriBounds = saved;
      niriPlacement = niriBounds.createPlacement(saved);
      return { ...saved, x: Math.round(saved.x), y: Math.round(saved.y) };
    }
    const parsed = JSON.parse(fs.readFileSync(getBoundsFilePath(), 'utf8'));
    return validateBoundsOnDisplays(parsed, getAllWorkAreas(), primaryArea);
  } catch {
    return getDefaultBounds(primaryArea);
  }
}

function flushSaveBoundsNow() {
  if (saveBoundsTimer) {
    clearTimeout(saveBoundsTimer);
    saveBoundsTimer = null;
  }
  if (!win || win.isDestroyed()) return;
  try {
    const bounds = useNiriBounds ? lastNiriBounds : win.getBounds();
    if (!bounds || niriPlacement) return;
    const file = getBoundsFilePath();
    fs.writeFileSync(file + '.tmp', JSON.stringify(bounds, null, 2), { mode: 0o600 });
    fs.renameSync(file + '.tmp', file);
  } catch {
    // Ignore disk write failures on restricted paths
  }
}

function findPetWindow(windows) {
  return windows.find(w => w?.pid === process.pid && w.layout && w.title === 'Asumi Desktop Pet');
}

// Before hiding, changing framing or exiting, the last compositor poll can be
// one drag behind. Bound this final query in case niri is also exiting.
function saveFinalBounds() {
  if (useNiriBounds && !niriPlacement && win?.isVisible()) {
    try {
      const windows = JSON.parse(execFileSync('niri', ['msg', '-j', 'windows'], {
        encoding: 'utf8', timeout: 250, stdio: ['ignore', 'pipe', 'ignore'],
      }));
      lastNiriBounds = niriBounds.windowBounds(findPetWindow(windows)) || lastNiriBounds;
    } catch { /* retain the last good sample */ }
  }
  flushSaveBoundsNow();
}

function scheduleSaveBounds() {
  if (!win || win.isDestroyed()) return;
  if (saveBoundsTimer) clearTimeout(saveBoundsTimer);
  saveBoundsTimer = setTimeout(() => {
    saveBoundsTimer = null;
    flushSaveBoundsNow();
  }, 300);
}

function applyWindowShape(targetWin, boundsOverride) {
  if (!targetWin || targetWin.isDestroyed()) return;
  try {
    const b = boundsOverride || targetWin.getBounds();
    // Setting an explicit rectangular SetWindowRgn disables Win11 DWM inactive caption bar artifacts
    targetWin.setShape([{ x: 0, y: 0, width: b.width, height: b.height }]);
  } catch {
    // Ignore on platforms where setShape is unavailable
  }
}

function sendMainAction(action) {
  if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
  win.webContents.send('pet:main-action', action);
}

function stopGestureLoop(shouldSave = false) {
  if (gestureTimer) {
    clearInterval(gestureTimer);
    gestureTimer = null;
  }
  const hadGesture = Boolean(dragState || resizeState);
  dragState = null;
  resizeState = null;
  if (shouldSave && hadGesture) {
    if (useNiriBounds) refreshNiri?.();
    else scheduleSaveBounds();
  }
}

function sendNiriAction(action, onClose) {
  const socket = net.createConnection(process.env.NIRI_SOCKET);
  socket.setTimeout(200, () => socket.destroy());
  socket.on('error', () => socket.destroy());
  socket.once('data', () => socket.destroy());
  if (onClose) socket.once('close', onClose);
  socket.write(JSON.stringify({ Action: action }) + '\n');
}

function moveNiriWindow(id, dx, dy, onClose) {
  sendNiriAction({ MoveFloatingWindow: {
    id, x: { AdjustFixed: dx }, y: { AdjustFixed: dy },
  } }, onClose);
}

// niri may give both windows the same bottom-right floating rule. Move only
// once per opening, then leave the panel wherever the user puts it.
function placePanel(windows, pet, title, compact = false) {
  const panel = windows.find(w => w.pid === process.pid && w.title === title && w.is_floating);
  const xy = panel?.layout?.tile_pos_in_workspace_view;
  const size = panel?.layout?.window_size;
  if (!xy || !size) return false;
  if (compact !== (size[1] <= 160)) return false;
  const area = screen.getPrimaryDisplay().workArea;
  const target = quickPosition(pet, area, size[0], size[1]);
  moveNiriWindow(panel.id, Math.round(target.x - xy[0]), Math.round(target.y - xy[1]));
  return true;
}

function stepDragNow() {
  if (!win || win.isDestroyed() || !dragState) return;
  if (platformInput.hasLeftMousePolling && !platformInput.isLeftMousePressed()) {
    stopGestureLoop(true);
    return;
  }
  if (dragState.niriId) {
    // Wayland clients cannot position a toplevel via setBounds. Target only
    // our known pet window, and coalesce movement while niri is responding.
    const drag = dragState;
    if (drag.pending || !evdevWatcher) return;
    const cursor = evdevWatcher.getPosition();
    const dx = Math.round(cursor.x - drag.lastCursorX);
    const dy = Math.round(cursor.y - drag.lastCursorY);
    if (!dx && !dy) return;
    drag.lastCursorX += dx;
    drag.lastCursorY += dy;
    drag.pending = true;
    moveNiriWindow(drag.niriId, dx, dy, () => { drag.pending = false; });
    return;
  }
  const cursor = screen.getCursorScreenPoint();
  if (cursor.x === dragState.lastCursorX && cursor.y === dragState.lastCursorY) return;
  dragState.lastCursorX = cursor.x;
  dragState.lastCursorY = cursor.y;
  const dx = cursor.x - dragState.startCursorX;
  const dy = cursor.y - dragState.startCursorY;
  win.setBounds(
    {
      x: Math.round(dragState.startWinX + dx),
      y: Math.round(dragState.startWinY + dy),
      width: dragState.startWidth,
      height: dragState.startHeight,
    },
    false
  );
}

function stepResizeNow() {
  if (!win || win.isDestroyed() || !resizeState) return;
  if (platformInput.hasLeftMousePolling && !platformInput.isLeftMousePressed()) {
    stopGestureLoop(true);
    return;
  }
  const cursor = screen.getCursorScreenPoint();
  if (cursor.x === resizeState.lastCursorX && cursor.y === resizeState.lastCursorY) return;
  resizeState.lastCursorX = cursor.x;
  resizeState.lastCursorY = cursor.y;
  const dx = cursor.x - resizeState.startCursorX;
  const dy = cursor.y - resizeState.startCursorY;
  const deltaWidth = Math.abs(dx) >= Math.abs(dy) ? dx : dy * (340 / 460);
  const next = scaleBoundsFromTopLeft(
    resizeState.startBounds,
    resizeState.startBounds.width + deltaWidth
  );
  win.setBounds(next, false);
  applyWindowShape(win, next);
}

function setWindowIgnoreMouseEvents(passthrough, forward) {
  if (!win || win.isDestroyed()) return;
  if (passthrough === currentPassthrough && forward === currentForward) return;
  currentPassthrough = passthrough;
  currentForward = forward;
  if (passthrough) {
    if (forward) {
      win.setIgnoreMouseEvents(true, { forward: true });
    } else {
      win.setIgnoreMouseEvents(true);
    }
  } else {
    win.setIgnoreMouseEvents(false);
  }
}

function applyPassthrough(passthrough, rendererCtrlArmed = false) {
  if (!win || win.isDestroyed()) return;
  if (IS_LINUX_WAYLAND) {
    // Wayland does not support { forward: true } click-through forwarding; keep interactive when unlocked.
    setWindowIgnoreMouseEvents(trayState.clickThroughLocked, false);
    return;
  }
  const next = resolveLockedPassthroughState({
    clickThroughLocked: trayState.clickThroughLocked,
    hasNativeControlPolling: platformInput.hasControlPolling,
    nativeCtrlArmed: lastCtrlUnlockArmed,
    rendererCtrlArmed,
    allowForwardFallback: lockedForwardFallback,
    requestedPassthrough: passthrough,
  });
  setWindowIgnoreMouseEvents(next.passthrough, next.forward);
}

function syncWaylandLayer(full, sameSpace, petFocused) {
  if (!layer) return;
  if (typeof full === 'boolean') lastLayerState.full = full;
  if (typeof sameSpace === 'boolean') lastLayerState.sameSpace = sameSpace;
  if (typeof petFocused === 'boolean') lastLayerState.petFocused = petFocused;
  const f = lastLayerState.full;
  const active = !suspended.size && trayState.visible && !isQuitting;
  const passthroughLayer = Boolean(trayState.clickThroughLocked && layer.supported);
  const fullOverlay = Boolean(f && trayState.gameOverlay);
  const game = fullOverlay || (!f && passthroughLayer);
  const popupBusy = Boolean(contextMenuOpen || cursorOverBubble || quickPanel?.window || settingsWindow || chat?.window);
  layer.update(active && niriPetBox ? {
    game, overlayBubble: fullOverlay, fps: trayState.powerSave ? 15 : 30, box: niriPetBox, display: screen.getPrimaryDisplay().size,
    speech: !popupBusy && !trayState.companion.quiet && (f ? fullOverlay : lastLayerState.sameSpace || lastLayerState.petFocused || passthroughLayer),
  } : null);
}

function setClickThroughLocked(locked) {
  const next = Boolean(locked);
  trayState.clickThroughLocked = next;
  if (next) {
    stopGestureLoop(false);
    lastCtrlUnlockArmed = false;
  }
  if (win && !win.isDestroyed()) {
    if (IS_LINUX_WAYLAND && layer?.supported) {
      // Chromium Ozone-Wayland ignores BrowserWindow.setIgnoreMouseEvents / setShape.
      // Use the native gtk4-layer-shell surface (empty input_region) for true compositor click-through.
      if (next) {
        if (useNiriBounds && win.isVisible()) {
          saveFinalBounds();
          if (lastNiriBounds) {
            niriPlacement = niriBounds.createPlacement(lastNiriBounds);
            if (!niriPetBox) niriPetBox = { x: lastNiriBounds.x, y: lastNiriBounds.y, w: lastNiriBounds.width, h: lastNiriBounds.height };
          }
        }
        syncWaylandLayer();
        if (win.isVisible()) win.hide();
        chatPose('reply', '已开启穿透，鼠标过来我会变半透明，在托盘右键解锁。', 'nod', 2800);
      } else {
        if (useNiriBounds && lastNiriBounds) niriPlacement = niriBounds.createPlacement(lastNiriBounds);
        if (trayState.visible && !win.isVisible()) {
          win.show();
          win.setAlwaysOnTop(true, 'screen-saver');
        }
        setWindowIgnoreMouseEvents(false, false);
        syncWaylandLayer();
        refreshNiri?.();
      }
    } else if (IS_LINUX_WAYLAND) {
      setWindowIgnoreMouseEvents(next, false);
    } else {
      const forward = next ? lockedForwardFallback : true;
      currentPassthrough = true;
      currentForward = forward;
      if (forward) {
        win.setIgnoreMouseEvents(true, { forward: true });
      } else {
        win.setIgnoreMouseEvents(true);
      }
    }
  }
  rebuildTrayMenu();
  sendMainAction({ type: 'lock-changed', locked: next });
}

function setWindowVisible(visible) {
  if (!win || win.isDestroyed()) return;
  const next = Boolean(visible);
  trayState.visible = next;
  updateCompanion();
  if (!next) { work.clear(); agent?.stop(); chat?.close(); chatPose('idle'); }
  if (next) {
    if (IS_LINUX_WAYLAND && layer?.supported && trayState.clickThroughLocked) {
      startCursorPolling();
      syncWaylandLayer();
      refreshNiri?.();
    } else {
      applyWin32FramelessFix(win, true);
      if (!IS_LINUX_WAYLAND) {
        applyWindowShape(win);
        win.showInactive();
      } else {
        win.show();
      }
      win.setAlwaysOnTop(true, 'screen-saver');
      applyWin32FramelessFix(win, false);
      startCursorPolling();
    }
  } else {
    stopGestureLoop(false);
    lastCtrlUnlockArmed = false;
    layer?.update(null);
    if (trayState.clickThroughLocked && !(IS_LINUX_WAYLAND && layer?.supported)) {
      setWindowIgnoreMouseEvents(true, lockedForwardFallback);
    }
    if (useNiriBounds && win.isVisible()) {
      saveFinalBounds();
      if (lastNiriBounds && !niriPlacement) niriPlacement = niriBounds.createPlacement(lastNiriBounds);
    }
    if (win.isVisible()) win.hide();
    stopCursorPolling();
  }
  rebuildTrayMenu();
  sendMainAction({ type: 'visibility-changed', visible: next });
}

function resetWindowBounds() {
  if (!win || win.isDestroyed()) return;
  stopGestureLoop(false);
  const def = getDefaultBounds(screen.getPrimaryDisplay().workArea);
  if (useNiriBounds) {
    niriPlacement = niriBounds.createPlacement(def);
    refreshNiri?.();
    return;
  }
  win.setBounds(def, false);
  applyWindowShape(win, def);
  scheduleSaveBounds();
}

function startCursorPolling() {
  if (cursorTimer) return;

  if (IS_LINUX_WAYLAND) {
    const workArea = screen.getPrimaryDisplay().workArea;
    if (!evdevWatcher) {
      evdevWatcher = createWaylandEvdevCursorWatcher({
        width: workArea.width,
        height: workArea.height,
        sensitivity: 0.65,
      });
    }
    if (!niriPetBox) {
      niriPetBox = {
        x: Math.max(0, workArea.width - 368),
        y: Math.max(0, workArea.height - 488),
        w: 340,
        h: 460,
      };
    }

    // Query the compositor directly, without spawning a CLI twice per second.
    const watcher = evdevWatcher;
    let niriInFlight = false;
    let lastAnchor;
    const pollNiri = () => {
      if (!process.env.NIRI_SOCKET || niriInFlight || !trayState.visible) return;
      niriInFlight = true;
      const socket = net.createConnection(process.env.NIRI_SOCKET);
      let reply = '';
      socket.setEncoding('utf8');
      socket.setTimeout(500, () => socket.destroy());
      socket.on('error', () => socket.destroy());
      socket.on('close', () => { niriInFlight = false; });
      socket.on('data', (chunk) => {
        reply += chunk;
        if (!reply.includes('\n')) return;
        socket.destroy();
        if (evdevWatcher !== watcher) return;
        try {
          const windows = JSON.parse(reply).Ok?.Windows;
          if (!Array.isArray(windows)) return;
          panelIds.clear();
          for (const panel of windows) {
            if (panel.pid === process.pid && panel.is_floating &&
                (panel.title === '桌宠对话' || panel.title === quickTitle || panel.title === '桌宠设置')) panelIds.set(panel.title, panel.id);
          }
          const wa = screen.getPrimaryDisplay().workArea;
          evdevWatcher?.setScreenSize(wa.width, wa.height);

          const petWin = findPetWindow(windows);
          if (petWin) {
            const current = niriBounds.windowBounds(petWin);
            if (current) {
              if (niriPlacement && niriPlacement(petWin.id, current, sendNiriAction)) niriPlacement = null;
              if (!niriPlacement && !niriBounds.sameBounds(lastNiriBounds, current)) {
                lastNiriBounds = current;
                scheduleSaveBounds();
              }
            }
            const petPos = petWin.layout?.tile_pos_in_workspace_view;
            const petSize = petWin.layout?.window_size || petWin.layout?.tile_size || [340, 460];
            if (Array.isArray(petPos) && petPos.length >= 2) {
              niriPetBox = {
                id: petWin.id,
                x: petPos[0] + (petWin.layout.window_offset_in_tile?.[0] ?? 0),
                y: petPos[1] + (petWin.layout.window_offset_in_tile?.[1] ?? 0),
                w: petSize[0],
                h: petSize[1],
              };
              const anchor = badgeAnchor(niriPetBox, screen.getPrimaryDisplay().size);
              if (!lastAnchor || anchor.inset !== lastAnchor.inset || anchor.x !== lastAnchor.x ||
                  anchor.width !== lastAnchor.width || anchor.rightInset !== lastAnchor.rightInset) {
                sendMainAction({ type: 'badge-anchor', ...anchor });
                lastAnchor = anchor;
              }
              if (positionSettings && placePanel(windows, niriPetBox, '桌宠设置')) positionSettings = false;
              quickPanel?.place(title => placePanel(windows, niriPetBox, title));
              chat?.place(compact => placePanel(windows, niriPetBox, '桌宠对话', compact));
            }
          }

          const focusedWin = windows.find((w) => w && w.is_focused && w.app_id !== 'asumi-desktop-pet');
          const full = coversDisplay(focusedWin, screen.getPrimaryDisplay().size);
          const changed = (performance.now() - fullscreenAt < 2400) !== full;
          fullscreenAt = full ? performance.now() : -Infinity;
          if (changed) updateCompanion();
          const sameSpace = petWin && focusedWin && petWin.workspace_id === focusedWin.workspace_id;
          syncWaylandLayer(full, !!sameSpace, !!petWin?.is_focused);
          if (niriPetBox && focusedWin) {
            const petCx = niriPetBox.x + niriPetBox.w * 0.5;
            const petCy = niriPetBox.y + niriPetBox.h * 0.40;
            const fPos = focusedWin.layout?.tile_pos_in_workspace_view;
            const fSize = focusedWin.layout?.window_size || focusedWin.layout?.tile_size;
            const focCx =
              Array.isArray(fPos) && Array.isArray(fSize)
                ? fPos[0] + fSize[0] * 0.5
                : wa.width * 0.45;
            const focCy =
              Array.isArray(fPos) && Array.isArray(fSize)
                ? fPos[1] + fSize[1] * 0.45
                : wa.height * 0.45;
            niriAmbientGaze = {
              x: Math.max(-0.85, Math.min(0.85, (focCx - petCx) / Math.max(wa.width * 0.45, 520))),
              y: Math.max(-0.65, Math.min(0.65, -(focCy - petCy) / Math.max(wa.height * 0.48, 420))),
            };
          }
        } catch { /* keep last valid window coordinates */ }
      });
      socket.write('"Windows"\n');
    };
    if (process.env.NIRI_SOCKET) {
      refreshNiri = pollNiri;
      let restorePolls = 0;
      const schedule = () => {
        pollNiri();
        if (!niriPlacement) restorePolls = 0;
        const restoring = niriPlacement && restorePolls++ < 15;
        niriPollTimer = setTimeout(schedule, restoring || (layer?.speaking && dragState) ? 80 :
          performance.now() - fullscreenAt < 2400 || layer?.speaking ? 300 : 800);
      };
      schedule();
    }

    let lastSentX = NaN;
    let lastSentY = NaN;
    const pollCursor = () => {
      if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
      // getPosition drains evdev, so keep sampling at the same interval
      // even before the first movement after a long pause.
      const paused = !trayState.visible || trayState.companion.motionPaused;
      const active = evdevWatcher?.isActive();
      cursorTimer = setTimeout(pollCursor, paused || !active ? 400 : 16);
      if (paused) return;
      const box = niriPetBox;
      if (active) {
        const pos = evdevWatcher.getPosition();
        const localX = pos.x - box.x;
        const localY = pos.y - box.y;
        if (Math.abs(localX - lastSentX) < 0.25 && Math.abs(localY - lastSentY) < 0.25) return;
        lastSentX = localX;
        lastSentY = localY;
        const overHeadZone = Boolean(
          layer?.speaking &&
          pos.x >= box.x + box.w * 0.1 && pos.x <= box.x + box.w * 0.9 &&
          pos.y >= box.y - 72 && pos.y <= box.y + 42
        );
        if (overHeadZone !== cursorOverBubble) {
          cursorOverBubble = overHeadZone;
          syncWaylandLayer();
        }
        const insideBounds = localX >= 0 && localY >= 0 && localX < box.w && localY < box.h;
        win.webContents.send('pet:cursor-tick', {
          estimated: true,
          local: { x: localX, y: localY, insideBounds },
          ctrlPressed: false,
          ctrlPollingAvailable: false,
          ambient: false,
        });
      } else if (niriAmbientGaze) {
        win.webContents.send('pet:cursor-tick', {
          normalized: niriAmbientGaze,
          local: { x: -1, y: -1, insideBounds: false },
          ctrlPressed: false,
          ctrlPollingAvailable: false,
          ambient: true,
        });
      }
    };
    pollCursor();
    return;
  }

  cursorTimer = setInterval(() => {
    if (!win || win.isDestroyed() || !win.isVisible() || win.webContents.isDestroyed()) return;
    const cursor = screen.getCursorScreenPoint();
    const bounds = win.getBounds();
    const localX = cursor.x - bounds.x;
    const localY = cursor.y - bounds.y;
    const insideBounds =
      localX >= 0 && localY >= 0 && localX < bounds.width && localY < bounds.height;

    // Only poll Ctrl when cursor is inside the pet window bounds (zero interference elsewhere)
    let ctrlPressed = false;
    if (platformInput.hasControlPolling) {
      ctrlPressed = insideBounds && platformInput.isControlPressed();
      const ctrlUnlockArmed = trayState.clickThroughLocked && ctrlPressed;
      if (lastCtrlUnlockArmed && !ctrlUnlockArmed && trayState.clickThroughLocked) {
        // Ctrl released or cursor left while locked -> immediately restore pure click-through
        setWindowIgnoreMouseEvents(true, lockedForwardFallback);
      }
      lastCtrlUnlockArmed = ctrlUnlockArmed;
    } else if (!insideBounds && trayState.clickThroughLocked) {
      setWindowIgnoreMouseEvents(true, lockedForwardFallback);
    }

    win.webContents.send('pet:cursor-tick', {
      local: { x: localX, y: localY, insideBounds },
      ctrlPressed,
      ctrlPollingAvailable: platformInput.hasControlPolling,
    });
  }, 33);
}

function stopCursorPolling() {
  refreshNiri = null;
  layer?.update(null);
  layer?.stop();
  evdevWatcher?.dispose();
  evdevWatcher = null;
  if (cursorTimer) {
    clearInterval(cursorTimer);
    cursorTimer = null;
  }
  if (niriPollTimer) {
    clearInterval(niriPollTimer);
    niriPollTimer = null;
  }
}

function gracefulQuit() {
  if (isQuitting) return;
  isQuitting = true;
  music?.set(false);
  stopGestureLoop(false);
  stopCursorPolling();
  saveFinalBounds();
  sendMainAction({ type: 'before-quit' });
  setTimeout(() => {
    if (tray) {
      tray.destroy();
      tray = null;
    }
    if (win && !win.isDestroyed()) {
      win.destroy();
    }
    app.quit();
  }, 80);
}

function updateCameraRate() {
  if (!cameraRate) return;
  if (trayState.webcamActive && trayState.steadyCamera) {
    trayState.steadyActive = cameraRate.acquire(trayState.cameraLabel);
  } else {
    cameraRate.release();
    trayState.steadyActive = false;
  }
}

function selectOutfit(characterId) {
  if (!trayState.characters.some(c => c.id === characterId)) return;
  agent?.stop();
  chat?.close();
  trayState.characterId = characterId;
  if (STANDALONE_MODE) {
    trayState.lastCharacter = characterId;
    store.save(trayState);
    store.flush();
  }
  updateCompanion();
  refreshSettings();
  sendMainAction({ type: 'select-character', characterId });
}

function buildPetContextMenu() {
  const template = petMenuTemplate(trayState, {
    layerSupported: !!layer?.supported,
    wayland: IS_LINUX_WAYLAND,
    pointerActive: evdevWatcher?.isActive(),
    workEnabled: !!agent,
    musicState: music && musicState(music.state),
    supportsCameraRate: Boolean(cameraRate),
  }, {
    chat: chat ? () => openChat(false) : undefined,
    companion: updateCompanion,
    settings: openSettings,
    closeSettings: settingsWindow ? () => settingsWindow?.close() : undefined,
    workLink: STANDALONE_MODE ? changeWorkLink : undefined,
    preference: changePreferences,
    send: action => action.type === 'select-character' ? selectOutfit(action.characterId) : sendMainAction(action),
    refresh: rebuildTrayMenu,
    updateCameraRate,
    visible: setWindowVisible,
    lock: setClickThroughLocked,
    reset: resetWindowBounds,
    quit: gracefulQuit,
  });
  return Menu.buildFromTemplate(template);
}

function rebuildTrayMenu() {
  if (!tray) return;
  tray.setContextMenu(buildPetContextMenu());
}

function setupTray() {
  if (tray || isQuitting) return;
  let icon = nativeImage.createFromPath(path.join(__dirname, 'tray-icon.png'));
  if (STANDALONE_MODE) {
    const avatar = nativeImage.createFromPath(path.join(__dirname, '..', 'dist', 'characters', 'asumi', 'avatar.png'));
    if (!avatar.isEmpty()) icon = avatar.resize({ width: 48, height: 48, quality: 'best' });
  }
  tray = new Tray(icon);
  tray.setToolTip(STANDALONE_MODE ? '锦明日海 桌宠' : 'Live2D Desktop Pet');
  tray.on('click', () => {
    setWindowVisible(!trayState.visible);
  });
  rebuildTrayMenu();
}

function isAllowedLocalOrigin(urlString) {
  if (!urlString) return false;
  try {
    const parsed = new URL(urlString);
    const allowed = new URL(ALLOWED_ORIGIN);
    if (parsed.origin === allowed.origin) return true;
    return (
      parsed.hostname === 'localhost' ||
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === '::1'
    );
  } catch {
    return false;
  }
}

function setupMediaPermissions() {
  session.defaultSession.setPermissionCheckHandler((_wc, permission, requestingOrigin) => {
    if (
      (permission === 'media' || permission === 'mediaKeySystem') &&
      isAllowedLocalOrigin(requestingOrigin)
    ) {
      return true;
    }
    return false;
  });

  session.defaultSession.setPermissionRequestHandler((wc, permission, callback) => {
    const url = wc ? wc.getURL() : '';
    if (
      (permission === 'media' || permission === 'audioCapture' || permission === 'videoCapture') &&
      isAllowedLocalOrigin(url)
    ) {
      callback(true);
      return;
    }
    callback(false);
  });
}

// niri does not implement Electron setPosition on toplevels. Use a trusted
// panel ID from the compositor. The renderer cannot choose which window moves.
function panelArguments() {
  return IS_LINUX_WAYLAND && process.env.NIRI_SOCKET ? ['--pet-panel-drag'] : [];
}
const panelIds = new Map();
let panelGesture;
function stopPanelDrag() {
  if (panelGesture) clearInterval(panelGesture.timer);
  panelGesture = null;
}
function startPanelDrag(panel, x, y) {
  stopPanelDrag();
  if (!process.env.NIRI_SOCKET) return;
  const device = evdevWatcher?.isActive() ? evdevWatcher : null;
  const drag = panelGesture = { panel, device, ...(device?.getPosition() || { x, y }), pending: false };
  if (panel === settingsWindow) positionSettings = false;
  else if (panel === quickPanel?.window) quickPanel.moved();
  else chat?.moved();
  refreshNiri?.();
  drag.timer = setInterval(() => {
    if (panel.isDestroyed() || !panel.isVisible()) return stopPanelDrag();
    const id = panelIds.get(panel.getTitle());
    if (!id || drag.pending) return;
    // Without an input device, pointer capture reports coordinates relative
    // to the moving window. Consume each offset once against the press point.
    const pos = device ? device.getPosition() : drag.local;
    if (!pos) return;
    const dx = Math.round(pos.x - drag.x), dy = Math.round(pos.y - drag.y);
    if (!dx && !dy) return;
    if (device) { drag.x += dx; drag.y += dy; }
    else drag.local = null;
    drag.pending = true;
    moveNiriWindow(id, dx, dy, () => { drag.pending = false; });
  }, 16);
}

function setupIpc() {
  ipcMain.on('panel:drag', (event, action, x, y) => {
    const panel = BrowserWindow.fromWebContents(event.sender);
    if (!panel || (panel !== settingsWindow && panel !== chat?.window && panel !== quickPanel?.window) ||
        event.senderFrame !== event.sender.mainFrame) return;
    if (action === 'end' && panelGesture?.panel === panel) return stopPanelDrag();
    if (![x, y].every(n => Number.isFinite(n) && Math.abs(n) < 16384)) return;
    if (action === 'start') startPanelDrag(panel, x, y);
    else if (action === 'move' && panelGesture?.panel === panel && !panelGesture.device) {
      panelGesture.local = { x, y };
    }
  });
  ipcMain.on('pet:bubble', (event, data) => {
    if (event.sender !== win?.webContents || !layer || !trayState.visible || isQuitting) return;
    layer.message(data);
    if (data?.text) refreshNiri?.();
  });
  ipcMain.on('pet:layer-frame', (event, id, bytes) => {
    if (event.sender === win?.webContents) layer?.frame(id, bytes);
  });
  ipcMain.on('pet:open-quick', event => {
    if (event.sender !== win?.webContents || trayState.clickThroughLocked || suspended.size ||
        !trayState.visible || trayState.companion.quiet) return;
    if (trayState.doubleClickChat) openChat(true);
    else quickPanel?.toggle();
    syncWaylandLayer();
  });
  ipcMain.on('pet:agent-event', (event, requestId, status) => {
    if (event.sender === win?.webContents) agent?.complete(requestId, status);
  });
  ipcMain.on('pet:ready', event => {
    if (event.sender !== win?.webContents) return;
    petReady = true;
    sendPreferences();
    updateCompanion('ready');
  });
  ipcMain.on('pet:touch', (event, zone) => {
    if (event.sender !== win?.webContents || !trayState.visible || !trayState.touchStrength ||
        !['hair', 'left', 'right', 'stroke'].includes(zone)) return;
    updateCompanion('touch');
    if (!trayState.touchLines || busyForLine(trayState.companion)) return;
    const line = moments.touch(trayState.characterId, zone, performance.now(), trayState.companion.bond);
    if (line) chatPose('reply', line.text, line.gesture, 4200);
  });
  ipcMain.on('settings:companion-command', (event, command) => {
    if (event.sender !== settingsWindow?.webContents) return;
    if (['start', 'stop', 'pause', 'resume', 'clear'].includes(command)) updateCompanion(command);
  });
  ipcMain.on('settings:memory', (event, id, action, value, previous) => {
    if (event.sender !== settingsWindow?.webContents || id !== trayState.characterId) return;
    const error = quick.memory.change(id, action, value, previous);
    if (!error) {
      quick.dialogue.reset();
      chat?.memoryChanged();
    }
    refreshSettings();
    event.sender.send('settings:memory-result', error);
  });
  ipcMain.on('settings:ready', event => {
    if (event.sender !== settingsWindow?.webContents) return;
    refreshSettings(settingsPage);
    pendingNote = undefined;
  });
  ipcMain.on('settings:agent-control', (event, action) => {
    if (event.sender !== settingsWindow?.webContents || !STANDALONE_MODE) return;
    if (action === 'stop') { work.clear(); agent?.stop(); if (!chat?.busy) chatPose('idle'); return; }
    if (action !== 'codex' && action !== 'agy') return;
    const script = path.resolve(__dirname, '../scripts/setup-pet-mcp.sh').replaceAll("'", "'\\''");
    clipboard.writeText("bash '" + script + "' " + action);
    event.sender.send('settings:copied', action);
  });
  ipcMain.on('settings:change', (event, patch) => {
    if (event.sender !== settingsWindow?.webContents || !patch || typeof patch !== 'object') return;
    changePreferences(patch);
  });

  ipcMain.on('pet:set-passthrough', (_event, passthrough, ctrlUnlockArmed) => {
    applyPassthrough(passthrough, Boolean(ctrlUnlockArmed));
  });

  ipcMain.on('pet:drag-start', (event, offsetX, offsetY) => {
    if (event.sender !== win?.webContents) return;
    const dx = Number.isFinite(offsetX) ? Math.max(-500, Math.min(500, offsetX)) : 0;
    const dy = Number.isFinite(offsetY) ? Math.max(-500, Math.min(500, offsetY)) : 0;
    if (!win || win.isDestroyed() || trayState.clickThroughLocked) return;
    stopGestureLoop(false);
    agent?.stop();
    const niriId = process.env.NIRI_SOCKET && evdevWatcher?.isActive() && niriPetBox?.id;
    const cursor = niriId ? evdevWatcher.getPosition() : screen.getCursorScreenPoint();
    const bounds = win.getBounds();
    dragState = {
      niriId,
      startCursorX: cursor.x - dx,
      startCursorY: cursor.y - dy,
      lastCursorX: cursor.x - dx,
      lastCursorY: cursor.y - dy,
      startWinX: bounds.x,
      startWinY: bounds.y,
      startWidth: bounds.width,
      startHeight: bounds.height,
    };
    gestureTimer = setInterval(stepDragNow, niriId ? 16 : 8);
    stepDragNow();
  });

  ipcMain.on('pet:drag-move', () => {
    stepDragNow();
  });

  ipcMain.on('pet:drag-end', () => {
    stopGestureLoop(true);
  });

  ipcMain.on('pet:wheel-zoom', (_event, deltaY) => {
    if (!win || win.isDestroyed() || trayState.clickThroughLocked) return;
    const factor = deltaY < 0 ? 1.08 : 1 / 1.08;
    const next = scaleBoundsFromBottomCenter(win.getBounds(), factor);
    win.setBounds(next, false);
    applyWindowShape(win, next);
    if (!useNiriBounds) scheduleSaveBounds();
  });

  ipcMain.on('pet:resize-start', () => {
    agent?.stop();
    if (!win || win.isDestroyed() || trayState.clickThroughLocked) return;
    stopGestureLoop(false);
    const cursor = screen.getCursorScreenPoint();
    const bounds = win.getBounds();
    resizeState = {
      startCursorX: cursor.x,
      startCursorY: cursor.y,
      lastCursorX: cursor.x,
      lastCursorY: cursor.y,
      startBounds: bounds,
    };
    gestureTimer = setInterval(stepResizeNow, 8);
  });

  ipcMain.on('pet:resize-move', () => {
    stepResizeNow();
  });

  ipcMain.on('pet:resize-end', () => {
    stopGestureLoop(true);
  });

  ipcMain.on('pet:reset-bounds', () => {
    resetWindowBounds();
  });

  ipcMain.on('pet:set-visible', (_event, visible) => {
    setWindowVisible(visible);
  });

  ipcMain.on('pet:set-locked', (_event, locked) => {
    setClickThroughLocked(locked);
  });

  ipcMain.on('pet:show-context-menu', () => {
    if (!win || win.isDestroyed()) return;
    stopGestureLoop(false);
    contextMenuOpen = true;
    syncWaylandLayer();
    const menu = buildPetContextMenu();
    menu.popup({
      window: win,
      callback: () => {
        contextMenuOpen = false;
        syncWaylandLayer();
      },
    });
  });

  ipcMain.on('pet:close', () => {
    gracefulQuit();
  });

  ipcMain.on('pet:sync-tray', (_event, payload) => {
    if (!payload || typeof payload !== 'object') return;
    // visible and clickThroughLocked are owned strictly by main process
    if (_event.sender !== win?.webContents) return;
    if (typeof payload.characterId === 'string' && payload.characterId !== trayState.characterId) {
      chat?.close();
      trayState.characterId = payload.characterId;
      updateCompanion();
    }
    if (Array.isArray(payload.characters)) trayState.characters = payload.characters;
    if (STANDALONE_MODE && trayState.characterId !== trayState.lastCharacter &&
        trayState.characters.some(ch => ch.id === trayState.characterId)) {
      trayState.lastCharacter = trayState.characterId;
      store.save(trayState);
    }
    if (typeof payload.webcamActive === 'boolean' && _event.sender === win?.webContents) {
      const label = payload.webcamActive && typeof payload.cameraLabel === 'string' ? payload.cameraLabel : '';
      if (trayState.webcamActive !== payload.webcamActive || trayState.cameraLabel !== label) {
        trayState.webcamActive = payload.webcamActive;
        trayState.cameraLabel = label;
        updateCameraRate();
      }
    }
    if (typeof payload.audioActive === 'boolean') trayState.audioActive = payload.audioActive;
    refreshSettings();
    quickPanel?.refresh();
    rebuildTrayMenu();
  });

  ipcMain.on('pet:cursor-anchor', (_event, clientX, clientY) => {
    if (!IS_LINUX_WAYLAND || !evdevWatcher || !niriPetBox) return;
    evdevWatcher.anchorTo(niriPetBox.x + clientX, niriPetBox.y + clientY);
  });
}

function setupParentIpcBridge() {
  process.on('message', (msg) => {
    if (!msg || typeof msg.type !== 'string') return;
    if (msg.type === 'show') {
      setWindowVisible(true);
    } else if (msg.type === 'quit') {
      gracefulQuit();
    } else if (msg.type === 'command') {
      if (msg.action === 'toggle-visible') {
        setWindowVisible(!trayState.visible);
      } else if (msg.action === 'toggle-lock') {
        setClickThroughLocked(!trayState.clickThroughLocked);
      } else if (msg.action === 'reset-bounds') {
        resetWindowBounds();
      } else if (msg.action === 'show') {
        setWindowVisible(true);
      } else if (msg.action === 'quit') {
        gracefulQuit();
      }
    }
  });

  // Fires only when parent Vite dev server exits/disconnects (safe on Windows GUI Electron)
  process.on('disconnect', () => {
    gracefulQuit();
  });
}

function createPetWindow() {
  const initialBounds = loadValidatedBounds();
  Menu.setApplicationMenu(null);

  win = new BrowserWindow({
    show: false,
    x: initialBounds.x,
    y: initialBounds.y,
    width: initialBounds.width,
    height: initialBounds.height,
    title: 'Asumi Desktop Pet',
    transparent: true,
    frame: false,
    thickFrame: false,
    roundedCorners: false,
    backgroundMaterial: 'none',
    autoHideMenuBar: true,
    focusable: IS_LINUX_WAYLAND ? true : false,
    alwaysOnTop: true,
    hasShadow: false,
    skipTaskbar: true,
    resizable: IS_LINUX_WAYLAND ? true : false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'pet-preload.cjs'),
      additionalArguments: IS_LINUX_WAYLAND ? ['--pet-native-drag'] : [],
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  applyWin32FramelessFix(win, true);
  if (!IS_LINUX_WAYLAND) {
    applyWindowShape(win, initialBounds);
  }
  win.setAlwaysOnTop(true, 'screen-saver');
  if (IS_LINUX_WAYLAND) {
    win.setIgnoreMouseEvents(false);
    currentPassthrough = false;
    currentForward = false;
  } else {
    win.setIgnoreMouseEvents(true, { forward: true });
    currentPassthrough = true;
    currentForward = true;
  }

  win.once('ready-to-show', () => {
    if (!win || win.isDestroyed()) return;
    applyWin32FramelessFix(win, true);
    if (!IS_LINUX_WAYLAND) {
      applyWindowShape(win);
      win.showInactive();
    } else {
      win.show();
    }
    win.setAlwaysOnTop(true, 'screen-saver');
    applyWin32FramelessFix(win, false);
    startCursorPolling();
    rebuildTrayMenu();
  });

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.on('page-title-updated', (event) => {
    event.preventDefault();
    if (win && !win.isDestroyed()) {
      win.setTitle('Asumi Desktop Pet');
    }
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedLocalOrigin(url)) {
      event.preventDefault();
    }
  });
  win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
    process.stderr.write(`[pet-main] did-fail-load ${errorCode} ${errorDescription} (${validatedURL})\n`);
  });
  win.webContents.on('render-process-gone', (_event, details) => {
    petReady = false;
    music?.set(false);
    chat?.close();
    quickPanel?.close();
    setAgentEnabled(false);
    layer?.stop();
    trayState.webcamActive = false;
    trayState.cameraLabel = '';
    updateCameraRate();
    stopGestureLoop(false);
    process.stderr.write(`[pet-main] render-process-gone: ${details.reason}\n`);
  });

  if (!useNiriBounds) {
    win.on('moved', scheduleSaveBounds);
    win.on('resized', scheduleSaveBounds);
  }
  win.on('close', saveFinalBounds);
  win.on('closed', () => {
    agent?.close();
    chat?.close();
    quickPanel?.close();
    settingsWindow?.destroy();
    petReady = false;
    music?.set(false);
    cameraRate?.release();
    stopGestureLoop(false);
    stopCursorPolling();
    win = null;
  });

  void win.loadURL(TARGET_URL);
}

app.on('second-instance', () => {
  if (win && !win.isDestroyed()) {
    setWindowVisible(true);
  }
});

app.whenReady().then(async () => {
  store = preferenceStore(app.getPath('userData'));
  Object.assign(trayState, store.load());
  if (STANDALONE_MODE) {
    trayState.characterId = getArgValue('--character=', trayState.lastCharacter);
    const origin = await startStandaloneDistServer();
    ALLOWED_ORIGIN = origin;
    TARGET_URL = `${origin}/?mode=pet&character=${encodeURIComponent(trayState.characterId)}`;
  }
  quick.memory = new PetMemory(app.getPath('userData'));
  if (STANDALONE_MODE) {
    quickPanel = createQuickPanel({
      state: trayState, quick, work, enabled: () => !!agent, enable: changeWorkLink,
      preference: changePreferences, timer: updateCompanion, select: selectOutfit,
      lock: setClickThroughLocked, settings: () => openSettings(),
      onToggle: () => syncWaylandLayer(),
      panelArguments, reposition: () => refreshNiri?.(), bounds: () => win?.getBounds(),
    });
    chat = createChatWindow({
      character: () => trayState.characters.find(ch => ch.id === trayState.characterId) ||
        { id: trayState.characterId, name: '桌宠' },
      pose: chatPose,
      onTune: beat => sendMainAction({ type: 'tune', beat }),
      begin: () => quick.begin(trayState.characterId, moments.take(trayState.characterId, performance.now())),
      end: () => quick.dialogue.reset(),
      openMemory: note => openSettings('记忆', note),
      local: text => {
        const before = quick.memory.entries;
        const reply = quick.respond(text, trayState.characterId);
        if (before !== quick.memory.entries) refreshSettings();
        return reply;
      },
      memory: () => quick.memory.read(trayState.characterId),
      panelArguments,
      reposition: () => refreshNiri?.(),
      petBounds: () => win?.getBounds(),
      canTalk: () => trayState.visible && !trayState.companion.quiet && !suspended.size,
      onChange: () => refreshSettings(),
    });
  }
  setupCompanion();
  setupMediaPermissions();
  setupIpc();
  if (STANDALONE_MODE && useNiriBounds) cancelTraySetup = whenTrayReady(setupTray);
  else setupTray();
  createPetWindow();
  if (STANDALONE_MODE && trayState.workLink) setAgentEnabled(true);
  if (!STANDALONE_MODE) {
    setupParentIpcBridge();
  }
});

app.on('before-quit', () => {
  cancelTraySetup?.();
  music?.set(false);
  chat?.close();
  clearInterval(companionTimer);
  agent?.close();
  store?.flush();
  cameraRate?.release();
  stopGestureLoop(false);
  stopCursorPolling();
  if (!isQuitting) saveFinalBounds();
  platformInput?.dispose();
  if (standaloneServer) {
    try { standaloneServer.close(); } catch {}
    standaloneServer = null;
  }
  if (tray) {
    tray.destroy();
    tray = null;
  }
});

app.on('window-all-closed', () => {
  if (tray) {
    tray.destroy();
    tray = null;
  }
  app.quit();
});
