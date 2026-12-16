'use strict';

const fs = require('node:fs');
const path = require('node:path');

const minute = 60000;
const choices = {
  focusMinutes: [1, 5, 10, 15, 20, 25, 30, 45, 50, 60, 90],
  breakMinutes: [1, 3, 5, 10, 15, 20],
  conversationMinutes: [0, 15, 30, 60, 120],
  waterMinutes: [0, 15, 30, 45, 60, 90, 120],
  moveMinutes: [0, 30, 45, 60, 90, 120],
};
const defaults = Object.freeze({
  conversationMinutes: 0, touchLines: true, companionPaused: false, dayRhythm: true, rememberBond: false, fullscreenQuiet: true,
  focusMinutes: 25, breakMinutes: 5, waterMinutes: 0, moveMinutes: 0,
});

function periodAt(hour) {
  if (hour < 6 || hour >= 23) return '夜深';
  if (hour < 10) return '早晨';
  if (hour < 18) return '白天';
  return '傍晚';
}

// niri versions without a fullscreen flag report the full logical output
// rectangle. A maximized tile inside the work area does not cover the bar.
function coversDisplay(focused, display) {
  if (!focused || !display) return false;
  if (typeof focused.is_fullscreen === 'boolean') return focused.is_fullscreen;
  const rect = focused.layout;
  const pos = rect?.tile_pos_in_workspace_view;
  const size = rect?.window_size;
  const offset = rect?.window_offset_in_tile ?? [0, 0];
  // niri 26.04 omits positions for tiled windows. A fullscreen surface
  // matches the output to within fractional scaling, unlike a maximized tile.
  if (!pos && size && focused.is_floating === false) {
    return Math.abs(size[0] - display.width) <= 1.5 && Math.abs(size[1] - display.height) <= 1.5;
  }
  return !!(pos && size && Math.abs(pos[0] + offset[0]) <= 1.5 && Math.abs(pos[1] + offset[1]) <= 1.5 &&
    Math.abs(size[0] - display.width) <= 1.5 && Math.abs(size[1] - display.height) <= 1.5);
}

// Intersect in compositor logical pixels. A large model may deliberately
// extend below the monitor when only its face is kept on the desktop.
function badgeAnchor(box, display) {
  const left = Math.max(0, -box.x);
  const right = Math.min(box.w, display.width - box.x);
  const bottom = Math.min(box.h, display.height - box.y);
  return {
    x: Math.round((left + right) / 2),
    width: Math.max(1, Math.floor(right - left) - 16),
    inset: Math.ceil(Math.max(0, box.h - bottom)),
    rightInset: Math.ceil(Math.max(0, box.w - right)),
  };
}

function bondStore(dir) {
  const file = path.join(dir, 'pet-bonds.json');
  return {
    load() {
      try {
        const values = JSON.parse(fs.readFileSync(file, 'utf8'));
        return new Map(Object.entries(values).filter(([id, score]) =>
          id.length <= 128 && Number.isInteger(score) && score > 0 && score <= 100));
      } catch { return new Map(); }
    },
    save(values) {
      if (!values.size) {
        fs.rmSync(file, { force: true });
        return;
      }
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file + '.tmp', JSON.stringify(Object.fromEntries(values)), { mode: 0o600 });
      fs.renameSync(file + '.tmp', file);
    },
  };
}

// Use a monotonic clock for countdowns, and local wall time only for the
// character's daily rhythm. The renderer can sleep without losing timer state.
class Companion {
  constructor(store, remember) {
    this.store = store;
    this.bonds = remember ? store.load() : new Map();
    this.remember = remember;
    this.remaining = 0;
    this.phase = 'idle';
    this.paused = false;
    this.elapsed = 0;
    this.lastReward = -Infinity;
    this.happyUntil = 0;
    this.hold = '';
    this.error = '';
    this.rounds = 0;
    this.due = {};
  }

  save() {
    try {
      this.store.save(this.remember ? this.bonds : new Map());
      this.error = '';
    } catch {
      this.error = '好感度文件操作失败，请检查目录权限';
    }
  }

  reward(points, duration) {
    if (this.elapsed - this.lastReward >= 30000 || points > 1) {
      const current = this.bonds.get(this.character) ?? 0;
      if (current < 100) {
        this.bonds.set(this.character, Math.min(100, current + points));
        if (this.remember) this.save();
      }
      this.lastReward = this.elapsed;
    }
    this.happyUntil = this.elapsed + duration;
  }

  update(now, hour, config, env = {}, command) {
    const delta = now - (this.last ?? now);
    this.last = now;
    const quiet = config.fullscreenQuiet && !!env.fullscreen;
    // Quiet mode mutes notifications. A visible overlay still needs live motion.
    const overlay = !!(env.fullscreen && env.layerSupported && config.gameOverlay && !env.hidden && !env.suspended);
    const motionPaused = !!(env.hidden || env.suspended || (quiet && !overlay));
    const hold = env.hidden ? '已隐藏' : env.suspended ? '系统暂停' :
      quiet ? '全屏免打扰' : config.companionPaused ? '陪伴已暂停' : '';
    // Discard gaps after sleep, and both boundaries of a quiet interval.
    const dt = !hold && !this.hold && delta >= 0 && delta <= 10000 ? delta : 0;
    this.hold = hold;
    this.elapsed += dt;
    if (this.character !== config.characterId) {
      this.character = config.characterId;
      this.lastReward = -Infinity;
      this.happyUntil = 0;
    }
    if (config.rememberBond !== this.remember) {
      this.remember = config.rememberBond;
      this.save();
    }
    const reminders = ['waterMinutes', 'moveMinutes'];
    for (const key of reminders) {
      if (this.due[key]?.minutes !== config[key]) {
        this.due[key] = { minutes: config[key], at: this.elapsed + config[key] * minute };
      }
    }
    let notice = '';
    if (command === 'clear') {
      this.bonds.clear();
      this.happyUntil = this.rounds = 0;
      this.lastReward = -Infinity;
      this.save();
    }
    if (!hold && command === 'touch' && config.touchStrength > 0) this.reward(1, 22000);
    if (command === 'stop') {
      this.phase = 'idle';
      this.paused = false;
      this.remaining = 0;
    } else if (this.phase === 'idle') {
      if (!hold && command === 'start') {
        this.phase = 'focus';
        this.remaining = config.focusMinutes * minute;
        this.rest = config.breakMinutes * minute;
      }
    } else {
      if (!this.paused) this.remaining -= dt;
      if (this.remaining <= 0) {
        this.paused = false;
        if (this.phase === 'focus') {
          this.phase = 'break';
          this.remaining = this.rest;
          this.rounds++;
          this.reward(3, 45000);
          notice = '专注完成，休息 ' + this.rest / minute + ' 分钟吧';
        } else {
          this.phase = 'idle';
          this.remaining = 0;
          notice = '休息结束，准备好再开始吧';
        }
      } else if (command === 'pause') this.paused = true;
      else if (command === 'resume') this.paused = false;
    }

    // Combine simultaneous reminders and defer interruptions until the break.
    if (!hold && this.phase !== 'focus') {
      const due = reminders.filter(key => config[key] && this.due[key].at <= this.elapsed);
      if (due.length) {
        const prompt = due.length === 2 ? '起来走走，喝口水吧' :
          due[0] === 'waterMinutes' ? '记得喝口水呀' : '起来活动一下吧';
        notice = notice ? (this.phase === 'break' ? '专注完成' : '休息结束') + '，' + prompt : prompt;
        for (const key of due) this.due[key].at = this.elapsed + config[key] * minute;
      }
    }
    const period = config.dayRhythm ? periodAt(hour) : '全天';
    const mood = motionPaused || config.companionPaused ? '暂停' : this.phase === 'focus' && !this.paused ? '专注' :
      this.elapsed < this.happyUntil ? '开心' : this.phase === 'break' ? '放松' :
      period === '夜深' ? '困倦' : period === '早晨' ? '活力' : period === '傍晚' ? '放松' : '自在';
    return {
      period, mood, hold, quiet, overlay, motionPaused, notice, error: this.error,
      bond: this.bonds.get(this.character) ?? 0, rounds: this.rounds,
      phase: this.phase, paused: this.paused, seconds: Math.ceil(this.remaining / 1000),
    };
  }
}

module.exports = { choices, defaults, periodAt, coversDisplay, badgeAnchor, bondStore, Companion };
