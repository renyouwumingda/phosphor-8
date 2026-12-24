/* PHOSPHOR-8 — LUMEN cartridge behaviour tests (pure Node, APU muted for speed) */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const GameBoy = require('../src/gb.js');

const ROM = fs.readFileSync(path.join(__dirname, '../build/LUMEN.gb'));
const A = {
  STATE: 0xC100, PAUSED: 0xC101, INPUT: 0xC102, PREV: 0xC103, NEW: 0xC104,
  FRAME: 0xC105, RNG: 0xC107, PLAYERX: 0xC108, SCORE_LO: 0xC109, SCORE_HI: 0xC10A,
  HIGH_LO: 0xC10B, HIGH_HI: 0xC10C, NIGHT: 0xC10D, GLOW: 0xC10E, TARGET: 0xC10F,
  OIL: 0xC110, COMBO: 0xC111, SPAWN_T: 0xC112, HUD_DIRTY: 0xC113,
  BONUS_LO: 0xC116, BONUS_HI: 0xC117, NEW_BEST: 0xC11C, BLINK_DIRTY: 0xC11D,
  HUD_READY: 0xC11F, FIRE_BASE: 0xC200,
};
const A_BUTTON = 0x10, START = 0x80;

function boot() {
  const gb = new GameBoy(new Uint8Array(ROM), { apu: false });
  pump(gb, 90);
  return gb;
}
// The CPU reaches its VBlank spin loop partway through main_loop, just after
// tick_update. Stopping at a raw frame boundary can sample mid-update, so
// every frame step settles into that idle loop before returning.
const WAIT_LOOP_PCS = new Set([0x16d, 0x16f, 0x171, 0x173, 0x175, 0x177]);
function advance(gb) {
  const start = gb.frameSerial;
  for (let k = 0; k < 8 && gb.frameSerial === start; k++) gb.runFrame(1000000);
  assert.strictEqual(gb.frameSerial, start + 1, 'emulator failed to advance exactly one frame');
  let steps = 0;
  while (!WAIT_LOOP_PCS.has(gb.cpu.PC)) {
    gb.step();
    if (++steps > 100000) throw new Error('CPU did not settle into wait_vblank loop');
  }
}
function pump(gb, n = 1) { while (n-- > 0) advance(gb); }
function rd(gb, a) { return gb.read8(a); }
function score(gb) { return rd(gb, A.SCORE_LO) | (rd(gb, A.SCORE_HI) << 8); }
function high(gb) { return rd(gb, A.HIGH_LO) | (rd(gb, A.HIGH_HI) << 8); }
function bonus(gb) { return rd(gb, A.BONUS_LO) | (rd(gb, A.BONUS_HI) << 8); }
// Wait for a real play tick (V_FRAME advances once per unpaused watch tick).
function tick(gb) {
  const f = rd(gb, A.FRAME);
  for (let i = 0; i < 300; i++) {
    advance(gb);
    if (rd(gb, A.FRAME) !== f) return;
  }
  throw new Error('no play tick: V_FRAME stayed ' + f + ' (state ' + rd(gb, A.STATE) + ')');
}
function pumpUntil(gb, pred, max = 200, label = 'condition') {
  for (let i = 0; i < max; i++) {
    if (pred()) return i;
    advance(gb);
  }
  if (pred()) return max;
  throw new Error('timed out waiting for ' + label);
}
// Boot to the playable watch with START held across exactly one frame.
function enterGame() {
  const gb = boot();
  gb.setButton('start', true);
  advance(gb);
  gb.setButton('start', false);
  tick(gb);
  assert.strictEqual(rd(gb, A.STATE), 1, 'expected state 1 after START');
  return gb;
}
function freezeSpawn(gb) { gb.write8(A.SPAWN_T, 255); }
function setSlot(gb, i, p) {
  const b = A.FIRE_BASE + i * 8;
  const bytes = [p.active === false ? 0 : 1, p.x, p.y, p.type || 0, p.drift == null ? 1 : p.drift,
    p.phase || 0, p.vy || 1, 0];
  for (let j = 0; j < bytes.length; j++) gb.write8(b + j, bytes[j]);
}
function slot(gb, i) {
  const b = A.FIRE_BASE + i * 8;
  return { active: rd(gb, b), x: rd(gb, b + 1), y: rd(gb, b + 2), type: rd(gb, b + 3),
    drift: rd(gb, b + 4), phase: rd(gb, b + 5), vy: rd(gb, b + 6) };
}
function activeSlots(gb) {
  const out = [];
  for (let i = 0; i < 8; i++) { const p = slot(gb, i); if (p.active) out.push({ i, ...p }); }
  return out;
}
function catchOne(gb, type = 0) {
  const px = rd(gb, A.PLAYERX);
  setSlot(gb, 0, { x: px, y: 109, vy: 1, type, drift: 1 });
  tick(gb);
}
function missOne(gb) {
  setSlot(gb, 0, { x: (rd(gb, A.PLAYERX) + 40) % 160, y: 119, vy: 1, type: 0, drift: 1 });
  tick(gb);
}
const T = [];
const test = (name, fn) => { try { fn(); T.push([true, name]); } catch (e) { T.push([false, name, e]); } };

test('ROM is a valid two-bank battery cartridge', () => {
  const gb = boot();
  assert.strictEqual(gb.cart.title, 'LUMEN');
  assert.strictEqual(gb.cart.romBanks, 2);
  assert.strictEqual(gb.cart.type, 3);
  assert.strictEqual(gb.cart.mbc, 'MBC1');
  assert.strictEqual(gb.cart.ramSize, 0x2000);
  assert.strictEqual(gb.cart.hasBattery, true);
  assert.strictEqual(gb.cart.validHeader, true);
  assert.strictEqual(ROM.length, 0x8000);
});

test('boot settles on the animated title screen', () => {
  const gb = boot();
  assert.strictEqual(rd(gb, A.STATE), 0);
  assert.strictEqual(rd(gb, A.HUD_READY), 0);
  assert.strictEqual(rd(gb, A.HUD_DIRTY), 0);
  assert.strictEqual(rd(gb, A.NEW_BEST), 0);
  assert.strictEqual(activeSlots(gb).length, 0);
  // Prompt blinks on title: observe both on and off phases without changing state.
  const seen = new Set(); let dirty = 0;
  for (let i = 0; i < 36; i++) { advance(gb); seen.add(rd(gb, 0xC114)); if (rd(gb, A.BLINK_DIRTY)) dirty++; }
  assert.deepStrictEqual([...seen].sort(), [0, 1]);
  assert(dirty >= 1);
  assert.strictEqual(rd(gb, A.STATE), 0);
});

test('START starts night one with the documented initial state', () => {
  const gb = enterGame();
  assert.strictEqual(rd(gb, A.NIGHT), 1);
  assert.strictEqual(rd(gb, A.TARGET), 10);
  assert.strictEqual(rd(gb, A.GLOW), 0);
  assert.strictEqual(score(gb), 0);
  assert.strictEqual(rd(gb, A.OIL), 3);
  assert.strictEqual(rd(gb, A.PLAYERX), 72);
  assert.strictEqual(rd(gb, A.PAUSED), 0);
  assert.strictEqual(rd(gb, A.COMBO), 0);
  assert.strictEqual(rd(gb, A.NEW_BEST), 0);
  assert(rd(gb, A.SPAWN_T) <= 30 && rd(gb, A.SPAWN_T) >= 20);
});

test('A also starts the run; release does not pause it', () => {
  const gb = boot();
  gb.setButton('a', true); advance(gb); gb.setButton('a', false); tick(gb);
  assert.strictEqual(rd(gb, A.STATE), 1);
  assert.strictEqual(rd(gb, A.PAUSED), 0);
  freezeSpawn(gb); tick(gb);
  assert.strictEqual(rd(gb, A.PAUSED), 0);
});

test('D-pad moves two pixels per tick and clamps at both edges', () => {
  const gb = enterGame(); freezeSpawn(gb);
  gb.setButton('right', true);
  for (let i = 0; i < 35; i++) tick(gb);
  assert.strictEqual(rd(gb, A.PLAYERX), 142);
  tick(gb); assert.strictEqual(rd(gb, A.PLAYERX), 142);
  gb.setButton('right', false); gb.setButton('left', true);
  for (let i = 0; i < 70; i++) tick(gb);
  assert.strictEqual(rd(gb, A.PLAYERX), 2);
  tick(gb); assert.strictEqual(rd(gb, A.PLAYERX), 2);
  gb.setButton('left', false);
});

test('opposing directions cancel; up/down do nothing in play', () => {
  const gb = enterGame(); freezeSpawn(gb);
  const x = rd(gb, A.PLAYERX);
  gb.setButton('left', true); gb.setButton('right', true); tick(gb);
  assert.strictEqual(rd(gb, A.PLAYERX), x);
  gb.setButton('left', false); gb.setButton('right', false);
  gb.setButton('up', true); gb.setButton('down', true); tick(gb);
  assert.strictEqual(rd(gb, A.PLAYERX), x);
  gb.setButton('up', false); gb.setButton('down', false);
});

test('natural spawn emits bounded firefly fields', () => {
  const gb = enterGame();
  const rng0 = rd(gb, A.RNG);
  pumpUntil(gb, () => activeSlots(gb).length > 0, 100, 'first natural spawn');
  const list = activeSlots(gb);
  assert.strictEqual(list.length, 1);
  const p = list[0];
  assert.strictEqual(p.i, 0, 'first free slot is used');
  assert(p.x >= 12 && p.x <= 139);
  assert(p.y >= 1 && p.y <= 2, 'falls by vy on the spawn tick');
  assert([0, 1, 2].includes(p.type));
  assert([0, 1, 2].includes(p.drift));
  assert.strictEqual(p.vy, p.type === 0 ? (p.vy === 1 || p.vy === 2 ? p.vy : -1) : p.type === 1 ? 1 : 2);
  if (p.type === 1) assert(p.drift === 0 || p.drift === 1 || p.drift === 2);
  if (p.type === 2) assert(p.drift <= 2);
  assert.notStrictEqual(rd(gb, A.RNG), rng0, 'RNG advances while spawning');
  assert.strictEqual(rd(gb, A.STATE), 1);
});

test('full particle table does not overwrite live fireflies', () => {
  const gb = enterGame(); freezeSpawn(gb);
  for (let i = 0; i < 8; i++) setSlot(gb, i, { x: 20 + i * 5, y: 20 + i, vy: 1, type: 0, drift: 1 });
  gb.write8(A.SPAWN_T, 1); tick(gb);
  const list = activeSlots(gb);
  assert.strictEqual(list.length, 8);
  for (let i = 0; i < 8; i++) {
    const p = list[i];
    assert.deepStrictEqual([p.i, p.x, p.y, p.type, p.vy], [i, 20 + i * 5, 21 + i, 0, 1]);
  }
  const delay = rd(gb, A.SPAWN_T);
  assert(delay >= 20 && delay <= 61, 'delay reset even when spawn found no slot');
});

test('catch window: overlap catches at row 110, separated spark passes safely', () => {
  const gb = enterGame(); freezeSpawn(gb);
  const px = rd(gb, A.PLAYERX); // 72, window x 73..86
  setSlot(gb, 0, { x: px + 14, y: 109, vy: 1, type: 0, drift: 1 }); // rightmost overlapping token
  tick(gb);
  assert.strictEqual(rd(gb, A.GLOW), 1);
  assert.strictEqual(slot(gb, 0).active, 0);
  // one pixel beyond the window must not be collected
  setSlot(gb, 1, { x: px + 15, y: 109, vy: 1, type: 0, drift: 1 });
  tick(gb);
  assert.strictEqual(rd(gb, A.GLOW), 1);
  assert.strictEqual(slot(gb, 1).active, 1);
  assert.strictEqual(slot(gb, 1).y, 110);
  tick(gb);
  assert.strictEqual(slot(gb, 1).y, 111);
  // just below the catch row is picked up on the next tick
  setSlot(gb, 2, { x: px + 1, y: 109, vy: 1, type: 0, drift: 1 });
  tick(gb);
  assert.strictEqual(rd(gb, A.GLOW), 2);
});

test('spark / moth / ember are worth 1 / 2 / 3 glow and 10 / 20 / 30 base points', () => {
  for (const [type, value] of [[0, 1], [1, 2], [2, 3]]) {
    const gb = enterGame(); freezeSpawn(gb);
    catchOne(gb, type);
    assert.strictEqual(rd(gb, A.GLOW), value, 'glow for type ' + type);
    assert.strictEqual(score(gb), value * 10, 'points for type ' + type);
    assert.strictEqual(rd(gb, A.COMBO), 1);
    assert.strictEqual(rd(gb, A.STATE), 1);
  }
});

test('streak multiplier: every fourth consecutive catch doubles the next streak tier', () => {
  const gb = enterGame(); freezeSpawn(gb);
  const expected = [[1, 10, 10], [2, 10, 20], [3, 10, 30], [4, 20, 50], [5, 20, 70]]; // combo, points, total
  for (const [combo, points, total] of expected) {
    const before = score(gb);
    setSlot(gb, 0, { x: rd(gb, A.PLAYERX), y: 109, vy: 1, type: 0, drift: 1 });
    tick(gb);
    assert.strictEqual(rd(gb, A.COMBO), combo);
    assert.strictEqual(score(gb) - before, points, 'points at combo ' + combo);
    assert.strictEqual(score(gb), total);
    assert.strictEqual(rd(gb, A.GLOW), combo);
    assert.strictEqual(rd(gb, A.STATE), 1);
  }
});

test('every catch sets HUD dirty and the shadow rows commit without stale residue', () => {
  const gb = enterGame(); freezeSpawn(gb);
  pump(gb, 3);
  assert.strictEqual(rd(gb, A.HUD_DIRTY), 0);
  assert.strictEqual(rd(gb, A.HUD_READY), 0);
  catchOne(gb, 0);
  assert(rd(gb, A.HUD_DIRTY) === 1 || rd(gb, A.HUD_READY) === 1, 'HUD update requested');
  pump(gb, 3);
  assert.strictEqual(rd(gb, A.HUD_DIRTY), 0);
  assert.strictEqual(rd(gb, A.HUD_READY), 0);
});

test('miss removes one oil, breaks the streak and removes the firefly at row 120', () => {
  const gb = enterGame(); freezeSpawn(gb);
  catchOne(gb, 1); catchOne(gb, 0); catchOne(gb, 0);
  assert.strictEqual(rd(gb, A.COMBO), 3);
  assert.strictEqual(score(gb), 40); // 20 + 10 + 10
  setSlot(gb, 1, { x: 120, y: 119, vy: 1, type: 0, drift: 1 });
  tick(gb);
  assert.strictEqual(rd(gb, A.OIL), 2);
  assert.strictEqual(rd(gb, A.COMBO), 0);
  assert.strictEqual(slot(gb, 1).active, 0);
  assert.strictEqual(slot(gb, 1).y, 120);
  assert.strictEqual(rd(gb, A.STATE), 1);
  // streak restarts at x1, so the next catch gives only base points again
  catchOne(gb, 0);
  assert.strictEqual(rd(gb, A.COMBO), 1);
  assert.strictEqual(score(gb), 50);
});

test('three misses light-out: state 3, SRAM little-endian best, new-best flag', () => {
  const gb = enterGame(); freezeSpawn(gb);
  catchOne(gb, 2); // score 30, best 30, new-best set
  assert.strictEqual(score(gb), 30);
  assert.strictEqual(high(gb), 30);
  assert.strictEqual(rd(gb, A.NEW_BEST), 1);
  for (const oil of [2, 1]) {
    missOne(gb);
    assert.strictEqual(rd(gb, A.OIL), oil);
    assert.strictEqual(rd(gb, A.STATE), 1);
  }
  missOne(gb);
  assert.strictEqual(rd(gb, A.OIL), 0);
  assert.strictEqual(rd(gb, A.STATE), 3);
  assert.strictEqual(rd(gb, A.PAUSED), 0);
  assert.strictEqual(rd(gb, A.HUD_DIRTY), 0);
  assert.strictEqual(rd(gb, A.HUD_READY), 0);
  assert.strictEqual(activeSlots(gb).length, 0);
  const ram = gb.saveRAM();
  assert.deepStrictEqual([...ram.subarray(0, 4)], [30, 0, 0, 0]);
  // Lights-out card is static: after it is drawn, no late HUD shadow flush may
  // repaint its rows. (Flags above prove nothing is queued at entry.)
  pump(gb, 2);
  const before = Uint8Array.from(gb.framebuffer);
  pump(gb, 4);
  assert.strictEqual(rd(gb, A.STATE), 3);
  assert(Buffer.from(gb.framebuffer).equals(Buffer.from(before)), 'lights-out card changed after being drawn');
});

test('battery best survives power-cycle through a fresh console instance', () => {
  const g1 = enterGame(); freezeSpawn(g1);
  catchOne(g1, 2); catchOne(g1, 1); catchOne(g1, 0); // 30+20+10 = 60
  assert.strictEqual(score(g1), 60);
  missOne(g1); missOne(g1); missOne(g1);
  const ram = Uint8Array.from(g1.saveRAM());
  assert.deepStrictEqual([...ram.subarray(0, 2)], [60, 0]);
  const g2 = new GameBoy(new Uint8Array(ROM), { apu: false });
  assert.strictEqual(high(g2), 0, 'fresh cartridge starts empty');
  g2.loadSaveRAM(ram);
  g2.reset(); pump(g2, 3);
  assert.strictEqual(high(g2), 60);
  assert.strictEqual(rd(g2, A.STATE), 0);
});

test('over card returns to title on START, retaining high score but clearing session', () => {
  const gb = enterGame(); freezeSpawn(gb);
  catchOne(gb, 0); missOne(gb); missOne(gb); missOne(gb);
  assert.strictEqual(rd(gb, A.STATE), 3);
  freezeSpawn(gb);
  gb.setButton('start', true);
  pumpUntil(gb, () => rd(gb, A.STATE) === 0, 30, 'over -> title');
  gb.setButton('start', false); pump(gb, 2);
  assert.strictEqual(rd(gb, A.STATE), 0);
  assert.strictEqual(rd(gb, A.NEW_BEST), 0);
  assert.strictEqual(high(gb), 10);
  assert.strictEqual(rd(gb, A.HUD_READY), 0);
  assert.strictEqual(rd(gb, A.HUD_DIRTY), 0);
  assert.strictEqual(activeSlots(gb).length, 0);
  // Restart with A and verify a new run starts from zero while the best remains.
  gb.setButton('a', true); advance(gb); gb.setButton('a', false); tick(gb);
  assert.strictEqual(rd(gb, A.STATE), 1);
  assert.strictEqual(rd(gb, A.SCORE_LO), 0); assert.strictEqual(rd(gb, A.SCORE_HI), 0);
  assert.strictEqual(rd(gb, A.NIGHT), 1);
  assert.strictEqual(rd(gb, A.OIL), 3);
  assert.strictEqual(high(gb), 10);
  freezeSpawn(gb);
  catchOne(gb, 0); // ties the old best, not a new record
  assert.strictEqual(rd(gb, A.NEW_BEST), 0);
  assert.strictEqual(high(gb), 10);
  catchOne(gb, 0); // 20 beats it
  assert.strictEqual(rd(gb, A.NEW_BEST), 1);
  assert.strictEqual(high(gb), 20);
});

test('START pauses: particles, spawn clock and player freeze; START again resumes', () => {
  const gb = enterGame(); freezeSpawn(gb);
  setSlot(gb, 3, { x: 100, y: 50, vy: 1, type: 0, drift: 1 });
  pump(gb, 2); tick(gb);
  const frame0 = rd(gb, A.FRAME), px = rd(gb, A.PLAYERX), spawn0 = rd(gb, A.SPAWN_T);
  gb.setButton('start', true);
  pumpUntil(gb, () => rd(gb, A.PAUSED) === 1, 10, 'pause');
  assert.strictEqual(rd(gb, A.PAUSED), 1);
  assert.strictEqual(rd(gb, A.HUD_DIRTY), 1, 'pause/resume prompt requests HUD redraw');
  gb.setButton('start', false); pump(gb, 2);
  assert.strictEqual(rd(gb, A.PAUSED), 1);
  // While paused, a held direction and real frames pass but nothing simulates.
  const y0 = slot(gb, 3).y;
  gb.setButton('right', true); pump(gb, 12); gb.setButton('right', false); pump(gb, 2);
  assert.strictEqual(rd(gb, A.FRAME), frame0);
  assert.strictEqual(rd(gb, A.PLAYERX), px);
  assert.strictEqual(slot(gb, 3).y, y0);
  assert.strictEqual(rd(gb, A.SPAWN_T), spawn0);
  assert.strictEqual(rd(gb, A.STATE), 1);
  // Resume; the resume tick itself does not move the player yet.
  gb.setButton('start', true);
  pumpUntil(gb, () => rd(gb, A.PAUSED) === 0, 10, 'resume');
  assert.strictEqual(rd(gb, A.PLAYERX), px);
  gb.setButton('start', false); tick(gb);
  assert.strictEqual(rd(gb, A.FRAME), (frame0 + 1) & 0xFF);
  assert.strictEqual(slot(gb, 3).y, y0 + 1);
  gb.setButton('right', true); tick(gb);
  assert.strictEqual(rd(gb, A.PLAYERX), px + 2);
  gb.setButton('right', false);
});

test('exact target glows clear with bonus = night*100 + remaining oil*50', () => {
  const gb = enterGame(); freezeSpawn(gb);
  // Four embers: 30 + 30 + 30 + (30 base * 2 streak) = 150.
  // Ember glow values are 3 each, so the fourth takes glow from 9 to 12 (over target 10).
  for (let i = 0; i < 4; i++) catchOne(gb, 2);
  assert.strictEqual(rd(gb, A.STATE), 2);
  assert.strictEqual(rd(gb, A.GLOW), 12);
  assert.strictEqual(rd(gb, A.COMBO), 4);
  assert.strictEqual(bonus(gb), 250); // night 1 (100) + 3 unspent oil × 50
  assert.strictEqual(score(gb), 400); // 150 catch points + 250 clear bonus
  assert.strictEqual(high(gb), 400);
  assert.strictEqual(rd(gb, A.OIL), 3, 'oil tops up by one at clear');
  assert.strictEqual(activeSlots(gb).length, 0);
  assert.strictEqual(rd(gb, A.HUD_DIRTY), 0);
  assert.strictEqual(rd(gb, A.HUD_READY), 0);
  pump(gb, 2);
  const before = Uint8Array.from(gb.framebuffer);
  pump(gb, 4);
  assert.strictEqual(rd(gb, A.STATE), 2);
  assert(Buffer.from(gb.framebuffer).equals(Buffer.from(before)), 'night-clear card changed after being drawn');
});

test('exactly reaching target also clears (boundary equality)', () => {
  const gb = enterGame(); freezeSpawn(gb);
  // target 10: three embers = glow 9, then a spark = exactly 10.
  catchOne(gb, 2); catchOne(gb, 2); catchOne(gb, 2);
  assert.strictEqual(rd(gb, A.GLOW), 9); assert.strictEqual(rd(gb, A.STATE), 1);
  catchOne(gb, 0);
  assert.strictEqual(rd(gb, A.GLOW), 10);
  assert.strictEqual(rd(gb, A.STATE), 2);
  // 30+30+30 + (10*2 multiplier at streak 4) = 110; bonus 100+150=250.
  assert.strictEqual(bonus(gb), 250);
  assert.strictEqual(score(gb), 360);
  assert.strictEqual(rd(gb, A.OIL), 3);
});

test('clear screen: A or START advances; next night scales target and keeps score', () => {
  const gb = enterGame(); freezeSpawn(gb);
  for (let i = 0; i < 4; i++) catchOne(gb, 2);
  assert.strictEqual(rd(gb, A.STATE), 2);
  const sc = score(gb);
  gb.setButton('b', true); pump(gb, 3); gb.setButton('b', false); pump(gb, 2);
  assert.strictEqual(rd(gb, A.STATE), 2, 'B must not skip the bonus card');
  gb.setButton('start', true);
  pumpUntil(gb, () => rd(gb, A.STATE) === 1, 20, 'START -> next night');
  gb.setButton('start', false); tick(gb);
  assert.strictEqual(rd(gb, A.NIGHT), 2);
  assert.strictEqual(rd(gb, A.TARGET), 13);
  assert.strictEqual(rd(gb, A.GLOW), 0);
  assert.strictEqual(rd(gb, A.COMBO), 0);
  assert.strictEqual(rd(gb, A.PLAYERX), 72);
  assert.strictEqual(rd(gb, A.OIL), 3);
  assert.strictEqual(score(gb), sc, 'score carries across the watch');
  assert.strictEqual(rd(gb, A.STATE), 1);
  assert.strictEqual(rd(gb, A.PAUSED), 0);
  // New night really is harder and its target is computable playable state.
  freezeSpawn(gb);
  for (let i = 0; i < 7; i++) catchOne(gb, 1); // 14 glow in seven catches (worth 2 each)
  assert.strictEqual(rd(gb, A.STATE), 2);
  assert.strictEqual(rd(gb, A.NIGHT), 2);
  assert.strictEqual(rd(gb, A.TARGET), 13);
  // A also advances the bonus card.
  gb.setButton('a', true);
  pumpUntil(gb, () => rd(gb, A.STATE) === 1, 20, 'A -> next night');
  gb.setButton('a', false); tick(gb);
  assert.strictEqual(rd(gb, A.NIGHT), 3);
  assert.strictEqual(rd(gb, A.TARGET), 16);
});

test('score arithmetic saturates at FFFF instead of wrapping', () => {
  const gb = enterGame(); freezeSpawn(gb);
  gb.write8(A.SCORE_LO, 0xF0); gb.write8(A.SCORE_HI, 0xFF);
  gb.write8(A.HIGH_LO, 0xF0); gb.write8(A.HIGH_HI, 0xFF);
  catchOne(gb, 2); // +30 overflows 16 bits
  assert.strictEqual(score(gb), 0xFFFF);
  assert.strictEqual(high(gb), 0xFFFF);
  assert.strictEqual(rd(gb, A.NEW_BEST), 1);
});

test('acceptance: a committed target-seeking player can clear night one using only D-pad', () => {
  const gb = boot();
  gb.setButton('start', true); advance(gb); gb.setButton('start', false); tick(gb);
  let target = -1;
  for (let f = 0; f < 1200 && rd(gb, A.STATE) === 1; f++) {
    const ps = activeSlots(gb);
    if (!ps.some(p => p.i === target)) {
      ps.sort((a, b) => (120 - a.y) / a.vy - (120 - b.y) / b.vy);
      target = ps.length ? ps[0].i : -1;
    }
    const tp = ps.find(p => p.i === target);
    if (tp) {
      const aim = Math.max(2, Math.min(142, tp.x - 4));
      const px = rd(gb, A.PLAYERX);
      gb.setButton('left', px > aim + 1); gb.setButton('right', px < aim - 1);
    } else { gb.setButton('left', false); gb.setButton('right', false); }
    tick(gb);
  }
  gb.setButton('left', false); gb.setButton('right', false);
  assert.strictEqual(rd(gb, A.STATE), 2, 'bot should clear night 1');
  assert.strictEqual(rd(gb, A.NIGHT), 1);
  assert.strictEqual(rd(gb, A.GLOW) >= rd(gb, A.TARGET), true);
  assert(score(gb) >= 100);
  assert.strictEqual(rd(gb, A.PAUSED), 0);
});

let failed = 0;
for (const [ok, name, err] of T) {
  if (ok) console.log('  ✓ ' + name);
  else { failed++; console.log('  ✗ ' + name); console.log(String(err && err.stack || err).split('\n').map(l => '      ' + l).join('\n')); }
}
console.log(`\n${T.length - failed}/${T.length} game tests passed.`);
process.exitCode = failed ? 1 : 0;
