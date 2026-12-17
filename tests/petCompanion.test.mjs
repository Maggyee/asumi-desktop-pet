import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import core from '../electron/petCompanion.cjs';
import prefs from '../electron/petPreferences.cjs';
import menu from '../electron/petMenu.cjs';
import { CompanionMotion, focusBadge } from '../src/engine/petCompanion.ts';
import { createDefaultParams } from '../src/types/live2d.ts';

function fixture(overrides = {}, store) {
  const config = { ...prefs.defaults, characterId: 'a', ...overrides };
  const clock = new core.Companion(store, config.rememberBond);
  let ms = 0;
  const env = {};
  function tick(seconds = 0, command) {
    ms += seconds * 1000;
    return clock.update(ms, 14, config, env, command);
  }
  function advance(seconds) {
    while (seconds > 5) { tick(5); seconds -= 5; }
    return tick(seconds);
  }
  tick();
  return { config, env, tick, advance };
}

test('day rhythm respects local hour and can be disabled without affecting the clock', () => {
  assert.deepEqual([0, 5, 6, 9, 10, 17, 18, 22, 23].map(core.periodAt),
    ['夜深', '夜深', '早晨', '早晨', '白天', '白天', '傍晚', '傍晚', '夜深']);
  const c = new core.Companion();
  const cfg = { ...prefs.defaults, characterId: 'a' };
  assert.equal(c.update(0, 23, cfg).mood, '困倦');
  assert.equal(c.update(1, 23, { ...cfg, dayRhythm: false }).mood, '自在');
  assert.equal(c.update(2, 23, cfg, {}, 'start').mood, '专注');
});

test('only genuine interactions improve mood, score is capped and there is no penalty for absence', () => {
  const { tick, advance, config } = fixture();
  assert.equal(tick(0, 'touch').mood, '开心');
  assert.equal(tick(1, 'touch').bond, 1);
  assert.equal(advance(25).mood, '自在');
  advance(5);
  assert.equal(tick(0, 'touch').bond, 2);
  for (let i = 0; i < 110; i++) { advance(31); tick(0, 'touch'); }
  assert.equal(tick().bond, 100);
  config.characterId = 'b';
  assert.equal(tick().bond, 0);
  config.touchStrength = 0;
  assert.equal(tick(0, 'touch').bond, 0);
  config.characterId = 'a';
  assert.equal(tick(12000).bond, 100);
});

test('only aggregate per-character scores persist after opt-in, clear also works after a restart', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'companion-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'pet-bonds.json');
  const store = core.bondStore(dir);
  const { tick, config } = fixture({}, store);
  tick(0, 'touch');
  assert.ok(!fs.existsSync(file));
  config.rememberBond = true;
  tick();
  config.characterId = 'b';
  tick(1, 'touch');
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), { a: 1, b: 1 });
  const next = fixture({ rememberBond: true }, store);
  assert.equal(next.tick().bond, 1);
  assert.equal(next.tick(0, 'clear').bond, 0);
  assert.ok(!fs.existsSync(file));
  next.tick(1, 'touch');
  next.config.rememberBond = false;
  next.tick();
  assert.ok(!fs.existsSync(file));
  fs.writeFileSync(file, '{"a":10000,"b":-1,"c":false}');
  assert.equal(store.load().size, 0);
});

test('focus, pause, resume and rest preserve the original durations until next round', () => {
  const { tick, advance, config } = fixture({ focusMinutes: 1, breakMinutes: 1 });
  assert.equal(focusBadge(tick(0, 'start')), '专注  01:00');
  advance(20);
  config.focusMinutes = 25;
  config.breakMinutes = 5;
  tick(0, 'pause');
  assert.equal(focusBadge(advance(120)), '已暂停  00:40');
  tick(0, 'resume');
  const rest = advance(40);
  assert.equal(rest.phase, 'break');
  assert.equal(rest.rounds, 1);
  assert.equal(rest.bond, 3);
  assert.equal(rest.seconds, 60);
  assert.match(rest.notice, /专注完成/);
  assert.equal(tick().notice, '');
  assert.match(advance(60).notice, /休息结束/);
  assert.equal(tick().phase, 'idle');
  assert.equal(tick(0, 'start').seconds, 1500);
  assert.equal(tick(0, 'stop').phase, 'idle');
  assert.equal(tick().rounds, 1);
});

test('hide, suspend, manual pause and fullscreen are independent holds with no reminder backlog', () => {
  const { tick, advance, env, config } = fixture({ focusMinutes: 1, waterMinutes: 15 });
  tick(0, 'start');
  advance(20);
  env.fullscreen = true;
  const full = tick();
  assert.equal(full.quiet, true);
  assert.equal(focusBadge(full), '');
  assert.equal(tick(1, 'touch').bond, 0);
  assert.equal(advance(1000).seconds, 40);
  config.companionPaused = true;
  env.fullscreen = false;
  assert.equal(tick().quiet, false);
  assert.equal(advance(20).seconds, 40);
  config.companionPaused = false;
  env.hidden = true;
  tick();
  assert.equal(advance(20).seconds, 40);
  env.suspended = true;
  env.hidden = false;
  assert.equal(advance(200).seconds, 40);
  env.suspended = false;
  assert.equal(tick().notice, '');
  assert.equal(advance(5).seconds, 35);
  env.fullscreen = true;
  config.fullscreenQuiet = false;
  assert.equal(advance(5).seconds, 30);
  assert.equal(tick(86400).seconds, 30);
});

test('water and movement reminders coalesce during focus and reset on interval change', () => {
  const { tick, advance, config } = fixture({ waterMinutes: 30, moveMinutes: 30, focusMinutes: 45 });
  tick(0, 'start');
  assert.equal(advance(1800).notice, '');
  const done = advance(900);
  assert.match(done.notice, /专注完成.*走走.*水/);
  assert.equal(tick().notice, '');
  config.waterMinutes = 15;
  config.moveMinutes = 0;
  tick();
  assert.match(advance(900).notice, /水/);
  assert.equal(tick().notice, '');
  config.waterMinutes = 0;
  tick();
  assert.equal(advance(900).notice, '');
});

test('fullscreen geometry ignores ordinary maximized windows and supports explicit flags', () => {
  const display = { width: 1706, height: 1066 };
  const win = { layout: { tile_pos_in_workspace_view: [0, 0], window_size: [1707, 1067] } };
  assert.ok(core.coversDisplay(win, display));
  assert.ok(!core.coversDisplay({ ...win, is_fullscreen: false }, display));
  win.layout.tile_pos_in_workspace_view[1] = 40;
  assert.ok(!core.coversDisplay(win, display));
  assert.ok(core.coversDisplay({ is_fullscreen: true }, display));
  assert.ok(!core.coversDisplay(undefined, display));
});

test('day rhythm never closes eyes and yields to face tracking and lip sync', () => {
  const motion = new CompanionMotion();
  const base = createDefaultParams();
  const sleepy = { ...base };
  const night = { mood: '困倦', hold: '', bond: 0 };
  motion.apply(sleepy, night, 1, 0.05, true, true, true);
  assert.ok(sleepy.ParamAngleY < 0);
  assert.equal(sleepy.ParamEyeLOpen, 1);
  assert.equal(sleepy.ParamEyeROpen, 1);
  const tracked = { ...base };
  motion.apply(tracked, night, 2, 0.05, true, false, false);
  assert.deepEqual(tracked, base);
  motion.apply(tracked, { ...night, mood: '开心' }, 3, 0.05, true, true, false);
  assert.ok(tracked.ParamCheek > base.ParamCheek);
  assert.equal(tracked.ParamMouthForm, base.ParamMouthForm);
});

test('a new task fades out a resting pose without dropping the head offset in a single frame', () => {
  const motion = new CompanionMotion();
  function sample(i, working) {
    const p = createDefaultParams();
    motion.apply(p, { mood: '困倦' }, i / 60, 1 / 60, true, true, true, working);
    return p.ParamAngleY;
  }
  let last;
  for (let i = 0; i < 180; i++) last = sample(i, false);
  assert.ok(last < -4);
  assert.ok(Math.abs(sample(180, true) - last) < .4);
  for (let i = 181; i < 300; i++) last = sample(i, true);
  assert.ok(Math.abs(last) < .01);
});

test('time settings are constrained and tray commands follow the current phase', () => {
  assert.equal(prefs.preferences({ focusMinutes: false }).focusMinutes, 25);
  assert.equal(prefs.preferences({ waterMinutes: 9999 }).waterMinutes, 0);
  const { config, tick } = fixture();
  const commands = [];
  const items = () => menu.petMenuTemplate({ ...config, characters: [], visible: true, companion: tick() }, {},
    { companion: cmd => { commands.push(cmd); tick(0, cmd); } }).find(i => i.label === '桌宠设置').submenu;
  for (const label of ['开始专注', '暂停专注', '继续专注', '结束本轮']) {
    items().find(i => i.label?.startsWith(label)).click();
  }
  assert.deepEqual(commands, ['start', 'pause', 'resume', 'stop']);
});

test('a partially offscreen pet keeps the focus badge and resize corner inside the visible window', () => {
  const size = { width: 1706, height: 1066 };
  assert.deepEqual(core.badgeAnchor({ x: 808, y: 512, w: 900, h: 1218 }, size),
    { x: 449, width: 882, inset: 664, rightInset: 2 });
  assert.deepEqual(core.badgeAnchor({ x: -175, y: 0, w: 375, h: 500 }, size),
    { x: 275, width: 184, inset: 0, rightInset: 0 });
});
