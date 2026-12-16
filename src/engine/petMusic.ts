import type { ParamValues } from '../types/live2d';
import type { MusicFrame } from '../types/petBridge';

const clamp = (value: number, max = 1) => Math.max(-max, Math.min(max, value));

// Analytic critically damped spring. Each joint retains its velocity as the
// target changes, even if a transient falls between two render frames.
class Joint {
  value = 0;
  velocity = 0;

  follow(target: number, rate: number, dt: number) {
    const dx = this.value - target;
    const v = this.velocity + rate * dx;
    const decay = Math.exp(-dt * rate);
    this.velocity = (this.velocity - rate * v * dt) * decay;
    return this.value = target + (dx + v * dt) * decay;
  }
}

export class MusicMotion {
  private updated = -Infinity;
  private lastTempo = -Infinity;
  private level = 0;
  private impulse = 0;
  private tempo = .54;
  private target = .54;
  private beats = 0;
  private pulse = 0;
  private correction = 0;
  private speed = 0;
  private amount = 0;
  private readonly hips = new Joint();
  private readonly lean = new Joint();
  private readonly lift = new Joint();
  private readonly accent = new Joint();
  private readonly turn = new Joint();
  private readonly tilt = new Joint();
  private readonly nod = new Joint();
  private readonly left = new Joint();
  private readonly right = new Joint();
  private readonly leftSleeve = new Joint();
  private readonly rightSleeve = new Joint();
  private readonly offsets = { shift: 0, drop: 0, elbowL: 0, elbowR: 0 };

  get active() { return this.level > 0 || this.amount > .001; }

  receive(frame: MusicFrame, now: number) {
    this.updated = now;
    this.level = frame.energy;
    if (!frame.energy) {
      this.impulse = this.correction = this.pulse = 0;
      return;
    }
    if (frame.period) {
      this.target = frame.period / 1000;
      this.lastTempo = now;
    }
    if (!frame.hit) return;
    this.impulse = Math.max(this.impulse, frame.hit);
    const error = Math.round(this.beats) - this.beats;
    // A fill can accent a shoulder without moving the downbeat. Limit
    // timing corrections to a small, gradual change of playback speed.
    if (Math.abs(error) < .28) {
      this.correction = error * .42;
      this.pulse = Math.max(this.pulse, Math.min(1, frame.hit * 1.6));
    } else if (frame.period) {
      // A track often starts between beats. Rejoin a known tempo slowly.
      this.correction = error * .17;
    }
  }

  apply(p: ParamValues, now: number, dt: number, freeHead: boolean, strength: number, headWeight = 1) {
    if (now - this.updated > 520) this.level = 0;
    if (!this.active) return;
    const playing = this.level > 0 && strength > 0;
    const target = playing ? Math.min(1, .09 + 1.2 * this.level) * strength : 0;
    this.amount += (target - this.amount) * (1 - Math.exp(-dt * (playing ? 5.5 : 6.2)));
    if (now - this.lastTempo > 1800) this.target = .56;
    this.tempo += (this.target - this.tempo) * (1 - Math.exp(-dt * 1.7));
    this.speed += (clamp(this.correction * 4, .24) - this.speed) * (1 - Math.exp(-dt * 8));
    this.correction -= this.speed * dt;
    this.beats = (this.beats + dt * (1 / this.tempo + this.speed)) % 32;

    // Move the centre of gravity over four beats. Over a longer phrase,
    // alternate wider weight shifts with smaller shoulder-led passages.
    const phase = Math.PI * this.beats / 2;
    const phrase = Math.sin(phase / 4 - .7);
    const side = Math.sin(phase + .13 * Math.sin(phase / 2));
    const shoulder = Math.sin(phase * 2 + .35 * phrase);
    // Anticipate only well-aligned beats. Let the kick itself lead on a
    // loose tempo, and leave just the slow sway during sustained notes.
    const down = Math.cos(phase * 4 - .32) * this.pulse;
    this.pulse *= Math.exp(-dt * 1.45);
    const a = playing ? this.amount : 0;
    const kick = this.accent.follow(playing ? this.impulse : 0, 23, dt);
    this.impulse *= Math.exp(-dt * 8);
    const hips = this.hips.follow(a * side * (.93 - .18 * phrase), 17, dt);
    const lean = this.lean.follow(a * (side * (.74 + .18 * phrase) + shoulder * .26), 12, dt);
    const lift = this.lift.follow(a * (.37 * down + .16 * shoulder + kick * .96), 18, dt);
    // Arms swing past the torso, then the forearms settle around the elbow.
    const trail = (.65 * lean - hips) + .2 * a * shoulder;
    const open = .11 * lift + .09 * a * kick;
    const left = this.left.follow(open + .31 * trail - .034 * a, 11, dt);
    const right = this.right.follow(open - .29 * trail - .022 * a, 9.5, dt);
    const o = this.offsets;
    o.shift = hips * .010;
    o.drop = .014 * lift;
    o.elbowL = this.leftSleeve.follow(a * .066 + .26 * left - .095 * trail + .050 * lift, 10, dt);
    o.elbowR = this.rightSleeve.follow(a * .062 + .27 * right + .095 * trail + .043 * lift, 9, dt);

    p.ParamBodyAngleZ = clamp(p.ParamBodyAngleZ + lean * 4.1, 12);
    p.ParamBodyAngleY = clamp(p.ParamBodyAngleY - lift * 2.1, 10);
    p.ParamBodyAngleX = clamp(p.ParamBodyAngleX + 2.8 * hips - 1.8 * lean, 15);
    p.ParamArmL = clamp(p.ParamArmL + left);
    p.ParamArmR = clamp(p.ParamArmR + right);

    // Let the neck counterbalance a turn, with a smaller nod on the offbeat.
    // Keep a camera-owned head untouched, even during the transition.
    const h = freeHead ? headWeight : 0;
    const tilt = this.tilt.follow(h * (lean * 4.5 - hips * 1.8 + a * (1.55 * shoulder + 1.1 * phrase)), 12, dt);
    const turn = this.turn.follow(h * (hips * 2.9 - lean * 1.5 + .8 * a * shoulder), 10, dt);
    const nod = this.nod.follow(h * a * (1.65 * down + .62 * side + 4.2 * kick), 18, dt);
    if (freeHead) {
      p.ParamAngleX = clamp(p.ParamAngleX + turn, 30);
      p.ParamAngleZ = clamp(p.ParamAngleZ + tilt, 30);
      p.ParamAngleY = clamp(p.ParamAngleY - nod, 30);
    }
    return o;
  }
}
