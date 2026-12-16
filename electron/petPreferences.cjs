'use strict';
const fs = require('node:fs');
const path = require('node:path');

const { choices, defaults: companionDefaults } = require('./petCompanion.cjs');

const defaults = Object.freeze({
  ...companionDefaults, fullBody: false, lastCharacter: 'asumi',
  eyeSensitivity: 1.15, petBlinkThreshold: 0.24, headSensitivity: 1.15, smoothing: 0.35,
  autoLids: false, steadyCamera: true, idleMotion: true, touchStrength: 1,
  powerSave: false, showFps: false, workLink: false, gameOverlay: true,
  musicFollow: false, musicStrength: 1, musicPlayersOnly: true,
  workAttention: false, doubleClickChat: false,
});
const limits = {
  eyeSensitivity: [0.4, 1.8], petBlinkThreshold: [0.12, 0.44],
  headSensitivity: [0.4, 1.8], smoothing: [0, 0.9], touchStrength: [0, 1.2], musicStrength: [0.2, 1.3],
};

// Keep device activation, session credentials and other transient tray state out of the file.
function preferences(input) {
  const values = { ...defaults };
  for (const key of Object.keys(defaults)) {
    const v = input?.[key];
    if (key === 'lastCharacter' && typeof v === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(v)) values[key] = v;
    else if (choices[key]?.includes(v)) values[key] = v;
    else if (limits[key] && Number.isFinite(v)) {
      const [lo, hi] = limits[key];
      values[key] = Math.max(lo, Math.min(hi, v));
    } else if (typeof defaults[key] === 'boolean' && typeof v === 'boolean') values[key] = v;
  }
  return values;
}

function preferenceStore(dir) {
  const file = path.join(dir, 'pet-preferences.json');
  let timer;
  function load() {
    try { return preferences(JSON.parse(fs.readFileSync(file, 'utf8'))); }
    catch { return preferences(); }
  }
  let pending;
  function flush() {
    clearTimeout(timer);
    if (!pending) return;
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file + '.tmp', JSON.stringify(pending), { mode: 0o600 });
      fs.renameSync(file + '.tmp', file);
      pending = null;
    } catch (error) {
      console.warn('[pet] Could not save preferences', error.code);
    }
  }
  function save(values) {
    pending = preferences(values);
    clearTimeout(timer);
    timer = setTimeout(flush, 250);
  }
  return { load, save, flush };
}
module.exports = { limits, defaults, preferences, preferenceStore };
