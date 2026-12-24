/*
 * PHOSPHOR-8 · DMG APU
 * Four channels (pulse+sweep, pulse, wave, LFSR noise), envelope/length clocks,
 * 512 Hz frame sequencer, NR50/NR51 mixer. Output samples are generated from the
 * emulated 4,194,304 Hz clock and queued for the host audio device.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PhosphorAPU = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const CLOCK = 4194304;
  const DUTY = [0x01, 0x81, 0x87, 0x7E];
  const NOISE_DIV = [8, 16, 32, 48, 64, 80, 96, 112];
  const LENGTH_MAX = [64, 64, 256, 64];

  class APU {
    constructor(options = {}) {
      this.sampleRate = options.sampleRate || 48000;
      this.regs = new Uint8Array(0x17);
      this.waveRam = new Uint8Array(16);
      this.samples = [];
      this.samplePhase = 0;
      this.output = 0; this.hp = 0; this.prevX = 0;
      this.frameCounter = 0; this.frameStep = 0;
      this.power = true;
      this.ch = [this.makeSquare(1), this.makeSquare(2), this.makeWave(), this.makeNoise()];
      this.clockLength = this.clockLength.bind(this);
      this.clockSweep = this.clockSweep.bind(this);
      this.clockEnvelope = this.clockEnvelope.bind(this);
      this.reset();
    }

    makeSquare(id) {
      return { id, dac: false, enabled: false, freq: 0, timer: 0, period: 4, duty: 2, dutyPos: 0,
        length: 0, lengthEnable: false, volume: 0, initialVolume: 0, envDir: false, envPeriod: 0, envTimer: 0,
        sweepPeriod: 0, sweepNegate: false, sweepShift: 0, sweepTimer: 0, sweepShadow: 0, sweepEnable: false, sweepNegateUsed: false };
    }
    makeWave() {
      return { id: 3, dac: false, enabled: false, freq: 0, timer: 0, period: 2, length: 0, lengthEnable: false, level: 0, wavePos: 0 };
    }
    makeNoise() {
      return { id: 4, dac: false, enabled: false, timer: 0, period: 8, length: 0, lengthEnable: false, volume: 0, initialVolume: 0,
        envDir: false, envPeriod: 0, envTimer: 0, shift: 0, widthMode: false, divCode: 0, lfsr: 0x7FFF };
    }

    // ---- host interface ----------------------------------------------------
    setSampleRate(rate) { this.sampleRate = rate || 48000; this.samplePhase = 0; }
    drainSamples() {
      if (!this.samples.length) return new Float32Array(0);
      const out = Float32Array.from(this.samples); this.samples.length = 0; return out;
    }
    reset() {
      this.regs.fill(0); this.waveRam.fill(0); this.samples.length = 0;
      this.samplePhase = 0; this.output = 0; this.hp = 0; this.prevX = 0;
      this.frameCounter = 0; this.frameStep = 0; this.power = true;
      this.regs[0x14] = 0x77; this.regs[0x15] = 0xF3;
      this.ch = [this.makeSquare(1), this.makeSquare(2), this.makeWave(), this.makeNoise()];
    }

    active(i) {
      const c = this.ch[i];
      if (!this.power || !c.dac) return false;
      if (c.lengthEnable && c.length <= 0) return false;
      return c.enabled;
    }
    status() {
      let bits = 0; for (let i = 0; i < 4; i++) if (this.active(i)) bits |= 1 << i;
      return 0x70 | (this.power ? 0x80 : 0) | bits;
    }

    // ---- register file -----------------------------------------------------
    write(addr, value) {
      const v = value & 0xFF, r = addr - 0xFF10;
      if (addr >= 0xFF30 && addr <= 0xFF3F) { this.writeWave(addr, v); return; }
      if (addr < 0xFF10 || addr > 0xFF26) return;
      if (addr === 0xFF26) {
        const on = !!(v & 0x80);
        if (!on) {
          this.regs.fill(0); this.ch = [this.makeSquare(1), this.makeSquare(2), this.makeWave(), this.makeNoise()];
          this.frameCounter = 0; this.frameStep = 0; this.power = false; this.output = 0; this.hp = 0; this.prevX = 0;
        } else if (!this.power) { this.power = true; this.frameCounter = 0; this.frameStep = 0; }
        return;
      }
      if (!this.power) return;
      switch (addr) {
        case 0xFF11: case 0xFF16: {
          this.regs[r] = v; const c = this.ch[addr === 0xFF11 ? 0 : 1];
          c.duty = v >> 6; c.length = 64 - (v & 63); break;
        }
        case 0xFF12: case 0xFF17: case 0xFF21: {
          this.regs[r] = v; const c = this.ch[addr === 0xFF12 ? 0 : addr === 0xFF17 ? 1 : 3];
          c.dac = (v & 0xF8) !== 0; if (!c.dac) c.enabled = false;
          c.envPeriod = v & 7; c.envDir = !!(v & 8); c.initialVolume = v >> 4; break;
        }
        case 0xFF13: this.regs[r] = v; this.ch[0].freq = (this.ch[0].freq & 0x700) | v; break;
        case 0xFF14: this.writeSquareControl(0, v); break;
        case 0xFF18: this.regs[r] = v; this.ch[1].freq = (this.ch[1].freq & 0x700) | v; break;
        case 0xFF19: this.writeSquareControl(1, v); break;
        case 0xFF1A: this.regs[r] = v; this.ch[2].dac = !!(v & 0x80); if (!this.ch[2].dac) this.ch[2].enabled = false; break;
        case 0xFF1B: this.regs[r] = v; this.ch[2].length = 256 - v; break;
        case 0xFF1C: this.regs[r] = v; this.ch[2].level = (v >> 5) & 3; break;
        case 0xFF1D: this.regs[r] = v; this.ch[2].freq = (this.ch[2].freq & 0x700) | v; break;
        case 0xFF1E: this.writeWaveControl(v); break;
        case 0xFF20: this.regs[0x10] = v; this.ch[3].length = 64 - (v & 63); break;
        case 0xFF22: {
          this.regs[r] = v; const c = this.ch[3]; c.shift = v >> 4; c.widthMode = !!(v & 8); c.divCode = v & 7;
          c.period = NOISE_DIV[c.divCode] << c.shift; break;
        }
        case 0xFF23: this.writeNoiseControl(v); break;
        case 0xFF24: case 0xFF25: this.regs[r] = v; break;
        case 0xFF10: this.regs[r] = v & 0x7F; break;
        default: break; // unused and read-only registers ignore writes
      }
    }
    writeWave(addr, value) {
      // addr may be absolute (0xFF30..0xFF3F) or a 0..15 index from the bus
      let i = addr >= 0xFF30 && addr <= 0xFF3F ? addr - 0xFF30 : (addr & 15);
      this.waveRam[i] = value & 0xFF;
    }
    read(addr) {
      if (addr >= 0xFF30 && addr <= 0xFF3F) return this.waveRam[addr - 0xFF30] | 0;
      if (addr === 0xFF26) return this.status();
      if (addr < 0xFF10 || addr > 0xFF25) return 0xFF;
      const r = addr - 0xFF10;
      if (!this.power) return 0xFF;
      switch (addr) {
        case 0xFF10: return this.regs[r] | 0x80;
        case 0xFF11: case 0xFF16: case 0xFF20: return this.regs[r] | 0x3F;
        case 0xFF12: case 0xFF17: case 0xFF21: case 0xFF22: case 0xFF24: case 0xFF25: return this.regs[r] | 0;
        case 0xFF13: case 0xFF15: case 0xFF18: case 0xFF1B: case 0xFF1D: case 0xFF1F: return 0xFF;
        case 0xFF14: case 0xFF19: case 0xFF1E: case 0xFF23: return this.regs[r] | 0xBF;
        case 0xFF1A: return this.regs[r] | 0x7F;
        case 0xFF1C: return this.regs[r] | 0x9F;
        default: return this.regs[r] | 0;
      }
    }
    writeSquareControl(idx, v) {
      const ctrlReg = [0x04, 0x09][idx];
      this.regs[ctrlReg] = v;
      const c = this.ch[idx]; c.lengthEnable = !!(v & 0x40);
      const hi = v & 7; c.freq = (c.freq & 0xFF) | (hi << 8);
      if (v & 0x80) this.triggerSquare(c);
    }
    writeWaveControl(v) {
      this.regs[0x0E] = v; const c = this.ch[2];
      c.lengthEnable = !!(v & 0x40); c.freq = (c.freq & 0xFF) | ((v & 7) << 8);
      if (v & 0x80) {
        if (c.length === 0) c.length = 256;
        c.timer = (2048 - c.freq) * 2; c.wavePos = 0; c.enabled = c.dac;
      }
    }
    writeNoiseControl(v) {
      this.regs[0x13] = v; const c = this.ch[3];
      c.lengthEnable = !!(v & 0x40);
      if (v & 0x80) {
        if (c.length === 0) c.length = 64;
        c.lfsr = 0x7FFF; c.timer = NOISE_DIV[c.divCode] << c.shift; c.period = c.timer;
        c.volume = c.initialVolume; c.envTimer = c.envPeriod; c.enabled = c.dac;
      }
    }
    triggerSquare(c) {
      if (c.length === 0) c.length = 64;
      c.enabled = c.dac;
      c.timer = (2048 - c.freq) * 4; c.dutyPos = 0;
      c.volume = c.initialVolume; c.envTimer = c.envPeriod;
      if (c.id === 1) {
        const nr10 = this.regs[0];
        c.sweepPeriod = (nr10 >> 4) & 7; c.sweepNegate = !!(nr10 & 8); c.sweepShift = nr10 & 7;
        c.sweepShadow = c.freq; c.sweepTimer = c.sweepPeriod || 8; c.sweepEnable = c.sweepPeriod !== 0 || c.sweepShift !== 0; c.sweepNegateUsed = false;
        if (c.sweepShift !== 0) {
          const n = this.sweepCalc(c);
          if (n > 2047) c.enabled = false; else c.sweepShadow = n;
        }
      }
    }
    sweepCalc(c) {
      const delta = c.sweepShadow >> c.sweepShift;
      const n = c.sweepNegate ? c.sweepShadow - delta : c.sweepShadow + delta;
      if (n > 2047) return 2048;
      if (n < 0) return 2048;
      return n;
    }

    // ---- channel tick helpers ---------------------------------------------
    tickSquare(c, t) {
      if (!c.enabled) return;
      let rem = t;
      while (rem > 0) {
        const dt = Math.min(rem, c.timer); c.timer -= dt; rem -= dt;
        if (c.timer <= 0) { c.timer += c.period = (2048 - c.freq) * 4; c.dutyPos = (c.dutyPos + 1) & 7; }
      }
    }
    tickWave(c, t) {
      if (!c.enabled) return;
      let rem = t;
      while (rem > 0) {
        const dt = Math.min(rem, c.timer); c.timer -= dt; rem -= dt;
        if (c.timer <= 0) { c.timer += c.period = (2048 - c.freq) * 2; c.wavePos = (c.wavePos + 1) & 31; }
      }
    }
    tickNoise(c, t) {
      if (!c.enabled) return;
      let rem = t;
      while (rem > 0) {
        const dt = Math.min(rem, c.timer); c.timer -= dt; rem -= dt;
        if (c.timer <= 0) {
          c.timer += c.period = NOISE_DIV[c.divCode] << c.shift;
          const x = (c.lfsr & 1) ^ ((c.lfsr >> (c.widthMode ? 6 : 1)) & 1);
          c.lfsr = (c.lfsr >> 1) | (x << 14);
          if (c.widthMode) c.lfsr = (c.lfsr & ~(1 << 6)) | (x << 6);
        }
      }
    }

    // ---- frame sequencer ---------------------------------------------------
    clockLength() {
      for (let i = 0; i < 4; i++) {
        const c = this.ch[i];
        if (c.lengthEnable && c.enabled && c.length > 0) {
          c.length--;
          if (c.length === 0) c.enabled = false;
        }
      }
    }
    clockSweep() {
      const c = this.ch[0]; if (!c.enabled || !c.sweepEnable) return;
      if (c.sweepTimer > 0) c.sweepTimer--;
      if (c.sweepTimer === 0) {
        c.sweepTimer = c.sweepPeriod || 8;
        const n = this.sweepCalc(c);
        if (n > 2047) { c.enabled = false; return; }
        if (c.sweepShift !== 0) {
          if (c.sweepNegate) c.sweepNegateUsed = true;
          c.sweepShadow = n; c.freq = n;
          const n2 = this.sweepCalc(c);
          if (n2 > 2047) c.enabled = false;
        }
      }
    }
    clockEnvelope() {
      for (const i of [0, 1, 3]) {
        const c = this.ch[i]; if (!c.enabled || c.envPeriod === 0) continue;
        if (c.envTimer > 0) c.envTimer--;
        if (c.envTimer === 0) {
          c.envTimer = c.envPeriod;
          if (c.envDir) { if (c.volume < 15) c.volume++; }
          else if (c.volume > 0) { c.volume--; if (c.volume === 0) c.enabled = false; }
        }
      }
    }
    frameSequencerTick(power) {
      const step = this.frameStep;
      this.frameStep = (this.frameStep + 1) & 7;
      if (!power) return;
      switch (step) {
        case 0: case 4: this.clockLength(); break;
        case 2: this.clockLength(); this.clockSweep(); break;
        case 6: this.clockLength(); this.clockSweep(); break;
        case 7: this.clockEnvelope(); break;
      }
    }

    // ---- top-level tick and mixer -----------------------------------------
    tick(t) {
      if (t <= 0) return;
      let rem = t;
      while (rem > 0) {
        // Advance in sub-chunks so a host sample sees the waveform phase at the
        // exact moment it is emitted (even when tick() is called with a large span).
        let dt = rem;
        const toFrame = 8192 - this.frameCounter;
        if (toFrame < dt) dt = toFrame;
        const toSample = Math.ceil((CLOCK - this.samplePhase) / this.sampleRate);
        if (toSample < dt) dt = toSample;
        if (dt < 1) dt = 1;
        rem -= dt;
        this.frameCounter += dt;
        if (this.power) {
          const ch = this.ch;
          if (ch[0].enabled) this.tickSquare(ch[0], dt);
          if (ch[1].enabled) this.tickSquare(ch[1], dt);
          if (ch[2].enabled) this.tickWave(ch[2], dt);
          if (ch[3].enabled) this.tickNoise(ch[3], dt);
        }
        if (this.frameCounter >= 8192) {
          this.frameCounter = 0;
          this.frameSequencerTick(this.power);
        }
        this.samplePhase += dt * this.sampleRate;
        if (this.samplePhase >= CLOCK) {
          this.samplePhase -= CLOCK;
          this.samples.push(this.power ? this.mix() : 0);
        }
      }
    }
    channelOutput(i) {
      const c = this.ch[i];
      if (!this.active(i)) return 0;
      if (i < 2) {
        const high = (DUTY[c.duty] >> (7 - c.dutyPos)) & 1;
        return high ? c.volume : 0;
      }
      if (i === 2) {
        const byte = this.waveRam[c.wavePos >> 1];
        const nib = (c.wavePos & 1) ? (byte & 15) : (byte >> 4);
        return c.level === 0 ? 0 : c.level === 1 ? nib : nib >> (c.level - 1);
      }
      return (c.lfsr & 1) ? 0 : c.volume;
    }
    mix() {
      if (!this.power) return 0;
      const nr50 = this.regs[0x14], nr51 = this.regs[0x15];
      let sumL = 0, sumR = 0;
      for (let i = 0; i < 4; i++) {
        const o = this.channelOutput(i); if (!o) continue;
        if (nr51 & (0x10 << i)) sumL += o;
        if (nr51 & (1 << i)) sumR += o;
      }
      const volL = ((nr50 >> 4) & 7) + 1, volR = (nr50 & 7) + 1;
      const l = sumL / 60 * volL / 8, r = sumR / 60 * volR / 8;
      let x = (l + r) * 0.5;
      // DC-blocking high-pass (the analog DAC swing is unipolar).
      const y = x - this.prevX + 0.995 * this.hp;
      this.prevX = x; this.hp = y;
      this.output = Math.max(-1, Math.min(1, y * 2.5));
      return this.output;
    }
  }
  APU.CLOCK = CLOCK;
  APU.DUTY = DUTY;
  return APU;
});
