// Tiny WebAudio synth: every sound is oscillators, no audio files.
export class SoundBank {
  constructor() { this.ctx = null; this.muted = false; }
  ensure() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return false;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.5;
      this.master.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
    return true;
  }
  tone(freq, { type = 'sine', dur = 0.18, gain = 0.16, delay = 0, slide = null } = {}) {
    if (this.muted || !this.ensure()) return;
    const t0 = this.ctx.currentTime + delay;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (slide) osc.frequency.exponentialRampToValueAtTime(slide, t0 + dur);
    g.gain.setValueAtTime(0, t0);
    g.gain.linearRampToValueAtTime(gain, t0 + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g).connect(this.master);
    osc.start(t0); osc.stop(t0 + dur + 0.05);
  }
  step() { this.tone(180 + Math.random() * 40, { type: 'triangle', dur: 0.07, gain: 0.035 }); }
  bump() { this.tone(95, { type: 'square', dur: 0.09, gain: 0.05, slide: 70 }); }
  shard(n) {
    const base = [660, 880, 1100, 1320][Math.min(n, 3)];
    this.tone(base, { dur: 0.35, gain: 0.14 });
    this.tone(base * 1.5, { dur: 0.45, gain: 0.09, delay: 0.07 });
    this.tone(base * 2, { dur: 0.5, gain: 0.05, delay: 0.14 });
  }
  unlock() { [523, 659, 784, 1047].forEach((f, i) => this.tone(f, { dur: 0.4, gain: 0.11, delay: i * 0.09 })); }
  locked() { this.tone(220, { type: 'square', dur: 0.16, gain: 0.06 }); this.tone(185, { type: 'square', dur: 0.22, gain: 0.06, delay: 0.13 }); }
  win() { [523, 659, 784, 1047, 1319, 1568].forEach((f, i) => this.tone(f, { dur: 0.55, gain: 0.12, delay: i * 0.11 })); }
  click() { this.tone(740, { type: 'triangle', dur: 0.08, gain: 0.07 }); }
  toggleMute() { this.muted = !this.muted; return this.muted; }
}
