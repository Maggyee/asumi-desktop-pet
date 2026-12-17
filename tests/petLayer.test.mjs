import assert from 'node:assert/strict';
import test from 'node:test';
import layer from '../electron/petLayer.cjs';
import companion from '../electron/petCompanion.cjs';
import menu from '../electron/petMenu.cjs';
import prefs from '../electron/petPreferences.cjs';
import { resolveOverheadDisplay, formatWorkDisplay } from '../src/engine/petBubble.ts';

const display = { width: 1706, height: 1066 };

test('niri 26.04 tiled fullscreen has no tile position and a fractional scale rounding offset', () => {
  const window = { is_floating: false, layout: { window_size: [1707,1067], tile_pos_in_workspace_view: null } };
  assert.equal(companion.coversDisplay(window, display), true);
  assert.equal(companion.coversDisplay({ ...window, is_floating: true }, display), false);
  window.layout.window_size[1] -= 40;
  assert.equal(companion.coversDisplay(window, display), false);
});

test('game view keeps desktop size and origin and crops only off-screen pixels', () => {
  const box = { x: 1400.67, y: 660, w: 315, h: 426 };
  const view = layer.gameBox(box, display);
  assert.deepEqual(view, { x: 1401, y: 660, width: 305, height: 406, w: 305, h: 406,
    crop: [0, 0, 305/315, 406/426] });
  const all = layer.gameBox({ x: 95, y: 80, w: 340, h: 460 }, display);
  assert.deepEqual(all, { x: 95, y: 80, width: 340, height: 460, w: 340, h: 460, crop: [0,0,1,1] });
  assert.equal(layer.gameBox({ x: 300, y: 1150, w: 340, h: 460 }, display), null);
});

test('oversized pets keep logical size, including the original face position', () => {
  const box = { x: -160, y: -50, w: 920, h: 1242 };
  const view = layer.gameBox(box, display);
  assert.deepEqual(view.crop, [160/920, 50/1242, 760/920, 1066/1242]);
  assert.equal(view.width, 760);
  assert.equal(view.height, 1066);
  assert.ok(view.w <= 640 && view.h <= 640 && view.w * view.h < 191000);
  assert.equal(view.x + (.5 - view.crop[0]) * view.width / view.crop[2], box.x + box.w/2);
});

test('bubble points toward the eyes from the side with space, away from the face', () => {
  const face = { x: .5, y: .225, radius: .23 };
  const right = layer.bubblePoint({ x: 1429, y: 819, w: 340, h: 460 }, display, face);
  assert.ok(right.left && right.x < 1530 && right.y > 840 && right.y < 920);
  const left = layer.bubblePoint({ x: -70, y: 10, w: 340, h: 460 }, display, face);
  assert.ok(!left.left && left.x > 170 && left.y > 0);
  assert.ok(layer.bubblePoint({ x: -20, y: -360, w: 340, h: 460 }, display).y >= 0);
});

test('fullscreen overlay switch is independent of quiet mode and unavailable without layer support', () => {
  const state = { ...prefs.defaults, characters: [], visible: true };
  const find = layerSupported => menu.petMenuTemplate(state, { wayland: true, layerSupported },
    { preference: patch => Object.assign(state, patch) }).find(i => i.label === '窗口与跟随')
      .submenu.find(i => i.label === '全屏置顶');
  assert.equal(find(false), undefined);
  assert.equal(find(true).checked, true);
  find(true).click({ checked: false });
  assert.equal(find(true).checked, false);
  assert.equal(prefs.preferences(state).gameOverlay, false);
  assert.equal(state.fullscreenQuiet, true);
});

test('quiet fullscreen keeps motion live only on a visible overlay and pauses reminders', () => {
  const clock = new companion.Companion(null, false);
  const config = { ...prefs.defaults, characterId: 'a' };
  const env = { layerSupported: true, fullscreen: true };
  const tick = () => clock.update(500, 16, config, env);
  const active = tick();
  assert.equal(active.overlay, true);
  assert.equal(active.quiet, true);
  assert.equal(active.hold, '全屏免打扰');
  assert.equal(active.motionPaused, false);
  assert.equal(active.mood, '自在');
  config.companionPaused = true;
  assert.equal(tick().mood, '暂停');
  config.companionPaused = false;
  for (const key of ['suspended', 'hidden']) {
    env[key] = true;
    assert.equal(tick().overlay, false);
    assert.equal(tick().motionPaused, true);
    env[key] = false;
  }
  config.gameOverlay = false;
  assert.equal(tick().motionPaused, true);
  config.gameOverlay = true;
  env.layerSupported = false;
  assert.equal(tick().motionPaused, true);
  env.fullscreen = false;
  assert.equal(tick().motionPaused, false);
  assert.equal(tick().quiet, false);
});

test('overheadPoint centers above crown when space exists and falls back near top monitor edge', () => {
  const high = layer.overheadPoint({ x: 1224, y: 457, w: 612, h: 1019 }, display, { x: 0.5, y: 0.04 });
  assert.equal(high.above, true);
  assert.equal(high.x, 1530);
  assert.ok(high.y > 460 && high.y < 500);
  const clippedTop = layer.overheadPoint({ x: 600, y: 0, w: 400, h: 600 }, display, { x: 0.5, y: 0.04 });
  assert.equal(clippedTop.above, false);
});

test('overhead display separates ambient status pills from natural speech alerts', () => {
  const pill = resolveOverheadDisplay({
    chatPhase: 'idle', chatText: '', noticeText: '',
    workPhase: 'thinking', workText: 'Codex · 正在思考',
    companion: { phase: 'focus', paused: false, seconds: 1452, hold: '' },
  });
  assert.deepEqual(pill, { kind: 'pill', text: 'Codex 思考中 · 专注 24:12', pulsing: true });

  const waiting = formatWorkDisplay('waiting', 'Codex  🔵 等你确认\nAGY  🟣 正在思考');
  assert.deepEqual(waiting, { kind: 'speech', text: 'Codex 在等你确认哦', pulsing: false });

  const speech = resolveOverheadDisplay({
    chatPhase: 'reply', chatText: '呀，猫耳歪掉了……帮我扶一下嘛。', noticeText: '',
    workPhase: 'working', workText: 'AGY · 正在处理',
    companion: { phase: 'focus', paused: false, seconds: 600, hold: '' },
  });
  assert.deepEqual(speech, { kind: 'speech', text: '呀，猫耳歪掉了……帮我扶一下嘛。', pulsing: false });

  const empty = resolveOverheadDisplay({
    chatPhase: 'idle', chatText: '', noticeText: '',
    workPhase: 'idle', workText: '',
    companion: { phase: 'idle', paused: false, seconds: 0, hold: '' },
  });
  assert.equal(empty, null);
});
