'use strict';

const { execFile, spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { Rhythm, rate } = require('./petRhythm.cjs');

// Resolve and pin an output by its PipeWire serial. Never start pw-record
// without a validated sink target, even during output hotplug or server restarts.
function sinkSerial(info) {
  if (!/^\s*\*?\s*media\.class = "Audio\/Sink(?:\/Virtual)?"\s*$/m.test(info)) return;
  return /^\s*\*?\s*object\.serial = "([1-9]\d*)"\s*$/m.exec(info)?.[1];
}
function captureArgs(serial) {
  if (typeof serial !== 'string' || !/^[1-9]\d*$/.test(serial)) throw new Error('Missing sink serial');
  return ['-o512', 'pw-record', '--raw', '--format', 's16', '--rate', String(rate),
    '--channels', '1', '--latency', '32ms', '--target', serial, '-P',
    '{ stream.capture.sink = true stream.monitor = true node.passive = true ' +
    'node.dont-fallback = true node.dont-reconnect = true node.dont-move = true ' +
    'node.name = asumi-music application.name = "Asumi Music" }', '-'];
}

function createMusicFollower(send, status, run = { spawn, execFile }) {
  let enabled = false, monitor, probe, capture, retry, settle, silence;
  let last = 'off', lastSignal = 0, live = false;
  function report(next) {
    if (last !== next) { last = next; status(next); }
  }
  function quiet() {
    if (live) send({ energy: 0, hit: 0, period: 0 });
    live = false;
  }
  function release() {
    clearTimeout(settle);
    clearTimeout(silence);
    silence = null;
    const pending = probe, reader = capture;
    probe = capture = null;
    pending?.kill();
    reader?.kill();
    quiet();
  }
  function stop() {
    clearTimeout(retry);
    const watcher = monitor;
    monitor = null;
    watcher?.kill();
    release();
  }
  function failed() {
    stop();
    if (!enabled) return;
    report('retry');
    retry = setTimeout(start, 8000);
  }
  function child(args) {
    const proc = run.spawn('stdbuf', args, { stdio: ['ignore', 'pipe', 'ignore'] });
    const lost = () => { if (proc === monitor || proc === capture) failed(); };
    proc.once('error', lost);
    proc.once('close', lost);
    proc.stdout.on('error', lost);
    return proc;
  }

  function connect() {
    const pending = probe = run.execFile('wpctl', ['inspect', '@DEFAULT_AUDIO_SINK@'],
      { timeout: 2200, maxBuffer: 128 * 1024 }, (err, info) => {
        if (!enabled || probe !== pending) return;
        probe = null;
        const serial = !err && sinkSerial(info);
        if (!serial) return failed();
        const reader = capture = child(captureArgs(serial));
        report('waiting');
        const emit = data => {
          if (data.energy > 0) {
            live = true;
            report('playing');
            send(data);
          } else {
            quiet();
            report('waiting');
          }
        };
        let rhythm = new Rhythm(emit);
        // A passive monitor may stop delivering frames entirely on pause.
        function stalled() {
          if (capture !== reader) return;
          const left = lastSignal + 400 - performance.now();
          if (left > 0) { silence = setTimeout(stalled, left); return; }
          silence = null;
          quiet();
          report('waiting');
          rhythm = new Rhythm(emit);
        }
        reader.stdout.on('data', bytes => {
          if (capture !== reader) return;
          lastSignal = performance.now();
          if (!silence) silence = setTimeout(stalled, 420);
          rhythm.push(bytes);
        });
      });
  }
  function changed() {
    release();
    report('connecting');
    settle = setTimeout(connect, 100);
  }
  function start() {
    if (!enabled) return;
    const watcher = monitor = child(['-oL', 'pw-metadata', '-m', '0', 'default.audio.sink']);
    const lines = createInterface({ input: watcher.stdout });
    lines.on('error', () => { if (watcher === monitor) failed(); });
    lines.on('line', line => {
      if (watcher === monitor && line.includes('default.audio.sink')) changed();
    });
    changed();
  }
  return {
    set(active) {
      if (enabled === active) return;
      enabled = active;
      if (enabled) start();
      else { stop(); report('off'); }
    },
    get state() { return last; },
  };
}
module.exports = { createMusicFollower, captureArgs, sinkSerial };
