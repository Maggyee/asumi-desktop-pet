import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { setTimeout as wait } from 'node:timers/promises';
import { createPlayback, musicPlaying } from '../electron/petPlayback.cjs';
import { preferences } from '../electron/petPreferences.cjs';
import { petMenuTemplate } from '../electron/petMenu.cjs';

test('filter ignores browser, video, unknown players and paused audio even in a mixed session', () => {
  const video = 'chromium Playing\nfirefox Playing\nmpv Playing\nvlc Playing\nsteam Playing';
  assert.equal(musicPlaying(video + '\nopen-orpheus Paused'),false);
  assert.equal(musicPlaying(video + '\nopen-orpheus Playing'),true);
  assert.equal(musicPlaying('Spotify.instance23 Playing'),true);
  assert.equal(musicPlaying('spotify-other Playing'),false);
  assert.equal(preferences().musicPlayersOnly,true);
  assert.equal(preferences({musicPlayersOnly:false}).musicPlayersOnly,false);
  const settings = petMenuTemplate({...preferences(),visible:true,characters:[],musicFollow:true},
    {musicState:'filtered'},{}).find(x=>x.label==='桌宠设置');
  assert.ok(settings.submenu.some(item=>item.label?.includes('等待音乐播放器')));
});

test('player watcher reads status only, reconciles multiple owners and releases the audio stream on pause', async t => {
  const watchers=[], jobs=[], changes=[];
  const child = () => Object.assign(new EventEmitter(), { stdout:new PassThrough(), kill(){ this.killed=true; } });
  const mock = {
    spawn(name,args) {
      assert.equal(name,'stdbuf');
      assert.ok(args.includes('--follow') && args.includes('status'));
      const proc=child();
      watchers.push(proc); return proc;
    },
    execFile(name,args,opts,done) {
      assert.equal(name,'playerctl');
      assert.deepEqual(args,['--all-players','--format','{{playerName}} {{status}}','status']);
      const proc=Object.assign(child(),{done});
      jobs.push(proc); return proc;
    },
  };
  let enabled=false;
  const filter=createPlayback(()=>{},()=>{},mock,(_,report)=>({
    set(next) {
      if (next===enabled) return;
      enabled=next;
      changes.push(next);
      report(next?'waiting':'off');
    },
  }));
  t.after(()=>filter.set(false));
  filter.set(true);
  filter.set(true);
  assert.equal(watchers.length,1);
  jobs[0].done(null,'chromium Playing');
  assert.equal(filter.state,'filtered');
  watchers[0].stdout.write('open-orpheus Playing\n');
  await wait(105);
  jobs[1].done(null,'chromium Playing\nopen-orpheus Playing');
  assert.equal(enabled,true);
  watchers[0].stdout.write('open-orpheus Paused\n');
  await wait(105);
  jobs[2].done(null,'chromium Playing\nopen-orpheus Paused');
  assert.equal(filter.state,'filtered');
  assert.deepEqual(changes,[true,false]);
  watchers[0].stdout.write('spotify Playing\n');
  await wait(105);
  filter.set(false);
  jobs[3].done(null,'spotify Playing');
  assert.equal(enabled,false);
  assert.ok(watchers[0].killed && jobs[3].killed);
  filter.set(true,false);
  assert.equal(enabled,true);
  filter.set(true,true);
  assert.equal(enabled,false);
  watchers[1].emit('error',new Error('unavailable'));
  assert.equal(filter.state,'missing');
  filter.set(false);
  assert.equal(filter.state,'off');
});
