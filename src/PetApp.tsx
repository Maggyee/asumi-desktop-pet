import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  createDefaultParams,
  createDefaultTrackingConfig,
  EXPRESSION_PRESETS,
  mergeTrackingConfig,
  type FaceTrackingConfig,
  type ParamId,
  type ParamValues,
  type PhysicsConfig,
  type RenderOptions,
  type TrackingMode,
  type TrackingTelemetry,
} from './types/live2d';
import {
  CHARACTER_PACKS,
  DEFAULT_CHARACTER_ID,
  findCharacterPack,
  getCharacterPack,
  resolvePackCopy,
} from './characters/registry';
import { petFrameLoop, petFrameRate, workBoost } from './engine/petFrameRate';
import { petFraming } from './engine/petFraming';
import { parseRigManifest } from './characters/parseRig';
import {
  shouldSuppressPetContextMenu,
  type PetBridgeMessage,
  type PetCharacterOption,
  type PetCompanionState,
  type PetLiveFrame,
  type PetMainAction,
  type PetPartStateMap,
  type PetSyncState,
} from './types/petBridge';
import { applyTuneMotion, ChatMotion, CompanionMotion, WorkMotion, focusBadge } from './engine/petCompanion';
import { MusicMotion } from './engine/petMusic';
import { PetInteraction, petRegion } from './engine/petInteraction';
import { CursorMotion, cursorGaze } from './engine/petMotion';
import { Live2DPhysicsEngine } from './engine/physics';
import { Live2DWebGLRenderer } from './engine/webglRenderer';
import { AudioLipSyncAnalyzer, WebcamFaceTracker } from './engine/faceTracker';
import { AgentDriverEngine } from './engine/agentDriver';
import { PetBridgeSocket } from './bridge/petBridgeClient';
import { useI18n } from './i18n/translations';

const DEFAULT_PHYSICS: PhysicsConfig = {
  enabled: true,
  hairStiffness: 1.0,
  hairDamping: 0.72,
  eyeJellyIntensity: 0.62,
  clothIntensity: 1.15,
  earBounce: 1.1,
  bustIntensity: 1.0,
  bustSoftness: 1.0,
  breathEnabled: true,
  breathSpeed: 1.0,
  breathAmp: 1.0,
  autoBlink: true,
  blinkInterval: 4.6,
  ledPulse: true,
};

const DEFAULT_TRACKING_CONFIG: FaceTrackingConfig = createDefaultTrackingConfig({
  showLandmarks: false,
});

const PET_RENDER_OPTIONS: RenderOptions = {
  showMeshWireframe: false,
  showPivots: false,
  showBounds: false,
  backgroundStyle: 'transparent',
  zoom: 1.06,
  panX: 0,
  panY: -0.04,
};

const IDLE_TELEMETRY: TrackingTelemetry = {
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

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function getInitialCharacterId(): string {
  const param = new URLSearchParams(window.location.search).get('character');
  const matched = findCharacterPack(param ?? undefined);
  return matched?.id ?? DEFAULT_CHARACTER_ID;
}

function charactersEqual(a: PetCharacterOption[], b: PetCharacterOption[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].id !== b[i].id || a[i].name !== b[i].name || a[i].rigUrl !== b[i].rigUrl) {
      return false;
    }
  }
  return true;
}

function pointInElement(el: HTMLElement | null, x: number, y: number): boolean {
  if (!el) return false;
  const r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return false;
  return x >= r.left && x < r.right && y >= r.top && y < r.bottom;
}

export function PetApp() {
  const { locale, t } = useI18n();

  const defaultCharacters = useMemo<PetCharacterOption[]>(
    () =>
      CHARACTER_PACKS.map((c) => ({
        id: c.id,
        name: resolvePackCopy(c, locale).name,
        rigUrl: c.rigUrl,
        supportsFullBody: !!c.render.portraitHeight,
      })),
    [locale]
  );

  const [characters, setCharacters] = useState<PetCharacterOption[]>(defaultCharacters);
  const [characterId, setCharacterId] = useState<string>(getInitialCharacterId);
  const [trackingMode, setTrackingMode] = useState<TrackingMode>('cursor');
  const [visible, setVisible] = useState(true);
  const [clickThroughLocked, setClickThroughLocked] = useState(false);
  const [ctrlUnlockReady, setCtrlUnlockReady] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [petToast, setPetToast] = useState<string | null>(null);
  const [webcamActive, setWebcamActive] = useState(false);
  const [audioActive, setAudioActive] = useState(false);
  const [loading, setLoading] = useState(true);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const resizeGripRef = useRef<HTMLDivElement | null>(null);

  const rendererRef = useRef<Live2DWebGLRenderer | null>(null);
  const physicsRef = useRef<Live2DPhysicsEngine>(new Live2DPhysicsEngine());
  const trackerRef = useRef<WebcamFaceTracker>(new WebcamFaceTracker());
  const audioRef = useRef<AudioLipSyncAnalyzer>(new AudioLipSyncAnalyzer());
  const socketRef = useRef<PetBridgeSocket | null>(null);
  const agentDriverRef = useRef<AgentDriverEngine | null>(null);
  const characterIdRef = useRef(characterId);
  characterIdRef.current = characterId;

  const manualParamsRef = useRef<ParamValues>(createDefaultParams());
  const targetParamsRef = useRef<ParamValues | null>(null);
  const trackingModeRef = useRef<TrackingMode>('cursor');
  const trackingConfigRef = useRef<FaceTrackingConfig>(DEFAULT_TRACKING_CONFIG);
  const physicsConfigRef = useRef<PhysicsConfig>(DEFAULT_PHYSICS);
  const partStatesRef = useRef<PetPartStateMap>({});
  const remoteFrameRef = useRef<PetLiveFrame | null>(null);
  const cursorTargetRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const rigRef = useRef<ReturnType<typeof parseRigManifest> | null>(null);
  const interaction = useMemo(() => new PetInteraction(), []);
  const touchStrength = useRef(1);
  const idleMotion = useRef(true);
  const music = useMemo(() => new MusicMotion(), []);
  const musicStrength = useRef(0);
  const lastMotionRef = useRef(0);
  const clockRef = useRef<ReturnType<typeof petFrameLoop> | null>(null);
  const workTransition = useRef(0);
  const companionRef = useRef<PetCompanionState | null>(null);
  const workBadge = useRef<HTMLDivElement | null>(null);
  const workActivity = useRef<Extract<PetMainAction, {type: 'work-activity'}>>({
    type: 'work-activity', phase: 'idle', text: '',
  });
  const chatGesture = useRef<'cheer' | 'comfort' | 'nod' | undefined>(undefined);
  const chatPhase = useRef<'idle' | 'thinking' | 'reply' | 'message'>('idle');
  const chatUntil = useRef(0);
  const chatTurn = useRef(0);
  const tune = useRef<{ start: number; beat: number } | null>(null);
  const view = useRef({ ...PET_RENDER_OPTIONS });
  const portraitHeight = useRef<number | undefined>(undefined);
  const fullBody = useRef(false);
  const showBubble = useCallback((text: string, thinking = false) => {
    const node = workBadge.current;
    if (node) {
      node.textContent = text;
      node.classList.toggle('thinking', thinking);
    }
    const rig = rigRef.current;
    const { innerWidth: w, innerHeight: h } = window;
    if (!rig || !w || !h || !text) return window.petAPI?.bubble?.({ text, thinking });
    const scale = Math.min(w / rig.canvasWidth, h / rig.canvasHeight) * view.current.zoom;
    const [l, r] = [rig.eyeLCenter, rig.eyeRCenter];
    const face = {
      x: (1 + view.current.panX) / 2 + (l[0] + r[0] - rig.canvasWidth) * scale / (2*w),
      y: (1 - view.current.panY) / 2 + (l[1] + r[1] - rig.canvasHeight) * scale / (2*h),
      radius: Math.max(0.15, Math.abs(l[0]-r[0]) * 1.9 * scale / w),
    };
    window.petAPI?.bubble?.({ text, thinking, face });
  }, []);
  const updateFraming = useCallback(() => {
    Object.assign(view.current, petFraming(rigRef.current, portraitHeight.current, fullBody.current,
      window.innerWidth, window.innerHeight));
    const badge = workBadge.current;
    if (badge?.textContent) showBubble(badge.textContent, badge.classList.contains('thinking'));
  }, [showBubble]);
  useEffect(() => {
    window.addEventListener('resize', updateFraming);
    return () => window.removeEventListener('resize', updateFraming);
  }, [updateFraming]);
  const touchTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(touchTimer.current), []);
  const lastTap = useRef<{ x: number; y: number; at: number } | null>(null);
  const companionBadge = useRef<HTMLDivElement | null>(null);
  const noticeUntil = useRef(0);
  const powerSaveRef = useRef(false);
  const showFpsRef = useRef(false);
  const fpsDisplayRef = useRef<HTMLDivElement | null>(null);
  const autoLidsRef = useRef(false);
  const visibleRef = useRef(true);
  const aimAt = useCallback((x: number, y: number) => {
    const next = cursorGaze(
      x, y, window.innerWidth, window.innerHeight, rigRef.current, view.current
    );
    if (next.x === cursorTargetRef.current.x && next.y === cursorTargetRef.current.y) return;
    cursorTargetRef.current = next;
    lastMotionRef.current = performance.now();
    clockRef.current?.wake();
  }, []);
  const pointerInsidePetRef = useRef<boolean>(false);
  const lastDomPointerExitMsRef = useRef<number>(0);

  const webcamActiveRef = useRef(false);
  webcamActiveRef.current = webcamActive;
  const audioActiveRef = useRef(false);
  audioActiveRef.current = audioActive;
  const clickThroughLockedRef = useRef(false);
  clickThroughLockedRef.current = clickThroughLocked;
  const ctrlPressedRef = useRef(false);
  const hasNativeCtrlPollingRef = useRef(true);
  const ctrlUnlockReadyRef = useRef(false);
  ctrlUnlockReadyRef.current = ctrlUnlockReady;
  const suppressContextMenuUntilRef = useRef(0);

  const isDraggingRef = useRef(false);
  const ghostFadedRef = useRef(false);
  const ghostAlphaRef = useRef(1);
  const setGhostFade = useCallback((faded: boolean) => {
    if (ghostFadedRef.current === faded) return;
    ghostFadedRef.current = faded;
    if (!faded && !clickThroughLockedRef.current) {
      ghostAlphaRef.current = 1;
      if (canvasRef.current) {
        canvasRef.current.dataset.ghostAlpha = '1';
        canvasRef.current.style.opacity = '1';
      }
    }
    clockRef.current?.wake();
  }, []);
  const resizePointer = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const lastPassthroughRef = useRef<boolean>(true);
  const lastPassthroughCtrlArmedRef = useRef<boolean>(false);
  const lastPointerHitCheckRef = useRef<number>(0);
  const webcamStartPromiseRef = useRef<Promise<void> | null>(null);
  const audioStartPromiseRef = useRef<Promise<void> | null>(null);
  const publishStatusRef = useRef<() => void>(() => {});

  useEffect(() => {
    document.title = '';
  }, []);

  const showPetToast = useCallback((msg: string) => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    setPetToast(msg);
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setPetToast(null);
    }, 1500);
  }, []);

  const publishStatus = useCallback(
    (overrides?: {
      visible?: boolean;
      clickThroughLocked?: boolean;
      characterId?: string;
      webcamActive?: boolean;
      audioActive?: boolean;
    }) => {
      const nextVisible = overrides?.visible ?? visible;
      const nextLocked = overrides?.clickThroughLocked ?? clickThroughLocked;
      const nextChar = overrides?.characterId ?? characterId;
      const nextWebcam = overrides?.webcamActive ?? webcamActive;
      const nextAudio = overrides?.audioActive ?? audioActive;

      window.petAPI?.syncTrayState({
        cameraLabel: nextWebcam ? trackerRef.current.getCameraLabel() : undefined,
        characterId: nextChar,
        characters,
        webcamActive: nextWebcam,
        audioActive: nextAudio,
      });

      socketRef.current?.send({
        type: 'pet:status',
        status: {
          available: true,
          open: true,
          visible: nextVisible,
          clickThroughLocked: nextLocked,
          characterId: nextChar,
          webcamActive: nextWebcam,
          audioActive: nextAudio,
          electronAvailable: true,
        },
      });
    },
    [audioActive, characterId, characters, clickThroughLocked, visible, webcamActive]
  );

  publishStatusRef.current = publishStatus;

  useEffect(() => {
    publishStatus();
  }, [publishStatus]);

  const stopPetWebcam = useCallback(() => {
    webcamStartPromiseRef.current = null;
    trackerRef.current.stop();
    webcamActiveRef.current = false;
    setWebcamActive(false);
    if (trackingModeRef.current === 'webcam') {
      trackingModeRef.current = 'cursor';
      setTrackingMode('cursor');
    }
    socketRef.current?.send({ type: 'pet:telemetry', telemetry: IDLE_TELEMETRY });
  }, []);

  const startPetWebcam = useCallback(async () => {
    const video = videoRef.current;
    if (!video || trackerRef.current.isRunning() || webcamStartPromiseRef.current) return;
    const start = trackerRef.current.start(video, t.cameraUnsupported);
    webcamStartPromiseRef.current = start;
    try {
      await start;
      if (webcamStartPromiseRef.current !== start || !trackerRef.current.isRunning()) return;
      setWebcamActive(true);
      trackingModeRef.current = 'webcam';
      setTrackingMode('webcam');
      socketRef.current?.send({
        type: 'pet:telemetry',
        telemetry: { ...IDLE_TELEMETRY, active: true },
      });
    } catch (err) {
      if (webcamStartPromiseRef.current !== start) return;
      const error = err instanceof Error ? err.message : t.toastCameraFailed;
      showPetToast(t.toastCameraFailed);
      setWebcamActive(false);
      socketRef.current?.send({
        type: 'pet:telemetry',
        telemetry: { ...IDLE_TELEMETRY, error },
      });
    } finally {
      if (webcamStartPromiseRef.current === start) {
        webcamStartPromiseRef.current = null;
      }
    }
  }, [showPetToast, t.cameraUnsupported, t.toastCameraFailed]);

  const stopPetAudio = useCallback(() => {
    audioStartPromiseRef.current = null;
    audioRef.current.stop();
    setAudioActive(false);
  }, []);

  const startPetAudio = useCallback(async () => {
    if (audioActiveRef.current || audioStartPromiseRef.current) return;
    const start = audioRef.current.start();
    audioStartPromiseRef.current = start;
    try {
      await start;
      if (audioStartPromiseRef.current !== start || !audioRef.current.isRunning()) return;
      setAudioActive(true);
    } catch {
      if (audioStartPromiseRef.current === start) {
        setAudioActive(false);
      }
    } finally {
      if (audioStartPromiseRef.current === start) {
        audioStartPromiseRef.current = null;
      }
    }
  }, []);

  const handleSelectCharacterLocal = useCallback((nextId: string) => {
    setCharacterId(nextId);
    socketRef.current?.send({ type: 'pet:character-changed', characterId: nextId });
  }, []);

  // Initialize WebGL2 renderer once
  useEffect(() => {
    if (canvasRef.current && !rendererRef.current) {
      rendererRef.current = new Live2DWebGLRenderer(canvasRef.current);
    }
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      rendererRef.current?.dispose();
      rendererRef.current = null;
      trackerRef.current.stop();
      audioRef.current.stop();
    };
  }, []);

  const activeRigUrl = useMemo(() => {
    const activeChar =
      characters.find((c) => c.id === characterId) ??
      defaultCharacters.find((c) => c.id === characterId) ??
      defaultCharacters[0];
    return activeChar?.rigUrl ?? '';
  }, [characterId, characters, defaultCharacters]);

  // Load / hot-swap character rig (strictly keyed on primitive activeRigUrl)
  useEffect(() => {
    if (!activeRigUrl) return;
    let cancelled = false;

    async function loadRig() {
      setLoading(true);
      rigRef.current = null;
      try {
        const pack = findCharacterPack(characterId) ?? getCharacterPack(DEFAULT_CHARACTER_ID);
        const res = await fetch(activeRigUrl);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const rawJson: unknown = await res.json();
        const data = parseRigManifest(rawJson, pack.id);
        if (cancelled) return;
        physicsRef.current.reset();
        if (rendererRef.current) {
          await rendererRef.current.loadRig(data, pack.render);
          if (!cancelled) {
            rigRef.current = data;
            portraitHeight.current = pack.render.portraitHeight;
            updateFraming();
          }
          if (!cancelled && Object.keys(partStatesRef.current).length > 0) {
            rendererRef.current.updatePartState(partStatesRef.current);
          }
        }
      } catch {
        // Keep transparent canvas on transient fetch error
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    void loadRig();
    return () => {
      cancelled = true;
    };
  }, [activeRigUrl, characterId, updateFraming]);

  // Apply synced state from Studio WebUI
  const applySyncState = useCallback(
    (state: PetSyncState) => {
      if (Array.isArray(state.characters) && state.characters.length > 0) {
        setCharacters((prev) => (charactersEqual(prev, state.characters) ? prev : state.characters));
      }
      if (state.characterId) {
        setCharacterId((prev) => (prev === state.characterId ? prev : state.characterId));
      }
      if (state.trackingMode) {
        trackingModeRef.current = state.trackingMode;
        setTrackingMode(state.trackingMode);
      }
      if (state.trackingConfig) {
        trackingConfigRef.current = mergeTrackingConfig(
          trackingConfigRef.current,
          state.trackingConfig
        );
      }
      if (state.physicsConfig) {
        physicsConfigRef.current = state.physicsConfig;
      }
      if (state.partStates) {
        partStatesRef.current = state.partStates;
        rendererRef.current?.updatePartState(state.partStates);
      }
      if (state.manualParams) {
        targetParamsRef.current = { ...createDefaultParams(), ...state.manualParams };
      }
      // Only honor explicit handoff booleans (initial boot/reconnect); runtime toggles use tracking:command
      if (typeof state.webcamEnabled === 'boolean') {
        if (state.webcamEnabled && !trackerRef.current.isRunning()) {
          void startPetWebcam();
        } else if (!state.webcamEnabled && (trackerRef.current.isRunning() || webcamStartPromiseRef.current)) {
          stopPetWebcam();
        }
      }
      if (typeof state.audioLipSyncEnabled === 'boolean') {
        if (state.audioLipSyncEnabled && !audioActiveRef.current) {
          void startPetAudio();
        } else if (!state.audioLipSyncEnabled && audioActiveRef.current) {
          stopPetAudio();
        }
      }
    },
    [startPetAudio, startPetWebcam, stopPetAudio, stopPetWebcam]
  );

  // Connect to local Vite bridge WebSocket (role=pet)
  useEffect(() => {
    if (!import.meta.env.DEV) return; // Static pet server has no /pet-ws endpoint.
    const sock = new PetBridgeSocket(
      'pet',
      (msg: PetBridgeMessage) => {
        if (msg.type === 'state:sync') {
          applySyncState(msg.state);
        } else if (msg.type === 'frame:params') {
          remoteFrameRef.current = msg.frame;
          if (msg.frame.source === 'manual' && !msg.frame.mouthOnly) {
            for (const [k, v] of Object.entries(msg.frame.params)) {
              if (typeof v === 'number') {
                manualParamsRef.current[k as ParamId] = v;
              }
            }
            targetParamsRef.current = null;
          }
        } else if (msg.type === 'tracking:command') {
          if (msg.action === 'start-webcam') {
            void startPetWebcam();
          } else if (msg.action === 'stop-webcam') {
            stopPetWebcam();
          } else if (msg.action === 'calibrate') {
            showPetToast(trackerRef.current.calibrateNeutral() ? t.toastCalibrated : '请睁眼看向镜头后重试');
          } else if (msg.action === 'start-audio') {
            void startPetAudio();
          } else if (msg.action === 'stop-audio') {
            stopPetAudio();
          }
        } else if (msg.type === 'studio:connection') {
          if (!msg.connected) {
            remoteFrameRef.current = null;
          }
        }
      },
      (connected) => {
        if (connected) {
          publishStatusRef.current();
        }
      }
    );

    socketRef.current = sock;
    return () => {
      sock.dispose();
      socketRef.current = null;
    };
  }, [applySyncState, showPetToast, startPetAudio, startPetWebcam, stopPetAudio, stopPetWebcam, t.toastCalibrated]);

  // Local dev Agent Driver WebSocket bridge (role=pet)
  useEffect(() => {
    const engine = new AgentDriverEngine({
      role: 'pet',
      onEvent: (requestId, event) => {
        if (import.meta.env.PROD && event !== 'started') window.petAPI?.agentEvent(requestId, event);
      },
      getCanvas: () => canvasRef.current,
      getCapabilities: () => {
        const pack =
          findCharacterPack(characterIdRef.current) ?? getCharacterPack(DEFAULT_CHARACTER_ID);
        const states = partStatesRef.current;
        return {
          role: 'pet',
          characterId: pack.id,
          availableCharacters: CHARACTER_PACKS.map((p) => p.id),
          expressions: EXPRESSION_PRESETS.map((e) => e.id),
          props: pack.props.map((prop) => ({
            id: prop.id,
            label: prop.label.en,
            labelZh: prop.label['zh-CN'],
            visible: Boolean(states[prop.id]?.visible),
          })),
          canRecord: typeof MediaRecorder !== 'undefined',
        };
      },
      onExpression: (expressionId) => {
        const preset = EXPRESSION_PRESETS.find((e) => e.id === expressionId);
        if (!preset) return;
        targetParamsRef.current = { ...manualParamsRef.current, ...preset.params };
      },
      onProps: (propsPatch) => {
        const next: PetPartStateMap = { ...partStatesRef.current };
        for (const [partId, isVisible] of Object.entries(propsPatch)) {
          next[partId] = { ...(next[partId] ?? { visible: false, opacity: 1 }), visible: isVisible };
        }
        partStatesRef.current = next;
        rendererRef.current?.updatePartState(next);
      },
      onCharacter: (charId) => {
        const matched = findCharacterPack(charId);
        if (!matched) return;
        handleSelectCharacterLocal(matched.id);
      },
    });

    agentDriverRef.current = engine;
    engine.connect();
    return () => {
      engine.dispose();
      if (agentDriverRef.current === engine) {
        agentDriverRef.current = null;
      }
    };
  }, [handleSelectCharacterLocal]);

  useEffect(() => {
    agentDriverRef.current?.notifyCapabilitiesChanged();
  }, [characterId]);

  // Dual-insured pixel-accurate passthrough evaluation + Ctrl-unlock readiness
  const setPassthrough = useCallback((passthrough: boolean, ctrlUnlockArmed = false) => {
    if (
      lastPassthroughRef.current === passthrough &&
      lastPassthroughCtrlArmedRef.current === ctrlUnlockArmed
    ) {
      return;
    }
    lastPassthroughRef.current = passthrough;
    lastPassthroughCtrlArmedRef.current = ctrlUnlockArmed;
    window.petAPI?.setMousePassthrough(passthrough, ctrlUnlockArmed);
  }, []);

  const evaluatePointerAt = useCallback(
    (x: number, y: number, insideBounds: boolean, ctrlPressed: boolean) => {
      if (interaction.pressed || isDraggingRef.current || resizePointer.current !== null) {
        setPassthrough(false);
        return;
      }

      if (clickThroughLockedRef.current) {
        // Only arm Ctrl+Click unlock when Ctrl is held AND cursor is over opaque character pixels
        if (!insideBounds || !ctrlPressed) {
          if (ctrlUnlockReadyRef.current) setCtrlUnlockReady(false);
          setPassthrough(true, false);
          return;
        }
        const overChar = Boolean(rendererRef.current?.isOpaqueAtClientPoint(x, y, 12));
        if (overChar) {
          if (!ctrlUnlockReadyRef.current) setCtrlUnlockReady(true);
          setPassthrough(false, true);
        } else {
          if (ctrlUnlockReadyRef.current) setCtrlUnlockReady(false);
          setPassthrough(true, false);
        }
        return;
      }

      if (ctrlUnlockReadyRef.current) setCtrlUnlockReady(false);

      if (!insideBounds) {
        setPassthrough(true);
        return;
      }

      // The corner is reachable directly across transparent pixels. Its
      // activation area matches the DOM target, including when clipped.
      const overResizeGrip = pointInElement(resizeGripRef.current, x, y);
      const overCharacter = !overResizeGrip && Boolean(rendererRef.current?.isOpaqueAtClientPoint(x, y, 12));
      setPassthrough(!overResizeGrip && !overCharacter);
      return overCharacter;
    },
    [setPassthrough, interaction]
  );

  const cancelActiveGestures = useCallback(() => {
    window.clearTimeout(touchTimer.current);
    lastTap.current = null;
    interaction.cancel();
    if (isDraggingRef.current) {
      isDraggingRef.current = false;
      setIsDragging(false);
      window.petAPI?.endDrag();
    }
    if (resizePointer.current !== null) {
      resizePointer.current = null;
      window.petAPI?.endResize();
    }
  }, [interaction]);

  // Cancel active drag/resize if OS focus is lost mid-gesture (Alt+Tab, UAC, etc.)
  useEffect(() => {
    window.addEventListener('blur', cancelActiveGestures);
    return () => window.removeEventListener('blur', cancelActiveGestures);
  }, [cancelActiveGestures]);

  // Electron IPC listeners (global cursor tick + tray/main actions)
  useEffect(() => {
    const api = window.petAPI;
    if (!api) return;

    const offCursor = api.onCursorTick((tick) => {
      if (tick.ambient && tick.normalized) {
        // Wayland ambient focus hint (used only before user joins `input` group for evdev):
        if (
          !pointerInsidePetRef.current &&
          performance.now() - lastDomPointerExitMsRef.current > 1200
        ) {
          if (cursorTargetRef.current.x !== tick.normalized.x || cursorTargetRef.current.y !== tick.normalized.y) {
            cursorTargetRef.current = tick.normalized;
            lastMotionRef.current = performance.now();
          }
        }
        return;
      }
      // Estimated positions should never control hit testing or override real DOM coordinates.
      if (tick.estimated) {
        if (!pointerInsidePetRef.current) aimAt(tick.local.x, tick.local.y);
        setGhostFade(clickThroughLockedRef.current && Boolean(tick.local.insideBounds));
        return;
      }
      setGhostFade(clickThroughLockedRef.current && Boolean(tick.local.insideBounds) && !ctrlPressedRef.current);
      aimAt(tick.local.x, tick.local.y);
      const pollingAvailable = tick.ctrlPollingAvailable !== false;
      hasNativeCtrlPollingRef.current = pollingAvailable;
      if (pollingAvailable) {
        ctrlPressedRef.current = Boolean(tick.ctrlPressed);
      } else if (!tick.local.insideBounds) {
        ctrlPressedRef.current = false;
      }
      evaluatePointerAt(
        tick.local.x,
        tick.local.y,
        tick.local.insideBounds,
        ctrlPressedRef.current
      );
    });

    const offAction = api.onMainAction((action: PetMainAction) => {
      if (action.type === 'work-activity') {
        const boost = workBoost(workActivity.current.phase, action.phase);
        if (boost) {
          workTransition.current = performance.now() + boost;
          clockRef.current?.wake();
        }
        workActivity.current = action;
        if (chatPhase.current === 'idle') showBubble(action.text, action.phase === 'thinking');
      } else if (action.type === 'music') {
        music.receive(action, performance.now());
        if (action.energy) clockRef.current?.wake();
      } else if (action.type === 'tune') {
        tune.current = action.beat ? { start: performance.now() + 30, beat: action.beat } : null;
      } else if (action.type === 'chat-pose') {
        chatTurn.current++;
        chatPhase.current = action.phase;
        chatGesture.current = action.gesture;
        chatUntil.current = action.phase === 'thinking' ? Infinity : action.phase === 'idle' ? 0 :
          performance.now() + (action.duration ?? (action.text ? 9000 : 2200));
        if (action.text) showBubble(action.text);
        else if (action.phase === 'thinking') showBubble('正在思考', true);
        else if (action.phase === 'idle') showBubble(workActivity.current.text, workActivity.current.phase === 'thinking');
        else showBubble('');
      } else if (action.type === 'badge-anchor') {
        const grip = resizeGripRef.current;
        if (grip) {
          grip.style.right = action.rightInset + 'px';
          grip.style.bottom = action.inset + 'px';
        }
        const work = workBadge.current;
        if (work) {
          work.style.bottom = (64 + action.inset) + 'px';
          work.style.left = action.x + 'px';
          work.style.maxWidth = Math.min(360, action.width) + 'px';
        }
        const badge = companionBadge.current;
        if (badge) {
          badge.style.bottom = (12 + action.inset) + 'px';
          badge.style.left = action.x + 'px';
          badge.style.maxWidth = action.width + 'px';
        }
      } else if (action.type === 'companion') {
        const s = action.state;
        const prev = companionRef.current;
        companionRef.current = s;
        clockRef.current?.run(visibleRef.current && !s.motionPaused);
        if (s.motionPaused !== prev?.motionPaused) {
          trackerRef.current.setPaused(!visibleRef.current || s.motionPaused);
          if (s.motionPaused) {
            cancelActiveGestures();
            agentDriverRef.current?.resetPetMotion();
          }
        }
        const badge = companionBadge.current;
        if (badge) {
          if (s.hold || (prev?.phase !== 'idle' && s.phase === 'idle')) noticeUntil.current = 0;
          if (s.notice && !s.hold) {
            badge.textContent = s.notice;
            noticeUntil.current = performance.now() + 6500;
          }
          if (!noticeUntil.current) badge.textContent = focusBadge(s);
        }
      } else if (action.type === 'agent') {
        clockRef.current?.wake();
        const cmd = action.command;
        if (cmd.kind !== 'stop' && (!visibleRef.current || isDraggingRef.current || resizePointer.current !== null || !rigRef.current)) {
          api.agentEvent(cmd.requestId, 'interrupted');
        } else {
          agentDriverRef.current?.runPetCommand(cmd);
        }
      } else if (action.type === 'preferences') {
        const v = action.values;
        if (fullBody.current !== v.fullBody) {
          fullBody.current = v.fullBody;
          updateFraming();
        }
        idleMotion.current = v.idleMotion;
        musicStrength.current = v.musicFollow ? v.musicStrength : 0;
        touchStrength.current = v.touchStrength;
        autoLidsRef.current = v.autoLids;
        powerSaveRef.current = v.powerSave;
        showFpsRef.current = v.showFps;
        if (!v.showFps && fpsDisplayRef.current) fpsDisplayRef.current.textContent = '';
        trackingConfigRef.current = { ...trackingConfigRef.current, eyeSensitivity: v.eyeSensitivity,
          headSensitivity: v.headSensitivity, petBlinkThreshold: v.petBlinkThreshold, smoothing: v.smoothing };
      } else if (action.type === 'select-character') {
        cancelActiveGestures();
        handleSelectCharacterLocal(action.characterId);
      } else if (action.type === 'toggle-webcam') {
        if (webcamActiveRef.current || webcamStartPromiseRef.current) {
          stopPetWebcam();
        } else {
          void startPetWebcam();
        }
      } else if (action.type === 'show-fps') {
        showFpsRef.current = action.enabled;
        if (fpsDisplayRef.current) fpsDisplayRef.current.textContent = '';
      } else if (action.type === 'power-save') {
        powerSaveRef.current = action.enabled;
      } else if (action.type === 'auto-lids') {
        autoLidsRef.current = action.enabled;
      } else if (action.type === 'calibrate') {
        showPetToast(trackerRef.current.calibrateNeutral() ? t.toastCalibrated : '请睁眼看向镜头后重试');
      } else if (action.type === 'toggle-audio') {
        if (audioActiveRef.current) {
          stopPetAudio();
        } else {
          void startPetAudio();
        }
      } else if (action.type === 'lock-changed') {
        cancelActiveGestures();
        ctrlPressedRef.current = false;
        lastPassthroughRef.current = true;
        lastPassthroughCtrlArmedRef.current = false;
        setCtrlUnlockReady(false);
        pointerInsidePetRef.current = false;
        setClickThroughLocked(action.locked);
        if (!action.locked) setGhostFade(false);
        if (action.locked) {
          showPetToast('已开启穿透 · 鼠标经过自动半透明，可在托盘解锁');
        } else {
          showPetToast('已解除穿透 · 可拖动/右键菜单');
        }
      } else if (action.type === 'visibility-changed') {
        visibleRef.current = action.visible;
        clockRef.current?.run(action.visible && !companionRef.current?.motionPaused);
        trackerRef.current.setPaused(!action.visible || !!companionRef.current?.motionPaused);
        if (!action.visible) {
          if (import.meta.env.PROD) agentDriverRef.current?.resetPetMotion();
          pointerInsidePetRef.current = false;
          setGhostFade(false);
          cancelActiveGestures();
          if (clickThroughLockedRef.current) {
            ctrlPressedRef.current = false;
            lastPassthroughRef.current = true;
            lastPassthroughCtrlArmedRef.current = false;
          }
          setCtrlUnlockReady(false);
        }
        setVisible(action.visible);
      } else if (action.type === 'before-quit') {
        cancelActiveGestures();
        stopPetWebcam();
        stopPetAudio();
      }
    });

    return () => {
      offCursor();
      offAction();
    };
  }, [
    cancelActiveGestures,
    aimAt,
    evaluatePointerAt,
    handleSelectCharacterLocal,
    music,
    setGhostFade,
    showPetToast,
    startPetAudio,
    startPetWebcam,
    stopPetAudio,
    stopPetWebcam,
    t.toastCalibrated,
  ]);

  // One simulation clock for the desktop and the Wayland overlay.
  useEffect(() => {
    let lastRate = 0;
    let lastTime = performance.now();
    let telemetryAccum = 0;
    let nextFrame = 0;
    let statsStart = 0;
    let lastCaptured = 0;
    let lastProcessed = 0;
    let lastTracking = false;
    let rendered = 0;
    const cursorMotion = new CursorMotion();
    const companionMotion = new CompanionMotion();
    const chatMotion = new ChatMotion();
    const workMotion = new WorkMotion();
    const working = createDefaultParams();
    let lastFace: Partial<ParamValues> | null = null;
    let faceWeight = 0;

    const renderFrame = (now: number) => {
      if (!visibleRef.current || companionRef.current?.motionPaused) return;
      if (webcamActiveRef.current && !trackerRef.current.isRunning() && !webcamStartPromiseRef.current) {
        webcamActiveRef.current = false;
        stopPetWebcam();
        showPetToast('面捕已断开，请重新开启');
      }
      if (chatUntil.current && now >= chatUntil.current) {
        chatPhase.current = 'idle';
        chatUntil.current = 0;
        showBubble(workActivity.current.text, workActivity.current.phase === 'thinking');
      }
      const companion = companionRef.current;
      if (noticeUntil.current && now >= noticeUntil.current) {
        noticeUntil.current = 0;
        if (companionBadge.current) companionBadge.current.textContent = companion ? focusBadge(companion) : '';
      }
      const mode = trackingModeRef.current;
      const automaticMotion = mode !== 'manual' && mode !== 'demo';
      const active = interaction.busy || isDraggingRef.current || resizePointer.current !== null || trackerRef.current.isRunning() || audioActiveRef.current ||
        (automaticMotion && (music.active || !!tune.current)) ||
        mode === 'demo' || targetParamsRef.current ||
        now - lastMotionRef.current < 1400 || agentDriverRef.current?.isActive() ||
        (remoteFrameRef.current && Date.now() - remoteFrameRef.current.ts < 300);
      const workMoving = now < workTransition.current || chatPhase.current !== 'idle';
      const layerMirror = Boolean(companion?.overlay || clickThroughLockedRef.current);
      const fps = petFrameRate(layerMirror, powerSaveRef.current, !!active,
        now - lastMotionRef.current, physicsRef.current.blinkingSoon, workMoving);
      const period = 1000 / fps;
      if (fps > lastRate) nextFrame = Math.min(nextFrame, lastTime + period);
      lastRate = fps;
      if (now + 0.8 < nextFrame) return;
      nextFrame = (now - nextFrame >= period ? now : nextFrame) + period;
      const dt = Math.max(.001, Math.min((now - lastTime) / 1000, .12));
      lastTime = now;

      if (targetParamsRef.current) {
        const alpha = 1 - Math.exp(-11 * dt);
        let maxDiff = 0;
        for (const [k, targetVal] of Object.entries(targetParamsRef.current)) {
          const id = k as ParamId;
          const cur = manualParamsRef.current[id];
          const next = lerp(cur, targetVal, alpha);
          manualParamsRef.current[id] = next;
          maxDiff = Math.max(maxDiff, Math.abs(next - targetVal));
        }
        if (maxDiff < 0.004) {
          manualParamsRef.current = { ...targetParamsRef.current };
          targetParamsRef.current = null;
        }
      }

      Object.assign(working, manualParamsRef.current);
      let allowAutoBlink = true;

      // 1. Pet-side MediaPipe webcam face tracking with downward-gaze anti-squint & centering
      let faceApplied = false;
      if (trackerRef.current.isRunning()) {
        const { params: tracked, telemetry: tel } = trackerRef.current.step(
          trackingConfigRef.current,
          { petEyeCompensation: true, powerSave: powerSaveRef.current, overlay: companion?.overlay }
        );
        if (tracked && tel.faceDetected) {
          faceApplied = true;
          lastFace = tracked;
        }
        telemetryAccum += dt;
        if (telemetryAccum >= 0.066) {
          telemetryAccum = 0;
          socketRef.current?.send({ type: 'pet:telemetry', telemetry: tel });
        }
      }

      // 2. Global cursor follow or demo curve when webcam isn't actively driving head
      if (!faceApplied || faceWeight < 1) {
        if (mode === 'demo') {
          const tSec = now / 1000;
          working.ParamAngleX = Math.sin(tSec * 0.92) * 16 + Math.sin(tSec * 0.37) * 4;
          working.ParamAngleY = Math.sin(tSec * 1.2) * 8;
          working.ParamAngleZ = Math.cos(tSec * 0.78) * 7.5;
          working.ParamBodyAngleX = Math.sin(tSec * 0.92 - 0.35) * 7.5;
          working.ParamBodyAngleY = Math.sin(tSec * 1.2 - 0.4) * 3.5;
          working.ParamBodyAngleZ = Math.cos(tSec * 0.78 - 0.32) * 5.2;
          working.ParamArmL = Math.sin(tSec * 1.15) * 0.2;
          working.ParamArmR = Math.sin(tSec * 1.15 + 0.6) * 0.2;
          working.ParamEyeBallX = Math.sin(tSec * 1.35) * 0.7;
          working.ParamEyeBallY = Math.sin(tSec * 0.85) * 0.32;
          const talkGate = Math.max(0, Math.sin(tSec * 0.85));
          const syllable = Math.max(0, Math.sin(tSec * 5.2) * 0.5 + 0.5) * talkGate;
          working.ParamMouthOpenY = Math.max(working.ParamMouthOpenY, syllable * 0.68);
          working.ParamMouthFunnel = Math.max(
            working.ParamMouthFunnel,
            Math.max(0, Math.cos(tSec * 2.1)) * 0.4 * talkGate
          );
          working.ParamMouthForm = lerp(
            working.ParamMouthForm,
            0.35 + Math.sin(tSec * 1.7) * 0.5,
            talkGate * 0.6
          );
        } else if (mode !== 'manual') {
          const gaze = interaction.gaze(cursorTargetRef.current, now - lastMotionRef.current, now,
            idleMotion.current && !faceApplied && !agentDriverRef.current?.isActive());
          const attentive = companion?.mood === '专注' || companion?.motionPaused || chatPhase.current === 'thinking';
          cursorMotion.apply(working, attentive && now - lastMotionRef.current > 2400 ? { x: 0, y: 0 } : gaze,
            dt, now / 1000);
        }
      }

      // Ease into/out of tracking after a dropout. Release stale eyelids first.
      faceWeight = Math.max(0, Math.min(1, faceWeight + dt * (faceApplied ? 9 : -5)));
      if (lastFace && faceWeight > 0) {
        allowAutoBlink = autoLidsRef.current;
        for (const key in lastFace) {
          const id = key as ParamId;
          const lid = id === 'ParamEyeLOpen' || id === 'ParamEyeROpen';
          if (lid && (autoLidsRef.current || !faceApplied)) continue;
          working[id] = lerp(working[id], lastFace[id]!, faceWeight);
        }
      } else {
        lastFace = null;
      }

      const freeHead = !faceApplied && !faceWeight && automaticMotion;
      const natural = freeHead && idleMotion.current && !agentDriverRef.current?.isActive();
      companionMotion.apply(working, companion, now / 1000, dt, now - lastMotionRef.current > 2200 && !interaction.busy,
        natural && chatPhase.current === 'idle' && workActivity.current.phase === 'idle', !audioActiveRef.current);
      if (!interaction.busy && !agentDriverRef.current?.isActive()) {
        if (chatPhase.current === 'idle' && !companion?.motionPaused) {
          workMotion.apply(working, workActivity.current.phase, dt, freeHead, !audioActiveRef.current, idleMotion.current);
        }
        chatMotion.apply(working, chatPhase.current, now / 1000, dt, freeHead, freeHead && !audioActiveRef.current, chatGesture.current, chatTurn.current);
        if (tune.current && !companion?.motionPaused) {
          const elapsed = (now - tune.current.start) / 1000;
          if (elapsed >= 15 * tune.current.beat + 1.51) tune.current = null;
          else applyTuneMotion(working, elapsed, tune.current.beat, freeHead);
        }
      }
      let musicPose;
      if (automaticMotion) {
        const direct = interaction.busy || agentDriverRef.current?.isActive() || tune.current || companion?.motionPaused;
        const occupied = chatPhase.current !== 'idle' || workActivity.current.phase !== 'idle' || companion?.phase === 'focus';
        // Blend out under a direct action. Keep only a subdued torso rhythm
        // during chat and work. Never animate tracked eyes, lips or head.
        const gain = direct ? 0 : occupied ? .32 : 1;
        musicPose = music.apply(working, now, dt, freeHead, gain * musicStrength.current, occupied ? 0 : 1);
      }
      interaction.apply(working, now, freeHead, freeHead && !audioActiveRef.current, touchStrength.current);

      // 3. Pet-side microphone audio lip-sync
      if (audioActiveRef.current) {
        const lip = audioRef.current.getMouthOpen();
        if (lip > 0.03) {
          working.ParamMouthOpenY = Math.max(working.ParamMouthOpenY, lip);
        }
      }

      // 4. Remote live frame from WebUI (TTS mouth highest priority; TTL 250ms)
      const remote = remoteFrameRef.current;
      if (remote && Date.now() - remote.ts <= 250) {
        if (remote.mouthOnly) {
          if (typeof remote.params.ParamMouthOpenY === 'number') {
            working.ParamMouthOpenY = remote.params.ParamMouthOpenY;
          }
          if (typeof remote.params.ParamMouthForm === 'number') {
            working.ParamMouthForm = remote.params.ParamMouthForm;
          }
          if (typeof remote.params.ParamMouthFunnel === 'number') {
            working.ParamMouthFunnel = remote.params.ParamMouthFunnel;
          }
          if (typeof remote.params.ParamMouthPucker === 'number') {
            working.ParamMouthPucker = remote.params.ParamMouthPucker;
          }
        } else {
          Object.assign(working, remote.params);
        }
      }

      // 5. Autonomous AI Agent driver (keyframes, lip-sync, semantic idle motion, blend-out)
      if (import.meta.env.PROD) {
        agentDriverRef.current?.samplePet(working, dt, freeHead && !interaction.busy);
      } else if (agentDriverRef.current?.sample(working, dt)) {
        if (agentDriverRef.current.isControllingEyes()) {
          allowAutoBlink = false;
        }
      }

      const finalParams = physicsRef.current.update(
        dt,
        working,
        physicsConfigRef.current,
        allowAutoBlink,
        interaction.force(now, touchStrength.current)
      );
      const targetAlpha = clickThroughLockedRef.current && ghostFadedRef.current ? 0.24 : 1;
      if (Math.abs(ghostAlphaRef.current - targetAlpha) > 0.005) {
        ghostAlphaRef.current = lerp(ghostAlphaRef.current, targetAlpha, 1 - Math.exp(-14 * dt));
        if (Math.abs(ghostAlphaRef.current - targetAlpha) <= 0.005) ghostAlphaRef.current = targetAlpha;
      } else {
        ghostAlphaRef.current = targetAlpha;
      }
      if (canvasRef.current) {
        const aStr = ghostAlphaRef.current.toFixed(3);
        if (canvasRef.current.dataset.ghostAlpha !== aStr) {
          canvasRef.current.dataset.ghostAlpha = aStr;
          canvasRef.current.style.opacity = aStr;
        }
      }
      rendererRef.current?.render(finalParams, view.current, musicPose);

      // Count actual frames over the same interval, never the requested camera FPS.
      if (showFpsRef.current && fpsDisplayRef.current) {
        const tracker = trackerRef.current;
        const tracking = tracker.isRunning();
        const elapsed = now - statsStart;
        rendered++;
        if (!statsStart || elapsed >= 1000 || lastTracking !== tracking) {
          const captured = videoRef.current?.getVideoPlaybackQuality().totalVideoFrames ?? 0;
          const processed = tracker.getProcessedFrames();
          const rate = (n: number) => Math.round(Math.max(0, n) * 1000 / elapsed);
          if (statsStart && elapsed >= 1000 && tracking === lastTracking) {
            const camera = tracking
              ? `采集 ${rate(captured - lastCaptured)} · 识别 ${rate(processed - lastProcessed)} · `
              : '';
            fpsDisplayRef.current.textContent = `${camera}渲染 ${rate(rendered)} FPS`;
          } else {
            fpsDisplayRef.current.textContent = '';
          }
          statsStart = now;
          lastCaptured = captured;
          lastProcessed = processed;
          lastTracking = tracking;
          rendered = 0;
        }
      } else {
        statsStart = 0;
      }
    };

    const loop = petFrameLoop(now => {
      renderFrame(now);
      return nextFrame - performance.now();
    }, () => {
      lastTime = performance.now() - 1000 / 60;
      lastRate = nextFrame = statsStart = rendered = 0;
    });
    clockRef.current = loop;
    // Wayland can suspend animation frames for a fully occluded toplevel.
    const tick = () => {
      const now = performance.now();
      if (now - lastTime >= 29) renderFrame(now);
    };
    window.addEventListener('pet-overlay-tick', tick);
    loop.run(visibleRef.current && !companionRef.current?.motionPaused);
    return () => {
      loop.run(false);
      clockRef.current = null;
      window.removeEventListener('pet-overlay-tick', tick);
    };
  }, [interaction, music, showBubble, showPetToast, stopPetWebcam]);

  const regionAt = (x: number, y: number) => {
    const renderer = rendererRef.current;
    return renderer ? petRegion(x, y, window.innerWidth, window.innerHeight, rigRef.current,
      view.current, (px, py) => renderer.unprojectHead(px, py)) : 'body';
  };

  // Pointer drag, Ctrl+Left-Click passthrough toggle, right-click menu & wheel zoom
  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const isCtrl = e.ctrlKey || ctrlPressedRef.current;
    const overChar = Boolean(rendererRef.current?.isOpaqueAtClientPoint(e.clientX, e.clientY, 12));

    // Ctrl + Left Click toggles click-through lock without triggering a drag or macOS context menu
    if (isCtrl && overChar) {
      e.preventDefault();
      suppressContextMenuUntilRef.current = performance.now() + 500;
      window.petAPI?.setClickThroughLocked(!clickThroughLockedRef.current);
      return;
    }

    if (clickThroughLockedRef.current || !overChar) return;
    if (interaction.pressed || resizePointer.current !== null) return;
    clockRef.current?.wake();
    interaction.down(e.pointerId, e.clientX, e.clientY, regionAt(e.clientX, e.clientY), performance.now());
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (interaction.pressed) {
      if (!interaction.owns(e.pointerId)) return;
      if (!isDraggingRef.current) {
        const delta = interaction.dragOffset(e.pointerId, e.clientX, e.clientY);
        if (!delta) return;
        isDraggingRef.current = true;
        setIsDragging(true);
        window.petAPI?.startDrag(delta.x, delta.y);
      }
      interaction.move(e.movementX, e.movementY, performance.now());
      window.petAPI?.dragMove();
      return;
    }
    if (resizePointer.current !== null) {
      if (e.pointerId === resizePointer.current) window.petAPI?.resizeMove();
      return;
    }
    // Always update gaze immediately from exact CSS logical coordinates (immune to Wayland DPI/origin mismatch)
    pointerInsidePetRef.current = true;
    aimAt(e.clientX, e.clientY);
    const now = performance.now();
    const ctrlChanged = !hasNativeCtrlPollingRef.current && e.ctrlKey !== ctrlPressedRef.current;
    if (!ctrlChanged && now - lastPointerHitCheckRef.current < 20) return;
    lastPointerHitCheckRef.current = now;
    window.petAPI?.anchorCursor?.(e.clientX, e.clientY);
    if (!hasNativeCtrlPollingRef.current) {
      ctrlPressedRef.current = e.ctrlKey;
    }
    const opaque = evaluatePointerAt(e.clientX, e.clientY, true, e.ctrlKey || ctrlPressedRef.current);
    if (!e.buttons && !e.ctrlKey && touchStrength.current) {
      if (interaction.stroke(e.clientX, !!opaque && regionAt(e.clientX, e.clientY) === 'hair', now)) {
        window.petAPI?.touch('stroke');
      }
    }
  };

  const handleStagePointerLeave = (e: React.PointerEvent<HTMLDivElement>) => {
    interaction.stroke(0, false, performance.now());
    pointerInsidePetRef.current = false;
    lastDomPointerExitMsRef.current = performance.now();
    // Some compositors send a synthetic (0, 0) leave without coordinates.
    if (e.clientX !== 0 || e.clientY !== 0) {
      aimAt(e.clientX, e.clientY);
      window.petAPI?.anchorCursor?.(e.clientX, e.clientY);
    }
  };

  const handleStagePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    // A release may land on the canvas instead of the grip if capture failed.
    if (resizePointer.current === e.pointerId) {
      resizePointer.current = null;
      window.petAPI?.endResize();
      return;
    }
    if (!interaction.owns(e.pointerId)) return;
    if (e.type !== 'pointerup') {
      cancelActiveGestures();
      return;
    }
    const dragged = isDraggingRef.current;
    const tap = !dragged && !interaction.dragOffset(e.pointerId, e.clientX, e.clientY)
      && rendererRef.current?.isOpaqueAtClientPoint(e.clientX, e.clientY, 12);
    const zone = tap ? regionAt(e.clientX, e.clientY) : 'body';
    const reacted = interaction.up(e.pointerId, zone, performance.now(), dragged);
    const prev = lastTap.current;
    const at = performance.now();
    lastTap.current = tap ? { x: e.clientX, y: e.clientY, at } : null;
    if (tap && prev && at - prev.at <= 400 && Math.hypot(e.clientX - prev.x, e.clientY - prev.y) <= 8) {
      lastTap.current = null;
      window.clearTimeout(touchTimer.current);
      window.petAPI?.openQuick();
    } else if (reacted && zone !== 'body' && touchStrength.current) {
      // Let the short double-click window pass before speaking.
      touchTimer.current = window.setTimeout(() => window.petAPI?.touch(zone), 410);
    }
    if (dragged) {
      isDraggingRef.current = false;
      setIsDragging(false);
      window.petAPI?.endDrag();
    }
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
  };

  const handleStageContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (
      shouldSuppressPetContextMenu({
        ctrlKey: e.ctrlKey,
        nowMs: performance.now(),
        suppressUntilMs: suppressContextMenuUntilRef.current,
      })
    ) {
      return;
    }
    if (clickThroughLockedRef.current) return;
    if (!rendererRef.current?.isOpaqueAtClientPoint(e.clientX, e.clientY, 12)) return;
    window.petAPI?.showContextMenu();
  };

  const handleStageWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (clickThroughLockedRef.current) return;
    if (!rendererRef.current?.isOpaqueAtClientPoint(e.clientX, e.clientY, 12)) return;
    window.petAPI?.wheelZoom(e.deltaY);
  };

  const handleResizePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || clickThroughLockedRef.current) return;
    e.stopPropagation();
    if (interaction.pressed || resizePointer.current !== null) return;
    resizePointer.current = e.pointerId;
    e.currentTarget.setPointerCapture(e.pointerId);
    window.petAPI?.startResize();
  };

  const badgeText = ctrlUnlockReady ? 'Ctrl + 左键 解锁穿透' : petToast;

  return (
    <div
      className={`relative w-screen h-screen overflow-hidden select-none bg-transparent ${
        ctrlUnlockReady
          ? 'cursor-pointer'
          : isDragging
            ? 'cursor-grabbing'
            : 'cursor-default'
      }`}
      onPointerDown={handleStagePointerDown}
      onPointerMove={handleStagePointerMove}
      onPointerLeave={handleStagePointerLeave}
      onPointerUp={handleStagePointerUp}
      onPointerCancel={handleStagePointerUp}
      onLostPointerCapture={handleStagePointerUp}
      onContextMenu={handleStageContextMenu}
      onWheel={handleStageWheel}
    >
      <video ref={videoRef} playsInline muted className="hidden" />
      <canvas data-pet-model="" ref={canvasRef} className="w-full h-full block bg-transparent" />

      <div ref={fpsDisplayRef}
        className="empty:hidden fixed top-6 left-1/2 -translate-x-1/2 z-30 rounded-full bg-slate-950/75 px-3 py-1 text-[11px] tabular-nums text-white whitespace-nowrap pointer-events-none" />

      <style>{`
        .pet-native-drag {
          position: fixed; z-index: 30; top: 6px; left: calc(50% - 32px);
          width: 64px; height: 16px; -webkit-app-region: drag;
        }
        .pet-resize-grip {
          position: fixed; z-index: 30; right: 0; bottom: 0;
          width: 28px; height: 28px; cursor: nwse-resize; touch-action: none;
        }
        .pet-resize-grip svg {
          position: absolute; right: 6px; bottom: 6px; pointer-events: none;
          opacity: 0; transition: opacity 130ms ease-out;
          filter: drop-shadow(0 1px 1.5px #191831bf);
        }
        .pet-resize-grip:hover svg { opacity: .9; transition-delay: 150ms }
        .pet-resize-grip:active svg { opacity: 1; transition: none }
        @media (prefers-reduced-motion: reduce) {
          .pet-resize-grip svg { transition-duration: 0s }
        }
        [data-native-bubble] .pet-bubble { display: none }
        .pet-bubble { white-space: pre-line }
        .pet-bubble:not(:empty)::after {
          content: ''; position: absolute; top: -6px; right: 26px;
          width: 12px; height: 12px; background: #29292f; transform: rotate(45deg);
        }
        .pet-bubble.thinking:not(:empty)::before { content: '•••'; float: right; margin-left: 6px; color: #bcc3ff }
      `}</style>
      <div ref={workBadge} role="status"
        className="pet-bubble empty:hidden fixed bottom-16 left-1/2 -translate-x-1/2 z-20 rounded-2xl bg-[#29292f]/95 px-4 py-2 text-sm leading-relaxed text-[#e4e1e9] pointer-events-none shadow-md"
        style={{ width: 'max-content', maxWidth: '92%', overflowWrap: 'anywhere' }} />
      <div ref={companionBadge} hidden={!!badgeText}
        className="empty:hidden fixed bottom-3 left-1/2 -translate-x-1/2 z-20 rounded-2xl bg-[#29292f]/90 px-3 py-1.5 text-xs font-medium text-[#e4e1e9] tabular-nums pointer-events-none shadow-md"
        style={{ width: 'max-content', maxWidth: '94%', textAlign: 'center' }} />

      {/* Minimal non-interactive status badge (Ctrl-unlock readiness or 1.5s toast) */}
      {badgeText && (
        <div
          className="fixed bottom-3 left-1/2 -translate-x-1/2 z-30 px-3 py-1 rounded-full text-[11px] font-medium whitespace-nowrap pointer-events-none shadow-md"
          style={{
            background: 'rgba(15, 23, 42, 0.78)',
            color: '#f8fafc',
            backdropFilter: 'blur(10px)',
            border: '1px solid rgba(255, 255, 255, 0.16)',
          }}
        >
          {badgeText}
        </div>
      )}

      {/* The native Wayland fallback stays draggable without painting a bar. */}
      {window.petAPI?.nativeDrag && visible && !clickThroughLocked && (
        <div className="pet-native-drag" aria-hidden="true" />
      )}
      <div
        ref={resizeGripRef}
        className="pet-resize-grip"
        hidden={!visible || clickThroughLocked || loading}
        onPointerDown={handleResizePointerDown}
        aria-label={t.petResizeHint}
        role="group"
      >
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M3 13 13 3 M9 13 13 9" fill="none" stroke="#f6f6ff" strokeWidth="1.7" strokeLinecap="round" />
        </svg>
      </div>

      <span className="sr-only">{trackingMode}</span>
    </div>
  );
}

export default PetApp;
