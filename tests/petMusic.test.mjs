import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { setTimeout as wait } from 'node:timers/promises';
import { Rhythm, rate } from '../electron/petRhythm.cjs';
import { createMusicFollower, captureArgs, sinkSerial } from '../electron/petMusic.cjs';
import { MusicMotion } from '../src/engine/petMusic.ts';
import { createDefaultParams } from '../src/types/live2d.ts';
import { preferences } from '../electron/petPreferences.cjs';
import { petMenuTemplate } from '../electron/petMenu.cjs';

function song(bpm, seconds, amplitude = 1) {
  const samples = Math.round(seconds * rate);
  const bytes = Buffer.alloc(2 * samples);
  for (let i = 0; i < samples; i++) {
    const t = i / rate, beat = t % (60 / bpm);
    const kick = .6 * Math.exp(-25 * beat) * Math.sin(2 * Math.PI * 80 * beat);
    const note = .018 * Math.sin(2 * Math.PI * 523 * t);
    bytes.writeInt16LE(Math.round(32767 * amplitude * (kick + note)), i * 2);
  }
  return bytes;
}
function analyse(bytes, blockSize = bytes.length) {
  const out = [];
  const r = new Rhythm(frame => out.push(frame));
  for (let i = 0; i < bytes.length; i += blockSize) r.push(bytes.subarray(i, i + blockSize));
  return out;
}

test('music capture only accepts an explicit PipeWire sink serial, never a default microphone', () => {
  const info = '  * media.class = "Audio/Sink"\n  * object.serial = "149"\n';
  assert.equal(sinkSerial(info), '149');
  for (const bad of ['Audio/Source', 'Audio/Source/Virtual', 'Stream/Input/Audio', 'Video/Source'])
    assert.equal(sinkSerial(info.replace('Audio/Sink', bad)), undefined);
  assert.equal(sinkSerial(info.replace('149', '0')), undefined);
  assert.equal(sinkSerial(info.replace('object.serial', 'device.serial')), undefined);
  for (const bad of [undefined, '0', '', 'auto', '-1', '149 --help']) assert.throws(() => captureArgs(bad));
  const args = captureArgs('149');
  assert.equal(args[args.indexOf('--target') + 1], '149');
  for (const k of ['stream.capture.sink', 'node.passive', 'node.dont-fallback', 'node.dont-move', 'node.dont-reconnect'])
    assert.ok(args.at(-2).includes(k + ' = true'));
  assert.equal(args.at(-1), '-');
});

test('packet boundaries, including half samples, cannot change the detected accents or tempo', () => {
  for (const bpm of [75, 90, 100, 120, 135, 150, 180]) {
    const pcm = song(bpm, 7);
    const out = analyse(pcm, 257);
    assert.deepEqual(out, analyse(pcm));
    assert.ok(out.length < 7 * 18);
    assert.ok(Math.abs(out.at(-1).period - 60000 / bpm) <= 12, String(bpm));
    assert.ok(Math.abs(out.filter(x => x.hit > .1).length - bpm * 7 / 60) < 2);
    for (const x of out) {
      assert.deepEqual(Object.keys(x).sort(), ['energy', 'hit', 'period']);
      assert.ok(x.energy > 0 && x.energy <= 1 && x.hit >= 0 && x.hit <= 1);
    }
  }
});

test('quiet playback moves less, brief sounds are ignored, silence produces one stop signal', () => {
  const mute = Buffer.alloc(rate * 4);
  assert.deepEqual(analyse(mute), []);
  assert.deepEqual(analyse(Buffer.concat([song(100, .15), mute])), []);
  const soft = analyse(song(120, 2, .22));
  const loud = analyse(song(120, 2));
  const mean = out => out.reduce((sum, x) => sum + x.energy, 0) / out.length;
  assert.ok(mean(loud) > mean(soft));
  const frames = analyse(Buffer.concat([song(120, 2), mute]));
  assert.deepEqual(frames.at(-1), { energy: 0, hit: 0, period: 0 });
  assert.equal(frames.filter(x => !x.energy).length, 1);
});

function mockAudio(t) {
  const jobs = [], readers = [], frames = [], states = [];
  function process() {
    const proc = new EventEmitter();
    proc.stdout = new PassThrough();
    proc.kill = () => { proc.killed = true; };
    return proc;
  }
  const follower = createMusicFollower(x => frames.push(x), s => states.push(s), {
    execFile(name, args, options, done) {
      assert.equal(name, 'wpctl');
      assert.deepEqual(args, ['inspect', '@DEFAULT_AUDIO_SINK@']);
      const job = Object.assign(process(), {
        resolve: (serial, type = 'Sink') => done(null, 'media.class = "Audio/' + type + '"\nobject.serial = "' + serial + '"'),
      });
      jobs.push(job);
      return job;
    },
    spawn(name, args) {
      const reader = Object.assign(process(), { args });
      readers.push(reader);
      return reader;
    },
  });
  t.after(() => follower.set(false));
  return { follower, jobs, readers, frames, states };
}
test('idle passive streams decay even without buffers, duplicate starts are ignored and disable releases both children', async t => {
  const { follower, jobs, readers, frames } = mockAudio(t);
  follower.set(true);
  follower.set(true);
  await wait(135);
  jobs[0].resolve(99);
  assert.equal(readers.length, 2);
  assert.equal(follower.state, 'waiting');
  readers[1].stdout.write(song(120, .6));
  assert.equal(follower.state, 'playing');
  await wait(500);
  assert.equal(follower.state, 'waiting');
  assert.equal(frames.at(-1).energy, 0);
  readers[1].stdout.write(song(120, .6));
  assert.equal(follower.state, 'playing');
  follower.set(false);
  assert.equal(follower.state, 'off');
  assert.equal(frames.at(-1).energy, 0);
  assert.ok(readers.every(x => x.killed));
  const n = frames.length;
  readers[1].stdout.write(song(120, .6));
  assert.equal(frames.length, n);
});

test('switching outputs detaches the old stream and ignores stale resolutions', async t => {
  const { follower, jobs, readers } = mockAudio(t);
  follower.set(true);
  await wait(135);
  jobs[0].resolve(14);
  const change = () => readers[0].stdout.write("update: id:0 key:'default.audio.sink'\n");
  change();
  assert.ok(readers[1].killed);
  readers[1].emit('close');
  await wait(140);
  change();
  jobs[1].resolve(84);
  await wait(140);
  jobs[2].resolve(79);
  assert.equal(readers.length, 3);
  assert.ok(readers[2].args.includes('79'));
  change();
  await wait(140);
  jobs[3].resolve(47, 'Source');
  assert.equal(follower.state, 'retry');
  assert.ok(readers.every(x => x.killed));
  assert.equal(readers.length, 3);
});

test('the music switch is explicit, persistent and does not affect the microphone', () => {
  const state = { ...preferences(), characters: [], visible: true };
  assert.equal(state.musicFollow, false);
  const options = { musicState: 'off' };
  const actions = { preference(patch) { Object.assign(state, preferences({ ...state, ...patch })); } };
  const item = () => petMenuTemplate(state, options, actions)
    .find(i => i.label === '桌宠设置').submenu.find(i => i.label?.startsWith('跟随系统音乐'));
  item().click({ checked: true });
  options.musicState = 'playing';
  assert.ok(item().checked);
  assert.match(item().label, /律动中/);
  assert.equal(preferences(state).musicFollow, true);
  assert.equal(preferences({ musicStrength: 100 }).musicStrength, 1.3);
  assert.equal(preferences({ musicFollow: 'true' }).musicFollow, false);
  assert.equal(state.audioActive, undefined);
  item().click({ checked: false });
  assert.equal(state.musicFollow, false);
});

test('body sways with tracked face intact and settles after playback stops or the stream goes stale', () => {
  const music = new MusicMotion();
  const base = { ...createDefaultParams(), ParamAngleY: -8, ParamAngleZ: 6, ParamEyeLOpen: .8, ParamMouthOpenY: .35 };
  const sample = (n, free = false) => {
    const p = { ...base };
    music.apply(p, n * 1000 / 30, 1 / 30, free, 1);
    return p;
  };
  const lean = [];
  for (let n = 0; n < 120; n++) {
    if (n % 3 === 0) music.receive({ energy: .7, hit: n % 15 === 0 ? .9 : 0, period: 500 }, n * 1000 / 30);
    const p = sample(n);
    lean.push(p.ParamBodyAngleZ);
    for (const key of ['ParamAngleY', 'ParamAngleZ', 'ParamEyeLOpen', 'ParamMouthOpenY']) assert.equal(p[key], base[key]);
  }
  assert.ok(Math.min(...lean) < -2.5 && Math.max(...lean) > 2.5);
  assert.notEqual(sample(120, true).ParamAngleZ, base.ParamAngleZ);
  for (let n = 121; n <= 215; n++) sample(n);
  assert.deepEqual(sample(216), base);
});

function rhythmSamples(fps) {
  const music = new MusicMotion();
  const frames = [];
  for (let i = 0; i < fps * 5; i++) {
    const now = i * 1000 / fps;
    if (i % (fps / 10) === 0) {
      music.receive({ energy: .62, hit: i % (fps / 2) === 0 ? .85 : 0, period: 500 }, now);
    }
    const p = createDefaultParams();
    const offsets = music.apply(p, now, 1 / fps, true, 1);
    // Sample the same physical instants, copying the reused offsets.
    if ((i + 1) % (fps / 30) === 0) frames.push({ ...p, ...offsets });
  }
  return { frames, music };
}

test('weight shift, nod and forearms follow accents without snapping or moving in lockstep', () => {
  const { frames } = rhythmSamples(60);
  assert.ok(frames.some(p => p.shift > .005) && frames.some(p => p.shift < -.005));
  assert.ok(frames.some(p => p.elbowL - p.elbowR > .02));
  assert.ok(frames.some(p => p.elbowR - p.elbowL > .02));
  // On each half-second beat, allow time to sink, then rebound before the next beat.
  for (let i = 30; i < frames.length; i += 15) {
    const beat = frames.slice(i, i + 15);
    const peak = Math.max(...beat.map(p => p.drop));
    assert.ok(peak - beat[0].drop > .001 && peak - beat[12].drop > .001);
  }
  for (let i = 1; i < frames.length; i++) {
    for (const [key, limit] of Object.entries({ ParamAngleY: .7, ParamArmL: .05, ParamArmR: .05, elbowL: .01, elbowR: .01 })) {
      assert.ok(Math.abs(frames[i][key] - frames[i - 1][key]) < limit, key);
    }
  }
});

test('music pose stays close across desktop, fullscreen and high refresh sampling rates', () => {
  const reference = rhythmSamples(120).frames;
  for (const fps of [30, 60]) {
    const { frames } = rhythmSamples(fps);
    assert.equal(frames.length, reference.length);
    for (const [key, limit] of Object.entries({
      shift: .0006, drop: .001, ParamBodyAngleZ: .3, ParamAngleZ: .4, ParamAngleY: .3, elbowL: .008, elbowR: .008,
    })) {
      assert.ok(frames.every((p, i) => Math.abs(p[key] - reference[i][key]) < limit), key);
    }
  }
});

test('work eases the head to neutral, silence releases the active frame rate, and playback resumes gently', () => {
  const { music, frames } = rhythmSamples(60);
  assert.ok(music.active);
  const base = createDefaultParams();
  let pose;
  for (let i = 0; i < 90; i++) {
    const now = 5000 + i * 1000 / 60;
    if (i % 6 === 0) music.receive({ energy: .62, hit: i % 30 === 0 ? .85 : 0, period: 500 }, now);
    const p = { ...base };
    const offsets = music.apply(p, now, 1 / 60, true, .32, 0);
    pose = { ...p, ...offsets };
    if (!i) assert.ok(Math.abs(pose.ParamAngleZ - frames.at(-1).ParamAngleZ) < .3);
  }
  for (const k of ['ParamAngleX', 'ParamAngleY', 'ParamAngleZ']) assert.ok(Math.abs(pose[k]) < .001);
  assert.ok(Math.abs(pose.shift) > .001);
  music.receive({ energy: 0, hit: 0, period: 0 }, 6500);
  const tail = music.apply({ ...base }, 6500, 1 / 60, true, 1);
  assert.ok(Math.abs(tail.shift - pose.shift) < .0005);
  for (let i = 1; i < 90; i++) music.apply({ ...base }, 6500 + i * 1000 / 60, 1 / 60, true, 1);
  assert.equal(music.active, false);
  assert.equal(music.apply({ ...base }, 8000, 1 / 60, true, 1), undefined);
  music.receive({ energy: 1, hit: 1, period: 400 }, 8100);
  const next = music.apply({ ...base }, 8100, 1 / 60, true, 1);
  assert.ok(music.active && Math.abs(next.shift) < .0001 && Math.abs(next.drop) < .0001);
});
