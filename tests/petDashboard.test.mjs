import test from 'node:test';
import assert from 'node:assert/strict';
import { WorkTracker } from '../electron/petWork.cjs';
import { WorkMotion } from '../src/engine/petCompanion.ts';
import { createDefaultParams } from '../src/types/live2d.ts';
import { panelState, dispatch } from '../electron/petQuickPanel.cjs';
import { QuickCompanion } from '../electron/petQuick.cjs';
import { preferences } from '../electron/petPreferences.cjs';

function setup() {
  const rows = [];
  const work = new WorkTracker(s => rows.push(s));
  const event = (source, event, ms, key = 'a') => work.event({ source, event, key: key.repeat(16) }, ms);
  return { work, event, last: () => rows.at(-1), rows };
}

test('full screen keeps the latest result per client, then reports once without stale approval or task keys', () => {
  const { work, event, last, rows } = setup();
  event('codex', 'think', 0);
  work.display(true, true, 10);
  event('codex', 'approval', 20);
  event('agy', 'tool', 30);
  event('codex', 'stop', 140);
  event('agy', 'error', 500);
  work.tick(30000);
  assert.ok(rows.every(s => s.text === '' || !s.text.includes('确认')));
  work.display(false, true, 30001);
  assert.match(last().text, /Codex.*本轮结束\nAGY.*需要检查/);
  const n = rows.length;
  work.display(false, true, 32000);
  assert.equal(rows.length, n);
  work.tick(40000);
  assert.equal(last().text, '');
  work.display(true, true, 42000);
  work.display(false, true, 45000);
  assert.equal(last().text, '');
  assert.ok(work.dashboard(45001).every(t => t.recent.unread));
  work.read('codex');
  assert.equal(work.dashboard(45002)[0].recent.unread, false);
  assert.doesNotMatch(JSON.stringify(work.dashboard(45002)), /aaaaaaaaaaaaaaaa/);
  work.clear();
  assert.ok(work.dashboard(45003).every(t => !t.recent && !t.count));
});

test('only requested completions break quiet work mode and do not carry to a later job', () => {
  const { work, event, last, rows } = setup();
  work.display(false, true, 0);
  event('codex', 'think', 1);
  assert.equal(last().phase, 'thinking');
  assert.equal(last().text, '');
  work.watch('codex', true);
  event('agy', 'approval', 2);
  event('codex', 'stop', 3);
  assert.equal(last().phase, 'waiting');
  assert.match(last().text, /Codex.*结束\nAGY.*等你确认/);
  const n = rows.length;
  event('codex', 'stop', 4);
  assert.equal(rows.length, n);
  event('agy', 'after', 5);
  event('codex', 'think', 6);
  assert.equal(work.dashboard(6)[0].watched, false);
  event('codex', 'stop', 7);
  assert.equal(last().text, '');
  work.tick(700000);
  assert.equal(work.dashboard(700000)[1].recent.label, '状态已超时');
  event('agy', 'stop', 710000);
  assert.equal(work.dashboard(710000)[1].recent.label, '本轮结束');
});

test('quick commands reuse the reminder queue, validate available outfits and respect focus holds', () => {
  const { work } = setup();
  const state = { ...preferences(), characters: [{id:'shiki', supportsFullBody:true}, {id:'asumi'}],
    characterId:'asumi', companion: { phase:'idle', paused:false } };
  let now = 0;
  const quick = new QuickCompanion({ state: () => state, now: () => now });
  const timers = [];
  const ops = [];
  const context = { state, quick, work, preference: patch => Object.assign(state, patch),
    select: id => state.characterId = id, timer: x => timers.push(x),
    lock: v => ops.push(['lock', v]), settings: () => ops.push(['settings']) };
  const cmd = (action, v) => dispatch(action, v, context);
  const snapshot = () => panelState(state, quick, work, false);
  cmd('lock');
  cmd('settings');
  assert.deepEqual(ops, [['lock', true], ['settings']]);
  cmd('full', true);
  cmd('character', 'constructor');
  cmd('character', 'asumi_school');
  assert.equal(state.characterId, 'asumi');
  assert.equal(state.fullBody, false);
  cmd('character', 'shiki');
  cmd('full', true);
  assert.equal(snapshot().full, true);
  assert.equal(snapshot().outfits.length, 2);
  cmd('duration',15);
  cmd('duration',-1);
  assert.equal(state.focusMinutes,15);
  cmd('start');
  state.companion.hold='全屏免打扰';
  cmd('start');
  assert.deepEqual(timers,['start']);
  cmd('water', true);
  cmd('water', true);
  assert.equal(snapshot().water,600);
  assert.equal(quick.reminders.length,1);
  cmd('water', false);
  assert.equal(snapshot().water,0);
  quick.respond('10 分钟后提醒我喝水','asumi');
  now = 600000;
  assert.equal(quick.takeDue(),'喝水');
  assert.equal(snapshot().water,0);
});

test('task expressions differ without closing eyes or taking over captured facial features', () => {
  const poses = new Set();
  for (const phase of ['thinking','working','waiting','background','error','interrupted','done']) {
    const motion = new WorkMotion();
    const base = createDefaultParams();
    const p = { ...base };
    motion.apply(p,phase,.1,true,true,true);
    poses.add([p.ParamBrowLY,p.ParamBrowRY,p.ParamEyeLSmile,p.ParamBrowLAngle].join('/'));
    assert.equal(p.ParamEyeLOpen,base.ParamEyeLOpen);
    assert.equal(p.ParamEyeROpen,base.ParamEyeROpen);
    const captured={...base};
    motion.apply(captured,phase,.1,false,false,true);
    for (const k of Object.keys(base).filter(k=>/Brow|Mouth|Eye|Cheek|^ParamAngle/.test(k))) assert.equal(captured[k],base[k]);
  }
  assert.equal(poses.size,7);
});

test('attention gestures react once, fade on interruption and respect live lip sync', () => {
  for (const phase of ['waiting', 'error', 'done']) {
    const motion = new WorkMotion();
    function sample(state, mic = false) {
      const p = createDefaultParams();
      if (mic) p.ParamMouthOpenY = .03;
      motion.apply(p, state, .05, true, !mic, true);
      return p;
    }
    for (let i = 0; i < 9; i++) sample(phase);
    const peak = sample(phase).ParamMouthOpenY;
    assert.ok(peak > .2);
    const tracked = sample(phase, true);
    assert.equal(tracked.ParamMouthOpenY, .03);
    assert.equal(tracked.ParamMouthForm, createDefaultParams().ParamMouthForm);
    const fading = sample('working').ParamMouthOpenY;
    assert.ok(fading > 0 && fading < peak);
    for (let i = 0; i < 75; i++) {
      const p = sample(phase);
      if (i > 25) assert.ok(p.ParamMouthOpenY < .001);
    }
  }
});
