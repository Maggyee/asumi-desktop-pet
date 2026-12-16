import type { WorkPhase } from '../types/petBridge';

// Fast tool/think transitions can continue for minutes. Only promote
// the start of a run and the gestures that actually need attention.
export function workBoost(previous: WorkPhase, phase: WorkPhase) {
  if (phase === previous) return 0;
  if (phase === 'waiting') return 2700;
  if (phase === 'done') return 1700;
  if (phase === 'error' || phase === 'interrupted') return 1000;
  if (previous === 'idle' || previous === 'waiting') return 900;
  return 0;
}

// The game mirror has a separate compositor clock. Never wake a suspended
// pet for that clock, or throttle a visible mirror to the desktop idle rate.
export function petFrameRate(overlay: boolean, powerSave: boolean, active: boolean,
  idleMs: number, blink: boolean, work: boolean) {
  if (overlay) return powerSave ? 15 : 30;
  if (active) return powerSave ? 30 : 60;
  if (idleMs < 4000 || blink || work) return 30;
  return idleMs < 12000 ? 15 : 12;
}

export function petFrameLoop(render: (now: number) => number, reset: () => void, clock = window) {
  let running = false;
  let frame = 0, timer = 0;
  function queue() {
    timer = 0;
    if (running && !frame) frame = clock.requestAnimationFrame(draw);
  }
  function draw(now: number) {
    frame = 0;
    if (!running) return;
    const wait = render(now);
    // Sleep between widely spaced draws. Leave one refresh interval for
    // alignment to vsync. Input can cancel this delay at any time.
    if (!running) return;
    if (wait > 36) timer = clock.setTimeout(queue, wait - 18);
    else queue();
  }
  return {
    run(next: boolean) {
      if (running === next) return;
      running = next;
      if (frame) clock.cancelAnimationFrame(frame);
      if (timer) clock.clearTimeout(timer);
      timer = frame = 0;
      if (running) { reset(); queue(); }
    },
    wake() {
      if (!running || !timer) return;
      clock.clearTimeout(timer);
      queue();
    },
  };
}
