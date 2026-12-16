import test from 'node:test';
import assert from 'node:assert/strict';
import { whenTrayReady } from '../electron/petTray.cjs';

function session() {
  const jobs = [], waiting = new Map();
  let icons = 0;
  const close = whenTrayReady(() => icons++, (bin, args, options, cb) => {
    assert.equal(bin, 'gdbus');
    assert.equal(args.at(-1), 'IsStatusNotifierHostRegistered');
    const job = { cb, killed: false, kill() { this.killed = true; } };
    jobs.push(job);
    return job;
  }, {
    setTimeout(fn, ms) { waiting.set(fn, ms); return fn; },
    clearTimeout(id) { waiting.delete(id); },
  });
  return {
    jobs, close, waiting, get icons() { return icons; },
    retry() {
      assert.equal(waiting.size, 1);
      const [[fn, delay]] = waiting;
      waiting.clear();
      fn();
      return delay;
    },
  };
}

test('Niri startup waits for both the watcher and the tray host, then stops probing', () => {
  const s = session();
  s.jobs[0].cb(new Error('watcher not started'));
  const initial = s.retry();
  s.jobs[1].cb(null, '(<false>,)\n');
  assert.ok(s.retry() > initial);
  assert.equal(s.icons, 0);
  s.jobs[2].cb(null, '(<true>,)\n');
  assert.equal(s.icons, 1);
  assert.equal(s.waiting.size, 0);
  s.close();
});

test('quitting cancels waiting or in-flight registration without creating a tray', () => {
  const a = session();
  a.jobs[0].cb(new Error('offline'));
  a.close();
  assert.equal(a.waiting.size, 0);
  const b = session();
  b.close();
  assert.ok(b.jobs[0].killed);
  b.jobs[0].cb(null, '(<true>,)');
  assert.equal(b.icons, 0);
});

test('without GLib use Electron native tray instead of retrying', () => {
  const s = session();
  s.jobs[0].cb({code:'ENOENT'});
  assert.equal(s.icons, 1);
  assert.equal(s.waiting.size, 0);
});
