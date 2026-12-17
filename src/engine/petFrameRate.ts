// The Wayland mirror has its own compositor limit. On the desktop only
// explicit power saving changes the rate, even after prolonged inactivity.
export function petFrameRate(mirror: boolean, powerSave: boolean) {
  if (mirror) return powerSave ? 15 : 30;
  return powerSave ? 30 : 60;
}

export function petFrameLoop(
  rate: () => number,
  render: (now: number, dt: number) => void,
  reset: () => void,
  clock = window,
) {
  let running = false;
  let frame = 0;
  let lastTime = 0, lastRate = 0, nextFrame = 0;

  // rAF and native overlay pulls share one deadline. Skip missed frames
  // instead of replaying a backlog after a stall.
  function tick(now: number) {
    if (!running) return;
    const fps = rate();
    const period = 1000 / fps;
    if (!lastRate) nextFrame = now;
    else if (fps > lastRate) nextFrame = Math.min(nextFrame, lastTime + period);
    if (now + 0.8 < nextFrame) return;
    nextFrame = (now - nextFrame >= period ? now : nextFrame) + period;
    const dt = lastRate ? Math.max(.001, Math.min((now - lastTime) / 1000, .12)) : 1 / 60;
    lastTime = now;
    lastRate = fps;
    render(now, dt);
  }

  function draw(now: number) {
    frame = 0;
    tick(now);
    if (running && !frame) frame = clock.requestAnimationFrame(draw);
  }

  return {
    run(next: boolean) {
      if (running === next) return;
      running = next;
      if (frame) clock.cancelAnimationFrame(frame);
      frame = 0;
      if (running) {
        lastRate = nextFrame = 0;
        reset();
        frame = clock.requestAnimationFrame(draw);
      }
    },
    overlayTick(now: number) {
      if (!lastRate || now - lastTime >= 29) tick(now);
    },
  };
}
