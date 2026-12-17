'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');

const binary = path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'),
  'asumi-desktop-pet', 'pet-layer');
const clamp = (v, high) => Math.round(Math.max(0, Math.min(v, high)));

function gameBox(box, display) {
  // Preserve the desktop transform, including deliberate off-screen placement.
  // Crop the pixels sent to Wayland instead of moving the character to fit.
  const left = Math.round(box.x), top = Math.round(box.y);
  const x = clamp(left, display.width), y = clamp(top, display.height);
  const width = clamp(left + box.w, display.width) - x;
  const height = clamp(top + box.h, display.height) - y;
  if (!(width > 0 && height > 0)) return null;
  // Texture resolution and on-screen size are independent for oversized pets.
  const scale = Math.min(1, 640 / width, 640 / height, Math.sqrt(190000 / (width * height)));
  return {
    x, y, width, height,
    w: Math.max(1, Math.round(width * scale)), h: Math.max(1, Math.round(height * scale)),
    crop: [(x - left) / box.w, (y - top) / box.h, width / box.w, height / box.h],
  };
}

function bubblePoint(box, display, face) {
  const cx = box.x + box.w * (face?.x ?? 0.5);
  const cy = box.y + box.h * (face?.y ?? 0.22);
  const left = cx >= display.width / 2;
  const distance = Math.max(34, box.w * (face?.radius ?? 0.2));
  return {
    x: clamp(cx + (left ? -distance : distance), display.width),
    y: clamp(cy - Math.min(38, distance * 0.45), display.height),
    left,
  };
}

function overheadPoint(box, display, crown) {
  const cx = box.x + box.w * (crown?.x ?? 0.5);
  const topY = box.y + box.h * (crown?.y ?? 0.04);
  const above = topY >= 56;
  return {
    x: clamp(cx, display.width),
    y: clamp(topY - 10, display.height),
    above,
  };
}

function header(type, x = 0, y = 0, w = 0, h = 0, flags = 0, length = 0) {
  const buf = Buffer.alloc(28);
  [type, x, y, w, h, flags, length].forEach((n, i) => buf.writeUInt32LE(n, i * 4));
  return buf;
}

// Start only when needed. A frame must be consumed before another is requested.
function createLayer(send) {
  let child, ready = false, scene, bubble, lastBubble, lastGame, game;
  let timer, idle, waiting, serial = 0, retryAfter = 0;
  function request() {
    if (!game || !ready || waiting) return;
    waiting = ++serial;
    send('pet:layer-pull', { id: waiting, w: game.w, h: game.h, crop: game.crop });
  }
  function cleanup() {
    clearInterval(timer);
    clearTimeout(idle);
    if (ready) send('pet:layer-ready', false);
    lastBubble = lastGame = game = waiting = child = idle = null;
    ready = false;
  }
  function stop() {
    if (child) child.stdin.end();
    cleanup();
  }
  function start() {
    if (child || Date.now() < retryAfter) return;
    const proc = child = spawn(binary, [], {
      env: { ...process.env, GDK_BACKEND: 'wayland', GSK_RENDERER: 'cairo' },
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    function failed() {
      if (child !== proc) return;
      retryAfter = Date.now() + 30000;
      proc.kill();
      cleanup();
      console.warn('[pet] Wayland overlay unavailable, using in-window bubbles');
    }
    proc.on('error', failed);
    proc.once('exit', failed);
    proc.stdin.on('error', failed);
    createInterface({ input: proc.stdout }).on('line', line => {
      if (proc !== child) return;
      if (line === 'ready') {
        ready = true;
        send('pet:layer-ready', true);
        sync();
      } else if (line === 'frame' && waiting === 'paint') waiting = null;
    });
  }
  function sync() {
    const nextGame = scene?.game && scene.box ? gameBox(scene.box, scene.display) : null;
    const text = scene?.speech && bubble?.text ? bubble.text : '';
    if (nextGame || text) {
      clearTimeout(idle);
      idle = null;
      start();
    } else if (child && !idle) {
      idle = setTimeout(stop, 12000);
    }
    if (!ready) return;
    const key = nextGame && JSON.stringify([nextGame, scene.fps]);
    if (key !== lastGame) {
      clearInterval(timer);
      if (game) child.stdin.write(header(1));
      game = nextGame;
      lastGame = key;
      waiting = null;
      if (game) {
        request();
        timer = setInterval(request, 1000 / (scene.fps || 30));
      }
    }
    const overhead = text && bubble.crown ? overheadPoint(scene.box, scene.display, bubble.crown) : null;
    const useAbove = Boolean(overhead && (overhead.above || bubble.style === 'pill'));
    const point = text ? (useAbove ? overhead : bubblePoint(scene.box, scene.display, bubble.face)) : null;
    const overlayBubble = Boolean(scene?.overlayBubble);
    const signature = text && JSON.stringify([text, point, useAbove, bubble.style, overlayBubble, scene.display, bubble.thinking]);
    if (signature === lastBubble) return;
    lastBubble = signature;
    if (!text) child.stdin.write(header(2));
    else {
      const bytes = Buffer.from(text);
      const flags = (!useAbove && point.left ? 1 : 0) |
        (bubble.thinking ? 2 : 0) |
        (useAbove ? 4 : 0) |
        (bubble.style === 'pill' ? 8 : 0) |
        (overlayBubble ? 16 : 0);
      child.stdin.write(Buffer.concat([header(2, point.x, point.y, scene.display.width,
        scene.display.height, flags, bytes.length), bytes]));
    }
  }
  return {
    update(next) { scene = next; sync(); },
    message(data) {
      if (typeof data?.text !== 'string' || data.text.length > 320) return;
      const face = data.face;
      const sane = face && [face.x, face.y, face.radius].every(n => Number.isFinite(n) && n > 0 && n < 1);
      const crown = data.crown;
      const saneCrown = crown && Number.isFinite(crown.x) && Number.isFinite(crown.y) &&
        crown.x > -0.5 && crown.x < 1.5 && crown.y > -0.5 && crown.y < 1.5;
      const style = data.style === 'pill' ? 'pill' : 'speech';
      bubble = { text: data.text.replaceAll('\0', ''), thinking: data.thinking === true, style,
        face: sane ? face : null, crown: saneCrown ? crown : null };
      sync();
    },
    frame(id, bytes) {
      if (!ready || !game || waiting !== id || !Number.isInteger(id)) return;
      if (!(bytes instanceof Uint8Array) || bytes.length !== game.w * game.h * 4) {
        waiting = null;
        return;
      }
      waiting = 'paint';
      child.stdin.write(header(1, game.x, game.y, game.w, game.h, game.width * 65536 + game.height, bytes.length));
      child.stdin.write(bytes);
    },
    get speaking() { return !!bubble?.text; },
    get supported() { return fs.existsSync(binary); },
    stop,
  };
}
module.exports = { createLayer, gameBox, bubblePoint, overheadPoint };
