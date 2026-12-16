'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, callback) {
  const handler = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, handler);
  return () => {
    ipcRenderer.removeListener(channel, handler);
  };
}

contextBridge.exposeInMainWorld('petAPI', {
  nativeDrag: process.argv.includes('--pet-native-drag'),
  setMousePassthrough(passthrough, ctrlUnlockArmed) {
    ipcRenderer.send('pet:set-passthrough', Boolean(passthrough), Boolean(ctrlUnlockArmed));
  },
  startDrag(dx, dy) {
    ipcRenderer.send('pet:drag-start', dx, dy);
  },
  dragMove() {
    ipcRenderer.send('pet:drag-move');
  },
  endDrag() {
    ipcRenderer.send('pet:drag-end');
  },
  wheelZoom(deltaY) {
    ipcRenderer.send('pet:wheel-zoom', Number(deltaY) || 0);
  },
  startResize() {
    ipcRenderer.send('pet:resize-start');
  },
  resizeMove() {
    ipcRenderer.send('pet:resize-move');
  },
  endResize() {
    ipcRenderer.send('pet:resize-end');
  },
  resetBounds() {
    ipcRenderer.send('pet:reset-bounds');
  },
  setVisible(visible) {
    ipcRenderer.send('pet:set-visible', Boolean(visible));
  },
  setClickThroughLocked(locked) {
    ipcRenderer.send('pet:set-locked', Boolean(locked));
  },
  showContextMenu() {
    ipcRenderer.send('pet:show-context-menu');
  },
  closePet() {
    ipcRenderer.send('pet:close');
  },
  syncTrayState(payload) {
    ipcRenderer.send('pet:sync-tray', payload);
  },
  anchorCursor(clientX, clientY) {
    ipcRenderer.send('pet:cursor-anchor', Number(clientX) || 0, Number(clientY) || 0);
  },
  onCursorTick(cb) {
    return subscribe('pet:cursor-tick', cb);
  },
  openQuick() {
    ipcRenderer.send('pet:open-quick');
  },
  touch(zone) {
    ipcRenderer.send('pet:touch', zone);
  },
  bubble(data) {
    ipcRenderer.send('pet:bubble', data);
  },
  agentEvent(requestId, status) {
    ipcRenderer.send('pet:agent-event', requestId, status);
  },
  onMainAction(cb) {
    const off = subscribe('pet:main-action', cb);
    ipcRenderer.send('pet:ready');
    return off;
  },
});

// Mirror only the pet's canvas. The overlay never samples the desktop.
let frameCanvas, frameContext;
ipcRenderer.on('pet:layer-pull', (_event, { id, w, h, crop }) => {
  const source = document.querySelector('canvas[data-pet-model]');
  let pixels;
  try {
    if (!source || !source.width || !source.height) return;
    window.dispatchEvent(new Event('pet-overlay-tick'));
    if (!frameCanvas || frameCanvas.width !== w || frameCanvas.height !== h) {
      frameCanvas = document.createElement('canvas');
      frameCanvas.width = w;
      frameCanvas.height = h;
      frameContext = frameCanvas.getContext('2d', { willReadFrequently: true });
    }
    const rawAlpha = Number(source.dataset.ghostAlpha);
    const alpha = Number.isFinite(rawAlpha) ? Math.max(0.05, Math.min(1, rawAlpha)) : 1;
    frameContext.globalCompositeOperation = 'source-over';
    frameContext.clearRect(0, 0, w, h);
    frameContext.globalAlpha = alpha;
    const [x, y, width, height] = crop;
    frameContext.drawImage(source, x * source.width, y * source.height,
      width * source.width, height * source.height, 0, 0, w, h);
    frameContext.globalAlpha = 1;
    const data = frameContext.getImageData(0, 0, w, h).data;
    pixels = new Uint8Array(data.buffer);
  } finally {
    ipcRenderer.send('pet:layer-frame', id, pixels);
  }
});
ipcRenderer.on('pet:layer-ready', (_, ready) => {
  document.documentElement.toggleAttribute('data-native-bubble', ready);
});
