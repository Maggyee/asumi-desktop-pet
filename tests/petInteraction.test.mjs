import test from 'node:test';
import assert from 'node:assert/strict';
import { PetInteraction, petRegion } from '../src/engine/petInteraction.ts';
import { createDefaultParams } from '../src/types/live2d.ts';
import { computeEyeAndGazeParams } from '../src/engine/petFaceCompensation.ts';

test('touch regions follow fitted model, pan, zoom and the moving head', () => {
  const rig = { canvasWidth: 800, canvasHeight: 1100, eyeLCenter: [450, 250], eyeRCenter: [350, 250], mouthCenter: [400, 315] };
  const view = { zoom: 1.06, panX: 0.1, panY: -0.04 };
  for (const [width, height] of [[320, 430], [700, 1000], [460, 410]]) {
    const scale = Math.min(width / 800, height / 1100) * view.zoom;
    const hit = (px, py) => petRegion(width * 0.55 + (px - 400 + 28) * scale,
      height * 0.52 + (py - 550 - 35) * scale, width, height, rig, view, (x, y) => ({ x: x - 28, y: y + 35 }));
    assert.equal(hit(390, 140), 'hair');
    assert.equal(hit(360, 295), 'left');
    assert.equal(hit(440, 295), 'right');
    assert.equal(hit(400, 315), 'body');
    assert.equal(hit(400, 600), 'body');
  }
});

function sample(m, now, head = true, mouth = true) {
  const p = createDefaultParams();
  m.apply(p, now, head, mouth, 1);
  return p;
}
test('a slow stroke smiles, while face tracking owns the head, eyes and lips', () => {
  const m = new PetInteraction();
  m.stroke(90, true, 10);
  m.stroke(116, true, 40);
  assert.equal(m.busy, false);
  m.stroke(90, true, 170);
  const p = sample(m, 430);
  assert.ok(p.ParamAngleY < -5 && p.ParamMouthForm > 0.8 && p.ParamEyeLOpen > 0.8);
  const face = sample(m, 430, false, false);
  assert.equal(face.ParamAngleY, 0);
  assert.equal(face.ParamEyeLOpen, 1);
  assert.equal(face.ParamMouthForm, createDefaultParams().ParamMouthForm);
  assert.ok(face.ParamCheek > 0.5);
  assert.equal(sample(m, 1500).ParamEyeLSmile, 0);
});

test('a second tap redirects the reaction while long presses and cancelled pointers are ignored', () => {
  const m = new PetInteraction();
  m.down(1, 6, 12, 'left', 0);
  assert.equal(m.dragOffset(1, 8, 14), null);
  m.up(1, 'left', 140, false);
  assert.ok(sample(m, 340).ParamCheekPuff > 0.75);
  m.down(2, 6, 12, 'right', 410);
  const before = sample(m, 450);
  assert.ok(m.up(2, 'right', 450, false));
  assert.deepEqual(sample(m, 450), before);
  assert.ok(sample(m, 560).ParamEyeBallX > 0);
  m.down(3, 6, 12, 'right', 1500);
  m.up(3, 'right', 2100, false);
  assert.equal(sample(m, 2110).ParamCheekPuff, 0);
  m.down(4, 0, 0, 'hair', 2200);
  m.cancel();
  m.up(4, 'hair', 2250, false);
  assert.equal(m.busy, false);
});

test('all rapid taps land without a neutral frame, including opposite cheeks and repeated hair taps', () => {
  for (const hz of [15, 30, 60]) {
    const m = new PetInteraction();
    const zones = ['left', 'right', 'hair', 'hair', 'right', 'left'];
    let prev = createDefaultParams();
    const interval = Math.round(hz / 4);
    for (let i = 0; i < interval * zones.length; i++) {
      const now = 1000 * i / hz;
      if (i % interval === 0) {
        const zone = zones[i / interval];
        const before = sample(m, now);
        m.down(1, 0, 0, zone, now - 10);
        assert.ok(m.up(1, zone, now, false));
        assert.deepEqual(sample(m, now), before);
      }
      const p = sample(m, now);
      if (i >= interval) assert.ok(p.ParamCheek > .5);
      for (const key of ['ParamAngleX', 'ParamAngleY', 'ParamAngleZ']) {
        assert.ok(Math.abs(p[key] - prev[key]) * hz < 45, key + ' at ' + hz);
      }
      prev = p;
    }
    assert.deepEqual(sample(m, 4000), createDefaultParams());
    assert.equal(m.busy, false);
  }
});

test('one ongoing stroke sustains a smile without replaying speech or preventing a cheek tap', () => {
  const m = new PetInteraction();
  let events = 0;
  for (let i = 0; i < 60; i++) {
    if (m.stroke(i % 2 ? 60 : 85, true, i * 50)) events++;
    const p = sample(m, i * 50);
    if (i > 9) assert.ok(p.ParamMouthForm > .8 && p.ParamAngleY < -5);
  }
  assert.equal(events, 1);
  m.down(1, 0, 0, 'left', 2960);
  assert.ok(m.up(1, 'left', 3000, false));
  const mixed = sample(m, 3100);
  assert.ok(mixed.ParamMouthForm > .25 && mixed.ParamCheekPuff > .4);
  assert.ok(sample(m, 3200).ParamEyeBallX < -.35);
});

test('dragging and releasing preserve an ongoing touch and allow a new tap immediately', () => {
  const m = new PetInteraction();
  m.down(1, 0, 0, 'hair', 0);
  m.up(1, 'hair', 50, false);
  m.down(2, 5, 5, 'left', 300);
  assert.deepEqual(m.dragOffset(2, 12, 7), { x: 7, y: 2 });
  const before = sample(m, 325);
  m.move(7, 2, 325);
  assert.deepEqual(sample(m, 325), before);
  m.up(2, 'left', 350, true);
  m.down(3, 5, 5, 'right', 360);
  assert.ok(m.up(3, 'right', 380, false));
  assert.ok(sample(m, 600).ParamCheekPuff > .7);
});

test('drag releases hair, cord and skirt in order, never a cheek tap', () => {
  const m = new PetInteraction();
  m.down(1, 10, 0, 'right', 10);
  assert.deepEqual(m.dragOffset(1, 18, 0), { x: 8, y: 0 });
  m.move(20, 4, 30);
  assert.ok(m.force(31, 1).impulseX > 0);
  m.up(1, 'right', 40, true);
  assert.equal(sample(m, 200).ParamCheekPuff, 0);
  assert.ok(m.force(50, 1).impulseX < 0);
  assert.equal(m.force(50, 1).ribbonImpulseX, 0);
  assert.ok(m.force(102, 1).ribbonImpulseX < 0);
  assert.equal(m.force(102, 1).skirtImpulseX, 0);
  assert.ok(m.force(160, 1).skirtImpulseX < 0);
  assert.equal(m.force(700, 1), undefined);
});

test('rest gaze releases both a stationary and a continually moving distant cursor', () => {
  const m = new PetInteraction();
  const far = { x: 0.98, y: 0.1 };
  assert.equal(m.gaze(far, 0, 10, true), far);
  assert.ok(Math.abs(m.gaze(far, 0, 3900, true).x) <= 0.46);
  const near = { x: 0.1, y: 0 };
  assert.equal(m.gaze(near, 1, 4000, true), near);
  assert.equal(m.gaze(near, 2450, 6450, true).x, 0);
});

test('blink threshold is independent of gaze sensitivity and ignored in studio mode', () => {
  const input = { blinkL: 0.45, blinkR: 0.45, wideL: 0, wideR: 0, lookUp: 0, lookDown: 0.3,
    lookOutL: 0, lookOutR: 0.6, lookInL: 0, lookInR: 0, mirror: false, eyeSensitivity: 1.15 };
  const eye = (blinkThreshold, petMode = true) => computeEyeAndGazeParams({ ...input, blinkThreshold, petMode });
  assert.ok(eye(0.4).eyeLOpen > eye(0.15).eyeLOpen);
  assert.equal(eye(0.4).gazeX, eye(0.15).gazeX);
  assert.deepEqual(eye(0.4, false), eye(0.15, false));
});
