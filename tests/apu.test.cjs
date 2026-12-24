/* PHOSPHOR-8 — APU behaviour tests (pure Node, no browser needed) */
const assert = require('assert');
const APU = require('../src/apu.js');

function mk(sr = 48000) { return new APU({ sampleRate: sr }); }
function pluck(a, c, n) {
  const out = [];
  for (let i = 0; i < n; i++) { a.tick(1); out.push(a.channelOutput(c)); }
  return out;
}
const T = [];
const test = (name, fn) => { try { fn(); T.push([true, name]); } catch (e) { T.push([false, name, e]); } };

test('power and register masks', () => {
  const a = mk();
  assert.strictEqual(a.status(), 0xF0);
  assert.strictEqual(a.read(0xFF26), 0xF0);
  a.write(0xFF10, 0x7F); assert.strictEqual(a.read(0xFF10), 0xFF);
  a.write(0xFF11, 0x80); assert.strictEqual(a.read(0xFF11), 0xBF);
  a.write(0xFF13, 0x12); assert.strictEqual(a.read(0xFF13), 0xFF);
  a.write(0xFF14, 0x40); assert.strictEqual(a.read(0xFF14), 0xFF);
  a.write(0xFF12, 0xF0); assert.strictEqual(a.read(0xFF12), 0xF0);
  a.write(0xFF1A, 0x80); assert.strictEqual(a.read(0xFF1A), 0xFF);
  a.write(0xFF1C, 0x20); assert.strictEqual(a.read(0xFF1C), 0xBF);
  a.write(0xFF22, 0x35); assert.strictEqual(a.read(0xFF22), 0x35);
  assert.strictEqual(a.read(0xFF24), 0x77);
  assert.strictEqual(a.read(0xFF25), 0xF3);
  a.write(0xFF26, 0x00);
  assert.strictEqual(a.status(), 0x70);
  assert.strictEqual(a.read(0xFF12), 0xFF);
  a.write(0xFF12, 0xFF); // ignored while off
  a.write(0xFF26, 0x80);
  assert.strictEqual(a.status(), 0xF0);
  assert.strictEqual(a.read(0xFF12), 0x00);
  // Power-off clears NR50/NR51; power-on alone does not reload post-boot defaults.
  assert.strictEqual(a.read(0xFF24), 0x00);
  assert.strictEqual(a.read(0xFF25), 0x00);
});

test('offline output is silence', () => {
  const a = mk();
  a.write(0xFF26, 0); a.tick(100000);
  const s = a.drainSamples();
  assert(s.length > 1000);
  assert(s.every(v => v === 0));
  a.reset();
  assert.strictEqual(a.read(0xFF24), 0x77);
  assert.strictEqual(a.read(0xFF25), 0xF3);
});

test('pulse: duty pattern, frequency period, envelope', () => {
  const a = mk();
  a.write(0xFF11, 0x80); // duty 50%, length 64
  a.write(0xFF12, 0xF0); // DAC, vol 15, no envelope
  a.write(0xFF13, 0x00); // freq low
  a.write(0xFF14, 0x84); // trigger, freq hi 4 -> 1024, length disabled
  assert.strictEqual(a.status(), 0xF1);
  // (2048-1024)*4 = 4096 T per duty step. Timer reaches 1 after 4095 cycles.
  assert.deepStrictEqual(pluck(a, 0, 4095), Array(4095).fill(15));
  const c = a.ch[0];
  assert.strictEqual(c.dutyPos, 0);
  a.tick(1); // timer hits zero -> position 1
  assert.strictEqual(c.dutyPos, 1);
  assert.strictEqual(a.channelOutput(0), 0);
  // Positions 5..7 and 0 are high: four more steps land on position 5.
  a.tick(4 * 4096);
  assert.strictEqual(c.dutyPos, 5);
  assert.strictEqual(a.channelOutput(0), 15);
  // Envelope up, period 2: prescaler 2,1 -> update on second envelope clock.
  const b = mk();
  b.write(0xFF11, 0x80); b.write(0xFF12, 0x0A); // DAC on, vol0, up, period2
  b.write(0xFF13, 0); b.write(0xFF14, 0x84);
  b.tick(65536); assert.strictEqual(b.ch[0].volume, 0);
  b.tick(65536); assert.strictEqual(b.ch[0].volume, 1);
  b.tick(65536); assert.strictEqual(b.ch[0].volume, 1);
  b.tick(65536); assert.strictEqual(b.ch[0].volume, 2);
});

test('pulse: descending envelope disables at zero; DAC off kills channel', () => {
  const a = mk();
  a.write(0xFF11, 0x80); a.write(0xFF12, 0x11); // vol1, down, period1, DAC on
  a.write(0xFF13, 0); a.write(0xFF14, 0x84);
  assert.strictEqual(a.active(0), true);
  a.tick(65536);
  assert.strictEqual(a.ch[0].volume, 0);
  assert.strictEqual(a.active(0), false);
  a.write(0xFF12, 0x00); // DAC off
  assert.strictEqual(a.active(0), false);
  a.write(0xFF12, 0xF0); // DAC on does not re-enable without trigger
  assert.strictEqual(a.active(0), false);
});

test('length counter: 1 disables at first length clock, 64 decrements at 0/2/4/6', () => {
  const a = mk();
  a.write(0xFF11, 0xBF); // length = 64-63 = 1
  a.write(0xFF12, 0xF0); a.write(0xFF13, 0); a.write(0xFF14, 0xC4);
  assert.strictEqual(a.active(0), true);
  a.tick(8191); assert.strictEqual(a.active(0), true);
  a.tick(1); assert.strictEqual(a.ch[0].length, 0); assert.strictEqual(a.active(0), false);
  const b = mk();
  b.write(0xFF11, 0x80); b.write(0xFF12, 0xF0); b.write(0xFF13, 0); b.write(0xFF14, 0xC4);
  assert.strictEqual(b.ch[0].length, 64);
  b.tick(8192); assert.strictEqual(b.ch[0].length, 63);
  b.tick(8192 * 2); assert.strictEqual(b.ch[0].length, 62);
  b.tick(8192 * 2); assert.strictEqual(b.ch[0].length, 61);
  b.tick(8192 * 2); assert.strictEqual(b.ch[0].length, 60);
});

test('square sweep: immediate overflow, negate path, zero-period reload', () => {
  const a = mk();
  a.write(0xFF10, 0x11); // period1 add shift1
  a.write(0xFF11, 0x80); a.write(0xFF12, 0xF0);
  a.write(0xFF13, 0x00); a.write(0xFF14, 0x86); // freq 1536 + 768 > 2047
  assert.strictEqual(a.active(0), false);
  const b = mk();
  b.write(0xFF10, 0x19); // period1 negate shift1
  b.write(0xFF11, 0x80); b.write(0xFF12, 0xF0);
  b.write(0xFF13, 0x00); b.write(0xFF14, 0x84); // 1024 -> shadow 512 at trigger
  assert.strictEqual(b.active(0), true);
  assert.strictEqual(b.ch[0].sweepShadow, 512);
  b.tick(3 * 8192); // first sweep clock: shadow 512-256=256; second calc 128
  assert.strictEqual(b.ch[0].sweepShadow, 256);
  assert.strictEqual(b.ch[0].freq, 256);
  assert.strictEqual(b.ch[0].sweepNegateUsed, true);
  const c = mk();
  c.write(0xFF10, 0x01); // period0 add shift1: reload value is 8
  c.write(0xFF11, 0x80); c.write(0xFF12, 0xF0);
  c.write(0xFF13, 0x00); c.write(0xFF14, 0x84);
  assert.strictEqual(c.ch[0].sweepShadow, 1536);
  c.tick(3 * 8192); // first sweep clock decrements reload 8 -> 7
  assert.strictEqual(c.ch[0].sweepTimer, 7);
  assert.strictEqual(c.ch[0].freq, 1024);
  c.tick(7 * 32768); // after eight sweep clocks 1536+768 overflows
  assert.strictEqual(c.active(0), false);
});

test('wave channel: RAM, sample levels, timer and length', () => {
  const a = mk();
  a.write(0xFF30, 0xAB); a.write(0xFF31, 0xCD);
  assert.strictEqual(a.read(0xFF30), 0xAB);
  a.write(0xFF1A, 0x80); // DAC on
  a.write(0xFF1B, 0xFF); // length 1
  a.write(0xFF1C, 0x20); // 100%
  a.write(0xFF1D, 0x00); a.write(0xFF1E, 0xC4); // freq 1024, trigger, length on
  assert.strictEqual(a.channelOutput(2), 0xA);
  a.tick(2047); assert.strictEqual(a.channelOutput(2), 0xA);
  a.tick(1); assert.strictEqual(a.channelOutput(2), 0xB);
  a.write(0xFF1C, 0x40); assert.strictEqual(a.channelOutput(2), 0xB >> 1);
  a.write(0xFF1C, 0x60); assert.strictEqual(a.channelOutput(2), 0xB >> 2);
  a.write(0xFF1C, 0x00); assert.strictEqual(a.channelOutput(2), 0);
  a.write(0xFF1C, 0x20);
  a.tick(8192); assert.strictEqual(a.active(2), false);
});

test('noise: 15/7-bit LFSR, timer periods and volume', () => {
  const a = mk();
  a.write(0xFF21, 0xF0); // DAC, vol15, no env
  a.write(0xFF22, 0x00); // div 8 << 0
  a.write(0xFF23, 0x80);
  assert.strictEqual(a.ch[3].lfsr, 0x7FFF);
  assert.strictEqual(a.channelOutput(3), 0);
  a.tick(8); assert.strictEqual(a.ch[3].lfsr, 0x3FFF);
  a.tick(8 * 14); // 15 clocks flush the low run of ones
  assert.strictEqual(a.ch[3].lfsr, 0x4000);
  assert.strictEqual(a.channelOutput(3), 15);
  // 7-bit mode: feedback = bit0 XOR bit6, copied into bit14 and bit6.
  const b = mk();
  b.write(0xFF21, 0xF0); b.write(0xFF22, 0x48); // width 7-bit, shift 4, div0
  b.write(0xFF23, 0x80);
  let ref = 0x7FFF;
  const clocks = [];
  for (let i = 0; i < 80; i++) {
    const x = (ref & 1) ^ ((ref >> 6) & 1);
    ref = (ref >> 1) | (x << 14);
    ref = (ref & ~(1 << 6)) | (x << 6);
    clocks.push(ref);
  }
  b.tick(128); // 8 << 4 = 128 T per clock
  assert.strictEqual(b.ch[3].lfsr, clocks[0]);
  assert.strictEqual(b.ch[3].lfsr, 0x3FBF);
  b.tick(128 * 79); assert.strictEqual(b.ch[3].lfsr, clocks[79]);
  // shift 3 -> 8 << 3 = 64 T per clock
  const c = mk(); c.write(0xFF21, 0xF0); c.write(0xFF22, 0x30); c.write(0xFF23, 0x80);
  c.tick(64); assert.strictEqual(c.ch[3].lfsr, 0x3FFF);
});

test('frame sequencer: envelope only on step 7', () => {
  const a = mk();
  a.write(0xFF21, 0xF1); // vol15, down, envPeriod1, DAC on
  a.write(0xFF22, 0); a.write(0xFF23, 0x80);
  const seen = [];
  for (let i = 0; i < 8; i++) { a.tick(8192); seen.push(a.ch[3].volume); }
  assert.deepStrictEqual(seen, [15, 15, 15, 15, 15, 15, 15, 14]);
  a.tick(8192); assert.strictEqual(a.ch[3].volume, 14);
});

test('mixer: channel pan and master volume', () => {
  const a = mk();
  a.write(0xFF11, 0x80); a.write(0xFF12, 0xF0); a.write(0xFF13, 0); a.write(0xFF14, 0x84);
  a.tick(10); // still position 0 (high)
  a.write(0xFF25, 0x10); a.write(0xFF24, 0x77); // ch1 left only
  a.prevX = 0; a.hp = 0;
  assert(Math.abs(a.mix() - 0.3125) < 1e-9);
  a.write(0xFF25, 0x01); a.prevX = 0; a.hp = 0; // ch1 right only
  assert(Math.abs(a.mix() - 0.3125) < 1e-9);
  a.write(0xFF25, 0x11); a.prevX = 0; a.hp = 0; // both
  assert(Math.abs(a.mix() - 0.625) < 1e-9);
  a.write(0xFF24, 0x00); a.prevX = 0; a.hp = 0; // master code 0 -> /8
  assert(Math.abs(a.mix() - 0.625 / 8) < 1e-9);
  a.write(0xFF25, 0x00); a.prevX = 0; a.hp = 0; // unrouted
  assert.strictEqual(a.mix(), 0);
});

test('audio queue: 48 kHz and 44.1 kHz produce expected counts, bounded audible signal', () => {
  const a = mk(48000);
  a.write(0xFF11, 0x80); a.write(0xFF12, 0xF3); a.write(0xFF13, 0x00); a.write(0xFF14, 0x84);
  a.write(0xFF24, 0x77); a.write(0xFF25, 0x11);
  a.tick(400000);
  const s = a.drainSamples();
  assert.strictEqual(s.length, 4577, `samples=${s.length}`); // floor(400000*48000/4194304)
  assert(s.every(v => v >= -1 && v <= 1));
  assert(s.some(v => v > 0.05));
  // 1024 frequency -> 128 Hz square: expect ~12.8 positive edges in this 0.095 s window.
  let rise = 0, prev = false;
  for (let i = 0; i < s.length; i++) { const h = s[i] > 0.02; if (h && !prev) rise++; prev = h; }
  assert(rise >= 10 && rise <= 16, `rise=${rise}`);
  assert.strictEqual(a.drainSamples().length, 0);
  const b = mk(44100);
  b.write(0xFF11, 0x80); b.write(0xFF12, 0xF0); b.write(0xFF13, 0); b.write(0xFF14, 0x84);
  b.tick(4194304);
  const s2 = b.drainSamples();
  assert.strictEqual(s2.length, 44100, `s2=${s2.length}`);
  assert(s2.some(v => Math.abs(v) > 0.1));
});

test('all four channels sum into mixed output', () => {
  const a = mk();
  a.write(0xFF11, 0x80); a.write(0xFF12, 0xF0); a.write(0xFF13, 0); a.write(0xFF14, 0x84);
  a.write(0xFF16, 0x80); a.write(0xFF17, 0xF0); a.write(0xFF18, 0); a.write(0xFF19, 0x84);
  a.write(0xFF30, 0xFF); a.write(0xFF31, 0xFF);
  a.write(0xFF1A, 0x80); a.write(0xFF1C, 0x20); a.write(0xFF1D, 0); a.write(0xFF1E, 0x84);
  a.write(0xFF21, 0xF0); a.write(0xFF22, 0); a.write(0xFF23, 0x80);
  a.write(0xFF25, 0xFF); a.write(0xFF24, 0x77);
  a.tick(16);
  const parts = [0,1,2,3].map(i => a.channelOutput(i));
  assert(parts[0] > 0); assert(parts[1] > 0); assert(parts[2] > 0);
  a.prevX = 0; a.hp = 0;
  const got = a.mix();
  assert.ok(Number.isFinite(got));
  const total = parts.reduce((s, v) => s + v, 0);
  const expect = Math.max(-1, Math.min(1, total / 60 * 8 / 8 * 2.5));
  assert(Math.abs(got - expect) < 1e-9);
  // Now enable noise: initial LFSR all ones is low, after 15 clocks its output is high.
  a.tick(15 * 8);
  const parts2 = [0,1,2,3].map(i => a.channelOutput(i));
  assert(parts2[3] > 0);
});

let failed = 0;
for (const [ok, name, err] of T) {
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}` + (ok ? '' : `\n      ${err.message}`));
  if (!ok) failed++;
}
console.log(`\nAPU TEST SUITE: ${T.length} tests, ${failed} failed`);
process.exit(failed ? 1 : 0);
