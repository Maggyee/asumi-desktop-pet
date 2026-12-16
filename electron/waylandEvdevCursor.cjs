'use strict';

const fs = require('node:fs');

// Linux input_event constants (64-bit struct input_event = 24 bytes: 16B timeval + 2B type + 2B code + 4B value)
const EVENT_SIZE_64 = 24;
const EV_REL = 0x02;
const EV_ABS = 0x03;
const REL_X = 0x00;
const REL_Y = 0x01;
const ABS_X = 0x00;
const ABS_Y = 0x01;
const ABS_MT_SLOT = 0x2f;
const ABS_MT_TRACKING_ID = 0x39;
const ABS_MT_POSITION_X = 0x35;
const ABS_MT_POSITION_Y = 0x36;

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Parses `/proc/bus/input/devices` and returns ONLY pointer devices (`mouse*` handler)
 * with their `/dev/input/eventN` path and whether they emit relative or absolute coordinates.
 * Keyboard-only devices are strictly ignored.
 */
function parsePointerDevices(procText) {
  if (typeof procText !== 'string' || !procText.trim()) return [];
  const blocks = procText.split(/\n\s*\n/);
  const devices = [];
  const seen = new Set();

  for (const block of blocks) {
    let name = '';
    let handlers = '';
    let relBits = 0;
    let absBits = 0;

    for (const line of block.split('\n')) {
      if (line.startsWith('N: Name=')) {
        name = line.slice(8).replace(/^"|"$/g, '');
      } else if (line.startsWith('H: Handlers=')) {
        handlers = line.slice(12).trim();
      } else if (line.startsWith('B: REL=')) {
        const lastWord = line.slice(7).trim().split(/\s+/).pop() || '0';
        relBits = parseInt(lastWord.slice(-8), 16) || 0;
      } else if (line.startsWith('B: ABS=')) {
        const lastWord = line.slice(7).trim().split(/\s+/).pop() || '0';
        absBits = parseInt(lastWord.slice(-8), 16) || 0;
      }
    }

    const tokens = handlers.split(/\s+/);
    const hasMouseHandler = tokens.some((t) => /^mouse\d+$/.test(t));
    const eventToken = tokens.find((t) => /^event\d+$/.test(t));
    if (!hasMouseHandler || !eventToken) continue;

    const hasRelXY = (relBits & 0x03) === 0x03;
    const hasAbsXY = (absBits & 0x03) === 0x03;
    if (!hasRelXY && !hasAbsXY) continue;

    const devPath = `/dev/input/${eventToken}`;
    if (seen.has(devPath)) continue;
    seen.add(devPath);
    devices.push({
      path: devPath,
      name,
      hasRelXY,
      hasAbsXY,
    });
  }

  return devices;
}

/**
 * Stateful pure tracker for Wayland global cursor position driven by evdev pointer streams.
 * Strictly consumes ONLY EV_REL (REL_X/REL_Y) and EV_ABS (touchpad delta) events — never keys!
 */
function createEvdevCursorState({ width = 1706, height = 1066, sensitivity = 0.72 } = {}) {
  let screenW = Math.max(1, width);
  let screenH = Math.max(1, height);
  let x = screenW * 0.5;
  let y = screenH * 0.5;
  let relSensitivity = sensitivity;
  let lastEventMs = 0;

  // Per-device touchpad previous ABS tracking so touchpads emit clean relative deltas
  const absState = new Map();

  function setScreenSize(w, h) {
    if (Number.isFinite(w) && w > 10) screenW = w;
    if (Number.isFinite(h) && h > 10) screenH = h;
    x = clamp(x, 0, screenW);
    y = clamp(y, 0, screenH);
  }

  /** Snap virtual cursor to an exact known logical screen coordinate (zero-drift anchor). */
  function anchorTo(nx, ny) {
    if (!Number.isFinite(nx) || !Number.isFinite(ny)) return;
    x = clamp(nx, 0, screenW);
    y = clamp(ny, 0, screenH);
  }

  /**
   * Process a raw Linux 64-bit `input_event` buffer (multiples of 24 bytes) for `deviceId`.
   * Returns true if cursor position changed.
   */
  function consumeBuffer(deviceId, buf, nowMs = Date.now()) {
    if (!buf || buf.length < EVENT_SIZE_64) return false;
    let moved = false;
    const n = Math.floor(buf.length / EVENT_SIZE_64);

    for (let i = 0; i < n; i++) {
      const off = i * EVENT_SIZE_64;
      const type = buf.readUInt16LE(off + 16);
      const code = buf.readUInt16LE(off + 18);
      const value = buf.readInt32LE(off + 20);

      if (type === EV_REL) {
        if (code === REL_X && value !== 0) {
          // Gentle nonlinear boost matching typical libinput flat/adaptive feel
          const gain = relSensitivity * (1 + Math.min(Math.abs(value), 40) * 0.012);
          x = clamp(x + value * gain, 0, screenW);
          moved = true;
        } else if (code === REL_Y && value !== 0) {
          const gain = relSensitivity * (1 + Math.min(Math.abs(value), 40) * 0.012);
          y = clamp(y + value * gain, 0, screenH);
          moved = true;
        }
      } else if (type === EV_ABS) {
        let st = absState.get(deviceId);
        if (!st) {
          st = { prevX: null, prevY: null, active: true, slot: 0, multi: false };
          absState.set(deviceId, st);
        }
        // A touchpad may report compatibility ABS_X/Y as well as MT axes.
        // Follow one contact only, without jumping to a second scrolling finger.
        if (code === ABS_MT_SLOT) {
          st.slot = value;
          st.multi = true;
          continue;
        }
        if (code === ABS_MT_TRACKING_ID || code === ABS_MT_POSITION_X || code === ABS_MT_POSITION_Y) {
          st.multi = true;
          if (st.slot !== 0) continue;
        } else if (st.multi) continue;
        if (code === ABS_MT_TRACKING_ID) {
          st.prevX = null;
          st.prevY = null;
          st.active = value >= 0;
        } else if ((code === ABS_X || code === ABS_MT_POSITION_X) && st.active) {
          if (st.prevX !== null) {
            const dx = value - st.prevX;
            if (Math.abs(dx) < 600) {
              x = clamp(x + dx * 0.45, 0, screenW);
              moved = true;
            }
          }
          st.prevX = value;
        } else if ((code === ABS_Y || code === ABS_MT_POSITION_Y) && st.active) {
          if (st.prevY !== null) {
            const dy = value - st.prevY;
            if (Math.abs(dy) < 600) {
              y = clamp(y + dy * 0.45, 0, screenH);
              moved = true;
            }
          }
          st.prevY = value;
        }
      }
    }

    if (moved) lastEventMs = nowMs;
    return moved;
  }

  return {
    setScreenSize,
    anchorTo,
    consumeBuffer,
    forgetDevice: (id) => absState.delete(id),
    getPosition() {
      return { x, y, lastEventMs };
    },
  };
}

// poll(2) with timeout zero lets the Electron timer drain only ready devices.
// A ReadStream on O_NONBLOCK destroys itself at the first idle EAGAIN.
function createWaylandEvdevCursorWatcher({ width, height, sensitivity }, io = fs) {
  const state = createEvdevCursorState({ width, height, sensitivity });
  const devices = new Map();
  const buf = Buffer.alloc(EVENT_SIZE_64 * 128);
  let poll;
  let fds = Buffer.alloc(0);
  if (io === fs) {
    try {
      poll = require('koffi').load(null).func('int poll(void *fds, unsigned long count, int timeout)');
    } catch {
      // Optional FFI unavailable. Nonblocking reads still work.
    }
  }

  function refreshPollSet() {
    fds = Buffer.alloc(devices.size * 8);
    let offset = 0;
    for (const fd of devices.values()) {
      fds.writeInt32LE(fd, offset);
      fds.writeInt16LE(1, offset + 4); // POLLIN
      offset += 8;
    }
  }

  function scan() {
    const prev = devices.size;
    try {
      for (const dev of parsePointerDevices(io.readFileSync('/proc/bus/input/devices', 'utf8'))) {
        if (devices.has(dev.path)) continue;
        try {
          const fd = io.openSync(dev.path, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
          devices.set(dev.path, fd);
        } catch { /* inaccessible or unplugged */ }
      }
    } catch { /* procfs unavailable */ }
    if (prev !== devices.size) refreshPollSet();
  }

  function remove(path, fd) {
    devices.delete(path);
    state.forgetDevice(path);
    try { io.closeSync(fd); } catch { /* already closed */ }
  }

  function drain() {
    const count = devices.size;
    if (!count || (poll && poll(fds, count, 0) <= 0)) return;
    let index = 0;
    for (const [path, fd] of devices) {
      if (poll && !fds.readInt16LE(index++ * 8 + 6)) continue;
      try {
        // Bound work even under a continuous stream from a high-rate mouse.
        for (let batch = 0; batch < 4; batch++) {
          const size = io.readSync(fd, buf, 0, buf.length, null);
          if (!size) { remove(path, fd); break; }
          state.consumeBuffer(path, buf.subarray(0, size));
          if (size < buf.length) break;
        }
      } catch (err) {
        if (err.code !== 'EAGAIN' && err.code !== 'EINTR') remove(path, fd);
      }
    }
    if (devices.size !== count) refreshPollSet();
  }

  scan();
  const rescanTimer = setInterval(scan, 5000);
  rescanTimer.unref();
  return {
    isActive: () => devices.size > 0,
    getDeviceCount: () => devices.size,
    setScreenSize: state.setScreenSize,
    anchorTo(x, y) {
      drain();
      state.anchorTo(x, y);
    },
    getPosition() {
      drain();
      return state.getPosition();
    },
    dispose() {
      clearInterval(rescanTimer);
      for (const [path, fd] of devices) remove(path, fd);
    },
  };
}

module.exports = {
  EVENT_SIZE_64,
  EV_REL,
  EV_ABS,
  REL_X,
  REL_Y,
  parsePointerDevices,
  createEvdevCursorState,
  createWaylandEvdevCursorWatcher,
};
