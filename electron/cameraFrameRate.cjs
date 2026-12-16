'use strict';

const fs = require('node:fs');
const { execFileSync } = require('node:child_process');

function cameras() {
  const root = '/sys/class/video4linux';
  const list = [];
  for (const node of fs.readdirSync(root)) {
    if (!/^video\d+$/.test(node)) continue;
    const dir = root + '/' + node;
    const read = (file) => fs.readFileSync(dir + '/' + file, 'utf8').trim();
    try {
      if (read('index') !== '0') continue; // skip UVC metadata nodes
      const usb = read('device/../idVendor') + ':' + read('device/../idProduct');
      // Chromium may label the track with the USB interface name instead
      // of V4L2's truncated card name. The product name alone can include IR.
      let interfaceName;
      try { interfaceName = read('device/interface'); } catch { /* optional */ }
      list.push({ path: '/dev/' + node, name: read('name'), interfaceName, usb, sysPath: fs.realpathSync(dir) });
    } catch { /* not a USB camera or already disconnected */ }
  }
  return list;
}

// Device paths are derived only from sysfs, never accepted from the renderer.
// Several cameras (e.g. RGB and IR) can share a USB id. Require a unique name.
function matchCamera(label, list) {
  const matches = list.filter(({ name, interfaceName, usb }) =>
    [name, interfaceName].some(n => n && (label === n || label === n + ' (' + usb + ')'))
  );
  return matches.length === 1 ? matches[0] : null;
}

const control = 'exposure_dynamic_framerate';
function v4l2(camera, value) {
  const args = value === undefined ? ['-C', control] : ['-c', control + '=' + value];
  const result = execFileSync('/usr/bin/v4l2-ctl', ['-d', camera.path, ...args], {
    encoding: 'utf8', timeout: 500, stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, LC_ALL: 'C' },
  });
  return /^exposure_dynamic_framerate: ([01])$/m.exec(result)?.[1];
}

// Only switch at capture boundaries. Keep automatic exposure enabled and
// restore the previous low-light behaviour on stop, crash or normal quit.
function createCameraFrameRate(list = cameras, access = v4l2) {
  let held = null;
  function release() {
    const camera = held;
    held = null;
    if (!camera) return;
    try {
      const current = list().find(c => c.path === camera.path && c.sysPath === camera.sysPath &&
        c.usb === camera.usb && c.name === camera.name);
      if (current && access(current) === '0') access(current, '1');
    } catch { /* unplugged or no longer accessible */ }
  }
  function acquire(label) {
    release();
    if (!label || typeof label !== 'string') return false;
    try {
      const camera = matchCamera(label, list());
      if (!camera) return false;
      const original = access(camera);
      if (original === '0') return true;
      if (original !== '1') return false;
      access(camera, '0');
      held = camera;
      return true;
    } catch { return false; } // v4l2-ctl and this control are both optional
  }
  return { acquire, release };
}

module.exports = { createCameraFrameRate, matchCamera };
