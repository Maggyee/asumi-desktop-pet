import test from 'node:test';
import assert from 'node:assert/strict';
import { cursorGaze, CursorMotion } from '../src/engine/petMotion.ts';

test('gaze origin matches fitted rig eyes and crosses the window edge continuously', () => {
  const rig = { canvasWidth: 800, canvasHeight: 1200, eyeLCenter: [440, 300], eyeRCenter: [360, 300] };
  const view = { zoom: 1.1, panX: 0, panY: -0.05 };
  const gaze = (x, y) => cursorGaze(x, y, 400, 600, rig, view);
  assert.ok(Math.abs(gaze(200, 150).y) < 1e-6);
  assert.ok(gaze(0, 150).x < -0.5);
  assert.ok(Math.abs(gaze(-1, 150).x - gaze(1, 150).x) < 0.01);
  const far = gaze(-1300, -400);
  assert.ok(far.x < -0.8 && far.y > 0.15 && Math.hypot(far.x, far.y) <= 1);
});

test('eyes lead the turn, then the head, then shoulders at 30 and 60 fps', () => {
  for (const fps of [30, 60]) {
    const motion = new CursorMotion();
    const params = { ParamBrowLY: 0, ParamBrowRY: 0 };
    motion.apply(params, { x: 1, y: 0 }, 1 / fps, 0);
    assert.ok(params.ParamEyeBallX / 0.95 > params.ParamAngleX / 20);
    assert.ok(params.ParamAngleX / 20 > params.ParamBodyAngleX / 7.5);
    for (let i = 1; i < fps; i++) motion.apply(params, { x: 1, y: 0 }, 1 / fps, i / fps);
    assert.ok(params.ParamBodyAngleX > 7.4 && params.ParamAngleX <= 20);
  }
});
