import test from 'node:test';
import assert from 'node:assert/strict';

test('petMode keeps eyes open and gaze natural when looking down-right at pet under top webcam', async () => {
  const { computeEyeAndGazeParams } = await import('../src/engine/petFaceCompensation.ts');

  const res = computeEyeAndGazeParams({
    blinkL: 0.26,
    blinkR: 0.27,
    wideL: 0,
    wideR: 0,
    lookOutL: 0.15,
    lookInL: 0.0,
    lookOutR: 0.0,
    lookInR: 0.18,
    lookUp: 0.0,
    lookDown: 0.50,
    eyeSensitivity: 1.15,
    mirror: true,
    petMode: true,
  });

  // Relaxed downward-gaze eyelids stay naturally bright & open
  assert.ok(res.eyeLOpen >= 0.92, `expected open left eye, got ${res.eyeLOpen}`);
  assert.ok(res.eyeROpen >= 0.92, `expected open right eye, got ${res.eyeROpen}`);
  // Gaze stays near straight-ahead instead of staring sharply downward
  assert.ok(Math.abs(res.gazeY) <= 0.35, `expected near-centered gazeY, got ${res.gazeY}`);
});

test('petMode closes eyes cleanly on fast 30fps natural blinks (peak ~0.55) and single-eye winks', async () => {
  const { computeEyeAndGazeParams } = await import('../src/engine/petFaceCompensation.ts');

  const fastNaturalBlink = computeEyeAndGazeParams({
    blinkL: 0.55,
    blinkR: 0.56,
    wideL: 0,
    wideR: 0,
    lookOutL: 0,
    lookInL: 0,
    lookOutR: 0,
    lookInR: 0,
    lookUp: 0,
    lookDown: 0.45,
    eyeSensitivity: 1.15,
    mirror: true,
    petMode: true,
  });

  assert.ok(
    fastNaturalBlink.eyeLOpen <= 0.05,
    `expected closed left eye on fast blink (0.55), got ${fastNaturalBlink.eyeLOpen}`
  );
  assert.ok(
    fastNaturalBlink.eyeROpen <= 0.05,
    `expected closed right eye on fast blink (0.56), got ${fastNaturalBlink.eyeROpen}`
  );

  // Single-eye wink (raw left closed at 0.56, raw right relaxed at 0.24 while looking down)
  const wink = computeEyeAndGazeParams({
    blinkL: 0.56,
    blinkR: 0.24,
    wideL: 0,
    wideR: 0,
    lookOutL: 0,
    lookInL: 0,
    lookOutR: 0,
    lookInR: 0,
    lookUp: 0,
    lookDown: 0.45,
    eyeSensitivity: 1.15,
    mirror: false,
    petMode: true,
  });

  assert.ok(wink.eyeLOpen <= 0.05, `expected winking left eye closed, got ${wink.eyeLOpen}`);
  assert.ok(wink.eyeROpen >= 0.98, `expected open right eye during wink, got ${wink.eyeROpen}`);
});

test('petMode aligns slightly asymmetric left/right blink scores to identical crisp granularity', async () => {
  const { computeEyeAndGazeParams } = await import('../src/engine/petFaceCompensation.ts');

  // Natural blink where one eye reports 0.56 and the other lags at 0.49
  const alignedBlink = computeEyeAndGazeParams({
    blinkL: 0.49,
    blinkR: 0.56,
    wideL: 0,
    wideR: 0,
    lookOutL: 0,
    lookInL: 0,
    lookOutR: 0,
    lookInR: 0,
    lookUp: 0,
    lookDown: 0.40,
    eyeSensitivity: 1.15,
    mirror: true,
    petMode: true,
  });

  assert.ok(
    Math.abs(alignedBlink.eyeLOpen - alignedBlink.eyeROpen) <= 0.02,
    `expected L/R eyeOpen aligned, got L=${alignedBlink.eyeLOpen} R=${alignedBlink.eyeROpen}`
  );
  assert.ok(alignedBlink.eyeLOpen <= 0.05 && alignedBlink.eyeROpen <= 0.05);
});

test('petMode gaze and blink calibration centers user sitting posture to straight-ahead', async () => {
  const { computeEyeAndGazeParams } = await import('../src/engine/petFaceCompensation.ts');

  const probe = computeEyeAndGazeParams({
    blinkL: 0.34,
    blinkR: 0.34,
    wideL: 0,
    wideR: 0,
    lookOutL: 0.0,
    lookInL: 0.35,
    lookOutR: 0.35,
    lookInR: 0.0,
    lookUp: 0.0,
    lookDown: 0.55,
    eyeSensitivity: 1.15,
    mirror: true,
    petMode: true,
  });

  const calibrated = computeEyeAndGazeParams({
    blinkL: 0.34,
    blinkR: 0.34,
    wideL: 0,
    wideR: 0,
    lookOutL: 0.0,
    lookInL: 0.35,
    lookOutR: 0.35,
    lookInR: 0.0,
    lookUp: 0.0,
    lookDown: 0.55,
    eyeSensitivity: 1.15,
    mirror: true,
    petMode: true,
    calibrationGazeX: probe.rawGazeX,
    calibrationGazeY: probe.rawGazeY,
    calibrationBlink: 0.34,
  });

  assert.ok(Math.abs(calibrated.gazeX) < 0.05, `expected calibrated gazeX near 0, got ${calibrated.gazeX}`);
  assert.ok(Math.abs(calibrated.gazeY) < 0.05, `expected calibrated gazeY near 0, got ${calibrated.gazeY}`);
  assert.ok(calibrated.eyeLOpen >= 0.98, `expected calibrated relaxed eye open, got ${calibrated.eyeLOpen}`);
});

test('studio default mode (petMode=false) preserves original linear blink and gaze behavior', async () => {
  const { computeEyeAndGazeParams } = await import('../src/engine/petFaceCompensation.ts');

  const studio = computeEyeAndGazeParams({
    blinkL: 0.36,
    blinkR: 0.36,
    wideL: 0,
    wideR: 0,
    lookOutL: 0,
    lookInL: 0,
    lookOutR: 0,
    lookInR: 0,
    lookUp: 0,
    lookDown: 0.50,
    eyeSensitivity: 1.15,
    mirror: true,
    petMode: false,
  });

  assert.ok(studio.eyeLOpen < 0.5, `expected original Studio linear sensitivity, got ${studio.eyeLOpen}`);
  assert.ok(studio.gazeY < -0.6, `expected original Studio raw downward gaze, got ${studio.gazeY}`);
});

test('measured open lids veto false blink scores, including high gaze sensitivity', async () => {
  const { computeEyeAndGazeParams, measureLids } = await import('../src/engine/petFaceCompensation.ts');
  const points = Array.from({ length: 478 }, () => ({ x: 0, y: 0 }));
  points[263].x = points[33].x = 0.09;
  points[374].y = 0.033;
  points[145].y = 0.007;
  const lids = measureLids(points);
  const probe = {
    ...lids, blinkL: 0.63, blinkR: 0.72, wideL: 0, wideR: 0,
    lookOutL: 0, lookInL: 0, lookOutR: 0, lookInR: 0,
    lookUp: 0, lookDown: 0.5, eyeSensitivity: 1.8, mirror: false, petMode: true,
  };
  const result = computeEyeAndGazeParams(probe);
  assert.ok(result.eyeLOpen > 0.98 && result.eyeROpen < 0.02);
  const mirrored = computeEyeAndGazeParams({ ...probe, mirror: true });
  assert.equal(mirrored.eyeLOpen, result.eyeROpen);
  assert.equal(mirrored.eyeROpen, result.eyeLOpen);
  const squint = computeEyeAndGazeParams({ ...probe, lidL: undefined, blinkL: 0.37, blinkR: 0.36 });
  assert.ok(squint.eyeLOpen > 0.9 && squint.eyeROpen > 0.9);
});
