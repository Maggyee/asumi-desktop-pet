import { Joint } from './petMotion.ts';
import type { ParamValues } from '../types/live2d';
import type { PetCompanionState, WorkPhase } from '../types/petBridge';

export function focusBadge(s: PetCompanionState): string {
  if (s.hold || s.phase === 'idle') return '';
  const two = (n: number) => String(n).padStart(2, '0');
  const label = s.paused ? '已暂停' : s.phase === 'focus' ? '专注' : '休息';
  return label + '  ' + two(Math.floor(s.seconds / 60)) + ':' + two(s.seconds % 60);
}

// The clock never drives eyelids. A sleepy pet lowers her gaze and shoulders
// without introducing extra blink events or modifying the tracker's inputs.
export class CompanionMotion {
  private pitch = 0;
  private roll = 0;
  private warmth = 0;
  private sway = 0;

  apply(p: ParamValues, state: PetCompanionState | null, time: number, dt: number,
    resting: boolean, freeHead: boolean, freeMouth: boolean, working = false) {
    const active = state && state.mood !== '暂停' && freeHead;
    const mood = active ? state.mood : null;
    const happy = mood === '开心';
    const sleepy = mood === '困倦';
    const focus = mood === '专注';
    const relaxed = mood === '放松';
    const bright = mood === '活力';
    const blend = 1 - Math.exp(-dt * (resting ? 3.4 : 10));
    const pitch = sleepy ? -5 : focus ? -3.5 : bright ? 2.8 : happy ? 1.6 : 0;
    const tilt = sleepy ? 4 : relaxed ? -3 : happy ? 2 : 0;
    const warmth = happy ? 0.45 + (state?.bond ?? 0) * 0.002 : bright ? 0.2 : relaxed ? 0.11 : 0;
    const sway = bright ? 2.1 : happy ? 2.6 : relaxed ? 1.2 : sleepy ? 0.8 : 0;
    // Ease the resting pose away as a task takes over. Keep its wave in
    // phase until it disappears, but yield immediately to live tracking.
    const atRest = resting && !working;
    this.pitch += ((atRest ? pitch : 0) - this.pitch) * blend;
    this.roll += ((atRest ? tilt : 0) - this.roll) * blend;
    this.sway += ((atRest ? sway : 0) - this.sway) * blend;
    this.warmth += ((working ? 0 : warmth) - this.warmth) * blend;
    if (!active) return;
    const wave = Math.sin(time * (sleepy ? 0.8 : bright ? 2.2 : 1.45)) * this.sway;
    p.ParamAngleY += this.pitch + wave * 0.55;
    p.ParamAngleZ += this.roll + wave;
    p.ParamBodyAngleY += this.pitch * 0.35;
    p.ParamBodyAngleZ += (this.roll + wave) * 0.32;
    p.ParamEyeBallY = Math.max(-1, Math.min(1, p.ParamEyeBallY + this.pitch * 0.046));
    p.ParamCheek = Math.min(1, p.ParamCheek + this.warmth * 0.65);
    p.ParamEyeLSmile = Math.max(p.ParamEyeLSmile, this.warmth * 0.62);
    p.ParamEyeRSmile = Math.max(p.ParamEyeRSmile, this.warmth * 0.62);
    if (freeMouth) p.ParamMouthForm = Math.min(1, p.ParamMouthForm + this.warmth);
  }
}

// Deliberately separate from the MCP action driver. No message content is
// interpreted as a gesture or a parameter value.
export class ChatMotion {
  private think = 0;
  private age = 0;
  private gesture?: string;
  private turn = 0;
  private smile = 0;

  apply(p: ParamValues, phase: 'idle' | 'thinking' | 'reply' | 'message', time: number, dt: number,
    freeHead: boolean, freeMouth: boolean, gesture?: 'nod' | 'comfort' | 'cheer', turn = 0) {
    const next = phase === 'reply' ? gesture : undefined;
    if (next !== this.gesture || this.turn !== turn) this.age = 0;
    this.turn = turn;
    this.gesture = next;
    this.age += dt;
    const t = this.age;
    if (next && t < 2) {
      const wave = Math.sin(Math.PI * t / 2) ** 2;
      const nod = Math.sin(Math.PI * Math.min(1, t / 0.9)) ** 2;
      const cheer = next === 'cheer';
      const comfort = next === 'comfort';
      p.ParamArmR = Math.min(1, p.ParamArmR + (cheer ? 0.6 + 0.24 * Math.sin(12*t) : comfort ? 0.25 : 0) * wave);
      if (comfort || cheer) p.ParamArmL = Math.min(1, p.ParamArmL + (comfort ? 0.25 : 0.36) * wave);
      p.ParamBodyAngleY += (cheer ? 3 * wave : -2 * nod);
      if (freeHead) {
        p.ParamAngleY -= (cheer ? -3 : 5) * nod;
        p.ParamAngleZ += (comfort ? 7 : 2) * wave;
      }
    }
    const alpha = 1 - Math.exp(-6 * dt);
    this.think += ((phase === 'thinking' ? 1 : 0) - this.think) * alpha;
    this.smile += ((phase === 'reply' && next === 'comfort' ? 0.25 : phase === 'reply' || phase === 'message' ? 1 : 0) - this.smile) * alpha;
    if (this.think < 0.001 && this.smile < 0.001) return;
    p.ParamBodyAngleZ += (this.smile - this.think) * 1.3;
    if (!freeHead) return;
    p.ParamAngleZ -= (5 + Math.sin(time * 1.7) * 1.2) * this.think;
    p.ParamAngleY += this.think * 2.5;
    p.ParamEyeBallY += (0.32 - p.ParamEyeBallY) * this.think;
    p.ParamEyeBallX += (-0.26 - p.ParamEyeBallX) * this.think;
    p.ParamBrowLY = Math.min(1, p.ParamBrowLY + this.think * 0.18);
    p.ParamCheek = Math.min(1, p.ParamCheek + this.smile * 0.28);
    if (freeMouth) p.ParamMouthForm = Math.min(1, p.ParamMouthForm + this.smile * 0.45);
  }
}

// Local previews send two events (play and stop), never audio or per-beat
// IPC. Use elapsed time so a skipped render frame cannot shift the rhythm.
export function applyTuneMotion(p: ParamValues, elapsed: number, beat: number, freeHead: boolean) {
  const remaining = 15 * beat + 1.51 - elapsed;
  if (elapsed <= 0 || remaining <= 0) return;
  const envelope = Math.sin(Math.PI / 2 * Math.min(1, elapsed / 0.38, remaining / 1.2)) ** 2;
  const phase = Math.PI * elapsed / beat;
  const sway = Math.sin(phase / 2) * envelope;
  const bounce = (1 - Math.cos(phase)) * envelope / 2;
  p.ParamBodyAngleZ += 3.4 * sway;
  p.ParamBodyAngleY += 1.8 * bounce;
  p.ParamArmL = Math.min(1, p.ParamArmL + 0.3 * bounce);
  p.ParamArmR = Math.min(1, p.ParamArmR + 0.3 * (envelope - bounce));
  if (freeHead) {
    p.ParamAngleZ += Math.sin(phase / 2 - 0.38) * 5 * envelope;
    p.ParamAngleY -= 2.5 * bounce;
  }
}

// Automatic activity never takes ownership of the manual MCP driver.
// Keep the torso expressive during face tracking, and leave eyelids untouched.
export class WorkMotion {
  private phase: WorkPhase = 'idle';
  private elapsed = 0;
  private activeTime = 0;
  private readonly lean = new Joint();
  private readonly pitch = new Joint();
  private bodyLean = 0;
  private bodyPitch = 0;
  private readonly armL = new Joint();
  private readonly armR = new Joint();
  private readonly smile = new Joint();
  private mouthOpen = 0;
  private readonly brow = new Joint();
  private readonly angle = new Joint();
  private readonly asymmetry = new Joint();
  private readonly warmth = new Joint();

  apply(p: ParamValues, phase: WorkPhase, dt: number,
    freeHead: boolean, freeMouth: boolean, allowStretch: boolean) {
    if (this.phase !== phase) {
      this.phase = phase;
      this.elapsed = 0;
    }
    if (phase === 'idle' && this.elapsed > 1.6) return;
    this.elapsed += dt;
    const t = this.elapsed;
    const busy = phase === 'thinking' || phase === 'working' || phase === 'background';
    this.activeTime = busy ? this.activeTime + dt : 0;
    const cycle = this.activeTime % 100;
    const stretch = allowStretch && cycle > 96 ? Math.sin((cycle - 96) * Math.PI / 4) ** 2 : 0;
    const think = phase === 'thinking';
    const work = busy && !think;
    const waiting = phase === 'waiting';
    const done = phase === 'done';
    const error = phase === 'error';
    const stopped = phase === 'interrupted';
    const focused = phase === 'working';
    const wave = waiting && t < 2.6 ? Math.sin(t * 9) * Math.sin(t * Math.PI / 2.6) : 0;
    const cheer = done && t < 1.6 ? Math.sin(t * Math.PI / 0.8) ** 2 * (1 - t / 2) : 0;
    const swing = work ? Math.sin(this.activeTime * 4.5) : 0;
    const lean = think ? -3.6 + Math.sin(this.activeTime * 1.3) * 0.7 : waiting ? 2 + wave * 2 :
      error ? -3 : stopped ? 1.9 : swing * 0.8;
    const pitch = think ? 2.3 : focused ? -2.2 + 0.5 * swing : error ? -2 : stopped ? -2.6 : 4 * cheer;
    // The expression leads, the head keeps its velocity on a reversal,
    // and the shoulders settle a little later than the neck.
    const rate = busy ? 7 : 11;
    const roll = this.lean.follow(lean, rate, dt);
    const nod = this.pitch.follow(pitch + stretch * 3, rate, dt);
    const follow = 1 - Math.exp(-dt * 11);
    this.bodyLean += (roll - this.bodyLean) * follow;
    this.bodyPitch += (nod - this.bodyPitch) * follow;
    this.armL.follow(stretch * 0.65 + cheer * 0.7 - swing * 0.1, 15, dt);
    this.armR.follow(stretch * 0.65 + cheer * 0.7 + swing * 0.1 +
      (waiting && t < 2.6 ? 0.45 + wave * 0.45 : 0), 15, dt);
    const form = done ? .65 : waiting ? .12 : error ? -.95 : stopped ? -.7 : think ? -.35 : focused ? -.28 : 0;
    this.smile.follow(form, 11, dt);
    // A single reaction on entry. Don't hold the mouth open while waiting
    // for approval, or snap it shut when a request is answered quickly.
    const accent = done ? .53 : waiting ? .32 : error ? .24 : 0;
    const pulse = accent && t < 1 ? accent * Math.sin(t * Math.PI) ** 2 : 0;
    this.mouthOpen += (Math.max(pulse, stretch * .5) - this.mouthOpen) * (1 - Math.exp(-dt * 18));
    // Separate the expressions without changing eyelid openness or the
    // gaze target. Keep the same easing on entry, interruption and exit.
    const raise = waiting ? .46 : done ? .32 : think ? .19 : error ? .16 : focused ? -.18 : stopped ? -.12 : 0;
    this.brow.follow(raise, 11, dt);
    this.angle.follow(error ? -.58 : stopped ? -.24 : focused ? .24 : waiting ? .16 : 0, 11, dt);
    this.asymmetry.follow(think ? .21 : error ? .11 : 0, 11, dt);
    this.warmth.follow(done ? .58 : waiting ? .11 : phase === 'background' ? .06 : 0, 11, dt);
    const limit = (v: number, max: number) => Math.max(-max, Math.min(max, v));
    p.ParamBodyAngleZ = limit(p.ParamBodyAngleZ + this.bodyLean, 12);
    p.ParamBodyAngleY = limit(p.ParamBodyAngleY + this.bodyPitch, 10);
    p.ParamArmL = limit(p.ParamArmL + this.armL.value, 1);
    p.ParamArmR = limit(p.ParamArmR + this.armR.value, 1);
    if (!freeHead) return;
    p.ParamAngleY = limit(p.ParamAngleY + nod * 2, 30);
    p.ParamAngleZ = limit(p.ParamAngleZ + roll * 1.8, 30);
    p.ParamBrowLY = limit(p.ParamBrowLY + this.brow.value + this.asymmetry.value, 1);
    p.ParamBrowRY = limit(p.ParamBrowRY + this.brow.value - this.asymmetry.value, 1);
    p.ParamBrowLAngle = limit(p.ParamBrowLAngle + this.angle.value, 1);
    p.ParamBrowRAngle = limit(p.ParamBrowRAngle + this.angle.value, 1);
    const warmth = this.warmth.value;
    p.ParamEyeLSmile = Math.max(p.ParamEyeLSmile, warmth);
    p.ParamEyeRSmile = Math.max(p.ParamEyeRSmile, warmth);
    p.ParamCheek = Math.min(1, p.ParamCheek + warmth * .43);
    if (freeMouth) {
      p.ParamMouthForm = limit(p.ParamMouthForm + this.smile.value, 1);
      p.ParamMouthOpenY = Math.max(p.ParamMouthOpenY, this.mouthOpen);
    }
  }
}
