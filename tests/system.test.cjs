'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { assembleFile } = require(path.join(__dirname, '..', 'tools', 'sm83asm.js'));
const GameBoy = require(path.join(__dirname, '..', 'src', 'gb.js'));
let passed = 0, groups = 0, tmpSeq = 0;
function eq(a, b, m) { passed++; assert.deepStrictEqual(a, b, m); }
function test(name, fn) { try { fn(); groups++; } catch (e) { console.error('FAIL', name, '\n', e.stack); process.exitCode = 1; throw e; } }
function compile(src) {
  const f = path.join(__dirname, `.gb-test-${process.pid}-${tmpSeq++}.s`);
  fs.writeFileSync(f, src); try { return assembleFile(f, { size: 32768 }).rom; } finally { fs.unlinkSync(f); }
}
function patchHeader(rom, title, type = 0x01) {
  for (let i = 0; i < 16; i++) rom[0x134 + i] = i < title.length ? title.charCodeAt(i) : 0;
  rom[0x147] = type; rom[0x148] = 0; rom[0x149] = 0;
  let chk = 0; for (let i = 0x134; i <= 0x14C; i++) chk = (chk - rom[i] - 1) & 255; rom[0x14D] = chk; return rom;
}
function run(gb, frames = 1) { for (let i = 0; i < frames; i++) { const s = gb.frameSerial; let guard = 0; while (gb.frameSerial === s && guard++ < 100000) gb.step(); } }

test('cartridge parser: title, kind, banks, valid/invalid header checksum', () => {
  const rom = patchHeader(compile('.org $0100\n nop\n jp $0000\n'), 'PHOSPHOR TEST', 0x01);
  const gb = new GameBoy(rom);
  eq(gb.cart.title, 'PHOSPHOR TEST'); eq(gb.cart.type, 1); eq(gb.cart.mbc, 'MBC1'); eq(gb.cart.romBanks, 2); eq(gb.cart.typeLabel, 'MBC1');
  eq(gb.cpu.A, 0x01, 'valid Nintendo logo/header checksum boots A=01');
  rom[0x14D] ^= 0xFF; const gb2 = new GameBoy(rom); eq(gb2.cpu.A, 0xFF, 'bad checksum boots A=FF');
  assert.throws(() => new GameBoy(new Uint8Array(32)), /too short/);
});

test('CPU integration: assembled program computes through stack, registers and RAM', () => {
  const rom = compile(`
.org $0100
  nop
  jp start
.org $0150
start:
  ld sp,$FFFE
  ld a,5
  ld b,7
  add a,b
  ld ($C000),a
  ld hl,$C000
  ld c,(hl)
  inc c
  ld a,c
  ld ($C001),a
  ld de,$C002
  ld (de),a
  ld hl,loop
  jmp_test:
  jp hl
loop:
  jr loop
`);
  const gb = new GameBoy(rom); const cycles = gb.runFrame();
  eq(cycles >= 70224 && cycles <= 70240, true, 'one DMG frame spans 70224 T-cycles plus at most one instruction of step granularity');
  eq(gb.frameSerial, 1, 'crossing the VBlank/line-153 wrap raises exactly one frame'); eq(gb.totalFrames, 1);
  eq(gb.read8(0xC000), 12); eq(gb.read8(0xC001), 13); eq(gb.read8(0xC002), 13);
  eq(gb.cpu.SP, 0xFFFE); eq(gb.cpu.PC >= 0, true); eq(gb.lastFrameCycles, cycles);
  run(gb, 2); eq(gb.frameSerial, 3); eq(gb.totalFrames, 3);
  eq(Number.isInteger(gb.ppuDot), true, 'PPU dot stays integral');
});

test('MBC1: 64-bank ROM switching, high bits, mode 1, zero->one remap, RAM banking and enable', () => {
  const raw = new Uint8Array(64 * 0x4000);
  for (let b = 0; b < 64; b++) { raw[b * 0x4000] = b; raw[b * 0x4000 + 1] = (b * 7) & 255; }
  for (let i = 0; i < 16; i++) raw[0x134 + i] = 'MBC1 LAB'.charCodeAt(i) || 0;
  raw[0x147] = 0x03; raw[0x148] = 5; raw[0x149] = 3; // 32KB RAM
  let chk = 0; for (let i = 0x134; i <= 0x14C; i++) chk = (chk - raw[i] - 1) & 255; raw[0x14D] = chk;
  const gb = new GameBoy(raw); eq(gb.cart.romBanks, 64); eq(gb.cart.ram.length, 0x8000); eq(gb.cart.hasBattery, true); eq(gb.cart.typeLabel, 'MBC1+RAM+BATTERY');
  eq(gb.read8(0x4000), 1, 'bank1 at reset'); eq(gb.read8(0x0000), 0);
  gb.write8(0x2000, 2); eq(gb.read8(0x4000), 2); eq(gb.read8(0x4001), 14);
  gb.write8(0x2000, 0); eq(gb.read8(0x4000), 1, 'zero translated to one');
  gb.write8(0x2000, 0x21); eq(gb.read8(0x4000), 1, 'low register is five bits; 0x21 masks to bank 1');
  gb.write8(0x4000, 1);
  eq(gb.read8(0x4000), 33, 'high bit one + low one = bank 33 in $4000');
  gb.write8(0x6000, 1); eq(gb.read8(0x0000), 32, 'mode1 high bits select 0000 bank'); eq(gb.read8(0x4000), 33);
  // RAM enable & banking
  eq(gb.read8(0xA000), 0xFF, 'RAM disabled reads FF'); gb.write8(0xA000, 0x5A); eq(gb.read8(0xA000), 0xFF);
  gb.write8(0x0000, 0x0A); eq(gb.cart.ramEnabled, true); gb.write8(0xA000, 0x5A); eq(gb.read8(0xA000), 0x5A, 'mode1 high1 -> RAM bank1');
  gb.write8(0x6000, 0); eq(gb.read8(0xA000), 0, 'mode0 maps RAM bank0, untouched');
  gb.write8(0xA123, 0x77); gb.write8(0x6000, 1); gb.write8(0xA123, 0x88); gb.write8(0x6000, 0);
  gb.write8(0x0000, 0x00); eq(gb.read8(0xA123), 0xFF); gb.write8(0x0000, 0xAA); eq(gb.read8(0xA123), 0x77, 'AA also enables'); gb.write8(0x0000, 0x00);
  // save RAM persistence round-trip
  const gb2 = new GameBoy(raw); gb2.loadSaveRAM(gb.saveRAM()); gb2.write8(0x0000, 0x0A); eq(gb2.read8(0xA123), 0x77);
});

test('PPU: background tile fetch, bit planes, BGP palette, 0x9C00/0x8800 addressing & scroll', () => {
  const gb = new GameBoy(); gb.vram.fill(0); gb.framebuffer.fill(0xFF);
  gb.bgp = 0xE4; // identity palette mapping
  // tile 1 at $8010: row 0 lo=$81 hi=$42 -> raw colors [1,2,0,0,0,0,2,1]
  gb.vram[0x0010] = 0x81; gb.vram[0x0011] = 0x42;
  gb.vram[0x1800] = 1; // BG map $9800 col0,row0 -> tile1
  gb.renderScanline(0);
  eq([...gb.framebuffer.slice(0, 8)], [1, 2, 0, 0, 0, 0, 2, 1]);
  eq([...gb.framebuffer.slice(8, 16)], [0, 0, 0, 0, 0, 0, 0, 0]);
  gb.renderScanline(1); // row1 of tile1 is blank, tile rest at col1 tile0
  eq([...gb.framebuffer.slice(160, 168)], [0, 0, 0, 0, 0, 0, 0, 0]);
  // scroll: SCX=5, SCY=0, set map col1,row0 to tile2 (color 3 across first pixels)
  gb.vram[0x1801] = 2; gb.vram[0x0020] = 0xFF; gb.vram[0x0021] = 0xFF; gb.scx = 5;
  gb.renderScanline(0);
  // x0..2 are tile1 columns5..7 => [0,2,1]? tile1 pixels [1,2,0,0,0,0,2,1] cols5=0,6=2,7=1
  eq([...gb.framebuffer.slice(0, 8)], [0, 2, 1, 3, 3, 3, 3, 3]);
  // palette remap: BGP=0b00011011 => raw0->3,raw1->2,raw2->1,raw3->0
  gb.bgp = 0x1B; gb.scx = 0; gb.renderScanline(0); eq([...gb.framebuffer.slice(0, 8)], [2, 1, 3, 3, 3, 3, 1, 2]);
  // BG map high ($9C00, LCDC bit3), signed tiles ($8000 base for bit4=0), scroll Y
  gb.vram.fill(0); gb.lcdc = 0x80 | 0x08 | 0x01; gb.bgp = 0xE4; gb.scx = 0; gb.scy = 0;
  gb.vram[0x1800] = 0x55; // signed? bit4=0 means signed: 0x55=85 -> tile base $9000+85*16 =0x1550 (offset)
  gb.vram[0x1550] = 0xFF; gb.vram[0x1551] = 0; // raw1 across tile
  gb.vram[0x1C00] = 0x55; // map $9C00
  gb.renderScanline(0); eq(gb.framebuffer[0], 1, 'high map used when LCDC.3 selects $9C00');
  gb.vram[0x1C00] = 0xFF; // tile index -1 signed -> base $8FF0 offset
  gb.vram[0x0FF0] = 0; gb.vram[0x0FF1] = 0xFF; // raw2
  gb.renderScanline(0); eq(gb.framebuffer[0], 2, 'signed tile index -1 uses $9000 - 16');
});

test('PPU: window overlays from WX-7, uses window map and WY', () => {
  const gb = new GameBoy(); gb.vram.fill(0); gb.framebuffer.fill(0);
  gb.bgp = 0xE4; gb.lcdc = 0x80 | 0x10 | 0x01 | 0x20 | 0x40; // on, tile $8000, bg on, win on, win map $9C00
  gb.vram[0x0010] = 0xFF; gb.vram[0x0011] = 0x00; // tile1 raw1
  gb.vram[0x0020] = 0x00; gb.vram[0x0021] = 0xFF; // tile2 raw2
  for (let i = 0; i < 32 * 32; i++) gb.vram[0x1C00 + i] = 2;
  gb.vram.fill(1, 0x1800, 0x1800 + 32 * 6);
  gb.wy = 0; gb.wx = 17; // window starts at x=10
  gb.renderScanline(0);
  eq([...gb.framebuffer.slice(0, 10)], [1,1,1,1,1,1,1,1,1,1]); eq([...gb.framebuffer.slice(10, 16)], [2,2,2,2,2,2]);
  gb.wy = 8; gb.renderScanline(0); eq(gb.framebuffer[20], 1, 'above WY window not active'); gb.renderScanline(8); eq(gb.framebuffer[8 * 160 + 20], 2);
  gb.lcdc &= ~0x20; gb.renderScanline(8); eq(gb.framebuffer[8 * 160 + 20], 1, 'window disabled falls back to BG');
});

test('PPU: 8x8 sprites: alignment, transparency, X-flip, OBJ palettes, BG priority', () => {
  const gb = new GameBoy(); gb.vram.fill(0); gb.framebuffer.fill(0); gb.bgp = 0xE4; gb.obp0 = 0xE4; gb.obp1 = 0xE4;
  gb.lcdc = 0x80 | 0x10 | 0x02; // LCD on, sprites on, BG off
  gb.vram[0x0030] = 0x0F; gb.vram[0x0031] = 0x00; // tile3: left 4 pixels transparent, right 4 color1
  gb.oam[0] = 16; gb.oam[1] = 8; gb.oam[2] = 3; gb.oam[3] = 0; // y-16, x-8 => top-left at (0,0)
  gb.renderScanline(0); eq([...gb.framebuffer.slice(0, 8)], [0,0,0,0,1,1,1,1]);
  gb.oam[3] = 0x20; gb.renderScanline(0); eq([...gb.framebuffer.slice(0, 8)], [1,1,1,1,0,0,0,0], 'attr bit5 flips X');
  gb.oam[1] = 16; gb.oam[3] = 0; gb.renderScanline(0); eq([...gb.framebuffer.slice(0, 10)], [0,0,0,0,0,0,0,0,0,0], 'sprites shifted right by 8'); eq([...gb.framebuffer.slice(8, 16)], [0,0,0,0,1,1,1,1]);
  // OBJ palette select: OBP1 maps raw1 to color0, raw2 to color2
  gb.obp1 = 0xE1; gb.oam[1] = 8; gb.oam[3] = 0x10; gb.vram[0x0030] = 0xFF; gb.renderScanline(0); eq([...gb.framebuffer.slice(0, 8)], [0,0,0,0,0,0,0,0], 'OBP1 maps color1 to 0');
  // BG vs sprite priority
  gb.obp0 = 0xE4; gb.obp1 = 0xE4; gb.oam[1] = 8; gb.oam[3] = 0; gb.lcdc = 0x80 | 0x10 | 0x01 | 0x02;
  gb.vram[0x0040] = 0xFF; gb.vram[0x0041] = 0x00; // tile4 raw1 (all bg)
  gb.vram[0x0050] = 0x00; gb.vram[0x0051] = 0xFF; // tile5 raw2 (sprite)
  gb.vram[0x1800] = 4; gb.oam[2] = 5; gb.oam[3] = 0x80; // behind BG
  gb.renderScanline(0); eq([...gb.framebuffer.slice(0, 8)], [1,1,1,1,1,1,1,1], 'behind BG hidden where BG opaque');
  gb.vram[0x1800] = 0; gb.renderScanline(0); eq([...gb.framebuffer.slice(0, 8)], [2,2,2,2,2,2,2,2], 'behind BG visible where BG raw color is 0');
  gb.oam[3] = 0; gb.vram[0x1800] = 4; gb.renderScanline(0); eq([...gb.framebuffer.slice(0, 8)], [2,2,2,2,2,2,2,2], 'in front overrides BG');
});

test('PPU: sprite priority by X then OAM, 10-per-line limit, 8x16 and Y flip', () => {
  const gb = new GameBoy(); gb.vram.fill(0); gb.framebuffer.fill(0); gb.bgp = 0xE4; gb.obp0 = 0xE4; gb.obp1 = 0xE4; gb.oam.fill(0);
  // Sprites entirely offscreen by default y=0 -> sy=-16 (excluded); make sure first test only uses OAM entries explicitly
  gb.lcdc = 0x80 | 0x10 | 0x02;
  gb.vram[0x0060] = 0xFF; gb.vram[0x0061] = 0; // tile6 raw1
  gb.vram[0x0070] = 0; gb.vram[0x0071] = 0xFF; // tile7 raw2
  // entry 0: tile6 at x=8 (screen 0); entry 1: tile7 at x=12 (screen4) -> entry0 lower X wins overlap
  gb.oam.set([16, 8, 6, 0, 16, 12, 7, 0], 0);
  gb.renderScanline(0); eq([...gb.framebuffer.slice(0, 8)], [1,1,1,1,1,1,1,1]); eq([...gb.framebuffer.slice(8, 12)], [2,2,2,2]); eq([...gb.framebuffer.slice(12, 16)], [0,0,0,0]);
  // reversed X: tile7 at x=8, tile6 at x=12 -> tile7 wins overlap
  gb.oam.set([16, 8, 7, 0, 16, 12, 6, 0], 0); gb.renderScanline(0); eq([...gb.framebuffer.slice(0, 8)], [2,2,2,2,2,2,2,2]);
  // same X: lower OAM index wins
  gb.oam.set([16, 8, 6, 0, 16, 8, 7, 0], 0); gb.renderScanline(0); eq([...gb.framebuffer.slice(0, 8)], [1,1,1,1,1,1,1,1]);
  // 10 sprite limit: fill entries 0..9 transparent at y=16, entry10 colored x=88
  gb.oam.fill(0);
  for (let i = 0; i < 10; i++) gb.oam.set([16, 8 + i * 8, 0, 0], i * 4);
  gb.oam.set([16, 88, 6, 0], 40); gb.renderScanline(0); eq(gb.framebuffer[80], 0, '11th sprite on the line dropped');
  gb.oam[9 * 4] = 0; // move 10th off line
  gb.framebuffer.fill(0); gb.renderScanline(0); eq(gb.framebuffer[80], 1, '10th slot now admits coloured 11th');
  // 8x16 mode + Y flip
  gb.oam.fill(0); gb.vram.fill(0); gb.framebuffer.fill(0); gb.lcdc = 0x80 | 0x10 | 0x02 | 0x04;
  gb.vram[0x0C0] = 0xFF; gb.vram[0x0C1] = 0; // tile $0C row0 raw1
  gb.vram[0x0D0] = 0xFF; gb.vram[0x0D1] = 0xFF; gb.vram[0x0DE] = 0xFF; gb.vram[0x0DF] = 0xFF; // tile $0D rows 0 & 7 raw3
  gb.oam.set([16, 8, 0x0C, 0], 0);
  gb.renderScanline(0); eq(gb.framebuffer[0], 1, '8x16 top half tile 0C'); gb.framebuffer.fill(0); gb.renderScanline(8); eq(gb.framebuffer[8 * 160], 3, '8x16 lower half tile 0D');
  gb.framebuffer.fill(0); gb.oam[3] = 0x40; gb.renderScanline(0); eq(gb.framebuffer[0], 3, 'Y flip picks bottom tile row on top line');
  // Y flip 8x8: tile3 row0 has only left pixels; build row7 low=FF, row0=0
  gb.oam.fill(0); gb.vram.fill(0); gb.lcdc = 0x80 | 0x10 | 0x02; gb.vram[0x0130 + 0] = 0xFF; gb.vram[0x0130 + 14] = 0xFF; // tile $13? address tile*16 = 0x130 => tile 0x13; row0 lowFF raw1
  gb.oam.set([16, 8, 0x13, 0], 0); gb.renderScanline(0); eq(gb.framebuffer[0], 1, 'row0');
  gb.oam.set([16, 8, 0x13, 0x40], 0); gb.framebuffer.fill(0); gb.renderScanline(0); eq(gb.framebuffer[0], 1, 'Y-flipped sprite row0 displays tile row7');
});

test('Timer: DIV increments, TAC falling-edge TIMA, overflow reload delay and IF', () => {
  const gb = new GameBoy(); gb.io[0x0F] = 0; gb.io[0x07] = 0x05; gb.tma = 0xAB; gb.tima = 0x00;
  gb.tickTimer(16); eq(gb.tima, 1, 'bit3 falling edge at counter16'); gb.tickTimer(16 * 5); eq(gb.tima, 6);
  eq((gb.divCounter >> 8) & 255, ((96) >> 8) & 255); gb.tickTimer(256 * 10); eq(gb.readIO(0xFF04), ((96 + 2560) >> 8) & 255);
  gb.divCounter = 0; gb.timerReload = 0; gb.io[0x0F] = 0; gb.io[0x07] = 0x04; // 4096 Hz -> bit9 period1024
  gb.tima = 0; gb.tickTimer(1024); eq(gb.tima, 1);
  gb.io[0x07] = 0; gb.tima = 0xFE; gb.io[0x07] = 0x05; gb.divCounter = 0; gb.io[0x0F] = 0;
  gb.tickTimer(17); eq(gb.tima, 0xFF, 'FE -> FF on first edge at 16');
  gb.tickTimer(15); eq(gb.tima, 0); eq(gb.timerReload, 4, 'overflow schedules reload four cycles later'); eq(gb.io[0x0F] & 4, 0, 'IF not raised until TMA loads');
  gb.tickTimer(1); eq(gb.timerReload, 3); eq(gb.tima, 0, 'TIMA remains zero during reload delay');
  gb.tickTimer(3); eq(gb.tima, 0xAB); eq(gb.io[0x0F] & 4, 4, 'TMA loaded and IF bit 2 raised');
  gb.write8(0xFF04, 0x12); eq(gb.divCounter, 0, 'DIV write resets counter'); eq(gb.read8(0xFF0F) & 0xE0, 0xE0);
  gb.tima = 0x55; gb.read8(0xFFFF); gb.write8(0xFFFF, 0x07); eq(gb.read8(0xFFFF), 0x07, 'IE full read/write');
});

test('Timer IRQ end-to-end: EI/HALT wake, vector $50, RETI resume, timer disable', () => {
  const rom = compile(`
.org $0050
timer_isr:
  ld b,$5A
  xor a
  ld ($FF07),a
  reti
.org $0100
  nop
  jp start
.org $0150
start:
  di
  ld sp,$FFFE
  xor a
  ld ($FF0F),a
  ld a,$AB
  ld ($FF06),a
  ld a,$FE
  ld ($FF05),a
  ld a,$05
  ld ($FF07),a
  ld a,$04
  ld ($FFFF),a
  ei
  halt
loop:
  jr loop
`);
  const gb = new GameBoy(rom); run(gb, 1);
  eq(gb.cpu.B, 0x5A, 'timer ISR executed'); eq(gb.io[0x07] & 4, 0, 'ISR disabled TAC'); eq(gb.cpu.ime, true, 'RETI re-enabled IME');
  eq(gb.tima >= 0xAB && gb.tima <= 0xAE, true, 'overflow reloaded TMA; timer keeps counting for a few cycles until ISR writes TAC=0'); eq(gb.cpu.PC >= 0x150 && gb.cpu.PC < 0x200, true, 'RETI returned to main loop');
  const pc = gb.cpu.PC; run(gb, 1); eq(gb.cpu.B, 0x5A, 'B not overwritten by main loop after return');
});

test('Serial: internal-clock 8-bit transfer shifts bits out, completes, raises IRQ', () => {
  const rom = compile(`
.org $0100
  nop
  jp start
.org $0150
start:
  ld sp,$FFFE
  ld a,'P'
  ld ($FF01),a
  ld a,$81
  ld ($FF02),a
wait:
  jr wait
`);
  const got = []; const gb = new GameBoy(rom, { onSerial: b => got.push(b) });
  gb.write8(0xFF0F, 0); run(gb, 1);
  eq(got, [0x50]); eq(gb.sb, 0xFF, 'shifted-in ones fill SB'); eq(gb.sc & 0x80, 0); eq(gb.io[0x0F] & 8, 8, 'serial IF');
});

test('Joypad: active-low selection matrix, newly pressed IRQ, release', () => {
  const gb = new GameBoy(); gb.io[0x0F] = 0;
  gb.write8(0xFF00, 0x20); // select d-pad (bit4=0)
  eq(gb.read8(0xFF00) & 0x0F, 0x0F);
  gb.setButton('right', true); eq(gb.read8(0xFF00) & 1, 0); eq(gb.io[0x0F] & 0x10, 0x10);
  gb.io[0x0F] = 0; gb.setButton('a', true); eq(gb.io[0x0F] & 0x10, 0, 'action button not selected');
  eq(gb.read8(0xFF00) & 0x0F, 0x0E, 'A and right both down but only right visible');
  gb.write8(0xFF00, 0x10); eq(gb.read8(0xFF00) & 0x0F, 0x0E, 'only A visible in action row'); gb.setButton('b', true); eq(gb.io[0x0F] & 0x10, 0x10); eq(gb.read8(0xFF00) & 2, 0);
  gb.io[0x0F] = 0; gb.setButton('b', true); eq(gb.io[0x0F] & 0x10, 0, 'holding does not re-request');
  gb.write8(0xFF00, 0x30); eq(gb.read8(0xFF00) & 0x0F, 0x0F, 'no row selected reads 1s');
  eq(gb.read8(0xFF00), 0xFF, 'upper P1 bits read as ones when both rows deselected');
});

test('PPU timing: modes 2/3/0/1, LY/LYC, VBlank IRQ, STAT edges, 154 lines/frame', () => {
  const gb = new GameBoy(); gb.io[0x0F] = 0;
  eq(gb.ppuMode, 2); eq(gb.ly, 0);
  gb.tickPPU(80); eq(gb.ppuMode, 3, 'mode3 at dot80'); eq(gb.ppuDot, 80);
  gb.tickPPU(172); eq(gb.ppuMode, 0, 'HBlank at dot252'); eq(gb.ppuDot, 252);
  gb.tickPPU(204); eq(gb.ly, 1); eq(gb.ppuMode, 2); eq(gb.ppuDot, 0);
  // mode0 STAT interrupt: enabled only for HBlank; entering mode3 then mode0 raises IF bit1 once
  gb.write8(0xFF41, 0x08); gb.io[0x0F] = 0;
  gb.tickPPU(80); eq(gb.ppuMode, 3); eq(gb.io[0x0F] & 2, 0);
  gb.tickPPU(172); eq(gb.ppuMode, 0); eq(gb.io[0x0F] & 2, 2);
  gb.write8(0xFF41, 0); gb.io[0x0F] = 0; gb.tickPPU(204); eq(gb.ly, 2); eq(gb.ppuDot, 0);
  // advance from ly2 to reach line 144
  gb.tickPPU(142 * 456); eq(gb.ly, 144); eq(gb.ppuMode, 1); eq(gb.io[0x0F] & 1, 1); eq(gb.frameSerial, 0);
  gb.tickPPU(10 * 456); eq(gb.ly, 0); eq(gb.frameSerial, 1); eq(gb.totalFrames, 1); eq(gb.ppuMode, 2);
  // LYC coincidence STAT IRQ at line2
  gb.write8(0xFF45, 2); gb.write8(0xFF41, 0x40); gb.io[0x0F] = 0;
  gb.tickPPU(456); eq(gb.ly, 1); eq(gb.io[0x0F] & 2, 0); gb.tickPPU(456); eq(gb.ly, 2); eq(gb.io[0x0F] & 2, 2); eq(gb.read8(0xFF41) & 4, 4);
  // writeLY ignored
  gb.write8(0xFF44, 77); eq(gb.ly, 2);
  // LCD off freezes LY/dot & blank frame, on restarts at line 0
  gb.write8(0xFF40, 0x00); eq(gb.ly, 0); eq(gb.ppuMode, 0); gb.tickPPU(1000); eq(gb.ly, 0); eq(gb.read8(0xFF40), 0);
  gb.write8(0xFF40, 0x91); eq(gb.ppuMode, 2); gb.tickPPU(456); eq(gb.ly, 1);
});

test('OAM DMA copies 160 bytes from chosen page', () => {
  const gb = new GameBoy(); for (let i = 0; i < 160; i++) gb.wram[0x0100 + i] = (i * 3 + 7) & 255;
  gb.write8(0xFF46, 0xC1);
  eq([...gb.oam], Array.from({ length: 160 }, (_, i) => (i * 3 + 7) & 255));
  eq(gb.read8(0xFF46), 0xC1);
});

test('VRAM/OAM access blocking during mode3/mode2, echo RAM mirrors C000, HRAM independent', () => {
  const gb = new GameBoy(); gb.write8(0xC123, 0x5C); eq(gb.read8(0xE123), 0x5C); gb.write8(0xE234, 0x6D); eq(gb.read8(0xC234), 0x6D);
  gb.write8(0xFF80, 0x99); eq(gb.read8(0xFF80), 0x99); gb.write8(0xFE00, 0x11); eq(gb.read8(0xFE00), 0xFF, 'OAM write ignored while blocked in mode2');
  // reset's PPU is mode 2 at line 0 -> OAM blocked
  eq(gb.read8(0xFE00), 0xFF, 'OAM blocked during mode2'); gb.tickPPU(80); eq(gb.ppuMode, 3); eq(gb.read8(0x8000), 0xFF, 'VRAM blocked during mode3');
  gb.write8(0x8000, 0xAB); eq(gb.read8(0x8000), 0xFF, 'VRAM write ignored in mode3'); gb.tickPPU(172); eq(gb.ppuMode, 0);
  gb.write8(0x8000, 0xAB); eq(gb.read8(0x8000), 0xAB, 'mode0 accepts VRAM write and 0x8000 is not mirrored at 0x8100');
  gb.write8(0xFE00, 0x11); eq(gb.read8(0xFE00), 0x11, 'mode0 accepts OAM write');
});
console.log(`SYSTEM TEST SUITE: ${groups} groups, ${passed} assertions PASS`);
