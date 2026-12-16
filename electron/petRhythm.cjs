'use strict';

// 12 kHz mono, signed 16-bit PCM. Only a partial sample, filter state and
// six seconds of onset strengths survive a block. No waveform history.
const rate = 12000;
const samples = rate / 50;
const clamp = x => Math.max(0, Math.min(1, x));

class Rhythm {
  constructor(emit) {
    this.emit = emit;
    this.carry = -1;
    this.count = this.sum = this.bass = 0;
    this.dc = this.low = this.smooth = 0;
    this.level = this.bottom = this.flux = 0;
    this.novelty = new Float32Array(300);
    this.frame = this.played = this.gap = this.period = 0;
    this.lastBeat = -100;
    this.lastSent = -10;
    this.live = false;
  }

  push(bytes) {
    let i = 0;
    if (this.carry >= 0 && bytes.length) {
      this.sample(((bytes[0] << 24) >> 16 | this.carry) / 32768);
      this.carry = -1;
      i++;
    }
    for (; i + 1 < bytes.length; i += 2) this.sample(bytes.readInt16LE(i) / 32768);
    if (i < bytes.length) this.carry = bytes[i];
  }

  sample(x) {
    // Remove DC/rumble, then isolate the kick and bass with two low passes.
    this.dc += .015 * (x - this.dc);
    x -= this.dc;
    this.low += .095 * (x - this.low);
    this.smooth += .095 * (this.low - this.smooth);
    this.sum += x * x;
    this.bass += this.smooth * this.smooth;
    if (++this.count === samples) {
      this.analyse(Math.sqrt(this.sum / samples), Math.sqrt(this.bass / samples));
      this.count = this.sum = this.bass = 0;
    }
  }

  // Score repeating onsets, allowing one 20 ms frame of timing variation.
  // Ambiguous phrases use free sway instead of reporting a made-up BPM.
  tempo() {
    const a = this.novelty;
    let best = 0, chosen = 0, power = 0;
    for (let i = 0; i < a.length; i++) power += a[i] * a[i];
    if (power < .1) return 0;
    for (let lag = 16; lag <= 48; lag++) {
      let sum = 0;
      for (let i = lag + 1; i < a.length; i++) {
        if (!a[i]) continue;
        const j = i - lag;
        sum += a[i] * (a[j] + .56 * (a[j - 1] + a[j + 1]));
      }
      const weight = 1 - .006 * Math.abs(lag - 26) + (lag * 20 === this.period ? .09 : 0);
      if (sum * weight > best) { best = sum * weight; chosen = lag; }
    }
    return best > .22 * power ? chosen * 20 : 0;
  }

  analyse(rms, bass) {
    this.frame++;
    const sound = rms > .0016;
    if (sound) {
      this.played++;
      this.gap = 0;
    } else if (++this.gap > 20) {
      if (this.live) this.emit({ energy: 0, hit: 0, period: 0 });
      this.live = false;
      this.played = this.level = this.bottom = this.flux = 0;
      if (this.gap === 21) { this.novelty.fill(0); this.period = 0; }
      return;
    }
    const rise = sound ? .72 * Math.max(0, (bass - this.bottom) / (bass + .008)) +
      .28 * Math.max(0, (rms - this.level) / (rms + .008)) : 0;
    this.level += .26 * (rms - this.level);
    this.bottom += .25 * (bass - this.bottom);
    const novelty = Math.max(0, rise - this.flux * 1.45 - .045);
    this.flux += .04 * (rise - this.flux);
    this.novelty.copyWithin(0, 1);
    this.novelty[this.novelty.length - 1] = novelty;
    if (this.frame % 25 === 0 && this.played >= 75) this.period = this.tempo();

    // Ignore isolated notification sounds. Emit level at 12.5 Hz and send
    // transients immediately, with a refractory interval for double kicks.
    if (this.played < 14) return;
    const hit = novelty > .085 && this.frame - this.lastBeat >= 11 ? clamp(novelty * 2.2) : 0;
    if (hit) this.lastBeat = this.frame;
    if (!hit && this.frame - this.lastSent < 4) return;
    this.live = true;
    this.lastSent = this.frame;
    this.emit({ energy: clamp(Math.log1p(this.level * 75) / 3.2), hit, period: this.period });
  }
}
module.exports = { Rhythm, rate };
