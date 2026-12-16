import test from 'node:test';
import assert from 'node:assert/strict';
import { petFrameRate, petFrameLoop, workBoost } from '../src/engine/petFrameRate.ts';
import { Live2DPhysicsEngine } from '../src/engine/physics.ts';
import { createDefaultParams } from '../src/types/live2d.ts';

test('idle steps down, blinks wake gently, capture and music stay smooth, and game caps win',()=>{
  const rate=(ms,blink=false,work=false)=>petFrameRate(false,false,false,ms,blink,work);
  assert.deepEqual([rate(1700),rate(4000),rate(12000),rate(13000,true),rate(15000,false,true)],[30,15,12,30,30]);
  assert.equal(petFrameRate(false,false,true,15000,false,false),60);
  assert.equal(petFrameRate(false,true,true,15000,false,false),30);
  assert.equal(petFrameRate(true,false,true,0,false,false),30);
  assert.equal(petFrameRate(true,true,true,0,false,false),15);
});

test('clock cancels both sleep and rAF on hide, resumes exactly once, and wakes on input',()=>{
  let id=0, renders=0,resets=0;
  const calls=new Map();
  const schedule=cb=>{ calls.set(++id,cb);return id; };
  const cancel=n=>calls.delete(n);
  const clock=petFrameLoop(()=>{renders++;return 77;},()=>resets++,{
    setTimeout:schedule,requestAnimationFrame:schedule,clearTimeout:cancel,cancelAnimationFrame:cancel,
  });
  clock.run(true);
  clock.run(true);
  assert.equal(calls.size,1);
  const draw=calls.get(id);calls.delete(id);draw(10);
  assert.equal(renders,1);
  const timer=id;
  clock.wake();
  assert.equal(calls.size,1);
  assert.ok(!calls.has(timer));
  clock.run(false);
  assert.equal(calls.size,0);
  clock.wake();
  assert.equal(calls.size,0);
  clock.run(true);
  assert.equal(resets,2);
  const next=calls.get(id);calls.delete(id);next(200000);
  clock.run(false);
  assert.equal(calls.size,0);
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

test('ongoing tool use does not keep an idle desktop awake, but a notification wakes the gesture', () => {
  assert.ok(workBoost('idle', 'thinking') > 0);
  assert.equal(workBoost('working', 'thinking'), 0);
  assert.equal(workBoost('thinking', 'working'), 0);
  assert.equal(workBoost('background', 'working'), 0);
  assert.ok(workBoost('working', 'waiting') >= 2600);
  assert.ok(workBoost('working', 'done') >= 1600);
  assert.equal(workBoost('waiting', 'waiting'), 0);
});
