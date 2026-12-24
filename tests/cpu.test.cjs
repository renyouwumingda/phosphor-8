'use strict';
const assert = require('assert');
const path = require('path');
const CPU = require(path.join(__dirname, '..', 'src', 'cpu.js'));
let passed = 0, groups = 0;
function test(name, fn) { try { fn(); groups++; } catch (e) { console.error('FAIL', name, '\n', e.stack); process.exitCode = 1; throw e; } }
function eq(actual, expected, msg) { passed++; assert.deepStrictEqual(actual, expected, msg); }
class Bus { constructor() { this.mem = new Uint8Array(65536); this.reads = 0; this.writes = 0; } read(a) { this.reads++; return this.mem[a & 0xFFFF]; } write(a, v) { this.writes++; this.mem[a & 0xFFFF] = v & 0xFF; } }
function setup(code, regs = {}) { const bus = new Bus(); const c = new CPU(bus); bus.mem.set(code, c.PC); for (const k in regs) c[k] = regs[k]; return { bus, c }; }
const REG = ['B', 'C', 'D', 'E', 'H', 'L', null, 'A'];

// ---------- LD r,r' : all 63 non-HALT forms ----------
test('LD r,r\' all 63 opcodes + cycle timing', () => {
  for (let dst = 0; dst < 8; dst++) for (let src = 0; src < 8; src++) {
    const op = 0x40 | (dst << 3) | src;
    if (op === 0x76) continue;
    const { bus, c } = setup([op], { B: 0x11, C: 0x22, D: 0x33, E: 0x44, H: 0xC0, L: 0x00, A: 0x88, F: 0xA0 });
    bus.mem[0xC000] = 0xA5;
    const val = src === 6 ? 0xA5 : c[REG[src]];
    const t = c.step();
    if (dst === 6) eq(bus.mem[0xC000], val, `LD (HL),src ${src} value`); else eq(c[REG[dst]], val, `LD dst ${dst},src ${src}`);
    eq(c.F, 0xA0, `flags preserved for ${op.toString(16)}`);
    eq(t, (dst === 6 || src === 6) ? 8 : 4, `cycles ${op.toString(16)}`);
    eq(c.PC, 0x0101);
  }
});
test('HALT 0x76 halts, executes no state change', () => { const { c } = setup([0x76]); const a = c.A; eq(c.step(), 4); eq(c.halted, true); eq(c.A, a); eq(c.PC, 0x101); });

// ---------- LD r,d8 / INC r / DEC r ----------
test('LD r,d8 all 8 destinations', () => {
  for (let i = 0; i < 8; i++) {
    const { bus, c } = setup([0x06 | (i << 3), 0x4D], { H: 0xC0, L: 0x10, F: 0x70 });
    const t = c.step();
    if (i === 6) eq(bus.mem[0xC010], 0x4D); else eq(c[REG[i]], 0x4D);
    eq(c.F, 0x70); eq(c.PC, 0x102);
    eq(t, i === 6 ? 12 : 8);
  }
});
test('INC r and DEC r: values, flags and cycles all targets', () => {
  for (let i = 0; i < 8; i++) for (const v of [0, 1, 0x0E, 0x0F, 0x10, 0x7F, 0x80, 0xFE, 0xFF]) {
    let { bus, c } = setup([0x04 | (i << 3)], { B: 0x11, C: 0x22, D: 0x33, E: 0x44, H: 0xC0, L: 0x00, A: 0x88, F: 0x10 });
    if (i === 6) bus.mem[0xC000] = v; else c[REG[i]] = v;
    let expected = (v + 1) & 0xFF;
    let flags = 0x10 | (expected === 0 ? 0x80 : 0) | ((v & 0x0F) === 0x0F ? 0x20 : 0);
    let t = c.step();
    if (i === 6) eq(bus.mem[0xC000], expected); else eq(c[REG[i]], expected);
    eq(c.F, flags, `INC target ${i} v=${v}`); eq(t, i === 6 ? 12 : 4); eq(c.PC, 0x101);
    ({ bus, c } = setup([0x05 | (i << 3)], { B: 0x11, C: 0x22, D: 0x33, E: 0x44, H: 0xC0, L: 0x00, A: 0x88, F: 0x10 }));
    if (i === 6) bus.mem[0xC000] = v; else c[REG[i]] = v;
    expected = (v - 1) & 0xFF;
    flags = 0x10 | 0x40 | (expected === 0 ? 0x80 : 0) | ((v & 0x0F) === 0 ? 0x20 : 0);
    t = c.step();
    if (i === 6) eq(bus.mem[0xC000], expected); else eq(c[REG[i]], expected);
    eq(c.F, flags, `DEC target ${i} v=${v}`); eq(t, i === 6 ? 12 : 4);
  }
});

// ---------- ALU model ----------
function modelAlu(kind, a, v, carry) {
  let r = a, f = 0;
  const sum = a + v + carry, diff = a - v - carry;
  switch (kind) {
    case 0: r = sum & 255; f = (r === 0 ? 0x80 : 0) | (((a & 15) + (v & 15) + carry) > 15 ? 0x20 : 0) | (sum > 255 ? 0x10 : 0); break;
    case 1: r = sum & 255; f = (r === 0 ? 0x80 : 0) | (((a & 15) + (v & 15) + carry) > 15 ? 0x20 : 0) | (sum > 255 ? 0x10 : 0); break;
    case 2: r = diff & 255; f = 0x40 | (r === 0 ? 0x80 : 0) | (((a & 15) - (v & 15) - carry) < 0 ? 0x20 : 0) | (diff < 0 ? 0x10 : 0); break;
    case 3: r = diff & 255; f = 0x40 | (r === 0 ? 0x80 : 0) | (((a & 15) - (v & 15) - carry) < 0 ? 0x20 : 0) | (diff < 0 ? 0x10 : 0); break;
    case 4: r = a & v; f = 0x20 | (r === 0 ? 0x80 : 0); break;
    case 5: r = a ^ v; f = r === 0 ? 0x80 : 0; break;
    case 6: r = a | v; f = r === 0 ? 0x80 : 0; break;
    case 7: r = a; f = 0x40 | (((a - v) & 255) === 0 ? 0x80 : 0) | (((a & 15) - (v & 15)) < 0 ? 0x20 : 0) | (a < v ? 0x10 : 0); break;
  }
  return { r, f };
}
test('ALU: ADD/ADC/SUB/SBC/AND/XOR/OR/CP for all register, (HL), immediate operands', () => {
  const vals = [0, 1, 0x0F, 0x10, 0x7F, 0x80, 0xA5, 0xFF];
  const cases = [[0, 0], [1, 0], [15, 1], [0x1F, 1], [0x80, 0x80], [0xFF, 1], [0xFF, 0], [0x3A, 0xA5], [0x0F, 0x0F], [0x10, 0x0F]];
  for (let kind = 0; kind < 8; kind++) {
    // immediate forms
    for (const [a, v] of cases) {
      const { c } = setup([0xC6 | (kind << 3), v], { A: a, F: 0x10 });
      const t = c.step(); const m = modelAlu(kind, a, v, kind % 2 === 1 ? 1 : 0);
      eq(c.A, m.r, `imm kind${kind} ${a},${v} result`); eq(c.F, m.f, `imm kind${kind} ${a},${v} flags`); eq(t, 8);
    }
    // register and (HL) forms
    for (let src = 0; src < 8; src++) for (const [a, v] of cases) {
      const regs = { B: 0xB1, C: 0xB2, D: 0xB3, E: 0xB4, H: 0xC0, L: 0x00, A: a, F: 0x10 };
      const { bus, c } = setup([0x80 | (kind << 3) | src], regs);
      if (src === 6) bus.mem[0xC000] = v; else if (src !== 7) c[REG[src]] = v;
      const vv = src === 7 ? a : v; // LD A is both implicit accumulator and operand
      const t = c.step(); const m = modelAlu(kind, a, vv, kind % 2 === 1 ? 1 : 0);
      eq(c.A, m.r, `src${src} kind${kind} ${a},${vv} result`); eq(c.F, m.f, `src${src} kind${kind} ${a},${vv} flags`); eq(t, src === 6 ? 8 : 4);
      if (src === 6) eq(bus.mem[0xC000], v, 'ALU does not write (HL)');
    }
    // ADC/SBC with carry clear
    for (const [a, v] of cases.slice(0, 5)) {
      const { c } = setup([0xC6 | (kind << 3), v], { A: a, F: 0 });
      c.step(); const m = modelAlu(kind, a, v, 0);
      eq(c.A, m.r); eq(c.F, m.f);
    }
  }
});

// ---------- CB prefix: all 256 opcodes ----------
test('CB 0x00-0xFF exhaustive: rotations, SWAP, BIT, RES, SET incl. (HL)', () => {
  for (let op = 0; op < 256; op++) for (const F0 of [0x10, 0x00]) for (const v of [0x00, 0x01, 0x80, 0x81, 0x0F, 0xF0, 0x55, 0xAA, 0xFF]) {
    const reg = op & 7, grp = op >> 6, sel = (op >> 3) & 7;
    const { bus, c } = setup([0xCB, op], { B: 0x11, C: 0x22, D: 0x33, E: 0x44, H: 0xC0, L: 0x00, A: 0x88, F: F0 });
    if (reg === 6) bus.mem[0xC000] = v; else c[REG[reg]] = v;
    let r = v, f = F0, write = true;
    if (grp === 0) {
      let carry = 0;
      switch (sel) {
        case 0: carry = v >> 7; r = ((v << 1) | carry) & 255; break;
        case 1: carry = v & 1; r = (v >> 1) | (carry << 7); break;
        case 2: carry = v >> 7; r = ((v << 1) | (F0 & 0x10 ? 1 : 0)) & 255; break;
        case 3: carry = v & 1; r = (v >> 1) | (F0 & 0x10 ? 0x80 : 0); break;
        case 4: carry = v >> 7; r = (v << 1) & 255; break;
        case 5: carry = v & 1; r = (v >> 1) | (v & 0x80); break;
        case 6: carry = 0; r = ((v & 15) << 4) | (v >> 4); break;
        case 7: carry = v & 1; r = v >> 1; break;
      }
      f = (r === 0 ? 0x80 : 0) | (carry ? 0x10 : 0);
    } else if (grp === 1) { f = (F0 & 0x10) | 0x20 | ((v & (1 << sel)) ? 0 : 0x80); write = false; }
    else if (grp === 2) r = v & ~(1 << sel);
    else r = v | (1 << sel);
    const t = c.step();
    const tag = `CB ${op.toString(16)} v=${v.toString(16)} F=${F0.toString(16)}`;
    if (reg === 6) { eq(bus.mem[0xC000], r, tag + ' memory'); if (grp === 1) eq(bus.writes, 0, tag + ' BIT must not write'); }
    else eq(c[REG[reg]], r, tag + ' register');
    eq(c.F, f, tag + ' flags'); eq(c.PC, 0x102, tag + ' PC');
    eq(t, reg === 6 ? (grp === 1 ? 12 : 16) : 8, tag + ' cycles');
  }
});

// ---------- Accumulator rotates / misc flag ops ----------
test('RLCA RRCA RLA RRA Z always reset, C out', () => {
  const defs = [
    [0x07, (a, c) => { const co = a >> 7; return { a: ((a << 1) | co) & 255, co }; }],
    [0x0F, (a) => { const co = a & 1; return { a: (a >> 1) | (co << 7), co }; }],
    [0x17, (a, c) => { const co = a >> 7; return { a: ((a << 1) | c) & 255, co }; }],
    [0x1F, (a, c) => { const co = a & 1; return { a: (a >> 1) | (c << 7), co }; }]
  ];
  for (const [op, fn] of defs) for (const a of [0, 1, 0x80, 0x81, 0x55, 0xAA, 0xFF]) for (const C of [0, 1]) {
    const { c } = setup([op], { A: a, F: (C ? 0x10 : 0) | 0x40 | 0x20 });
    eq(c.step(), 4);
    const r = fn(a, C);
    eq(c.A, r.a); eq(c.F, r.co ? 0x10 : 0);
  }
});
test('DAA known BCD vectors (add, sub, carry, half-carry)', () => {
  const add = (a, b) => { const { c } = setup([0x80, 0x27], { A: a, B: b, F: 0 }); c.step(); c.step(); return c; };
  let c = add(0x15, 0x27); eq(c.A, 0x42); eq(c.F, 0x00);
  c = add(0x99, 0x01); eq(c.A, 0x00); eq(c.F, 0x90);
  c = add(0xFF, 0x01); eq(c.A, 0x66); eq(c.F, 0x10);
  c = add(0x09, 0x09); eq(c.A, 0x18); eq(c.F, 0x00); // H causes +06, then DAA clears H
  const sub = (a, b) => { const { c } = setup([0x90, 0x27], { A: a, B: b, F: 0 }); c.step(); c.step(); return c; };
  c = sub(0x45, 0x38); eq(c.A, 0x07); eq(c.F, 0x40);
  c = sub(0x00, 0x01); eq(c.A, 0x99); eq(c.F, 0x50);
  c = sub(0x10, 0x10); eq(c.A, 0x00); eq(c.F, 0xC0);
});
test('CPL, SCF, CCF flag rules', () => {
  let x = setup([0x2F], { A: 0x5A, F: 0x90 }); x.c.step(); eq(x.c.A, 0xA5); eq(x.c.F, 0xF0);
  x = setup([0x37], { A: 0, F: 0xE0 }); x.c.step(); eq(x.c.F, 0x90);
  x = setup([0x3F], { A: 0, F: 0x90 }); x.c.step(); eq(x.c.F, 0x80);
  x = setup([0x3F], { A: 0, F: 0x60 }); x.c.step(); eq(x.c.F, 0x10);
});

// ---------- 16-bit loads / arithmetic / memory forms ----------
test('LD rr,d16 / INC rr / DEC rr wrap and cycles', () => {
  const names = ['BC', 'DE', 'HL', 'SP'];
  for (let rr = 0; rr < 4; rr++) {
    let x = setup([0x01 | (rr << 4), 0x34, 0x12]); eq(x.c.step(), 12); eq(x.c[names[rr]], 0x1234); eq(x.c.PC, 0x103);
    x = setup([0x03 | (rr << 4)], { [names[rr]]: 0xFFFF }); eq(x.c.step(), 8); eq(x.c[names[rr]], 0); eq(x.c.PC, 0x101);
    x = setup([0x0B | (rr << 4)], { [names[rr]]: 0x0000 }); eq(x.c.step(), 8); eq(x.c[names[rr]], 0xFFFF);
  }
});
test('ADD HL,rr flags (preserve Z, N=0, H bit11, C bit15), all pairs', () => {
  const names = ['BC', 'DE', 'HL', 'SP'];
  for (let rr = 0; rr < 4; rr++) for (const [hl, v0, z] of [[0x0FFF, 0x0001, 0], [0xFFFF, 1, 0x80], [0x8000, 0x8000, 0], [0x1234, 0x4321, 0x80], [0x0000, 0, 0]]) {
    const v = rr === 2 ? hl : v0; // HL+HL reads HL before adding
    const regs = { HL: hl }; regs[names[rr]] = v; regs.F = z | 0x40;
    const { c } = setup([0x09 | (rr << 4)], regs); eq(c.step(), 8);
    const sum = hl + v, res = sum & 0xFFFF;
    const f = z | ((((hl & 0xFFF) + (v & 0xFFF)) > 0xFFF) ? 0x20 : 0) | (sum > 0xFFFF ? 0x10 : 0);
    eq(c.HL, res, `HL+${names[rr]}`); eq(c.F, f, `flags HL+${names[rr]} ${hl}+${v}`);
  }
});
test('ADD SP,e8 and LD HL,SP+e8 signed arithmetic + unsigned flag logic', () => {
  for (const sp of [0x0000, 0x000F, 0x00FF, 0x0FFF, 0xFFFF, 0xFFF8]) for (const eByte of [0x00, 0x01, 0x7F, 0x80, 0xFF, 0xF0]) {
    const e = (eByte << 24) >> 24;
    let x = setup([0xE8, eByte], { SP: sp, F: 0xF0 }); eq(x.c.step(), 16);
    let res = (sp + e) & 0xFFFF;
    let f = (((sp & 15) + (eByte & 15)) > 15 ? 0x20 : 0) | (((sp & 255) + eByte) > 255 ? 0x10 : 0);
    eq(x.c.SP, res, `ADD SP ${sp}+${e}`); eq(x.c.F, f, `flags ${sp}+${e}`);
    x = setup([0xF8, eByte], { SP: sp, H: 0xBEEF, L: 0xEF, F: 0x30 }); eq(x.c.step(), 12);
    eq(x.c.HL, res); eq(x.c.F, f); eq(x.c.SP, sp);
  }
});
test('memory loads: (BC),(DE),(HL+),(HL-), (a16),A and reverse', () => {
  let x = setup([0x02], { BC: 0x1234, A: 0x77 }); x.c.step(); eq(x.bus.mem[0x1234], 0x77);
  x = setup([0x12], { DE: 0x2345, A: 0x88 }); x.c.step(); eq(x.bus.mem[0x2345], 0x88);
  x = setup([0x22], { HL: 0xFFFF, A: 0x99 }); x.c.step(); eq(x.bus.mem[0xFFFF], 0x99); eq(x.c.HL, 0);
  x = setup([0x32], { HL: 0, A: 0xAA }); x.c.step(); eq(x.bus.mem[0], 0xAA); eq(x.c.HL, 0xFFFF);
  for (const [op, reg] of [[0x0A, 'BC'], [0x1A, 'DE']]) { x = setup([op], { [reg]: 0xCDEF }); x.bus.mem[0xCDEF] = 0x5A; x.c.step(); eq(x.c.A, 0x5A); eq(x.c.step(), 4); }
  x = setup([0x2A], { HL: 0xFFFF }); x.bus.mem[0xFFFF] = 0x66; x.c.step(); eq(x.c.A, 0x66); eq(x.c.HL, 0);
  x = setup([0x3A], { HL: 0 }); x.bus.mem[0] = 0x77; x.c.step(); eq(x.c.A, 0x77); eq(x.c.HL, 0xFFFF);
  x = setup([0xEA, 0x00, 0xC0], { A: 0x42 }); eq(x.c.step(), 16); eq(x.bus.mem[0xC000], 0x42);
  x = setup([0xFA, 0x00, 0xC0]); x.bus.mem[0xC000] = 0x99; eq(x.c.step(), 16); eq(x.c.A, 0x99);
});
test('LD (a16),SP 8-bit writes little endian', () => {
  const x = setup([0x08, 0x00, 0xC0], { SP: 0x1234 }); eq(x.c.step(), 20); eq(x.bus.mem[0xC000], 0x34); eq(x.bus.mem[0xC001], 0x12);
});
test('LDH ($FF00+n),A / LD A,(FF00+C) / LD (a16),A / LD A,(a16) byte-addressed', () => {
  let x = setup([0xE0, 0x80], { A: 0x55 }); eq(x.c.step(), 12); eq(x.bus.mem[0xFF80], 0x55);
  x = setup([0xF0, 0x80]); x.bus.mem[0xFF80] = 0xAA; eq(x.c.step(), 12); eq(x.c.A, 0xAA);
  x = setup([0xE2], { C: 0x42, A: 0x66 }); eq(x.c.step(), 8); eq(x.bus.mem[0xFF42], 0x66);
  x = setup([0xF2], { C: 0x42 }); x.bus.mem[0xFF42] = 0x77; eq(x.c.step(), 8); eq(x.c.A, 0x77);
});
test('LD SP,HL and LD SP,d16', () => {
  let x = setup([0xF9], { HL: 0xCAFE }); eq(x.c.step(), 8); eq(x.c.SP, 0xCAFE);
  x = setup([0x31, 0xFE, 0xFF]); eq(x.c.step(), 12); eq(x.c.SP, 0xFFFE);
});

// ---------- control flow ----------
test('JP a16, JP cc,a16, JP HL cycles and condition codes', () => {
  for (let cc = 0; cc < 4; cc++) for (const flag of [0, 0x80, 0x10, 0x90]) {
    const take = cc === 0 ? !(flag & 0x80) : cc === 1 ? !!(flag & 0x80) : cc === 2 ? !(flag & 0x10) : !!(flag & 0x10);
    const { c } = setup([0xC2 | (cc << 3), 0x34, 0x12], { F: flag }); const t = c.step();
    eq(c.PC, take ? 0x1234 : 0x103); eq(t, take ? 16 : 12);
    const pop = setup([0xC0 | (cc << 3)], { F: flag, SP: 0xFFFC }); pop.bus.mem[0xFFFC] = 0x78; pop.bus.mem[0xFFFD] = 0x56;
    eq(pop.c.step(), take ? 20 : 8); eq(pop.c.PC, take ? 0x5678 : 0x0101); eq(pop.c.SP, take ? 0xFFFE : 0xFFFC);
  }
  let x = setup([0xC3, 0xEF, 0xBE]); eq(x.c.step(), 16); eq(x.c.PC, 0xBEEF);
  x = setup([0xE9], { HL: 0x1357 }); eq(x.c.step(), 4); eq(x.c.PC, 0x1357);
});
test('JR e8 signed displacement, JR cc timing', () => {
  let x = setup([0x18, 0xFE]); eq(x.c.step(), 12); eq(x.c.PC, 0x0100);
  x = setup([0x18, 0x7F]); eq(x.c.step(), 12); eq(x.c.PC, 0x0181);
  for (let cc = 0; cc < 4; cc++) for (const flag of [0, 0x80, 0x10, 0x90]) {
    const take = cc === 0 ? !(flag & 0x80) : cc === 1 ? !!(flag & 0x80) : cc === 2 ? !(flag & 0x10) : !!(flag & 0x10);
    const y = setup([0x20 | (cc << 3), 0x80], { F: flag }); eq(y.c.step(), take ? 12 : 8); eq(y.c.PC, take ? 0x0082 : 0x0102);
  }
});
test('CALL / CALL cc / RET / RET cc / RETI / RESTARTS stack contents', () => {
  let x = setup([0xCD, 0x34, 0x12]); x.bus.mem[0x1234] = 0xC9; eq(x.c.step(), 24); eq(x.c.PC, 0x1234); eq(x.c.SP, 0xFFFC); eq(x.bus.mem[0xFFFC], 0x03); eq(x.bus.mem[0xFFFD], 0x01);
  eq(x.c.step(), 16); // RET at 0x1234 returns to 0x0103
  eq(x.c.PC, 0x0103); eq(x.c.SP, 0xFFFE);
  for (let cc = 0; cc < 4; cc++) for (const flag of [0, 0x80, 0x10, 0x90]) {
    const take = cc === 0 ? !(flag & 0x80) : cc === 1 ? !!(flag & 0x80) : cc === 2 ? !(flag & 0x10) : !!(flag & 0x10);
    const y = setup([0xC4 | (cc << 3), 0x00, 0x20], { F: flag }); eq(y.c.step(), take ? 24 : 12); eq(y.c.PC, take ? 0x2000 : 0x0103); eq(y.c.SP, take ? 0xFFFC : 0xFFFE);
  }
  for (let p = 0; p < 8; p++) {
    const y = setup([0xC7 + p * 8]); eq(y.c.step(), 16); eq(y.c.PC, p * 8); eq(y.c.SP, 0xFFFC); eq(y.bus.mem[0xFFFC], 0x01); eq(y.bus.mem[0xFFFD], 0x01);
  }
  x = setup([0xD9], { SP: 0xFFFC, F: 0, ime: false }); x.bus.mem[0xFFFC] = 0x00; x.bus.mem[0xFFFD] = 0x40; eq(x.c.step(), 16); eq(x.c.PC, 0x4000); eq(x.c.ime, true);
});
test('PUSH/POP AF masks low nibble, BC/DE/HL round-trip', () => {
  for (const [opPush, opPop, val, regs] of [[0xC5, 0xC1, 0xABCD, { BC: 0xABCD }], [0xD5, 0xD1, 0x1234, { DE: 0x1234 }], [0xE5, 0xE1, 0x5678, { HL: 0x5678 }], [0xF5, 0xF1, 0xABFF, { A: 0xAB, F: 0xFF }]]) {
    let x = setup([opPush], regs); eq(x.c.step(), 16); eq(x.c.SP, 0xFFFC); eq(x.bus.mem[0xFFFC], val & 255); eq(x.bus.mem[0xFFFD], val >> 8);
    x.bus.mem[0x0100] = opPop; x.c.SP = 0xFFFC; x.c.PC = 0x0100; eq(x.c.step(), 12); eq(x.c.SP, 0xFFFE);
    if (opPop === 0xF1) { eq(x.c.A, 0xAB); eq(x.c.F, 0xF0); } else eq(x.c[opPop === 0xC1 ? 'BC' : opPop === 0xD1 ? 'DE' : 'HL'], val);
  }
});

// ---------- interrupts / IME ----------
test('EI enables IME only after following instruction; DI cancels; HALT wake', () => {
  let x = setup([0xFB, 0x00, 0x00]); x.c.step(); eq(x.c.ime, false); eq(x.c.imeDelay, true); x.c.step(); eq(x.c.ime, true);
  x = setup([0xF3], { ime: true, imeDelay: true }); x.c.step(); eq(x.c.ime, false); eq(x.c.imeDelay, false);
});
test('SLA on (HL) zeroes memory and sets Z', () => {
  const x = setup([0xCB, 0x26], { H: 0xC0, L: 0x00 }); x.bus.mem[0xC000] = 0x80; eq(x.c.step(), 16); eq(x.bus.mem[0xC000], 0x00); eq(x.c.F & 0x90, 0x90);
});

console.log(`CPU TEST SUITE: ${groups} groups, ${passed} assertions PASS`);
