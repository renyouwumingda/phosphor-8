/*
 * PHOSPHOR-8 · LR35902 (SM83) CPU — from scratch, no generated opcode tables.
 * All public opcodes implemented; cycle counts are T-cycles (4.194304 MHz clock).
 * Flags: Z=0x80 N=0x40 H=0x20 C=0x10 (lower nibble of F always zero).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PhosphorCPU = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const rNames = ['B', 'C', 'D', 'E', 'H', 'L', '(HL)', 'A'];

  class CPU {
    constructor(bus) {
      this.bus = bus;
      this.reset();
    }
    reset() {
      // DMG post-boot register state for a valid Nintendo header.
      this.A = 0x01; this.F = 0xB0; this.B = 0x00; this.C = 0x13;
      this.D = 0x00; this.E = 0xD8; this.H = 0x01; this.L = 0x4D;
      this.SP = 0xFFFE; this.PC = 0x0100;
      this.ime = false; this.imeDelay = false; this.halted = false; this.stopped = false;
      this._imeExplicit = false;
      this.lastCycles = 0; this.instructions = 0;
    }
    get AF() { return (this.A << 8) | this.F; }
    set AF(v) { this.A = (v >> 8) & 0xFF; this.F = v & 0xF0; }
    get BC() { return (this.B << 8) | this.C; }
    set BC(v) { this.B = (v >> 8) & 0xFF; this.C = v & 0xFF; }
    get DE() { return (this.D << 8) | this.E; }
    set DE(v) { this.D = (v >> 8) & 0xFF; this.E = v & 0xFF; }
    get HL() { return (this.H << 8) | this.L; }
    set HL(v) { this.H = (v >> 8) & 0xFF; this.L = v & 0xFF; }

    r(i) { return i === 6 ? this.bus.read(this.HL) : this[rNames[i]]; }
    w(i, v) {
      v &= 0xFF;
      if (i === 6) this.bus.write(this.HL, v); else this[rNames[i]] = v;
    }
    fetch8() { const v = this.bus.read(this.PC); this.PC = (this.PC + 1) & 0xFFFF; return v; }
    fetch16() { const lo = this.fetch8(); return lo | (this.fetch8() << 8); }
    push(v) {
      this.SP = (this.SP - 1) & 0xFFFF; this.bus.write(this.SP, (v >> 8) & 0xFF);
      this.SP = (this.SP - 1) & 0xFFFF; this.bus.write(this.SP, v & 0xFF);
    }
    pop() { const lo = this.bus.read(this.SP); this.SP = (this.SP + 1) & 0xFFFF; const hi = this.bus.read(this.SP); this.SP = (this.SP + 1) & 0xFFFF; return lo | (hi << 8); }

    // ---- ALU primitives -------------------------------------------------
    setZ(v) { this.F = (this.F & 0x8F) | (v === 0 ? 0x80 : 0); }
    add(a, v, c) {
      const sum = a + v + c, r = sum & 0xFF;
      this.F = (r === 0 ? 0x80 : 0) | (((a & 15) + (v & 15) + c) > 15 ? 0x20 : 0) | (sum > 0xFF ? 0x10 : 0);
      return r;
    }
    sub(a, v, c) {
      const d = a - v - c, r = d & 0xFF;
      this.F = 0x40 | (r === 0 ? 0x80 : 0) | (((a & 15) - (v & 15) - c) < 0 ? 0x20 : 0) | (d < 0 ? 0x10 : 0);
      return r;
    }
    inc8(v) {
      const r = (v + 1) & 0xFF;
      this.F = (this.F & 0x10) | (r === 0 ? 0x80 : 0) | ((v & 15) === 15 ? 0x20 : 0);
      return r;
    }
    dec8(v) {
      const r = (v - 1) & 0xFF;
      this.F = (this.F & 0x10) | 0x40 | (r === 0 ? 0x80 : 0) | ((v & 15) === 0 ? 0x20 : 0);
      return r;
    }
    addHL(v) {
      const a = this.HL, sum = a + v;
      this.F = (this.F & 0x80) | (((a ^ v ^ sum) & 0x1000) ? 0x20 : 0) | (sum > 0xFFFF ? 0x10 : 0);
      this.HL = sum & 0xFFFF;
    }
    alu(kind, v) {
      const old = this.A;
      switch (kind) {
        case 0: this.A = this.add(old, v, 0); break;
        case 1: this.A = this.add(old, v, (this.F & 0x10) ? 1 : 0); break;
        case 2: this.A = this.sub(old, v, 0); break;
        case 3: this.A = this.sub(old, v, (this.F & 0x10) ? 1 : 0); break;
        case 4: this.A = old & v; this.F = 0x20 | (this.A === 0 ? 0x80 : 0); break;
        case 5: this.A = old ^ v; this.F = this.A === 0 ? 0x80 : 0; break;
        case 6: this.A = old | v; this.F = this.A === 0 ? 0x80 : 0; break;
        case 7: this.sub(old, v, 0); break;
      }
    }
    cond(cc) { return cc === 0 ? !(this.F & 0x80) : cc === 1 ? !!(this.F & 0x80) : cc === 2 ? !(this.F & 0x10) : !!(this.F & 0x10); }
    daa() {
      let a = this.A, adj = 0; const n = !!(this.F & 0x40), h = !!(this.F & 0x20); let c = !!(this.F & 0x10);
      if (!n) {
        if (h || (a & 15) > 9) adj |= 6;
        if (c || a > 0x99) { adj |= 0x60; c = true; }
        a = (a + adj) & 0xFF;
      } else {
        if (h) adj |= 6;
        if (c) adj |= 0x60;
        a = (a - adj) & 0xFF;
      }
      this.A = a; this.F = (n ? 0x40 : 0) | (a === 0 ? 0x80 : 0) | (c ? 0x10 : 0);
    }

    step() {
      const enabling = this.imeDelay;
      this.imeDelay = false;
      this._imeExplicit = false;
      const t = this.exec();
      if (enabling && !this._imeExplicit) this.ime = true;
      this.lastCycles = t; this.instructions++;
      return t;
    }

    exec() {
      let pc0 = this.PC, op = this.fetch8();
      if (op >= 0x40 && op <= 0x7F) {
        if (op === 0x76) { this.halted = true; return 4; }
        const dst = (op >> 3) & 7, src = op & 7;
        this.w(dst, this.r(src));
        return (dst === 6 || src === 6) ? 8 : 4;
      }
      if (op >= 0x80 && op <= 0xBF) {
        const src = op & 7; this.alu((op >> 3) & 7, this.r(src)); return src === 6 ? 8 : 4;
      }
      if ((op & 0xC7) === 0x06) { // LD r,d8
        const i = (op >> 3) & 7, v = this.fetch8(); this.w(i, v); return i === 6 ? 12 : 8;
      }
      if ((op & 0xC7) === 0x04) { const i = (op >> 3) & 7; this.w(i, this.inc8(this.r(i))); return i === 6 ? 12 : 4; }
      if ((op & 0xC7) === 0x05) { const i = (op >> 3) & 7; this.w(i, this.dec8(this.r(i))); return i === 6 ? 12 : 4; }
      if ((op & 0xCF) === 0x01) { const rr = (op >> 4) & 3, v = this.fetch16(); if (rr === 0) this.BC = v; else if (rr === 1) this.DE = v; else if (rr === 2) this.HL = v; else this.SP = v; return 12; }
      if ((op & 0xCF) === 0x03) { const rr = (op >> 4) & 3; if (rr === 0) this.BC++; else if (rr === 1) this.DE++; else if (rr === 2) this.HL++; else this.SP++; if (rr === 0) this.BC &= 0xFFFF; else if (rr === 1) this.DE &= 0xFFFF; else if (rr === 2) this.HL &= 0xFFFF; else this.SP &= 0xFFFF; return 8; }
      if ((op & 0xCF) === 0x0B) { const rr = (op >> 4) & 3; if (rr === 0) this.BC = (this.BC - 1) & 0xFFFF; else if (rr === 1) this.DE = (this.DE - 1) & 0xFFFF; else if (rr === 2) this.HL = (this.HL - 1) & 0xFFFF; else this.SP = (this.SP - 1) & 0xFFFF; return 8; }
      if ((op & 0xCF) === 0x09) { const rr = (op >> 4) & 3; this.addHL(rr === 0 ? this.BC : rr === 1 ? this.DE : rr === 2 ? this.HL : this.SP); return 8; }
      if ((op & 0xE7) === 0xC0) { const cc = (op >> 3) & 3; if (this.cond(cc)) { this.PC = this.pop(); return 20; } return 8; }
      if ((op & 0xE7) === 0xC2) { const cc = (op >> 3) & 3, a = this.fetch16(); if (this.cond(cc)) { this.PC = a; return 16; } return 12; }
      if ((op & 0xE7) === 0xC4) { const cc = (op >> 3) & 3, a = this.fetch16(); if (this.cond(cc)) { this.push(this.PC); this.PC = a; return 24; } return 12; }
      if ((op & 0xC7) === 0xC6) { this.alu((op >> 3) & 7, this.fetch8()); return 8; }
      if ((op & 0xCF) === 0xC1) { const rr = (op >> 4) & 3, v = this.pop(); if (rr === 0) this.BC = v; else if (rr === 1) this.DE = v; else if (rr === 2) this.HL = v; else this.AF = v; return 12; }
      if ((op & 0xCF) === 0xC5) { const rr = (op >> 4) & 3; this.push(rr === 0 ? this.BC : rr === 1 ? this.DE : rr === 2 ? this.HL : this.AF); return 16; }
      switch (op) {
        case 0x00: return 4;
        case 0x10: this.fetch8(); this.stopped = true; return 4;
        case 0x08: { const a = this.fetch16(); this.bus.write(a, this.SP & 0xFF); this.bus.write((a + 1) & 0xFFFF, this.SP >> 8); return 20; }
        case 0x18: { const e = (this.fetch8() << 24) >> 24; this.PC = (this.PC + e) & 0xFFFF; return 12; }
        case 0x20: case 0x28: case 0x30: case 0x38: { const e = (this.fetch8() << 24) >> 24, take = this.cond((op >> 3) & 3); if (take) this.PC = (this.PC + e) & 0xFFFF; return take ? 12 : 8; }
        case 0x02: this.bus.write(this.BC, this.A); return 8;
        case 0x12: this.bus.write(this.DE, this.A); return 8;
        case 0x22: this.bus.write(this.HL, this.A); this.HL = (this.HL + 1) & 0xFFFF; return 8;
        case 0x32: this.bus.write(this.HL, this.A); this.HL = (this.HL - 1) & 0xFFFF; return 8;
        case 0x0A: this.A = this.bus.read(this.BC); return 8;
        case 0x1A: this.A = this.bus.read(this.DE); return 8;
        case 0x2A: this.A = this.bus.read(this.HL); this.HL = (this.HL + 1) & 0xFFFF; return 8;
        case 0x3A: this.A = this.bus.read(this.HL); this.HL = (this.HL - 1) & 0xFFFF; return 8;
        case 0x07: { const c = this.A >> 7; this.A = ((this.A << 1) | c) & 0xFF; this.F = c ? 0x10 : 0; return 4; }
        case 0x0F: { const c = this.A & 1; this.A = (this.A >> 1) | (c << 7); this.F = c ? 0x10 : 0; return 4; }
        case 0x17: { const c = this.A >> 7; this.A = ((this.A << 1) | ((this.F & 0x10) ? 1 : 0)) & 0xFF; this.F = c ? 0x10 : 0; return 4; }
        case 0x1F: { const c = this.A & 1; this.A = (this.A >> 1) | ((this.F & 0x10) ? 0x80 : 0); this.F = c ? 0x10 : 0; return 4; }
        case 0x27: this.daa(); return 4;
        case 0x2F: this.A = (~this.A) & 0xFF; this.F |= 0x60; return 4;
        case 0x37: this.F = (this.F & 0x80) | 0x10; return 4;
        case 0x3F: this.F = (this.F & 0x80) | ((this.F & 0x10) ? 0 : 0x10); return 4;
        case 0xC9: this.PC = this.pop(); return 16;
        case 0xD9: this.PC = this.pop(); this.ime = true; this.imeDelay = false; this._imeExplicit = true; return 16;
        case 0xC3: this.PC = this.fetch16(); return 16;
        case 0xE9: this.PC = this.HL; return 4;
        case 0xCD: { const a = this.fetch16(); this.push(this.PC); this.PC = a; return 24; }
        case 0xC7: case 0xCF: case 0xD7: case 0xDF: case 0xE7: case 0xEF: case 0xF7: case 0xFF: { this.push(this.PC); this.PC = op & 0x38; return 16; }
        case 0xE0: { const n = this.fetch8(); this.bus.write(0xFF00 | n, this.A); return 12; }
        case 0xF0: { const n = this.fetch8(); this.A = this.bus.read(0xFF00 | n); return 12; }
        case 0xE2: this.bus.write(0xFF00 | this.C, this.A); return 8;
        case 0xF2: this.A = this.bus.read(0xFF00 | this.C); return 8;
        case 0xEA: { const a = this.fetch16(); this.bus.write(a, this.A); return 16; }
        case 0xFA: { const a = this.fetch16(); this.A = this.bus.read(a); return 16; }
        case 0xE8: { const e = (this.fetch8() << 24) >> 24, sp = this.SP, r = (sp + e) & 0xFFFF; this.F = (((sp & 15) + (e & 15)) > 15 ? 0x20 : 0) | (((sp & 0xFF) + (e & 0xFF)) > 0xFF ? 0x10 : 0); this.SP = r; return 16; }
        case 0xF8: { const e = (this.fetch8() << 24) >> 24, sp = this.SP, r = (sp + e) & 0xFFFF; this.F = (((sp & 15) + (e & 15)) > 15 ? 0x20 : 0) | (((sp & 0xFF) + (e & 0xFF)) > 0xFF ? 0x10 : 0); this.HL = r; return 12; }
        case 0xF9: this.SP = this.HL; return 8;
        case 0xF3: this.ime = false; this.imeDelay = false; this._imeExplicit = true; return 4;
        case 0xFB: this.imeDelay = true; return 4;
        case 0xCB: return this.cb();
      }
      // Illegal opcodes lock the real DMG. Treat as NOP here so diagnostics can still report.
      return 4;
    }

    cb() {
      const op = this.fetch8(), reg = op & 7, grp = op >> 6, bit = (op >> 3) & 7;
      let v = this.r(reg), r = v, c = 0, write = true;
      if (grp === 0) {
        switch (bit) {
          case 0: c = v >> 7; r = ((v << 1) | c) & 0xFF; break;
          case 1: c = v & 1; r = (v >> 1) | (c << 7); break;
          case 2: c = v >> 7; r = ((v << 1) | ((this.F & 0x10) ? 1 : 0)) & 0xFF; break;
          case 3: c = v & 1; r = (v >> 1) | ((this.F & 0x10) ? 0x80 : 0); break;
          case 4: c = v >> 7; r = (v << 1) & 0xFF; break;
          case 5: c = v & 1; r = (v >> 1) | (v & 0x80); break;
          case 6: c = 0; r = ((v & 0x0F) << 4) | (v >> 4); break;
          case 7: c = v & 1; r = v >> 1; break;
        }
        this.F = (r === 0 ? 0x80 : 0) | (c ? 0x10 : 0);
      } else if (grp === 1) {
        this.F = (this.F & 0x10) | 0x20 | ((v & (1 << bit)) === 0 ? 0x80 : 0); write = false;
      } else if (grp === 2) r = v & ~(1 << bit);
      else r = v | (1 << bit);
      if (write) this.w(reg, r);
      return reg === 6 ? (grp === 1 ? 12 : 16) : 8;
    }
  }
  return CPU;
});
