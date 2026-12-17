import test from 'node:test';
import assert from 'node:assert/strict';
import { petFrameRate, petFrameLoop } from '../src/engine/petFrameRate.ts';
import { Live2DPhysicsEngine } from '../src/engine/physics.ts';
import { createDefaultParams } from '../src/types/live2d.ts';

function simulation() {
  let id = 0, resets = 0;
  const pending = new Map(), frames = [];
  const mode = { mirror: false, powerSave: false };
  const loop = petFrameLoop(
    () => petFrameRate(mode.mirror, mode.powerSave),
    (time, dt) => frames.push({ time, dt }),
    () => resets++,
    {
      requestAnimationFrame(cb) { pending.set(++id, cb); return id; },
      cancelAnimationFrame(n) { pending.delete(n); },
    },
  );
  function refresh(time) {
    assert.equal(pending.size, 1);
    const [n, draw] = pending.entries().next().value;
    pending.delete(n);
    draw(time);
  }
  loop.run(true);
  return { loop, mode, frames, pending, refresh, resets: () => resets };
}

test('visible desktop keeps 60 fps for 30 seconds with no input on standard and fast displays', () => {
  for (const hz of [60, 120, 144]) {
    const { refresh, frames } = simulation();
    for (let second = 0; second < 30; second++) {
      const before = frames.length;
      for (let i = 0; i < hz; i++) refresh(500 + (second + i / hz) * 1000);
      assert.equal(frames.length - before, 60, hz + ' Hz, second ' + second);
    }
  }
});

test('power saving and mirror caps are explicit, and leaving them restores the next desktop frame', () => {
  for (const [mirror, powerSave, fps] of [[false, true, 30], [true, false, 30], [true, true, 15]]) {
    const { loop, mode, refresh, frames } = simulation();
    Object.assign(mode, { mirror, powerSave });
    for (let i = 0; i <= 60; i++) {
      const now = 500 + i * 1000 / 60;
      if (mirror) loop.overlayTick(now);
      refresh(now);
    }
    assert.equal(frames.length, fps + 1);
    mode.powerSave = mode.mirror = false;
    refresh(1500 + 1000 / 60);
    assert.equal(frames.length, fps + 2);
  }
});

test('hiding stops both drawing paths and resuming starts one fresh clock without catching up', () => {
  const { loop, refresh, pending, frames, resets } = simulation();
  loop.run(true);
  refresh(500);
  loop.run(false);
  assert.equal(pending.size, 0);
  loop.overlayTick(200000);
  assert.equal(frames.length, 1);
  loop.run(true);
  loop.run(true);
  assert.equal(resets(), 2);
  refresh(200000);
  assert.equal(frames.length, 2);
  assert.equal(frames[1].dt, 1 / 60);
  refresh(201000);
  assert.equal(frames[2].dt, .12);
  refresh(201001);
  assert.equal(frames.length, 3);
});

test('twelve Hz animation integrates a full second, matching equivalent substeps without a resume spike',()=>{
  const config={enabled:true,hairStiffness:1,hairDamping:.72,eyeJellyIntensity:.62,clothIntensity:1.15,
    earBounce:1.1,bustIntensity:1,bustSoftness:1,breathEnabled:true,breathSpeed:1,breathAmp:1,
    autoBlink:true,blinkInterval:4.6,ledPulse:true};
  const simulate=fps=>{
    const engine=new Live2DPhysicsEngine();
    const p=createDefaultParams();
    engine.update(.01,p,config,true);
    let out;
    for(let i=1;i<=fps;i++){
      p.ParamAngleX=i/fps*12;
      p.ParamBodyAngleZ=i/fps*3;
      out=engine.update(1/fps,p,config,true);
      assert.ok(Object.values(out).every(Number.isFinite));
    }
    assert.ok(Math.abs(out.ParamBreath-(.5+.5*Math.sin(1.01*1.82)))<1e-6);
    const last={...out};
    assert.ok(Object.values(engine.update(1200,p,config,true)).every(Number.isFinite));
    return last;
  };
  const low=simulate(12),high=simulate(36);
  for (const k of Object.keys(low)) assert.ok(Math.abs(low[k]-high[k])<1e-6,k);
  simulate(15);
});
