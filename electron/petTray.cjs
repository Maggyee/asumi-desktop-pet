'use strict';

const { execFile } = require('node:child_process');

// On Niri the pet and shell start concurrently. Electron falls back to a
// legacy tray if the first Tray is created before a host exists, and never
// upgrades it. Only gate the icon. The pet window can open immediately.
function whenTrayReady(create, run = execFile, timers = globalThis) {
  let disposed = false, delay = 150, pending, timer;
  function probe() {
    const service = 'org.kde.StatusNotifierWatcher';
    pending = run('gdbus', [
      'call', '--session', '--dest', service, '--object-path', '/StatusNotifierWatcher',
      '--method', 'org.freedesktop.DBus.Properties.Get', service, 'IsStatusNotifierHostRegistered',
    ], { timeout: 1800, env: { ...process.env, LC_ALL: 'C' } }, (error, output) => {
      pending = null;
      if (disposed) return;
      // Keep the native fallback when the optional GLib tool isn't installed.
      if (error?.code === 'ENOENT' || error?.code === 'EACCES' ||
          (!error && output.trim() === '(<true>,)')) {
        create();
        return;
      }
      timer = timers.setTimeout(probe, delay);
      delay = Math.min(30000, delay * 2);
    });
  }
  probe();
  return () => {
    disposed = true;
    timers.clearTimeout(timer);
    pending?.kill();
  };
}

module.exports = { whenTrayReady };
