import type { ParsedRigManifest } from '../characters/types';
import type { ParamValues, RenderOptions } from '../types/live2d';

// Analytic critically damped spring. Each joint retains its velocity as the
// target changes, even if a transient falls between two render frames.
export class Joint {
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

interface Point { x: number; y: number }

// Match the WebGL aspect-fit transform, in CSS pixels for both DOM and IPC.
export function cursorGaze(
  x: number, y: number, width: number, height: number,
  rig: Pick<ParsedRigManifest, 'canvasWidth' | 'canvasHeight' | 'eyeLCenter' | 'eyeRCenter'> | null,
  view: Pick<RenderOptions, 'zoom' | 'panX' | 'panY'>
): Point {
  let cx = width * 0.5;
  let cy = height * 0.35;
  if (rig) {
    const scale = Math.min(width / rig.canvasWidth, height / rig.canvasHeight) * view.zoom;
    cx += (width * view.panX + (rig.eyeLCenter[0] + rig.eyeRCenter[0] - rig.canvasWidth) * scale) / 2;
    cy = (height * (1 - view.panY) + (rig.eyeLCenter[1] + rig.eyeRCenter[1] - rig.canvasHeight) * scale) / 2;
  }
  const dx = (x - cx) / Math.max(width * 0.62, 130);
  const dy = (cy - y) / Math.max(height * 0.48, 120);
  // Radial saturation preserves direction even far beyond the window edge.
  const r = Math.sqrt(1 + dx * dx + dy * dy);
  return { x: dx / r, y: dy / r };
}

export class CursorMotion {
  private eyes = { x: 0, y: 0 };
  private head = { x: 0, y: 0 };
  private body = { x: 0, y: 0 };

  apply(p: ParamValues, target: Point, dt: number, time: number) {
    const follow = (point: Point, goal: Point, speed: number) => {
      const alpha = 1 - Math.exp(-speed * dt);
      point.x += (goal.x - point.x) * alpha;
      point.y += (goal.y - point.y) * alpha;
    };
    follow(this.eyes, target, 25);
    follow(this.head, target, 9);
    follow(this.body, this.head, 7);
    const { x, y } = this.head;
    const sway = Math.sin(time * 1.35) * 0.55 + Math.sin(time * 0.71) * 0.35;
    p.ParamAngleX = x * 20;
    p.ParamAngleY = y * 14 + sway * 0.65;
    p.ParamAngleZ = -x * 4.8 + sway;
    p.ParamBodyAngleX = this.body.x * 7.5;
    p.ParamBodyAngleY = this.body.y * 3.8;
    p.ParamBodyAngleZ = -this.body.x * 3.6 + sway * 0.4;
    p.ParamEyeBallX = this.eyes.x * 0.95;
    p.ParamEyeBallY = this.eyes.y * 0.78;
    p.ParamArmL = -this.body.x * 0.12 + this.body.y * 0.06 + sway * 0.018;
    p.ParamArmR = this.body.x * 0.12 + this.body.y * 0.06 - sway * 0.018;
    const interest = Math.min(1, Math.hypot(this.eyes.x - x, this.eyes.y - y) * 2);
    p.ParamBrowLY = Math.min(1, p.ParamBrowLY + interest * 0.12);
    p.ParamBrowRY = Math.min(1, p.ParamBrowRY + interest * 0.12);
  }
}
