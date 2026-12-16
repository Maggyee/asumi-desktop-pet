'use strict';
const { createInterface } = require('node:readline');
const { spawn, execFile } = require('node:child_process');
const { createMusicFollower } = require('./petMusic.cjs');

// MPRIS also advertises video tabs and games. Only music-first players can
// open the gate. Never request a URL, track name, artwork or media controls.
const players = new Set([
  'open-orpheus', 'orpheus', 'yesplaymusic', 'netease-cloud-music', 'cloudmusic',
  'spotify', 'spotifyd', 'qqmusic', 'lx-music-desktop', 'musicfox', 'cider',
  'applemusic', 'feishin', 'strawberry', 'audacious', 'rhythmbox', 'clementine',
  'lollypop', 'elisa', 'org.kde.elisa', 'org.gnome.music', 'fooyin', 'amarok',
  'quodlibet', 'sayonara', 'mpd', 'mpdris2', 'ncmpcpp', 'tauon', 'tauonmb',
  'tidal-hifi', 'youtube-music', 'musicbee', 'harmonoid', 'dopamine', 'amberol',
]);
function musicPlaying(status) {
  return status.split(/\r?\n/).some(row => {
    const m = /^(\S+)\s+Playing$/.exec(row.trim());
    return m && players.has(m[1].toLowerCase().replace(/\.instance\d+$/, ''));
  });
}

function createPlayback(send, status, run = { spawn, execFile }, factory = createMusicFollower) {
  let mode = 'off', state = 'off', gate = 'off';
  let watcher, pending, refresh, retry, recheck = false;
  const args = ['--all-players', '--format', '{{playerName}} {{status}}', 'status'];
  function report(next) {
    if (next === state) return;
    state = next;
    status(next);
  }
  const capture = factory(send, next => report(next === 'off' ? gate : next));
  function switchGate(next) {
    gate = next;
    capture.set(next === 'open');
    if (next !== 'open') report(next);
  }
  // A follow event can describe only one of several players. Reconcile
  // against all owners even when the last active source was a browser.
  function query() {
    if (mode !== 'filtered') return;
    if (pending) { recheck = true; return; }
    const job = pending = run.execFile('playerctl', args, { timeout: 2400, maxBuffer: 32768 }, (err, data) => {
      if (job !== pending) return;
      pending = null;
      switchGate(err?.code === 'ENOENT' ? 'missing' : !err && musicPlaying(data) ? 'open' : 'filtered');
      if (recheck) { recheck = false; query(); }
    });
  }
  function listen() {
    const proc = watcher = run.spawn('stdbuf', ['-oL', 'playerctl', '--follow', ...args], {
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const lost = () => {
      if (watcher !== proc) return;
      watcher = null;
      proc.kill();
      clearTimeout(refresh);
      pending?.kill();
      pending = null;
      switchGate('missing');
      retry = setTimeout(listen, 15000);
    };
    proc.once('error', lost);
    proc.once('close', lost);
    const lines = createInterface({ input: proc.stdout });
    lines.on('error', lost);
    lines.on('line', () => {
      if (proc !== watcher) return;
      clearTimeout(refresh);
      refresh = setTimeout(query, 75);
    });
    query();
  }
  return {
    set(enabled, onlyPlayers = true) {
      const next = !enabled ? 'off' : onlyPlayers ? 'filtered' : 'all';
      if (mode === next) return;
      mode = next;
      const old = watcher;
      watcher = null;
      old?.kill();
      clearTimeout(refresh);
      clearTimeout(retry);
      pending?.kill();
      pending = null;
      recheck = false;
      switchGate(mode === 'all' ? 'open' : mode);
      if (mode === 'filtered') listen();
    },
    get state() { return state; },
  };
}
module.exports = { musicPlaying, createPlayback };
