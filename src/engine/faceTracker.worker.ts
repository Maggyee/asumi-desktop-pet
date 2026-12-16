import { measureLids } from './petFaceCompensation';
import { FaceLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';

interface InitMessage {
  type: 'init';
  wasmUrl: string;
  modelUrl: string;
}

interface FrameMessage {
  type: 'frame';
  bitmap: ImageBitmap;
  timestampMs: number;
  includeLandmarks: boolean;
  overlay: boolean;
}

interface DisposeMessage {
  type: 'dispose';
}

type WorkerInMessage = InitMessage | FrameMessage | DisposeMessage;

const USED_BLENDSHAPES = new Set<string>([
  'jawOpen',
  'eyeBlinkLeft',
  'eyeBlinkRight',
  'eyeWideLeft',
  'eyeWideRight',
  'eyeSquintLeft',
  'eyeSquintRight',
  'eyeLookOutLeft',
  'eyeLookInLeft',
  'eyeLookOutRight',
  'eyeLookInRight',
  'eyeLookUpLeft',
  'eyeLookUpRight',
  'eyeLookDownLeft',
  'eyeLookDownRight',
  'mouthSmileLeft',
  'mouthSmileRight',
  'mouthFrownLeft',
  'mouthFrownRight',
  'mouthPucker',
  'mouthFunnel',
  'mouthLeft',
  'mouthRight',
  'browInnerUp',
  'browOuterUpLeft',
  'browOuterUpRight',
  'browDownLeft',
  'browDownRight',
  'cheekPuff',
  'cheekSquintLeft',
  'cheekSquintRight',
]);

let landmarker: FaceLandmarker | null = null;
let activeDelegate: 'GPU' | 'CPU' = 'CPU';
let lastTimestampMs = 0;
let createCpu: (() => Promise<FaceLandmarker>) | undefined;
let samples = 0, slow = 0;

// Only try once per camera session. Keep serving frames from the current
// detector until its replacement is ready, and leave it intact on failure.
function checkGpuLoad(overlay: boolean, ms: number) {
  if (!createCpu) return;
  if (!overlay) {
    samples = slow = 0;
    return;
  }
  if (ms > 60) slow++;
  if (++samples < 14) return;
  const overloaded = slow >= 10;
  samples = slow = 0;
  if (!overloaded) return;
  const build = createCpu;
  createCpu = undefined;
  const previous = landmarker;
  void build().then(cpu => {
    if (landmarker !== previous) {
      cpu.close();
      return;
    }
    landmarker = cpu;
    activeDelegate = 'CPU';
    previous?.close();
    self.postMessage({ type: 'delegate', delegate: activeDelegate });
  }, () => { /* GPU tracking stays active */ });
}

async function initLandmarker(wasmUrl: string, modelUrl: string): Promise<'GPU' | 'CPU'> {
  if (landmarker) return activeDelegate;
  // A module worker cannot use importScripts. The ESM loader explicitly
  // registers ModuleFactory on globalThis, unlike the classic WASM bundle.
  const fileset = await FilesetResolver.forVisionTasks(wasmUrl, true);

  // MediaPipe clears ModuleFactory after each initialization. Give the CPU
  // loader a separate module identity so its registration runs on fallback.
  const cpuFileset = { ...fileset, wasmLoaderPath: fileset.wasmLoaderPath + '#cpu' };
  const create = (delegate: 'GPU' | 'CPU') =>
    FaceLandmarker.createFromOptions(delegate === 'CPU' ? cpuFileset : fileset, {
      baseOptions: { modelAssetPath: modelUrl, delegate },
      outputFaceBlendshapes: true,
      outputFacialTransformationMatrixes: true,
      runningMode: 'VIDEO',
      numFaces: 1,
      minFaceDetectionConfidence: 0.42,
      minFacePresenceConfidence: 0.42,
      minTrackingConfidence: 0.42,
    });

  try {
    landmarker = await create('GPU');
    activeDelegate = 'GPU';
    createCpu = () => create('CPU');
  } catch {
    landmarker = await create('CPU');
    activeDelegate = 'CPU';
  }
  return activeDelegate;
}

self.onmessage = async (event: MessageEvent<WorkerInMessage>) => {
  const msg = event.data;
  if (!msg) return;

  if (msg.type === 'init') {
    try {
      const delegate = await initLandmarker(msg.wasmUrl, msg.modelUrl);
      self.postMessage({ type: 'ready', delegate });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      self.postMessage({ type: 'error', message });
    }
    return;
  }

  if (msg.type === 'dispose') {
    if (landmarker) {
      try {
        landmarker.close();
      } catch {
        // ignore
      }
      landmarker = null;
    }
    return;
  }

  if (msg.type === 'frame') {
    const { bitmap } = msg;
    if (!landmarker) {
      bitmap.close();
      self.postMessage({ type: 'result', hasFace: false, inferMs: 0 });
      return;
    }

    const t0 = performance.now();
    // MediaPipe VIDEO mode requires strictly monotonically increasing timestamps
    const ts = msg.timestampMs > lastTimestampMs ? msg.timestampMs : lastTimestampMs + 1;
    lastTimestampMs = ts;

    try {
      const result = landmarker.detectForVideo(bitmap, ts);
      const inferMs = performance.now() - t0;
      checkGpuLoad(msg.overlay, inferMs);
      const hasFace = Boolean(result.faceLandmarks && result.faceLandmarks.length > 0);

      if (!hasFace) {
        self.postMessage({ type: 'result', hasFace: false, inferMs });
        return;
      }

      const rawLms = result.faceLandmarks[0];
      const landmarks = msg.includeLandmarks ? new Float32Array(rawLms.length * 3) : undefined;
      for (let i = 0; landmarks && i < rawLms.length; i++) {
        const lm = rawLms[i];
        landmarks[i * 3] = lm.x;
        landmarks[i * 3 + 1] = lm.y;
        landmarks[i * 3 + 2] = lm.z;
      }

      const blendshapes: Record<string, number> = {};
      if (result.faceBlendshapes && result.faceBlendshapes[0]) {
        const cats = result.faceBlendshapes[0].categories;
        for (let i = 0; i < cats.length; i++) {
          const c = cats[i];
          if (USED_BLENDSHAPES.has(c.categoryName)) {
            blendshapes[c.categoryName] = c.score;
          }
        }
      }

      let matrix: Float32Array | null = null;
      if (result.facialTransformationMatrixes && result.facialTransformationMatrixes[0]) {
        matrix = new Float32Array(result.facialTransformationMatrixes[0].data);
      }

      const transfer: Transferable[] = landmarks ? [landmarks.buffer] : [];
      if (matrix) transfer.push(matrix.buffer);

      (self as unknown as Worker).postMessage(
        {
          type: 'result',
          hasFace: true,
          ...measureLids(rawLms),
          landmarks,
          blendshapes,
          matrix,
          inferMs,
        },
        transfer
      );
    } catch {
      self.postMessage({ type: 'result', hasFace: false, inferMs: performance.now() - t0 });
    } finally {
      bitmap.close();
    }
  }
};
