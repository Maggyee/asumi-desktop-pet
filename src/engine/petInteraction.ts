import type { ParsedRigManifest } from '../characters/types';
import type { ParamValues, RenderOptions, PhysicsExternalForce } from '../types/live2d';

type Point = { x: number; y: number };
type Region = 'hair' | 'left' | 'right' | 'body';
type Rig = Pick<ParsedRigManifest, 'canvasWidth' | 'canvasHeight' | 'eyeLCenter' | 'eyeRCenter' | 'mouthCenter'>;
const center = { x: 0, y: 0 };
const clamp = (x: number) => Math.min(1, Math.max(-1, x));

// The caller checks alpha once, then unprojects through the current head pose.
export function petRegion(x: number, y: number, width: number, height: number, rig: Rig | null,
  view: Pick<RenderOptions, 'zoom' | 'panX' | 'panY'>, unproject: (x: number, y: number) => Point): Region {
  if (!rig) return 'body';
  const scale = Math.min(width / rig.canvasWidth, height / rig.canvasHeight) * view.zoom;
  if (!(scale > 0)) return 'body';
  const p = unproject((x - width * (1 + view.panX) / 2) / scale + rig.canvasWidth / 2,
    (y - height * (1 - view.panY) / 2) / scale + rig.canvasHeight / 2);
  const [l, r] = [rig.eyeLCenter, rig.eyeRCenter];
  const span = Math.max(1, Math.abs(l[0] - r[0]));
  const dx = (p.x - (l[0] + r[0]) / 2) / span;
  const eyeY = (l[1] + r[1]) / 2;
  const dy = (p.y - eyeY) / span;
  if (Math.abs(dx) < 1.42 && dy > -2.25 && dy < -0.3) return 'hair';
  if (Math.abs(dx) > 0.22 && Math.abs(dx) < 1.05 && dy > 0.12 &&
      p.y < rig.mouthCenter[1] + span * 0.17) return dx < 0 ? 'left' : 'right';
  return 'body';
}

export class PetInteraction {
  private press?: Point & { id: number; region: Region; time: number };
  private sweep?: { x: number; start: number; last: number; distance: number };
  private reaction?: { region: Region; time: number };
  private readyAt = 0;
  private awaySince?: number;
  private idleAt = 5200;
  private idleKind = -1;
  private idleStart = -Infinity;
  private drag = { ...center };
  private release = -Infinity;
  private lastDrag = -Infinity;

  get pressed() { return !!this.press; }
  owns(id: number) { return this.press?.id === id; }
  get busy() { return !!this.reaction || !!this.press; }

  cancel() {
    this.press = this.reaction = this.sweep = undefined;
    this.release = this.lastDrag = this.idleStart = -Infinity;
    this.drag = { ...center };
  }

  down(id: number, x: number, y: number, region: Region, time: number) {
    this.press = { id, x, y, region, time };
    this.sweep = undefined;
    this.drag = { ...center };
    this.lastDrag = this.release = -Infinity;
  }

  dragOffset(id: number, x: number, y: number) {
    const p = this.press;
    if (!p || p.id !== id || Math.hypot(x - p.x, y - p.y) < 6) return null;
    return { x: x - p.x, y: y - p.y };
  }

  move(dx: number, dy: number, now: number) {
    this.reaction = undefined;
    if (!dx && !dy) return;
    const elapsed = Math.max(8, Math.min(40, now - this.lastDrag));
    this.drag.x = clamp(this.drag.x * 0.5 + dx / elapsed);
    this.drag.y = clamp(this.drag.y * 0.5 + dy / elapsed);
    this.lastDrag = now;
  }

  up(id: number, region: Region, now: number, dragged: boolean) {
    const p = this.press;
    if (!p || p.id !== id) return;
    this.press = undefined;
    if (dragged) {
      this.release = now;
      this.readyAt = now + 400;
    } else if (region === p.region && region !== 'body' && now - p.time <= 350) {
      return this.react(region, now);
    }
  }

  stroke(x: number, overHair: boolean, now: number) {
    if (!overHair || this.press || now < this.readyAt) {
      this.sweep = undefined;
      return;
    }
    const s = this.sweep;
    if (!s || now - s.last > 210 || now - s.start > 850) {
      this.sweep = { x, start: now, last: now, distance: 0 };
      return;
    }
    s.distance += Math.abs(x - s.x);
    s.x = x;
    s.last = now;
    if (s.distance >= 18 && now - s.start >= 105) {
      this.sweep = undefined;
      return this.react('hair', now);
    }
  }

  private react(region: Region, now: number) {
    if (now < this.readyAt) return;
    this.readyAt = now + 1250;
    this.reaction = { region, time: now };
    return true;
  }

  gaze(target: Point, quiet: number, now: number, idle: boolean): Point {
    if (Math.hypot(target.x, target.y) > 0.85) this.awaySince ??= now;
    else this.awaySince = undefined;
    const far = this.awaySince !== undefined && now - this.awaySince > 3600;
    if ((quiet < 2400 && !far) || !idle || this.busy) {
      this.idleStart = -Infinity;
      this.idleAt = now + 2800;
      return target;
    }
    if (now >= this.idleAt) {
      this.idleKind = (this.idleKind + 1 + Math.floor(Math.random() * 2)) % 3;
      this.idleStart = now;
      this.idleAt = now + 5200 + Math.random() * 4800;
    }
    const t = (now - this.idleStart) / 2100;
    if (t >= 1) return center;
    const w = Math.sin(Math.PI * t) ** 2;
    if (this.idleKind === 0) return { x: -0.46 * w, y: 0.24 * w };
    if (this.idleKind === 1) return { x: 0.32 * w, y: -0.14 * w };
    return center;
  }

  apply(p: ParamValues, now: number, freeHead: boolean, freeMouth: boolean, amount: number) {
    if (freeHead && this.idleKind === 2 && now - this.idleStart < 2100) {
      p.ParamAngleZ += 6 * Math.sin(Math.PI * (now - this.idleStart) / 2100) ** 2;
    }
    if (!this.reaction) return;
    const { time, region } = this.reaction;
    const t = (now - time) / (region === 'hair' ? 1050 : 830);
    if (t >= 1) { this.reaction = undefined; return; }
    const w = Math.sin(Math.PI * Math.sqrt(Math.max(0, t))) ** 2 * amount;
    p.ParamCheek = Math.min(1, p.ParamCheek + w * 0.62);
    // Torso and sleeves settle slightly after the point of contact. Keep
    // head, eyebrows, gaze and mouth untouched when the tracker owns them.
    const follow = Math.sin(Math.PI * Math.max(0, t - 0.06) / 0.94) ** 2 * amount;
    if (freeHead) {
      p.ParamBrowLY = clamp(p.ParamBrowLY + w * 0.19);
      p.ParamBrowRY = clamp(p.ParamBrowRY + w * 0.19);
    }
    if (region === 'hair') {
      p.ParamBodyAngleY -= 2.6 * follow;
      p.ParamArmL = clamp(p.ParamArmL - 0.2 * follow);
      p.ParamArmR = clamp(p.ParamArmR - 0.2 * follow);
      if (freeHead) {
        p.ParamAngleZ += follow * 4;
        p.ParamAngleY -= w * 6;
        p.ParamEyeLOpen *= 1 - w * 0.18;
        p.ParamEyeROpen *= 1 - w * 0.18;
        p.ParamEyeLSmile = p.ParamEyeRSmile = w * 0.65;
      }
      if (freeMouth) p.ParamMouthForm = clamp(p.ParamMouthForm + w * 0.72);
    } else {
      const side = region === 'left' ? -1 : 1;
      p.ParamBodyAngleZ += side * (3.3 * w - 1.6 * follow);
      const arm = region === 'left' ? 'ParamArmR' : 'ParamArmL';
      p[arm] = clamp(p[arm] + follow * 0.38);
      if (freeHead) {
        p.ParamAngleX += side * (4 * follow - 6 * w);
        p.ParamAngleZ += w * side * 5;
        p.ParamEyeBallX = clamp(p.ParamEyeBallX + w * side * 0.55);
      }
      if (freeMouth) p.ParamCheekPuff = Math.min(1, Math.max(p.ParamCheekPuff, w * 0.84));
    }
  }

  force(now: number, amount: number): PhysicsExternalForce | undefined {
    if (!amount || !Number.isFinite(this.lastDrag)) return;
    const elapsed = this.press ? -Infinity : now - this.release;
    if (elapsed > 500 || (this.press && now - this.lastDrag > 320)) return;
    const gain = amount * Math.exp(-Math.max(0, (this.press ? now : this.release) - this.lastDrag) / 75);
    const pulse = (lag: number) => elapsed < lag ? (Number.isFinite(elapsed) ? 0 : 0.64)
      : -Math.exp(-(elapsed - lag) / 95);
    const x = this.drag.x * gain;
    return { gravityX: 0, gravityY: 0, impulseX: x * pulse(0),
      impulseY: this.drag.y * gain * pulse(0), preserveGaze: true,
      ribbonImpulseX: x * pulse(48), skirtImpulseX: x * pulse(108) };
  }
}
