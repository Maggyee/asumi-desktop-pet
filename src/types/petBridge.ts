import type {
  FaceTrackingConfig,
  ParamValues,
  PhysicsConfig,
  TrackingMode,
  TrackingTelemetry,
} from './live2d';

export interface PetCharacterOption {
  id: string;
  name: string;
  rigUrl: string;
  supportsFullBody?: boolean;
}

export interface PetPartStateMap {
  [partId: string]: {
    visible: boolean;
    opacity: number;
  };
}

export interface PetSyncState {
  characterId: string;
  characters: PetCharacterOption[];
  trackingMode: TrackingMode;
  activeExpressionId: string;
  trackingConfig: FaceTrackingConfig;
  physicsConfig: PhysicsConfig;
  partStates: PetPartStateMap;
  manualParams: ParamValues;
  /** Initial handoff flags sent on /api/pet/open; omitted on ongoing state:sync updates */
  webcamEnabled?: boolean;
  audioLipSyncEnabled?: boolean;
}

export interface PetLiveFrame {
  source: 'speech' | 'manual';
  params: Partial<ParamValues>;
  mouthOnly: boolean;
  ts: number;
}

export interface PetRuntimeStatus {
  available: boolean;
  open: boolean;
  visible: boolean;
  clickThroughLocked: boolean;
  characterId: string;
  webcamActive: boolean;
  audioActive: boolean;
  electronAvailable?: boolean;
}

export type PetCommandAction =
  | 'show'
  | 'toggle-visible'
  | 'toggle-lock'
  | 'reset-bounds'
  | 'quit';

export type PetTrackingCommandAction =
  | 'start-webcam'
  | 'stop-webcam'
  | 'calibrate'
  | 'start-audio'
  | 'stop-audio';

export type PetBridgeMessage =
  | { type: 'state:sync'; state: PetSyncState }
  | { type: 'tracking:command'; action: PetTrackingCommandAction }
  | { type: 'frame:params'; frame: PetLiveFrame }
  | { type: 'pet:status'; status: PetRuntimeStatus }
  | { type: 'pet:telemetry'; telemetry: TrackingTelemetry }
  | { type: 'pet:character-changed'; characterId: string }
  | { type: 'studio:connection'; connected: boolean }
  | { type: 'pet:command'; action: PetCommandAction };

export interface PetCursorTick {
  normalized?: { x: number; y: number };
  estimated?: boolean;
  local: { x: number; y: number; insideBounds: boolean };
  ctrlPressed: boolean;
  ctrlPollingAvailable?: boolean;
  /** True on Wayland when tick is an ambient compositor-level gaze hint rather than exact global pointer. */
  ambient?: boolean;
}

export interface PetTraySyncPayload {
  cameraLabel?: string;
  characterId: string;
  characters: PetCharacterOption[];
  webcamActive: boolean;
  audioActive: boolean;
}

export interface PetPreferences {
  fullBody: boolean;
  eyeSensitivity: number;
  headSensitivity: number;
  petBlinkThreshold: number;
  smoothing: number;
  autoLids: boolean;
  powerSave: boolean;
  showFps: boolean;
  idleMotion: boolean;
  musicFollow: boolean;
  musicStrength: number;
  touchStrength: number;
}

export type PetAgentCommand =
  | { kind: 'perform'; requestId: string; action: 'nod' | 'tilt' | 'celebrate' }
  | { kind: 'state'; requestId: string; state: 'idle' | 'thinking' | 'working' | 'listening' | 'error' }
  | { kind: 'stop' };

export interface PetCompanionState {
  mood: '暂停' | '专注' | '开心' | '放松' | '困倦' | '活力' | '自在';
  period: '早晨' | '白天' | '傍晚' | '夜深' | '全天';
  bond: number;
  hold: string;
  quiet: boolean;
  overlay: boolean;
  motionPaused: boolean;
  notice: string;
  phase: 'idle' | 'focus' | 'break';
  seconds: number;
  paused: boolean;
}

export type WorkPhase = 'idle' | 'thinking' | 'working' | 'waiting' | 'background' | 'done' | 'error' | 'interrupted';

export interface MusicFrame {
  energy: number;
  hit: number;
  /** Milliseconds per beat, or zero while the tempo is uncertain. */
  period: number;
}

export type PetMainAction =
  | ({ type: 'music' } & MusicFrame)
  | { type: 'work-activity'; phase: WorkPhase; motion?: WorkPhase; text: string }
  | { type: 'tune'; beat: number }
  | { type: 'chat-pose'; phase: 'idle' | 'thinking' | 'reply' | 'message'; text: string; duration?: number; gesture?: 'nod' | 'cheer' | 'comfort' }
  | { type: 'badge-anchor'; x: number; width: number; inset: number; rightInset: number }
  | { type: 'companion'; state: PetCompanionState }
  | { type: 'agent'; command: PetAgentCommand }
  | { type: 'preferences'; values: PetPreferences }
  | { type: 'auto-lids' | 'power-save' | 'show-fps'; enabled: boolean }
  | { type: 'select-character'; characterId: string }
  | { type: 'toggle-webcam' }
  | { type: 'calibrate' }
  | { type: 'toggle-audio' }
  | { type: 'lock-changed'; locked: boolean }
  | { type: 'visibility-changed'; visible: boolean }
  | { type: 'before-quit' };

export interface PetElectronAPI {
  setMousePassthrough: (passthrough: boolean, ctrlUnlockArmed?: boolean) => void;
  startDrag: (dx: number, dy: number) => void;
  dragMove: () => void;
  endDrag: () => void;
  wheelZoom: (deltaY: number) => void;
  startResize: () => void;
  readonly nativeDrag?: boolean;
  resizeMove: () => void;
  endResize: () => void;
  resetBounds: () => void;
  setVisible: (visible: boolean) => void;
  setClickThroughLocked: (locked: boolean) => void;
  showContextMenu: () => void;
  closePet: () => void;
  syncTrayState: (payload: PetTraySyncPayload) => void;
  anchorCursor?: (clientX: number, clientY: number) => void;
  onCursorTick: (cb: (tick: PetCursorTick) => void) => () => void;
  openQuick: () => void;
  touch: (zone: 'hair' | 'left' | 'right' | 'stroke') => void;
  bubble?: (data: {
    text: string;
    thinking: boolean;
    style?: 'speech' | 'pill';
    face?: { x: number; y: number; radius: number };
    crown?: { x: number; y: number };
  }) => void;
  agentEvent: (requestId: string, status: string) => void;
  onMainAction: (cb: (action: PetMainAction) => void) => () => void;
}

declare global {
  interface Window {
    petAPI?: PetElectronAPI;
  }
}

export interface CanvasRectLike {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Convert CSS client coordinates into clamped WebGL framebuffer pixel coordinates
 * with Y-axis flipped (origin at bottom-left). Returns null when outside the canvas.
 */
export function resolveCanvasPixelCoords(
  clientX: number,
  clientY: number,
  rect: CanvasRectLike,
  canvasWidth: number,
  canvasHeight: number
): { glX: number; glY: number } | null {
  if (rect.width <= 0 || rect.height <= 0 || canvasWidth <= 0 || canvasHeight <= 0) {
    return null;
  }
  const relX = clientX - rect.left;
  const relY = clientY - rect.top;
  if (relX < 0 || relY < 0 || relX >= rect.width || relY >= rect.height) {
    return null;
  }
  const scaleX = canvasWidth / rect.width;
  const scaleY = canvasHeight / rect.height;
  const px = Math.min(canvasWidth - 1, Math.max(0, Math.floor(relX * scaleX)));
  const py = Math.min(canvasHeight - 1, Math.max(0, Math.floor(relY * scaleY)));
  return {
    glX: px,
    glY: canvasHeight - 1 - py,
  };
}

export interface ContextMenuSuppressInput {
  ctrlKey: boolean;
  nowMs: number;
  suppressUntilMs: number;
}

/**
 * Suppresses macOS's synthetic `contextmenu` event triggered by `Control + Left-Click`
 * so toggling click-through lock never pops up the right-click menu alongside it.
 */
export function shouldSuppressPetContextMenu(input: ContextMenuSuppressInput): boolean {
  return input.ctrlKey || input.nowMs < input.suppressUntilMs;
}
