import test from 'node:test';
import assert from 'node:assert/strict';
import local from '../electron/petQuick.cjs';
import { ChatMotion } from '../src/engine/petCompanion.ts';
import { createDefaultParams } from '../src/types/live2d.ts';

function setup() {
  const state = { focusMinutes: 25, companion: { phase: 'idle', rounds: 0 } };
  let at = 0;
  const commands = [];
  const quick = new local.QuickCompanion({
    now: () => at,
    state: () => state,
    control: (...args) => commands.push(args),
  });
  const say = (s, id = 'a') => quick.respond(s, id, 13);
  return { quick, commands, state, say, advance: n => { at += n * 1000; } };
}

test('local focus commands respect existing timers, pauses and defaults', () => {
  const { commands, state, say } = setup();
  assert.equal(say('你觉得专注 15 分钟怎么样？'), null);
  say('暂停专注');
  say('专注0分钟');
  say('专注三小时以后');
  say('专注10000分钟');
  assert.equal(commands.length, 0);
  say('请帮我专注十五分钟！');
  assert.deepEqual(commands, [['start', 15]]);
  assert.equal(state.focusMinutes, 25);
  Object.assign(state.companion, { phase: 'focus', seconds: 127 });
  say('专注30分钟');
  assert.match(say('还剩多久？').text, /2 分钟7 秒/);
  say('暂停专注');
  say('继续计时');
  say('结束专注');
  assert.deepEqual(commands.slice(1), [['pause'], ['resume'], ['stop']]);
  Object.assign(state.companion, { phase: 'idle', hold: '全屏免打扰' });
  say('开始专注');
  assert.equal(commands.length, 4);
});

test('one-shot reminders run in due order and cancellation removes the most recently added item', () => {
  const { quick, say, advance } = setup();
  say('半小时后提醒我喝水');
  say('提醒我三分钟后伸懒腰');
  say('2 小时后提醒我看书');
  assert.match(say('查看提醒').text, /伸懒腰/);
  assert.match(say('取消上条提醒').text, /看书/);
  advance(179);
  assert.equal(quick.takeDue(), undefined);
  advance(1);
  assert.equal(quick.takeDue(), '伸懒腰');
  advance(1900);
  assert.equal(quick.takeDue(), '喝水');
  assert.equal(quick.takeDue(), undefined);
  say('０分钟后提醒我无效');
  say('26小时后提醒我超时');
  say('5分钟后提醒我');
  say('一秒后提醒我' + '字'.repeat(41));
  assert.equal(quick.next(), null);
});

test('names stay local to the selected character and gestures respond to the phrase', () => {
  const { say } = setup();
  say('以后叫我小锦');
  assert.match(say('我有点累').text, /小锦/);
  assert.equal(say('抱抱我').gesture, 'comfort');
  assert.equal(say('我做到了！').gesture, 'cheer');
  assert.doesNotMatch(say('你好', 'b').text, /小锦/);
  say('忘记我的称呼');
  assert.doesNotMatch(say('我是谁').text, /小锦/);
  assert.equal(say('请解释这个函数'), null);
});

test('compact input follows feet when possible, otherwise fits beside a clipped pet', () => {
  const area = { x: 0, y: 40, width: 1706, height: 1026 };
  const place = (x, y) => local.quickPosition({ x, y, w: 486, h: 658 }, area, 378, 102);
  assert.deepEqual(place(100, 90), { x: 154, y: 754 });
  assert.deepEqual(place(1317, 705), { x: 931, y: 958 });
  assert.deepEqual(place(-150, 700), { x: 344, y: 958 });
});

test('local reactions preserve tracked eyes, head, and microphone', () => {
  for (const gesture of ['cheer', 'comfort', 'nod']) {
    const motion = new ChatMotion();
    const base = createDefaultParams();
    const p = { ...base };
    motion.apply(p, 'reply', 1, 0.4, false, false, gesture);
    assert.notEqual(p.ParamBodyAngleY, base.ParamBodyAngleY);
    for (const key of ['ParamAngleX', 'ParamAngleY', 'ParamAngleZ', 'ParamEyeLOpen', 'ParamEyeROpen', 'ParamMouthForm', 'ParamMouthOpenY'])
      assert.equal(p[key], base[key]);
  }
});
