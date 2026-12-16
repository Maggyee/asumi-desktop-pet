export interface EyeGazeRawInput {
  lidL?: number;
  lidR?: number;
  blinkL: number;
  blinkR: number;
  wideL: number;
  wideR: number;
  lookOutL: number;
  lookInL: number;
  lookOutR: number;
  lookInR: number;
  lookUp: number;
  lookDown: number;
  lookDownL?: number;
  lookDownR?: number;
  blinkThreshold?: number;
  eyeSensitivity: number;
  mirror: boolean;
  petMode: boolean;
  calibrationGazeX?: number;
  calibrationGazeY?: number;
  calibrationBlink?: number;
  calibrationBlinkL?: number;
  calibrationBlinkR?: number;
}

export interface EyeGazeOutput {
  eyeLOpen: number;
  eyeROpen: number;
  gazeX: number;
  gazeY: number;
  rawGazeX: number;
  rawGazeY: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function remapDeadzone(value: number, floor: number, ceil: number): number {
  if (value <= floor) return 0;
  if (ceil <= floor) return 1;
  return clamp((value - floor) / (ceil - floor), 0, 1);
}

function applySoftDeadzone(value: number, deadzone: number, innerSlope = 0.14): number {
  const abs = Math.abs(value);
  const sign = value < 0 ? -1 : 1;
  if (abs <= deadzone) {
    return value * innerSlope;
  }
  const innerEnd = deadzone * innerSlope;
  const excess = (abs - deadzone) / Math.max(0.001, 1 - deadzone);
  return sign * clamp(innerEnd + excess * (1 - innerEnd), 0, 1);
}

/**
 * Compute Live2D eye-open and pupil gaze parameters from raw ARKit blendshapes.
 * In `petMode`, applies per-eye downward-gaze blink deadzone compensation,
 * smart symmetric blink alignment (keeping intentional single-eye winks intact),
 * and soft gaze centering so looking down-right at a desktop pet stays natural.
 */
export function computeEyeAndGazeParams(input: EyeGazeRawInput): EyeGazeOutput {
  const mirrorSign = input.mirror ? -1 : 1;
  const eyeSens = input.eyeSensitivity;

  const rawGazeX = ((input.lookOutR - input.lookInR) + (input.lookInL - input.lookOutL)) * 0.95;
  const rawGazeY = (input.lookUp - input.lookDown) * 1.35;

  if (!input.petMode) {
    const rawEyeOpenL = clamp(1 - input.blinkL * 1.38 * eyeSens + input.wideL * 0.42, 0, 1.25);
    const rawEyeOpenR = clamp(1 - input.blinkR * 1.38 * eyeSens + input.wideR * 0.42, 0, 1.25);
    return {
      eyeLOpen: input.mirror ? rawEyeOpenR : rawEyeOpenL,
      eyeROpen: input.mirror ? rawEyeOpenL : rawEyeOpenR,
      gazeX: clamp(rawGazeX * eyeSens * mirrorSign, -1, 1),
      gazeY: clamp(rawGazeY * eyeSens, -1, 1),
      rawGazeX,
      rawGazeY,
    };
  }

  // Pet mode: per-eye lookDown & calibration floor so asymmetric camera angle doesn't skew L vs R
  const lookDownL = input.lookDownL ?? input.lookDown;
  const lookDownR = input.lookDownR ?? input.lookDown;
  // Keep moderate downward squints open. A visibly open lid vetoes a false
  // blink score, while a small measured gap still permits a rapid blink/wink.
  function closure(score: number, down: number, baseline = 0, gap?: number) {
    const bias = clamp(input.blinkThreshold ?? 0.24, 0.12, 0.44) - 0.24;
    const floor = Math.max(0.24 + down * 0.18, Math.min(0.45, baseline + 0.035)) + bias;
    const t = remapDeadzone(score, floor, Math.max(0.56 + bias, floor + 0.19));
    const lidEvidence = gap === undefined ? 1 : 1 - remapDeadzone(gap, 0.105, 0.215);
    return t * t * (3 - 2 * t) * lidEvidence;
  }
  let adjBlinkL = closure(input.blinkL, lookDownL, input.calibrationBlinkL ?? input.calibrationBlink, input.lidL);
  let adjBlinkR = closure(input.blinkR, lookDownR, input.calibrationBlinkR ?? input.calibrationBlink, input.lidR);

  // Align L/R blink granularity smoothly during normal blinks & open states while preserving winks
  const diff = Math.abs(adjBlinkL - adjBlinkR);
  const syncStrength = 1 - clamp((diff - 0.22) / 0.24, 0, 1); // 1 when diff <= 0.22, 0 when diff >= 0.46 (wink)
  if (syncStrength > 0) {
    const minB = Math.min(adjBlinkL, adjBlinkR);
    const maxB = Math.max(adjBlinkL, adjBlinkR);
    // Favor wide-open when relaxed (minB near 0 & maxB mild), and crisp full closure when blinking
    const closeBias = clamp((maxB - 0.22) / 0.35, 0, 1);
    const targetBlink = lerp(minB, maxB, closeBias);
    adjBlinkL = lerp(adjBlinkL, targetBlink, syncStrength);
    adjBlinkR = lerp(adjBlinkR, targetBlink, syncStrength);
  }

  // Pupil sensitivity must not amplify a partial squint into a full closure.
  const rawEyeOpenL = (1 - adjBlinkL) * (1 + input.wideL * 0.12);
  const rawEyeOpenR = (1 - adjBlinkR) * (1 + input.wideR * 0.12);

  // Gaze centering: lift default top-webcam downward pitch unless user explicitly calibrated posture
  const centeredGazeX =
    input.calibrationGazeX !== undefined ? rawGazeX - input.calibrationGazeX : rawGazeX;
  const centeredGazeY =
    input.calibrationGazeY !== undefined ? rawGazeY - input.calibrationGazeY : rawGazeY + 0.36;

  const gazeX = clamp(
    applySoftDeadzone(clamp(centeredGazeX * 0.85 * eyeSens, -1, 1), 0.24) * mirrorSign,
    -1,
    1
  );
  const gazeY = clamp(
    applySoftDeadzone(clamp(centeredGazeY * 0.82 * eyeSens, -1, 1), 0.24),
    -1,
    1
  );

  return {
    eyeLOpen: input.mirror ? rawEyeOpenR : rawEyeOpenL,
    eyeROpen: input.mirror ? rawEyeOpenL : rawEyeOpenR,
    gazeX,
    gazeY,
    rawGazeX,
    rawGazeY,
  };
}

/** Lid gap / corner distance, corrected for normalized coordinates on a 4:3 input.
 * Using distances instead of y differences also works when the head is tilted.
 */
export function measureLids(points: readonly { x: number; y: number }[]) {
  const distance = (a: number, b: number) =>
    Math.hypot((points[a].x - points[b].x) * 4 / 3, points[a].y - points[b].y);
  const ratio = (outer: number, inner: number, top: number, bottom: number) => {
    const width = distance(outer, inner);
    return width > 0.025 ? distance(top, bottom) / width : undefined;
  };
  if (points.length < 387) return {};
  return { lidL: ratio(263, 362, 386, 374), lidR: ratio(33, 133, 159, 145) };
}
