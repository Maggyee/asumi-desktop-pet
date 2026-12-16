import type { FaceLandmarker } from '@mediapipe/tasks-vision';
import type { FaceTrackingConfig, ParamId, ParamValues, TrackingTelemetry } from '../types/live2d';
import { OneEuroFilter } from './bezierWarp';
import { computeEyeAndGazeParams, measureLids } from './petFaceCompensation';

interface CalibrationOffsets {
  yaw: number;
  pitch: number;
  roll: number;
  mouthOpen: number;
  gazeX?: number;
  gazeY?: number;
  blinkL?: number;
  blinkR?: number;
}

const WASM_LOCAL = './mediapipe/wasm';
const MODEL_LOCAL = './mediapipe/face_landmarker.task';

/** MediaPipe FaceLandmarker internally downscales to ~192/256; feeding 256x192 cuts upload & inference latency 3x-5x. */
const INFER_W = 256;
const INFER_H = 192;

const TRACKED_PARAM_KEYS: readonly ParamId[] = [
  'ParamAngleX',
  'ParamAngleY',
  'ParamAngleZ',
  'ParamBodyAngleX',
  'ParamBodyAngleY',
  'ParamBodyAngleZ',
  'ParamEyeLOpen',
  'ParamEyeROpen',
  'ParamEyeLSmile',
  'ParamEyeRSmile',
  'ParamEyeBallX',
  'ParamEyeBallY',
  'ParamBrowLY',
  'ParamBrowRY',
  'ParamBrowLAngle',
  'ParamBrowRAngle',
  'ParamBrowLForm',
  'ParamBrowRForm',
  'ParamMouthOpenY',
  'ParamMouthForm',
  'ParamMouthFunnel',
  'ParamMouthPucker',
  'ParamMouthX',
  'ParamCheekPuff',
  'ParamCheek',
];

const SNAPPY_PARAM_SET = new Set<ParamId>([
  'ParamEyeLOpen',
  'ParamEyeROpen',
  'ParamEyeLSmile',
  'ParamEyeRSmile',
  'ParamEyeBallX',
  'ParamEyeBallY',
  'ParamMouthOpenY',
  'ParamMouthForm',
  'ParamMouthFunnel',
  'ParamMouthPucker',
  'ParamMouthX',
]);

/** Hold last valid face pose briefly across single-frame motion blur dropouts (ms). */
const FACE_DROPOUT_GRACE_MS = 180;

type VideoWithVfc = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: () => void) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};

interface WorkerResultMsg {
  type: 'result';
  hasFace: boolean;
  landmarks?: Float32Array;
  lidL?: number;
  lidR?: number;
  blendshapes?: Record<string, number>;
  matrix?: Float32Array | null;
  inferMs: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function matrixToEulerDeg(m: Float32Array | number[]): { yaw: number; pitch: number; roll: number } {
  const r00 = m[0];
  const r10 = m[4];
  const r11 = m[5];
  const r12 = m[6];
  const r20 = m[8];
  const r21 = m[9];
  const r22 = m[10];

  const sy = Math.sqrt(r00 * r00 + r10 * r10);
  const singular = sy < 1e-6;
  let pitch: number;
  let yaw: number;
  let roll: number;

  if (!singular) {
    pitch = Math.atan2(r21, r22);
    yaw = Math.atan2(-r20, sy);
    roll = Math.atan2(r10, r00);
  } else {
    pitch = Math.atan2(-r12, r11);
    yaw = Math.atan2(-r20, sy);
    roll = 0;
  }

  const rad2deg = 180 / Math.PI;
  return { yaw: yaw * rad2deg, pitch: pitch * rad2deg, roll: roll * rad2deg };
}

/**
 * High-FPS VBridger-style ARKit 52 Blendshape Tracker powered by:
 * - Off-main-thread Web Worker MediaPipe FaceLandmarker on downscaled 256x192 ImageBitmaps
 *   (zero WebGL2 render-thread stutter + 3x-5x faster inference)
 * - Dual-stage One-Euro + 120Hz presentation interpolation for silky movement on high-refresh displays
 */
export class WebcamFaceTracker {
  private landmarker: FaceLandmarker | null = null;
  private worker: Worker | null = null;
  private cancelWorkerInit?: () => void;
  private workerReady = false;
  private workerBusy = false;
  private downscaleCanvas: HTMLCanvasElement | null = null;
  private downscaleCtx: CanvasRenderingContext2D | null = null;

  private video: HTMLVideoElement | null = null;
  private stream: MediaStream | null = null;
  private running = false;
  private paused = false;
  private powerSave = false;
  private overlay = false;
  private lastCaptureMs = -Infinity;
  private sessionSeq = 0;
  private lastVideoTime = -1;
  private videoFrameSeq = 0;
  private lastDispatchedFrameSeq = -1;
  private vfcHandle: number | null = null;
  private vfcActive = false;
  private lastVfcMs = -Infinity;
  private lastDetectMs = performance.now();
  private lastRenderMs = performance.now();
  private lastFaceDetectedMs = 0;
  private frameCounter = 0;
  private processedFrames = 0;
  private fpsTimestamp = performance.now();
  private currentFps = 0;

  private pendingConfig: FaceTrackingConfig | null = null;
  private pendingPetEyeComp = false;

  private calibration: CalibrationOffsets = { yaw: 0, pitch: 0, roll: 0, mouthOpen: 0 };
  private lastRawPose: {
    yaw: number;
    pitch: number;
    roll: number;
    mouthOpen: number;
    gazeX: number;
    gazeY: number;
    blinkL: number;
    blinkR: number;
  } = { yaw: 0, pitch: 0, roll: 0, mouthOpen: 0, gazeX: 0, gazeY: 0, blinkL: 0, blinkR: 0 };
  private filters = new Map<ParamId, OneEuroFilter>();
  private bsMap: Record<string, number> = {};
  private targetBuf: Partial<ParamValues> = {};
  /** One-Euro filtered pose updated on each real inference result (~30-60 Hz). */
  private filteredTarget: Partial<ParamValues> = {};
  /** Continuously interpolated pose advanced every render frame (60-120+ Hz). */
  private smoothed: Partial<ParamValues> = {};
  private hasTrackedPose = false;
  private latestLandmarks: Array<{ x: number; y: number; z: number }> = [];
  private telemetryBuf: TrackingTelemetry = {
    active: false,
    fps: 0,
    faceDetected: false,
    confidence: 0,
    headYaw: 0,
    headPitch: 0,
    headRoll: 0,
    jawOpen: 0,
    eyeBlinkL: 0,
    eyeBlinkR: 0,
  };

  private stopVfc(videoEl: HTMLVideoElement | null): void {
    if (this.vfcHandle !== null && videoEl) {
      const v = videoEl as VideoWithVfc;
      if (typeof v.cancelVideoFrameCallback === 'function') {
        try {
          v.cancelVideoFrameCallback(this.vfcHandle);
        } catch {
          // Ignore stale callback cancellation
        }
      }
    }
    this.vfcHandle = null;
    this.vfcActive = false;
  }

  private startVfc(videoEl: HTMLVideoElement): void {
    this.stopVfc(videoEl);
    const v = videoEl as VideoWithVfc;
    if (typeof v.requestVideoFrameCallback !== 'function') return;
    this.vfcActive = true;
    this.lastVfcMs = performance.now();
    const onFrame = () => {
      if (this.video !== videoEl) {
        this.vfcHandle = null;
        this.vfcActive = false;
        return;
      }
      this.lastVfcMs = performance.now();
      this.videoFrameSeq++;
      // Immediately dispatch to off-thread worker as soon as a camera frame arrives!
      this.tryDispatchWorkerFrame();
      this.vfcHandle = v.requestVideoFrameCallback!(onFrame);
    };
    this.vfcHandle = v.requestVideoFrameCallback(onFrame);
  }

  private async ensureWorker(): Promise<boolean> {
    if (this.worker && this.workerReady) return true;
    if (typeof Worker === 'undefined' || typeof createImageBitmap === 'undefined') {
      return false;
    }

    const baseHref = typeof window !== 'undefined' ? window.location.href : 'http://127.0.0.1/';
    const wasmUrl = new URL(WASM_LOCAL, baseHref).href;
    const modelUrl = new URL(MODEL_LOCAL, baseHref).href;

    return new Promise<boolean>((resolve) => {
      let w: Worker;
      try {
        w = new Worker(new URL('./faceTracker.worker.ts', import.meta.url), { type: 'module' });
      } catch {
        resolve(false);
        return;
      }
      this.worker = w;
      const finish = (ready: boolean) => {
        if (this.worker !== w) return;
        window.clearTimeout(timeout);
        this.cancelWorkerInit = undefined;
        this.workerReady = ready;
        this.workerBusy = false;
        if (!ready) {
          w.terminate();
          this.worker = null;
        }
        resolve(ready);
      };
      this.cancelWorkerInit = () => finish(false);
      const timeout = window.setTimeout(this.cancelWorkerInit, 12000);
      w.onmessage = ({ data }) => {
        if (this.worker !== w) return;
        if (data.type === 'ready') finish(true);
        else if (data.type === 'error') finish(false);
        else if (data.type === 'result') this.handleWorkerResult(data);
      };
      w.onerror = () => {
        if (this.worker !== w) return;
        if (this.workerReady) this.stop();
        else finish(false);
      };
      try {
        w.postMessage({ type: 'init', wasmUrl, modelUrl });
      } catch {
        finish(false);
      }
    });
  }

  private hasNewVideoFrame(video: HTMLVideoElement): boolean {
    // Some compositors stop presenting the obscured video element while
    // its media clock continues. Resume the callback path as soon as it fires.
    if (this.vfcActive && performance.now() - this.lastVfcMs < 120) {
      return this.videoFrameSeq !== this.lastDispatchedFrameSeq;
    }
    return video.currentTime !== this.lastVideoTime;
  }

  private tryDispatchWorkerFrame(): void {
    if (
      !this.running ||
      this.paused ||
      !this.pendingConfig ||
      !this.worker ||
      !this.workerReady ||
      this.workerBusy ||
      !this.video ||
      this.video.readyState < 2 ||
      this.video.videoWidth === 0
    ) {
      return;
    }

    const captureTs = performance.now();
    if (!this.hasNewVideoFrame(this.video)) return;
    if (captureTs - this.lastVfcMs >= 120 && captureTs - this.lastCaptureMs < 30) return;
    if (this.powerSave && captureTs - this.lastCaptureMs < 64) return;
    this.lastCaptureMs = captureTs;
    this.workerBusy = true;
    this.lastDispatchedFrameSeq = this.videoFrameSeq;
    this.lastVideoTime = this.video.currentTime;
    const captureSeq = this.sessionSeq;

    createImageBitmap(this.video, {
      resizeWidth: INFER_W,
      resizeHeight: INFER_H,
      resizeQuality: 'low',
    })
      .then((bitmap) => {
        if (!this.running || captureSeq !== this.sessionSeq || !this.worker) {
          bitmap.close();
          return;
        }
        this.worker.postMessage(
          { type: 'frame', bitmap, timestampMs: captureTs, includeLandmarks: !this.pendingPetEyeComp, overlay: this.overlay },
          [bitmap]
        );
      })
      .catch(() => {
        if (captureSeq === this.sessionSeq) this.workerBusy = false;
      });
  }

  private handleWorkerResult(msg: WorkerResultMsg): void {
    this.workerBusy = false;
    if (!this.running) return;

    const now = performance.now();
    this.recordInferenceFps(now);

    if (!msg.hasFace) {
      this.latestLandmarks = [];
      // Immediately grab next fresh camera frame if one arrived while worker was busy
      this.tryDispatchWorkerFrame();
      return;
    }

    this.lastFaceDetectedMs = now;
    // Unpack compact Float32Array into landmark array (reuse objects to avoid GC churn)
    const flat = msg.landmarks;
    if (flat) {
      const count = Math.floor(flat.length / 3);
      if (this.latestLandmarks.length !== count) {
        this.latestLandmarks = Array.from({ length: count }, () => ({ x: 0, y: 0, z: 0 }));
      }
      for (let i = 0; i < count; i++) {
        const pt = this.latestLandmarks[i];
        pt.x = flat[i * 3];
        pt.y = flat[i * 3 + 1];
        pt.z = flat[i * 3 + 2];
      }
    }

    const bs = msg.blendshapes ?? {};
    let rawYaw = 0;
    let rawPitch = 0;
    let rawRoll = 0;
    if (msg.matrix && msg.matrix.length >= 12) {
      const euler = matrixToEulerDeg(msg.matrix);
      rawYaw = euler.yaw;
      rawPitch = euler.pitch;
      rawRoll = euler.roll;
    }

    const dt = Math.min(Math.max((now - this.lastDetectMs) / 1000, 0.004), 0.1);
    this.lastDetectMs = now;

    if (this.pendingConfig) {
      this.applyBlendshapesToTarget(
        bs,
        rawYaw,
        rawPitch,
        rawRoll,
        dt,
        this.pendingConfig,
        this.pendingPetEyeComp,
        msg
      );
    }

    // Immediately pull next fresh frame if ready so latency stays minimal!
    this.tryDispatchWorkerFrame();
  }

  public getProcessedFrames(): number {
    return this.processedFrames;
  }

  public getCameraLabel(): string | undefined {
    return this.stream?.getVideoTracks()[0]?.label;
  }

  private recordInferenceFps(now: number): void {
    this.processedFrames++;
    this.frameCounter++;
    const fpsElapsed = now - this.fpsTimestamp;
    if (fpsElapsed >= 500) {
      const measured = (this.frameCounter * 1000) / fpsElapsed;
      this.currentFps =
        this.currentFps > 0 ? Math.round(this.currentFps * 0.4 + measured * 0.6) : Math.round(measured);
      this.frameCounter = 0;
      this.fpsTimestamp = now;
    }
  }

  private applyBlendshapesToTarget(
    bs: Record<string, number>,
    rawYaw: number,
    rawPitch: number,
    rawRoll: number,
    dt: number,
    config: FaceTrackingConfig,
    petEyeCompensation: boolean,
    lids: { lidL?: number; lidR?: number }
  ): void {
    const rawJaw = bs.jawOpen ?? 0;

    const mirrorSign = config.mirror ? -1 : 1;
    const headSens = config.headSensitivity;
    const eyeSens = config.eyeSensitivity;
    const mouthSens = config.mouthSensitivity;

    const yawDeg = clamp((rawYaw - this.calibration.yaw) * 1.18 * headSens * mirrorSign, -30, 30);
    const pitchDeg = clamp(-(rawPitch - this.calibration.pitch) * 1.28 * headSens, -30, 30);
    const rollDeg = clamp((rawRoll - this.calibration.roll) * 1.08 * headSens * mirrorSign, -30, 30);

    const blinkL = bs.eyeBlinkLeft ?? 0;
    const blinkR = bs.eyeBlinkRight ?? 0;
    const wideL = bs.eyeWideLeft ?? 0;
    const wideR = bs.eyeWideRight ?? 0;
    const squintL = bs.eyeSquintLeft ?? 0;
    const squintR = bs.eyeSquintRight ?? 0;
    const lookOutL = bs.eyeLookOutLeft ?? 0;
    const lookInL = bs.eyeLookInLeft ?? 0;
    const lookOutR = bs.eyeLookOutRight ?? 0;
    const lookInR = bs.eyeLookInRight ?? 0;
    const lookUp = ((bs.eyeLookUpLeft ?? 0) + (bs.eyeLookUpRight ?? 0)) * 0.5;
    const lookDownL = bs.eyeLookDownLeft ?? 0;
    const lookDownR = bs.eyeLookDownRight ?? 0;
    const lookDown = (lookDownL + lookDownR) * 0.5;

    const eyeGaze = computeEyeAndGazeParams({
      blinkL,
      blinkR,
      lidL: lids.lidL,
      lidR: lids.lidR,
      wideL,
      wideR,
      lookOutL,
      lookInL,
      lookOutR,
      lookInR,
      lookUp,
      lookDown,
      lookDownL,
      lookDownR,
      eyeSensitivity: eyeSens,
      blinkThreshold: config.petBlinkThreshold,
      mirror: config.mirror,
      petMode: petEyeCompensation,
      calibrationGazeX: this.calibration.gazeX,
      calibrationGazeY: this.calibration.gazeY,
      calibrationBlinkL: this.calibration.blinkL,
      calibrationBlinkR: this.calibration.blinkR,
    });

    this.lastRawPose = {
      yaw: rawYaw,
      pitch: rawPitch,
      roll: rawRoll,
      mouthOpen: rawJaw,
      gazeX: eyeGaze.rawGazeX,
      gazeY: eyeGaze.rawGazeY,
      blinkL,
      blinkR,
    };

    const smileScoreL = clamp((bs.mouthSmileLeft ?? 0) * 0.72 + squintL * 0.65, 0, 1);
    const smileScoreR = clamp((bs.mouthSmileRight ?? 0) * 0.72 + squintR * 0.65, 0, 1);

    const browUpInner = bs.browInnerUp ?? 0;
    const browUpL = bs.browOuterUpLeft ?? 0;
    const browUpR = bs.browOuterUpRight ?? 0;
    const browDownL = bs.browDownLeft ?? 0;
    const browDownR = bs.browDownRight ?? 0;
    const rawBrowLY = clamp((browUpL * 0.72 + browUpInner * 0.52 - browDownL * 1.15) * 1.28, -1, 1);
    const rawBrowRY = clamp((browUpR * 0.72 + browUpInner * 0.52 - browDownR * 1.15) * 1.28, -1, 1);
    const rawBrowLAngle = clamp((browUpInner - browDownL) * 0.95, -1, 1);
    const rawBrowRAngle = clamp((browUpInner - browDownR) * 0.95, -1, 1);
    const rawBrowLForm = clamp((browUpL + browUpInner * 0.5 - browDownL) * 0.85, -1, 1);
    const rawBrowRForm = clamp((browUpR + browUpInner * 0.5 - browDownR) * 0.85, -1, 1);

    const jawFloor = petEyeCompensation
      ? Math.max(0.025, Math.min(this.calibration.mouthOpen, 0.15))
      : this.calibration.mouthOpen * 0.5;
    const mouthOpenY = clamp((rawJaw - jawFloor) * 1.78 * mouthSens, 0, 1);
    const smileAvg = ((bs.mouthSmileLeft ?? 0) + (bs.mouthSmileRight ?? 0)) * 0.5;
    const frownAvg = ((bs.mouthFrownLeft ?? 0) + (bs.mouthFrownRight ?? 0)) * 0.5;
    const pucker = clamp((bs.mouthPucker ?? 0) * 1.45 * mouthSens, 0, 1);
    const funnel = clamp((bs.mouthFunnel ?? 0) * 1.55 * mouthSens, 0, 1);
    const mouthSide = ((bs.mouthRight ?? 0) - (bs.mouthLeft ?? 0)) * 1.5 * mirrorSign;
    const mouthForm = clamp(smileAvg * 1.4 - frownAvg * 1.15 - pucker * 0.55, -1, 1);
    const cheekPuff = clamp((bs.cheekPuff ?? 0) * 1.5, 0, 1);
    const cheek = clamp(0.2 + smileAvg * 0.72 + cheekPuff * 0.35 + ((bs.cheekSquintLeft ?? 0) + (bs.cheekSquintRight ?? 0)) * 0.125, 0, 1);

    const target = this.targetBuf;
    target.ParamAngleX = yawDeg;
    target.ParamAngleY = pitchDeg;
    target.ParamAngleZ = rollDeg;
    target.ParamBodyAngleX = clamp(yawDeg * 0.36, -15, 15);
    target.ParamBodyAngleY = clamp(pitchDeg * 0.22, -10, 10);
    target.ParamBodyAngleZ = clamp(rollDeg * 0.4, -12, 12);
    target.ParamEyeLOpen = eyeGaze.eyeLOpen;
    target.ParamEyeROpen = eyeGaze.eyeROpen;
    target.ParamEyeLSmile = config.mirror ? smileScoreR : smileScoreL;
    target.ParamEyeRSmile = config.mirror ? smileScoreL : smileScoreR;
    target.ParamEyeBallX = eyeGaze.gazeX;
    target.ParamEyeBallY = eyeGaze.gazeY;
    target.ParamBrowLY = config.mirror ? rawBrowRY : rawBrowLY;
    target.ParamBrowRY = config.mirror ? rawBrowLY : rawBrowRY;
    target.ParamBrowLAngle = config.mirror ? rawBrowRAngle : rawBrowLAngle;
    target.ParamBrowRAngle = config.mirror ? rawBrowLAngle : rawBrowRAngle;
    target.ParamBrowLForm = config.mirror ? rawBrowRForm : rawBrowLForm;
    target.ParamBrowRForm = config.mirror ? rawBrowLForm : rawBrowRForm;
    target.ParamMouthOpenY = mouthOpenY;
    target.ParamMouthForm = mouthForm;
    target.ParamMouthFunnel = funnel;
    target.ParamMouthPucker = pucker;
    target.ParamMouthX = clamp(mouthSide, -1, 1);
    target.ParamCheekPuff = cheekPuff;
    target.ParamCheek = cheek;

    // Stage 1: Per-channel One-Euro Adaptive Low-Pass Filtering
    // High beta ensures rapid head shakes track immediately with zero sluggish drag
    const invSmooth = 1 - clamp(config.smoothing, 0, 1);
    const baseMinCutoff = 0.75 + invSmooth * 2.4;
    const baseBeta = 0.08 + invSmooth * 0.42;

    for (let i = 0; i < TRACKED_PARAM_KEYS.length; i++) {
      const key = TRACKED_PARAM_KEYS[i];
      const val = target[key]!;
      let f = this.filters.get(key);
      const isSnappy = SNAPPY_PARAM_SET.has(key);
      const lid = petEyeCompensation && (key === 'ParamEyeLOpen' || key === 'ParamEyeROpen');
      const minC = lid ? 10 : isSnappy ? baseMinCutoff * 2.2 : baseMinCutoff;
      const beta = isSnappy ? baseBeta * 2.4 : baseBeta;
      if (!f) {
        f = new OneEuroFilter(minC, beta);
        this.filters.set(key, f);
      } else {
        f.setParams(minC, beta);
      }
      const filtered = f.filter(val, dt);
      // Keep short, confirmed blinks intact. Presentation smoothing still
      // interpolates between samples at the render rate.
      this.filteredTarget[key] = lid && (val < 0.05 || val > 0.96) ? val : filtered;
    }

    this.hasTrackedPose = true;
  }

  /** Advance continuously interpolated output on every 60-120Hz render frame. */
  private advancePresentationSmoothing(config: FaceTrackingConfig, renderDt: number): void {
    if (!this.hasTrackedPose) return;
    const s = clamp(config.smoothing, 0, 1);
    const baseRate = 30 + (1 - s) * 32;
    const snappyRate = 52 + (1 - s) * 40;
    const baseAlpha = 1 - Math.exp(-renderDt * baseRate);
    const snappyAlpha = 1 - Math.exp(-renderDt * snappyRate);

    for (let i = 0; i < TRACKED_PARAM_KEYS.length; i++) {
      const key = TRACKED_PARAM_KEYS[i];
      const dst = this.filteredTarget[key];
      if (dst === undefined) continue;
      const cur = this.smoothed[key];
      if (cur === undefined) {
        this.smoothed[key] = dst;
      } else {
        const a = SNAPPY_PARAM_SET.has(key) ? snappyAlpha : baseAlpha;
        this.smoothed[key] = cur + (dst - cur) * a;
      }
    }
  }

  private fillTelemetry(
    active: boolean,
    faceDetected: boolean,
    confidence: number
  ): TrackingTelemetry {
    const t = this.telemetryBuf;
    t.active = active;
    t.fps = this.currentFps;
    t.faceDetected = faceDetected;
    t.confidence = confidence;
    t.headYaw = faceDetected ? (this.smoothed.ParamAngleX ?? 0) : 0;
    t.headPitch = faceDetected ? (this.smoothed.ParamAngleY ?? 0) : 0;
    t.headRoll = faceDetected ? (this.smoothed.ParamAngleZ ?? 0) : 0;
    t.jawOpen = faceDetected ? (this.smoothed.ParamMouthOpenY ?? 0) : 0;
    t.eyeBlinkL = faceDetected ? clamp(1 - (this.smoothed.ParamEyeLOpen ?? 1), 0, 1) : 0;
    t.eyeBlinkR = faceDetected ? clamp(1 - (this.smoothed.ParamEyeROpen ?? 1), 0, 1) : 0;
    return t;
  }

  public async start(
    videoEl: HTMLVideoElement,
    unsupportedMessage = 'Camera access is unavailable.'
  ): Promise<void> {
    this.stop();
    const session = this.sessionSeq;
    this.video = videoEl;

    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error(unsupportedMessage);
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: 480, max: 640 },
          height: { ideal: 360, max: 480 },
          facingMode: 'user',
          frameRate: { ideal: 30, max: 30 },
        },
        audio: false,
      });
      if (session !== this.sessionSeq) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }

      this.stream = stream;
      stream.getVideoTracks()[0]?.addEventListener('ended', () => {
        if (this.stream === stream) this.stop();
      }, { once: true });
      await this.attachVideo(this.video);
      if (session !== this.sessionSeq) return;

      // Prefer off-main-thread Web Worker so MediaPipe never stalls the 120Hz WebGL2 render loop!
      const useWorker = await this.ensureWorker();
      if (session !== this.sessionSeq) return;

      if (!useWorker && !this.landmarker) {
        const { FaceLandmarker, FilesetResolver } = await import('@mediapipe/tasks-vision');
        if (session !== this.sessionSeq) return;
        const fileset = await FilesetResolver.forVisionTasks(WASM_LOCAL);
        if (session !== this.sessionSeq) return;

        const createLandmarker = (delegate: 'GPU' | 'CPU') =>
          FaceLandmarker.createFromOptions(fileset, {
            baseOptions: { modelAssetPath: MODEL_LOCAL, delegate },
            outputFaceBlendshapes: true,
            outputFacialTransformationMatrixes: true,
            runningMode: 'VIDEO',
            numFaces: 1,
            minFaceDetectionConfidence: 0.42,
            minFacePresenceConfidence: 0.42,
            minTrackingConfidence: 0.42,
          });

        let landmarker: FaceLandmarker;
        try {
          landmarker = await createLandmarker('GPU');
        } catch {
          if (session !== this.sessionSeq) return;
          landmarker = await createLandmarker('CPU');
        }
        if (session !== this.sessionSeq) {
          landmarker.close();
          return;
        }
        this.landmarker = landmarker;

        if (!this.downscaleCanvas && typeof document !== 'undefined') {
          this.downscaleCanvas = document.createElement('canvas');
          this.downscaleCanvas.width = INFER_W;
          this.downscaleCanvas.height = INFER_H;
          this.downscaleCtx = this.downscaleCanvas.getContext('2d', { willReadFrequently: false });
        }
      }

      this.running = true;
      const now = performance.now();
      this.lastDetectMs = now;
      this.lastRenderMs = now;
      this.lastFaceDetectedMs = 0;
      this.fpsTimestamp = now;
      this.frameCounter = 0;
      this.currentFps = 0;
      this.hasTrackedPose = false;
      this.lastDispatchedFrameSeq = -1;
      this.workerBusy = false;
      if (this.video) {
        this.startVfc(this.video);
      }
    } catch (err) {
      if (session !== this.sessionSeq) return;
      this.stop();
      throw err;
    }
  }

  public async attachVideo(videoEl: HTMLVideoElement): Promise<void> {
    if (this.video !== videoEl) {
      this.stopVfc(this.video);
      if (this.video) this.video.srcObject = null;
      this.video = videoEl;
    }

    const stream = this.stream;
    if (!stream || videoEl.srcObject === stream) return;
    this.lastVideoTime = -1;
    this.lastDispatchedFrameSeq = -1;
    videoEl.srcObject = stream;
    try {
      await videoEl.play();
      this.startVfc(videoEl);
    } catch (err) {
      if (this.video === videoEl && this.stream === stream) throw err;
    }
  }

  public stop(): void {
    this.sessionSeq++;
    this.cancelWorkerInit?.();
    this.worker?.terminate();
    this.worker = null;
    this.workerReady = false;
    try { this.landmarker?.close(); } catch { /* still release camera tracks */ }
    this.landmarker = null;
    this.pendingConfig = null;
    this.lastVideoTime = -1;
    this.running = false;
    this.workerBusy = false;
    this.stopVfc(this.video);
    this.latestLandmarks = [];
    this.filters.clear();
    this.filteredTarget = {};
    this.smoothed = {};
    this.hasTrackedPose = false;
    this.lastFaceDetectedMs = 0;
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    if (this.video) {
      this.video.srcObject = null;
      this.video = null;
    }
  }

  public setPaused(paused: boolean) {
    this.paused = paused;
  }

  public calibrateNeutral(): boolean {
    if (!this.hasTrackedPose || performance.now() - this.lastFaceDetectedMs > FACE_DROPOUT_GRACE_MS) return false;
    const pose = this.lastRawPose;
    if (pose.blinkL > 0.5 || pose.blinkR > 0.5) return false;
    this.calibration = { ...pose };
    return true;
  }

  public getLandmarks(): Array<{ x: number; y: number; z: number }> {
    return this.latestLandmarks;
  }

  public isRunning(): boolean {
    return this.running;
  }

  public step(
    config: FaceTrackingConfig,
    options?: { petEyeCompensation?: boolean; powerSave?: boolean; overlay?: boolean }
  ): { params: Partial<ParamValues> | null; telemetry: TrackingTelemetry } {
    this.overlay = Boolean(options?.overlay);
    this.powerSave = Boolean(options?.powerSave);
    this.pendingConfig = config;
    this.pendingPetEyeComp = Boolean(options?.petEyeCompensation);

    if (!this.running || this.paused || !this.video || this.video.readyState < 2) {
      return {
        params: null,
        telemetry: this.fillTelemetry(this.running, false, 0),
      };
    }

    const now = performance.now();
    const renderDt = Math.min(Math.max((now - this.lastRenderMs) / 1000, 0.002), 0.05);
    this.lastRenderMs = now;

    // Fast path: dedicated Web Worker (100% non-blocking 120Hz WebGL2 render loop!)
    if (this.worker && this.workerReady) {
      this.tryDispatchWorkerFrame();
      this.advancePresentationSmoothing(config, renderDt);
      const faceAlive =
        this.hasTrackedPose &&
        now - this.lastFaceDetectedMs <= FACE_DROPOUT_GRACE_MS;
      return {
        params: faceAlive ? this.smoothed : null,
        telemetry: this.fillTelemetry(true, faceAlive, faceAlive ? 0.97 : 0),
      };
    }

    // Fallback path: main-thread inference on downscaled 256x192 canvas
    if (!this.landmarker) {
      return {
        params: null,
        telemetry: this.fillTelemetry(this.running, false, 0),
      };
    }

    const hasNewCameraFrame = this.hasNewVideoFrame(this.video);

    if (!hasNewCameraFrame || now - this.lastDetectMs < (this.powerSave ? 64 : 49)) {
      this.advancePresentationSmoothing(config, renderDt);
      const faceAlive =
        this.hasTrackedPose &&
        now - this.lastFaceDetectedMs <= FACE_DROPOUT_GRACE_MS;
      return {
        params: faceAlive ? this.smoothed : null,
        telemetry: this.fillTelemetry(true, faceAlive, faceAlive ? 0.96 : 0),
      };
    }

    const dt = Math.min(Math.max((now - this.lastDetectMs) / 1000, 0.004), 0.1);
    this.lastDetectMs = now;
    this.lastVideoTime = this.video.currentTime;
    this.lastDispatchedFrameSeq = this.videoFrameSeq;
    this.recordInferenceFps(now);

    let inferSource: HTMLVideoElement | HTMLCanvasElement = this.video;
    if (this.downscaleCanvas && this.downscaleCtx) {
      this.downscaleCtx.drawImage(this.video, 0, 0, INFER_W, INFER_H);
      inferSource = this.downscaleCanvas;
    }

    const result = this.landmarker.detectForVideo(inferSource, now);
    const hasFace = result.faceLandmarks && result.faceLandmarks.length > 0;

    if (!hasFace) {
      this.latestLandmarks = [];
      if (this.hasTrackedPose && now - this.lastFaceDetectedMs <= FACE_DROPOUT_GRACE_MS) {
        this.advancePresentationSmoothing(config, renderDt);
        return {
          params: this.smoothed,
          telemetry: this.fillTelemetry(true, true, 0.72),
        };
      }
      return {
        params: null,
        telemetry: this.fillTelemetry(true, false, 0),
      };
    }

    this.lastFaceDetectedMs = now;
    this.latestLandmarks = result.faceLandmarks[0];

    const bs = this.bsMap;
    for (const k in bs) bs[k] = 0;
    if (result.faceBlendshapes && result.faceBlendshapes[0]) {
      const cats = result.faceBlendshapes[0].categories;
      for (let i = 0; i < cats.length; i++) {
        bs[cats[i].categoryName] = cats[i].score;
      }
    }

    let rawYaw = 0;
    let rawPitch = 0;
    let rawRoll = 0;
    if (result.facialTransformationMatrixes && result.facialTransformationMatrixes[0]) {
      const euler = matrixToEulerDeg(result.facialTransformationMatrixes[0].data);
      rawYaw = euler.yaw;
      rawPitch = euler.pitch;
      rawRoll = euler.roll;
    }

    this.applyBlendshapesToTarget(
      bs,
      rawYaw,
      rawPitch,
      rawRoll,
      dt,
      config,
      Boolean(options?.petEyeCompensation),
      measureLids(this.latestLandmarks)
    );
    this.advancePresentationSmoothing(config, renderDt);

    return {
      params: this.smoothed,
      telemetry: this.fillTelemetry(true, true, 0.97),
    };
  }
}

export class AudioLipSyncAnalyzer {
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private stream: MediaStream | null = null;
  private data: Uint8Array<ArrayBuffer> | null = null;
  private smoothVol = 0;
  private sessionSeq = 0;

  public async start(): Promise<void> {
    this.stop();
    const seq = ++this.sessionSeq;
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    if (seq !== this.sessionSeq) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    this.stream = stream;
    this.ctx = new AudioContext();
    const src = this.ctx.createMediaStreamSource(this.stream);
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 256;
    src.connect(this.analyser);
    this.data = new Uint8Array(new ArrayBuffer(this.analyser.frequencyBinCount));
  }

  public isRunning(): boolean {
    return this.stream !== null && this.analyser !== null;
  }

  public stop(): void {
    this.sessionSeq++;
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
    this.analyser = null;
    this.data = null;
    this.smoothVol = 0;
  }

  public getMouthOpen(): number {
    if (!this.analyser || !this.data) return 0;
    this.analyser.getByteTimeDomainData(this.data);
    let sum = 0;
    for (let i = 0; i < this.data.length; i++) {
      const n = (this.data[i] - 128) / 128;
      sum += n * n;
    }
    const rms = Math.sqrt(sum / this.data.length);
    const raw = clamp((rms - 0.018) * 6.5, 0, 1);
    this.smoothVol += (raw - this.smoothVol) * 0.38;
    return this.smoothVol;
  }
}
