'use strict';
/* DIAG-01 — asset generator + self-test cartridge assembler pipeline.
 * Outputs:
 *   generated/diag_gfx.inc  (font tiles, pass/fail screens)
 *   build/DIAG-01.gb        (32 KiB MBC1 diagnostic cartridge)
 *   web/diag-rom-data.js    (offline base64 copy for the workbench)
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { assembleFile } = require('../tools/sm83asm.js');

const ROOT = __dirname;
const OUT_INC = path.join(ROOT, 'generated', 'diag_gfx.inc');
const OUT_ROM = path.join(ROOT, '..', 'build', 'DIAG-01.gb');
const OUT_JS = path.join(ROOT, '..', 'web', 'diag-rom-data.js');

// One 5×7 uppercase face, original geometry consistent with the LUMEN atelier.
const G = {
  ' ': ['.....','.....','.....','.....','.....','.....','.....'],
  'A': ['.###.','#...#','#...#','#####','#...#','#...#','#...#'],
  'B': ['####.','#...#','#...#','####.','#...#','#...#','####.'],
  'C': ['.####','#....','#....','#....','#....','#....','.####'],
  'D': ['####.','#...#','#...#','#...#','#...#','#...#','####.'],
  'E': ['#####','#....','#....','####.','#....','#....','#####'],
  'F': ['#####','#....','#....','####.','#....','#....','#....'],
  'G': ['.####','#....','#....','#.###','#...#','#...#','.###.'],
  'H': ['#...#','#...#','#...#','#####','#...#','#...#','#...#'],
  'I': ['#####','..#..','..#..','..#..','..#..','..#..','#####'],
  'J': ['..###','...#.','...#.','...#.','...#.','#..#.','.##..'],
  'K': ['#...#','#..#.','#.#..','##...','#.#..','#..#.','#...#'],
  'L': ['#....','#....','#....','#....','#....','#....','#####'],
  'M': ['#...#','##.##','#.#.#','#.#.#','#...#','#...#','#...#'],
  'N': ['#...#','##..#','#.#.#','#..##','#...#','#...#','#...#'],
  'O': ['.###.','#...#','#...#','#...#','#...#','#...#','.###.'],
  'P': ['####.','#...#','#...#','####.','#....','#....','#....'],
  'Q': ['.###.','#...#','#...#','#...#','#.#.#','#..#.','.##.#'],
  'R': ['####.','#...#','#...#','####.','#.#..','#..#.','#...#'],
  'S': ['.####','#....','#....','.###.','....#','....#','####.'],
  'T': ['#####','..#..','..#..','..#..','..#..','..#..','..#..'],
  'U': ['#...#','#...#','#...#','#...#','#...#','#...#','.###.'],
  'V': ['#...#','#...#','#...#','#...#','#...#','.#.#.','..#..'],
  'W': ['#...#','#...#','#...#','#.#.#','#.#.#','##.##','#...#'],
  'X': ['#...#','#...#','.#.#.','..#..','.#.#.','#...#','#...#'],
  'Y': ['#...#','#...#','.#.#.','..#..','..#..','..#..','..#..'],
  'Z': ['#####','....#','...#.','..#..','.#...','#....','#####'],
  '0': ['.###.','#...#','#..##','#.#.#','##..#','#...#','.###.'],
  '1': ['..#..','.##..','..#..','..#..','..#..','..#..','.###.'],
  '2': ['.###.','#...#','....#','...#.','..#..','.#...','#####'],
  '3': ['####.','....#','....#','.###.','....#','....#','####.'],
  '4': ['...#.','..##.','.#.#.','#..#.','#####','...#.','...#.'],
  '5': ['#####','#....','####.','....#','....#','#...#','.###.'],
  '6': ['.###.','#....','#....','####.','#...#','#...#','.###.'],
  '7': ['#####','....#','...#.','..#..','.#...','.#...','.#...'],
  '8': ['.###.','#...#','#...#','.###.','#...#','#...#','.###.'],
  '9': ['.###.','#...#','#...#','.####','....#','....#','.###.'],
  '-': ['.....','.....','.....','#####','.....','.....','.....'],
  '/': ['....#','....#','...#.','..#..','.#...','#....','#....'],
  '.': ['.....','.....','.....','.....','.....','.##..','.##..'],
  '+': ['.....','..#..','..#..','#####','..#..','..#..','.....'],
  '?': ['.###.','#...#','....#','...#.','..#..','.....','..#..']
};

function fontTile(ch) {
  const p = new Uint8Array(64); const g = G[ch];
  if (g) for (let r = 0; r < 7; r++) for (let c = 0; c < 5; c++) if (g[r][c] === '#') p[(r + 1) * 8 + c + 1] = 3;
  return p;
}
// 8×8, 2bpp tile packing: interleaved low/high bitplanes per row.
function packTile(p) {
  const out = new Uint8Array(16);
  for (let y = 0; y < 8; y++) {
    let lo = 0, hi = 0;
    for (let x = 0; x < 8; x++) { const v = p[y * 8 + x] & 3; lo |= (v & 1) << (7 - x); hi |= (v >> 1) << (7 - x); }
    out[y * 2] = lo; out[y * 2 + 1] = hi;
  }
  return out;
}

const CHARS = Object.keys(G);
const tileId = new Map([[' ', 0]]);
const tiles = [new Uint8Array(16)];
for (const ch of CHARS) {
  if (ch === ' ') continue;
  tileId.set(ch, tiles.length);
  tiles.push(packTile(fontTile(ch)));
}
if (tiles.length > 256) throw new Error('too many tiles');

const CHECKS = [
  'ROM HEADER', 'CPU ALU+DAA', 'STACK/16BIT', 'WRAM+HRAM', 'VRAM R/W',
  'PPU LY/LCDC', 'TIMER TIMA', 'TIMER IRQ', 'MBC1 SRAM'
];
function screen(pass) {
  const m = new Uint8Array(32 * 32);
  function put(text, x, y) {
    for (let i = 0; i < text.length; i++) {
      const ch = text[i]; if (!tileId.has(ch)) throw new Error('missing screen glyph ' + JSON.stringify(ch));
      m[y * 32 + x + i] = tileId.get(ch);
    }
  }
  const center = (text, y) => put(text, Math.floor((20 - text.length) / 2), y);
  put('DIAG-01 / PHOSPHOR-8', 0, 1);
  put('--------------------', 0, 2);
  center('SM83 SELFTEST', 4);
  center('ON-CARTRIDGE', 5);
  CHECKS.forEach((label, i) => {
    const y = 7 + i;
    put(label, 1, y);
    const dots = '.'.repeat(14 - 1 - label.length);
    put(dots, 1 + label.length, y);
    put(pass ? 'OK' : '??', 15, y);
  });
  center(pass ? 'ALL 9 CHECKS PASS' : 'ONE OR MORE FAILED', 17);
  return m;
}
const mapPass = screen(true), mapFail = screen(false);

function bytes(arr) { return Array.from(arr, v => '$' + v.toString(16).toUpperCase().padStart(2, '0')).join(','); }
function chunkLines(arr, per = 16) {
  const out = [];
  for (let i = 0; i < arr.length; i += per) out.push(bytes(arr.subarray(i, i + per)));
  return out.join('\n  .db ');
}
const tileBytes = Buffer.concat(tiles.map(t => Buffer.from(t)));
let inc = '; generated by game/diag.cjs — do not edit\n';
inc += `.equ DIAG_TILES_BYTES, ${tileBytes.length}\n`;
inc += 'diag_tiles:\n  .db ' + chunkLines(tileBytes) + '\n';
inc += 'diag_map_pass:\n  .db ' + chunkLines(mapPass) + '\n';
inc += 'diag_map_fail:\n  .db ' + chunkLines(mapFail) + '\n';
fs.mkdirSync(path.dirname(OUT_INC), { recursive: true });
fs.writeFileSync(OUT_INC, inc);

const res = assembleFile(path.join(ROOT, 'diag.asm'), { size: 32768 });
const rom = res.rom;
// Standard DMG boot logo + header, with MBC1 + 8 KiB SRAM declared for check 09.
const logo = Uint8Array.from([
  0xCE,0xED,0x66,0x66,0xCC,0x0D,0x00,0x0B,0x03,0x73,0x00,0x83,0x00,0x0C,0x00,0x0D,
  0x00,0x08,0x11,0x1F,0x88,0x89,0x00,0x0E,0xDC,0xCC,0x6E,0xE6,0xDD,0xDD,0xD9,0x99,
  0xBB,0xBB,0x67,0x63,0x6E,0x0E,0xEC,0xCC,0xDD,0xDC,0x99,0x9F,0xBB,0xB9,0x33,0x3E
]);
rom.set(logo, 0x104);
rom.fill(0, 0x134, 0x144); rom.set(Buffer.from('DIAG-01', 'ascii'), 0x134);
rom[0x144] = 0x50; rom[0x145] = 0x48; // maker "PH"
rom[0x146] = 0x00; rom[0x147] = 0x03; rom[0x148] = 0x00; rom[0x149] = 0x02;
rom[0x14A] = 0x01; rom[0x14B] = 0x33; rom[0x14C] = 0x00;
let hc = 0; for (let i = 0x134; i <= 0x14C; i++) hc = (hc - rom[i] - 1) & 0xFF; rom[0x14D] = hc;
let gc = 0; for (let i = 0; i < rom.length; i++) if (i !== 0x14E && i !== 0x14F) gc = (gc + rom[i]) & 0xFFFF;
rom[0x14E] = gc >> 8; rom[0x14F] = gc & 0xFF;
fs.mkdirSync(path.dirname(OUT_ROM), { recursive: true });
fs.writeFileSync(OUT_ROM, rom);
fs.writeFileSync(OUT_JS,
  '// Generated by game/diag.cjs — DIAG-01 hardware self-test cartridge\n' +
  'window.DIAG_ROM_BASE64 = ' + JSON.stringify(Buffer.from(rom).toString('base64')) + ';\n' +
  'window.DIAG_BUILD = ' + JSON.stringify({ title: 'DIAG-01', bytes: rom.length, codeBytes: res.max, tiles: tiles.length, sha256: crypto.createHash('sha256').update(rom).digest('hex') }) + ';\n');
console.log(`DIAG-01 assembled: ${res.max} code bytes, ${tiles.length} tiles, ROM ${rom.length} B, header $${hc.toString(16)}, SHA-256 ${crypto.createHash('sha256').update(rom).digest('hex')}`);
