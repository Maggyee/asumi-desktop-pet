import { Joint } from './petMotion.ts';
import type { ParsedRigManifest } from '../characters/types';
import type { ParamId, ParamValues, RenderOptions, PhysicsExternalForce } from '../types/live2d';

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

// A new contact changes the target of each joint, never its position
// or velocity. The slower response carries the sleeves through a reversal.
class TouchWeight {
  readonly face = new Joint();
  readonly body = new Joint();

  step(target: number, dt: number) {
    this.face.follow(target, 20, dt);
    this.body.follow(this.face.value, 12, dt);
  }

  reset() {
    this.face.value = this.face.velocity = this.body.value = this.body.velocity = 0;
  }
}

export class PetInteraction {
  private press?: Point & { id: number; region: Region; time: number };
  private sweep?: { x: number; start: number; last: number; distance: number; active: boolean };
  private reaction?: { region: Region; time: number };
  private updated = 0;
  private readonly hair = new TouchWeight();
  private readonly left = new TouchWeight();
  private readonly right = new TouchWeight();
  private readonly idleTilt = new Joint();
  private lastFrame = 0;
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

  private resetTouch() {
    this.reaction = undefined;
    this.hair.reset();
    this.left.reset();
    this.right.reset();
  }

  cancel() {
    this.press = this.sweep = undefined;
    this.resetTouch();
    this.idleTilt.value = this.idleTilt.velocity = 0;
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
    // Moving the window leaves any touch in progress free to settle.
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
    } else if (region === p.region && region !== 'body' && now - p.time <= 350) {
      return this.react(region, now);
    }
  }

  stroke(x: number, overHair: boolean, now: number) {
    if (!overHair || this.press) {
      this.sweep = undefined;
      return;
    }
    const s = this.sweep;
    if (!s || now - s.last > 210 || (!s.active && now - s.start > 850)) {
      this.sweep = { x, start: now, last: now, distance: 0, active: false };
      return;
    }
    s.distance += Math.abs(x - s.x);
    s.x = x;
    s.last = now;
    if (s.active) {
      // Sustain one continuous stroke without sending more speech events.
      if (s.distance >= 4) {
        this.react('hair', now);
        s.distance = 0;
      }
    } else if (s.distance >= 18 && now - s.start >= 105) {
      s.active = true;
      s.distance = 0;
      return this.react('hair', now);
    }
  }

  private react(region: Region, now: number) {
    this.advance(now);
    this.updated = now;
    this.reaction = { region, time: now };
    return true;
  }

  private advance(now: number) {
    if (!this.reaction || now <= this.updated) return;
    const { region, time } = this.reaction;
    // No old motion to integrate when resuming after a long suspension.
    if (now - time >= 1500) return this.resetTouch();
    const elapsed = now - this.updated;
    const steps = Math.ceil(elapsed / 17);
    const ms = elapsed / steps;
    for (let i = 0; i < steps; i++) {
      const age = this.updated + (i + .5) * ms - time;
      const t = Math.max(0, Math.min(1, (age - 185) / (region === 'hair' ? 530 : 390)));
      const pressure = 1 - t * t * (3 - 2 * t);
      this.hair.step(region === 'hair' ? pressure : 0, ms / 1000);
      this.left.step(region === 'left' ? pressure : 0, ms / 1000);
      this.right.step(region === 'right' ? pressure : 0, ms / 1000);
    }
    this.updated = now;
    if (now - time > 800 && this.hair.body.value + this.left.body.value + this.right.body.value < .003) {
      this.resetTouch();
    }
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

  apply(p: ParamValues, now: number, freeHead: boolean, freeMouth: boolean, amount: number,
    base?: ParamValues) {
    const dt = Math.max(0, Math.min(.12, (now - this.lastFrame) / 1000));
    this.lastFrame = now;
    const idle = (now - this.idleStart) / 2100;
    const tilt = this.idleKind === 2 && idle < 1 ? 6 * Math.sin(Math.PI * idle) ** 2 : 0;
    const idleRoll = this.idleTilt.follow(tilt, 18, dt);
    if (freeHead) p.ParamAngleZ += idleRoll;

    this.advance(now);
    if (!this.reaction || !amount) return 0;
    const hair = this.hair.face.value * amount;
    const puff = (this.left.face.value + this.right.face.value) * amount;
    const side = (this.right.face.value - this.left.face.value) * amount;
    const nod = this.hair.body.value * amount;
    const left = this.left.body.value * amount;
    const right = this.right.body.value * amount;
    const face = hair + puff;
    const body = nod + left + right;
    // Keep cursor / captured input at full strength. Blend out only the
    // automatic contribution, then bring it back at its current position.
    const influence = Math.min(1, face * .7 + body * .3);
    if (base) {
      for (const key in base) {
        const id = key as ParamId;
        p[id] += (base[id] - p[id]) * influence;
      }
    }
    p.ParamCheek = Math.min(1, p.ParamCheek + face * .62);
    // Eyes lead a cheek turn. The neck follows between the gaze and
    // shoulders, instead of snapping across as soon as the side changes.
    const turn = .36 * side + .64 * (right - left);
    p.ParamBodyAngleY -= 2.6 * nod;
    p.ParamBodyAngleZ += 2.6 * (right - left);
    p.ParamArmL = clamp(p.ParamArmL - .2 * nod + .38 * right);
    p.ParamArmR = clamp(p.ParamArmR - .2 * nod + .38 * left);
    if (freeHead) {
      p.ParamBrowLY = clamp(p.ParamBrowLY + face * .19);
      p.ParamBrowRY = clamp(p.ParamBrowRY + face * .19);
      p.ParamAngleX -= 4.4 * turn;
      p.ParamAngleY -= 5 * hair + nod;
      p.ParamAngleZ += 4 * nod + 5 * turn;
      p.ParamEyeBallX = clamp(p.ParamEyeBallX + side * .46);
      p.ParamEyeLOpen *= 1 - hair * .18;
      p.ParamEyeROpen *= 1 - hair * .18;
      p.ParamEyeLSmile = Math.max(p.ParamEyeLSmile, hair * .65);
      p.ParamEyeRSmile = Math.max(p.ParamEyeRSmile, hair * .65);
    }
    if (freeMouth) {
      p.ParamMouthForm = clamp(p.ParamMouthForm + hair * .72);
      p.ParamCheekPuff = Math.min(1, Math.max(p.ParamCheekPuff, puff * .84));
    }
    return influence;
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
