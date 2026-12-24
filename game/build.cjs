'use strict';
/*
 * LUMEN — asset atelier & ROM assembly pipeline.
 * Everything here is original and generated from code: 5x7 type, marsh scene,
 * logo lettering, sprites, maps, then the SM83 build is patched into a valid
 * 32 KiB battery-backed cartridge.
 */
const fs = require('fs');
const path = require('path');
const { assembleFile } = require('../tools/sm83asm.js');
const audioGen = require('./audio.cjs');

const ROOT = __dirname;
const WIDTH = 160, HEIGHT = 144;
const OUT_INC = path.join(ROOT, 'generated', 'gfx.inc');
const OUT_ROM = path.join(ROOT, '..', 'build', 'LUMEN.gb');
const OUT_JS = path.join(ROOT, '..', 'web', 'rom-data.js');

// ─────────────────────────────────── type ────────────────────────────────────
const GLYPHS = {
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
  ':': ['.....','..#..','..#..','.....','..#..','..#..','.....'],
  '/': ['....#','....#','...#.','..#..','.#...','#....','#....'],
  '*': ['.....','..#..','#.#.#','.###.','#.#.#','..#..','.....'],
  '+': ['.....','..#..','..#..','#####','..#..','..#..','.....'],
  '.': ['.....','.....','.....','.....','.....','.##..','.##..'],
  '!': ['..#..','..#..','..#..','..#..','..#..','.....','..#..'],
  '<': ['...#.','..#..','.#...','#....','.#...','..#..','...#.'],
  '>': ['.#...','..#..','...#.','....#','...#.','..#..','.#...'],
  "'": ['..#..','..#..','.....','.....','.....','.....','.....'],
  ',': ['.....','.....','.....','.....','.##..','.##..','..#..'],
  '=': ['.....','.....','#####','.....','#####','.....','.....']
};

function drawGlyph(px, text, ox, oy, scale, color, gap = 1) {
  let x = ox;
  for (const ch of text) {
    const g = GLYPHS[ch];
    if (!g) throw new Error('No glyph for ' + JSON.stringify(ch));
    if (g) {
      for (let r = 0; r < 7; r++) for (let c = 0; c < 5; c++) {
        if (g[r][c] !== '#') continue;
        for (let sy = 0; sy < scale; sy++) for (let sx = 0; sx < scale; sx++) {
          const xx = x + c * scale + sx, yy = oy + r * scale + sy;
          if (xx >= 0 && xx < WIDTH && yy >= 0 && yy < HEIGHT) px[yy * WIDTH + xx] = color;
        }
      }
    }
    x += 6 * scale * gap;
  }
  return x;
}

// 8x8 font tile: rows 1..7, columns 1..5; index0 is reserved transparent-dark.
function fontTile(ch) {
  const t = new Uint8Array(64);
  const g = GLYPHS[ch];
  if (!g) return t;
  for (let r = 0; r < 7; r++) for (let c = 0; c < 5; c++) if (g[r][c] === '#') t[(r + 1) * 8 + c + 1] = 3;
  return t;
}

// ─────────────────────────────────── tiles ───────────────────────────────────
function packTile(pixels) {
  // pixels: Uint8Array(64) values 0..3 -> 16 bytes 2bpp
  const out = new Uint8Array(16);
  for (let y = 0; y < 8; y++) {
    let lo = 0, hi = 0;
    for (let x = 0; x < 8; x++) {
      const v = pixels[y * 8 + x] & 3;
      lo |= (v & 1) << (7 - x);
      hi |= ((v >> 1) & 1) << (7 - x);
    }
    out[y * 2] = lo; out[y * 2 + 1] = hi;
  }
  return out;
}

const tiles = []; // Uint8Array(64) raw 2bpp pixels
const tileIds = new Map();
const tileKey = p => Buffer.from(p).toString('base64');
function addTile(p, dedupe = true) {
  if (dedupe) {
    const k = tileKey(p);
    if (tileIds.has(k)) return tileIds.get(k);
    const id = tiles.length; tiles.push(Uint8Array.from(p)); tileIds.set(k, id); return id;
  }
  const id = tiles.length; tiles.push(Uint8Array.from(p)); return id;
}
const blank = new Uint8Array(64);
addTile(blank); // always tile 0

// ─────────────────────────────────── sprites ─────────────────────────────────
function asciiSprite(rows) {
  if (rows.length !== 8 || rows.some(r => r.length !== 8)) throw new Error('sprite must be 8x8: ' + JSON.stringify(rows));
  const p = new Uint8Array(64);
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) p[y * 8 + x] = +rows[y][x];
  return p;
}

function radial(seed, radius, tail = 0) {
  const p = new Uint8Array(64);
  const cx = 3.5 + (tail ? 0.5 : 0), cy = 3.2;
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
    const dx = x - cx, dy = y - cy, d = Math.hypot(dx, dy);
    let v = 0;
    if (d <= radius * 0.46) v = 3;
    else if (d <= radius * 0.82) v = 2;
    else if (d <= radius * 1.13) v = (((x + y + seed) & 1) === 0 || d < radius * 0.98) ? 2 : 1;
    p[y * 8 + x] = v;
  }
  return p;
}

const SPARKS = [
  asciiSprite([
    '00000000',
    '00010000',
    '00131000',
    '01333000',
    '00133100',
    '00021000',
    '00001000',
    '00000000'
  ]),
  asciiSprite([
    '00000000',
    '00000000',
    '00123100',
    '00233200',
    '00233200',
    '00123100',
    '00011000',
    '00000000'
  ]),
  asciiSprite([
    '00000000',
    '00100000',
    '00121000',
    '00233210',
    '00133200',
    '00012100',
    '00000000',
    '00000000'
  ])
];
const MOTHS = [
  asciiSprite([
    '20000002',
    '22000222',
    '22322322',
    '00233200',
    '00033000',
    '00022000',
    '00011000',
    '00000000'
  ]),
  asciiSprite([
    '00000000',
    '02000200',
    '02222220',
    '00233200',
    '00033000',
    '00022000',
    '00011000',
    '00000000'
  ])
];
const EMBERS = [
  asciiSprite([
    '00033000',
    '00033000',
    '00333300',
    '33333333',
    '33333333',
    '00333300',
    '00033000',
    '00033000'
  ]),
  asciiSprite([
    '00000000',
    '00300300',
    '00033000',
    '03333330',
    '03333330',
    '00033000',
    '00300300',
    '00000000'
  ])
];

function playerSprite(open) {
  const rows = open ? [
    '0000000000000000',
    '0000000000000000',
    '0000000000355320',
    '0000000003545350',
    '0000000003555350',
    '0000000000355320',
    '0000000000233200',
    '0000000000021000',
    '0000000000021000',
    '0000000000021000',
    '0001100001111100',
    '0012211111111100',
    '0011111111112100',
    '0001222222211000',
    '0000111111100000',
    '0000001111000000'
  ] : [
    '0000000000000000',
    '0000000000000000',
    '0000000000033000',
    '0000000000322300',
    '0000000000322300',
    '0000000000033000',
    '0000000000022000',
    '0000000000021000',
    '0000000000021000',
    '0000000000021000',
    '0001100001111100',
    '0012211111111100',
    '0011111111112100',
    '0001222222211000',
    '0000111111100000',
    '0000001111000000'
  ];
  if (rows.some(r => r.length !== 16)) throw new Error('bad player row');
  const p = new Uint8Array(256);
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) p[y * 16 + x] = +rows[y][x];
  return p;
}

function tilesFromSprite16(p) {
  const out = [];
  for (let by = 0; by < 2; by++) for (let bx = 0; bx < 2; bx++) {
    const q = new Uint8Array(64);
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) q[y * 8 + x] = p[(by * 8 + y) * 16 + bx * 8 + x];
    out.push(q);
  }
  return out;
}

// ─────────────────────────────────── scenery ─────────────────────────────────
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
function bayer(x, y) { return (BAYER[(y & 3) * 4 + (x & 3)] + 0.5) / 16; }
function rngFrom(seed) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 0x100000000; }; }

function baseScene(opts = {}) {
  const px = new Uint8Array(WIDTH * HEIGHT);
  const rnd = rngFrom(0x51f15e);
  // Night-sky haze: ordered-dither gradient rising from the horizon.
  for (let y = 56; y < 112; y++) {
    const density = Math.min(0.58, Math.max(0, (y - 56) / 60) * 0.52);
    for (let x = 0; x < WIDTH; x++) if (bayer(x, y) < density) px[y * WIDTH + x] = 1;
  }
  // Stars — sparse dust, a few cross-shaped beacons.
  for (let i = 0; i < 88; i++) {
    const x = 2 + Math.floor(rnd() * 156), y = 5 + Math.floor(rnd() * 80);
    const v = rnd() < 0.28 ? 3 : (rnd() < 0.72 ? 2 : 1);
    px[y * WIDTH + x] = v;
    if (rnd() < 0.12 && x > 2 && x < 157 && y > 1) {
      px[(y - 1) * WIDTH + x] = Math.max(px[(y - 1) * WIDTH + x], 2);
      px[(y + 1) * WIDTH + x] = 2; px[y * WIDTH + x - 1] = 2; px[y * WIDTH + x + 1] = 2;
    }
  }
  // A soft spillway of starlight in the upper-left.
  for (let i = 0; i < 130; i++) {
    const x = Math.floor(rnd() * 86), y = Math.floor(rnd() * 46);
    if (bayer(x + 1, y + 2) < 0.24) px[y * WIDTH + x] = Math.max(px[y * WIDTH + x], 1);
    if (rnd() < 0.18) px[y * WIDTH + x] = 2;
  }
  // Moon: corona, bright disc, craters, cool shaded limb.
  const mx = 124, my = 26, mr = 11;
  for (let y = my - 22; y <= my + 22; y++) for (let x = mx - 22; x <= mx + 22; x++) {
    if (x < 0 || x >= WIDTH || y < 0 || y >= HEIGHT) continue;
    const d = Math.hypot(x - mx, y - my);
    if (d > mr && d < mr + 8) {
      const t = 1 - (d - mr) / 8;
      if (bayer(x + y, y) < t * 0.5) px[y * WIDTH + x] = 1;
      if (d < mr + 3 && bayer(x, y + 1) < 0.38) px[y * WIDTH + x] = 2;
    }
  }
  for (let y = my - mr; y <= my + mr; y++) for (let x = mx - mr; x <= mx + mr; x++) {
    const dx = x - mx, dy = y - my, d = Math.hypot(dx, dy);
    if (d > mr) continue;
    let v = 3;
    if (dx + dy > 10 && bayer(x, y) < 0.55) v = 2;
    if (d > mr - 1.15 && dx + dy > 3) v = 2;
    px[y * WIDTH + x] = v;
  }
  const craters = [[-4, -4, 2.2], [3, -1, 2.4], [-2, 4, 1.5], [5, -6, 1.1], [-7, 2, 0.9]];
  for (const [dx, dy, rr] of craters) for (let y = Math.floor(my + dy - rr); y <= my + dy + rr; y++) for (let x = Math.floor(mx + dx - rr); x <= mx + dx + rr; x++) {
    if (Math.hypot(x - mx - dx, y - my - dy) <= rr) {
      const rim = Math.hypot(x - mx - dx - 0.6, y - my - dy - 0.5) > rr - 0.8;
      px[y * WIDTH + x] = rim ? 2 : 2;
    }
  }
  for (const [dx, dy, rr] of craters.slice(0, 3)) for (let y = Math.floor(my + dy - rr); y <= my + dy + rr; y++) for (let x = Math.floor(mx + dx - rr); x <= mx + dx + rr; x++) {
    if (Math.hypot(x - mx - dx, y - my - dy) < rr - 0.5) px[y * WIDTH + x] = 2;
  }
  // Thin cloud ribbons lit from behind.
  const wisps = [[86, 21, 20], [108, 30, 25], [66, 36, 16], [138, 15, 14]];
  for (const [sx, sy, len] of wisps) {
    for (let i = 0; i < len; i++) {
      const x = sx + i, y = sy + Math.round(Math.sin(i * 0.4) * 1.2);
      if (x < 0 || x >= WIDTH) continue;
      const gap = (i % 7 === 5) || (i % 11 === 9);
      if (!gap) px[y * WIDTH + x] = (i > 3 && i < len - 3 && bayer(x, y) < 0.62) ? 2 : 1;
      if (!gap && i > 2 && i < len - 3) px[(y + 1) * WIDTH + x] = Math.max(px[(y + 1) * WIDTH + x], 1);
    }
  }
  // Three bands of distant hills and a dark riverbank.
  for (let x = 0; x < WIDTH; x++) {
    const hBack = Math.round(92 + 4.6 * Math.sin(x * 0.043 + 1.1) + 2.1 * Math.sin(x * 0.121 + 0.4));
    for (let y = hBack; y < 111; y++) {
      const t = (y - hBack) / Math.max(1, 110 - hBack);
      if (t < 0.24 || bayer(x, y) < 0.36 + t * 0.62) px[y * WIDTH + x] = 1;
    }
    if (x % 3 !== 0) px[hBack * WIDTH + x] = 1;
    const hFront = Math.round(102 + 2.1 * Math.sin(x * 0.103 + 2.4) + 1.0 * Math.sin(x * 0.27));
    for (let y = hFront; y < 112; y++) px[y * WIDTH + x] = 1;
    if ((x + ((x * 7) & 3)) % 5 !== 0) px[hFront * WIDTH + x] = 2;
    // A few pointed firs along the ridge.
    if ((x * 37 + 13) % 53 < 5) {
      const hh = 3 + ((x * 13) % 5);
      for (let k = 0; k <= hh; k++) px[(hFront - k) * WIDTH + x] = 1;
    }
  }
  // Water: mirror-like night river with ripples.
  for (let y = 112; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const p = (x + y * 3 + Math.floor(Math.sin(y * 0.72 + x * 0.05) * 4) + 200) % 31;
      const q = (x + y * 5 + 100) % 53;
      if (p < 4 + ((y >> 1) % 3)) px[y * WIDTH + x] = 1;
      if (q === 11 || q === 12) px[y * WIDTH + x] = 2;
    }
  }
  // Broken moonlight ladder across the water.
  for (let y = 113; y < HEIGHT; y++) {
    const spread = 2 + Math.floor((y - 112) * 0.25);
    const phase = Math.floor((y - 113) / 2);
    for (let dx = -spread; dx <= spread; dx++) {
      const x = mx + dx;
      if (x < 0 || x >= WIDTH) continue;
      const broken = ((dx + phase * 3 + 100) % 5 === 0) || ((x + y) % 7 === 0);
      if (broken) continue;
      if (Math.abs(dx) <= Math.max(1, spread - 4)) px[y * WIDTH + x] = 3;
      else px[y * WIDTH + x] = 2;
    }
    if (y % 3 !== 0) {
      for (const off of [-spread - 2, spread + 2]) {
        const x = mx + off; if (x >= 0 && x < WIDTH && ((x + y) % 5 !== 1)) px[y * WIDTH + x] = 2;
      }
    }
  }
  // Cattails and reeds, drawn in silhouette with a lit edge.
  const stems = [
    [8, 143, 4, 83, 1, 11], [15, 143, 14, 92, 2, 9], [23, 143, 27, 76, 1, 12], [29, 143, 23, 101, 2, 8],
    [152, 143, 154, 79, 1, 12], [143, 143, 147, 95, 1, 10], [137, 143, 134, 88, 2, 9], [158, 143, 151, 105, 2, 8]
  ];
  const drawLine = (x0, y0, x1, y1, thick, v, dotted) => {
    const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0));
    for (let i = 0; i <= n; i++) {
      const t = i / Math.max(1, n);
      const x = Math.round(x0 + (x1 - x0) * t + Math.sin(t * Math.PI) * 2.2 * Math.sign(x0 - x1));
      const y = Math.round(y0 + (y1 - y0) * t);
      if (dotted && (i % 7 < 3)) continue;
      for (let tx = 0; tx < thick; tx++) if (x + tx >= 0 && x + tx < WIDTH && y >= 0 && y < HEIGHT) px[y * WIDTH + x + tx] = v;
    }
  };
  // Leaves first, so stems can sit over them.
  const leaves = [
    [9, 136, 22, 107, 2], [7, 126, 22, 114, 1], [14, 140, 2, 112, 2], [25, 136, 35, 102, 1],
    [148, 138, 136, 111, 2], [151, 127, 130, 121, 1], [143, 137, 158, 112, 2], [153, 139, 137, 104, 1]
  ];
  for (const [a, b, c, d, th] of leaves) drawLine(a, b, c, d, th, 1, true);
  for (const [x0, y0, x1, y1, th, head] of stems) {
    drawLine(x0, y0, x1, y1, th, 2, false);
    // soft side blade
    drawLine(x1, y1 + 10, x1 - 4, y1 + 1, 1, 1, true);
    const hx = x1, hy = y1;
    for (let yy = -head; yy <= 1; yy++) for (let xx = -2; xx <= 2; xx++) {
      const round = (yy === -head || yy === 1) && Math.abs(xx) > 1;
      if (round) continue;
      const X = hx + xx, Y = hy + yy;
      if (X < 0 || X >= WIDTH || Y < 0 || Y >= HEIGHT) continue;
      let v = xx === -1 ? 2 : 1;
      if (xx === 1 && (yy & 1) === 0) v = 2;
      if (yy === -head + 1 && xx > -1) v = 3;
      px[Y * WIDTH + X] = v;
    }
    if (hy - head - 1 >= 0) px[(hy - head - 1) * WIDTH + hx] = 2;
  }
  if (!opts.hud) {
    // Lily pads and drifting petals for the title/ending frame.
    const pads = [[48, 137, 11, 2], [77, 141, 9, 1], [104, 136, 12, 2], [130, 123, 8, 1], [41, 122, 7, 1]];
    for (const [cx, cy, rx, v] of pads) for (let y = cy - 3; y <= cy + 4; y++) for (let x = cx - rx; x <= cx + rx; x++) {
      if (x < 0 || x >= WIDTH || y < 114 || y >= HEIGHT) continue;
      const d = ((x - cx) / rx) ** 2 + ((y - cy) / 3.1) ** 2;
      if (d <= 1 && !(x > cx + rx * 0.25 && Math.abs(y - cy) <= 1)) px[y * WIDTH + x] = d > 0.74 ? 2 : v;
    }
    for (const [cx, cy] of [[58, 134], [92, 131], [117, 124]]) {
      px[cy * WIDTH + cx] = 3; px[(cy - 1) * WIDTH + cx] = 2; px[(cy + 1) * WIDTH + cx] = 2;
      px[cy * WIDTH + cx - 1] = 2; px[cy * WIDTH + cx + 1] = 2;
    }
  }
  return px;
}

function patchRect(px, x0, y0, x1, y1, v) {
  for (let y = Math.max(0, y0); y <= Math.min(HEIGHT - 1, y1); y++) for (let x = Math.max(0, x0); x <= Math.min(WIDTH - 1, x1); x++) px[y * WIDTH + x] = v;
}

function drawHudBar(px) {
  patchRect(px, 0, 128, 159, 143, 0);
  for (let x = 2; x < 158; x++) {
    if (x === 2 || x === 157) px[128 * WIDTH + x] = 2;
    else if ((x % 6) !== 0) px[128 * WIDTH + x] = 1;
    if ((x % 9) === 0 || (x % 9) === 1) px[130 * WIDTH + x] = 0;
  }
  // tiny corner diamonds
  px[129 * WIDTH + 2] = 2; px[129 * WIDTH + 3] = 1; px[129 * WIDTH + 1] = 1;
  px[129 * WIDTH + 157] = 2; px[129 * WIDTH + 156] = 1; px[129 * WIDTH + 158] = 1;
}

function titleRaster() {
  const px = baseScene();
  // Moonlit state plaque for the prompt (text itself is live-rendered).
  for (let y = 108; y <= 123; y++) for (let x = 27; x <= 132; x++) {
    const edge = y === 108 || y === 123 || x === 27 || x === 132;
    const corner = (y === 108 || y === 123) && (x === 27 || x === 132);
    if (corner) continue;
    px[y * WIDTH + x] = edge ? 1 : 0;
    if ((y === 109 || y === 122) && (x === 30 || x === 31 || x === 128 || x === 129)) px[y * WIDTH + x] = 2;
  }
  // Mask sky behind live subtitle row 9 (72..79) so glyph tiles sit cleanly.
  patchRect(px, 8, 72, 159, 79, 0);
  for (let x = 22; x <= 40; x++) px[71 * WIDTH + x] = 1;
  for (let x = 120; x <= 138; x++) px[71 * WIDTH + x] = 1;
  // Footer band for the small live credit line (row 16).
  patchRect(px, 0, 126, 159, 139, 0);
  for (let x = 0; x < WIDTH; x++) {
    if ((x % 3) !== 0) { px[126 * WIDTH + x] = 1; px[139 * WIDTH + x] = 1; }
    if (x === 0 || x === 159) { px[126 * WIDTH + x] = 2; px[139 * WIDTH + x] = 2; }
  }
  for (let x = 4; x <= 13; x++) { px[132 * WIDTH + x] = 1; }
  for (let x = 146; x <= 155; x++) { px[132 * WIDTH + x] = 1; }
  px[132 * WIDTH + 3] = 2; px[132 * WIDTH + 14] = 2; px[132 * WIDTH + 145] = 2; px[132 * WIDTH + 156] = 2;
  // LUMEN wordmark, scale 4, with a hand-built halo and engraved lower shade.
  const word = 'LUMEN', scale = 4, gap = 4, x0 = 22, y0 = 39;
  const mask = new Uint8Array(WIDTH * HEIGHT);
  let cx = x0;
  for (const ch of word) {
    const g = GLYPHS[ch];
    for (let r = 0; r < 7; r++) for (let c = 0; c < 5; c++) if (g[r][c] === '#') {
      for (let sy = 0; sy < scale; sy++) for (let sx = 0; sx < scale; sx++) {
        const X = cx + c * scale + sx, Y = y0 + r * scale + sy;
        if (X >= 0 && X < WIDTH && Y >= 0 && Y < HEIGHT) mask[Y * WIDTH + X] = 1;
      }
    }
    cx += 6 * gap;
  }
  for (let y = y0 - 4; y < y0 + 32; y++) for (let x = x0 - 5; x < WIDTH; x++) {
    if (x < 0 || y < 0 || y >= HEIGHT || mask[y * WIDTH + x]) continue;
    let near = 99;
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
      const X = x + dx, Y = y + dy;
      if (X >= 0 && X < WIDTH && Y >= 0 && Y < HEIGHT && mask[Y * WIDTH + X]) near = Math.min(near, Math.max(Math.abs(dx), Math.abs(dy)));
    }
    if (near <= 2) px[y * WIDTH + x] = 1;
    else if (near === 3 && ((x + y) & 1) === 0) px[y * WIDTH + x] = 1;
    else if (near === 4 && (x % 3 === 0) && (y % 2 === 0)) px[y * WIDTH + x] = 1;
  }
  for (let y = y0; y < y0 + 28; y++) for (let x = 0; x < WIDTH; x++) {
    if (!mask[y * WIDTH + x]) continue;
    const rowIn = y - y0;
    let v = 3;
    if (rowIn >= 20) v = (((x + rowIn) & 1) === 0) ? 2 : 3;
    if (rowIn >= 25) v = 2;
    px[y * WIDTH + x] = v;
  }
  // Two tiny light motes orbiting the wordmark.
  for (const [x, y] of [[17, 46], [143, 66]]) {
    px[y * WIDTH + x] = 3; px[(y - 1) * WIDTH + x] = 2; px[(y + 1) * WIDTH + x] = 2;
    px[y * WIDTH + x - 1] = 2; px[y * WIDTH + x + 1] = 2;
  }
  return px;
}

function playRaster() {
  const px = baseScene({ hud: true });
  drawHudBar(px);
  return px;
}

function cardRaster(word, scale, yTop) {
  const px = baseScene();
  // Vignette darkening: dim the bottom foreground behind the card.
  for (let y = 0; y < HEIGHT; y++) for (let x = 0; x < WIDTH; x++) if ((x + y) & 1) px[y * WIDTH + x] = 0;
  px.set(baseScene({ hud: false }), 0); // restore full art, then mask card
  // Elegant night card.
  const x0 = 12, x1 = 147, y0 = 34, y1 = 121;
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const border = y === y0 || y === y1 || x === x0 || x === x1;
    const inner = y === y0 + 2 || y === y1 - 2 || x === x0 + 2 || x === x1 - 2;
    if (border) px[y * WIDTH + x] = 2;
    else if (inner) px[y * WIDTH + x] = ((x + y) % 3 === 0) ? 0 : 1;
    else px[y * WIDTH + x] = 0;
  }
  for (const [x, y] of [[x0, y0], [x1, y0], [x0, y1], [x1, y1]]) {
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (Math.abs(dx) + Math.abs(dy) < 2) px[(y + dy) * WIDTH + x + dx] = 3;
  }
  // Header lettering rendered at 2x inside the card.
  const spacing = 6 * scale;
  const total = word.length * spacing - (6 - 5) * scale;
  const ox = Math.round((WIDTH - total) / 2), oy = yTop;
  for (let y = oy; y < oy + 7 * scale; y++) for (let x = ox - 1; x < ox + total + 1; x++) {
    // erase any dither sparks about to be covered
  }
  drawGlyph(px, word, ox, oy, scale, 3, 1);
  // Diagonal hatch in the bottom rows of the big letters for texture.
  for (let y = oy + 5 * scale; y < oy + 7 * scale; y++) for (let x = ox; x < ox + total; x++) {
    const ch = px[y * WIDTH + x];
    if (ch === 3 && ((x + y) & 1) === 0) px[y * WIDTH + x] = 2;
  }
  // Underline flourish.
  const fy = yTop + 7 * scale + 4;
  for (let x = 38; x <= 121; x++) px[fy * WIDTH + x] = (x > 45 && x < 114) ? 1 : ((x % 2 === 0) ? 1 : 0);
  px[fy * WIDTH + 79] = 3; px[(fy - 1) * WIDTH + 79] = 2; px[(fy + 1) * WIDTH + 79] = 2; px[fy * WIDTH + 78] = 2; px[fy * WIDTH + 80] = 2;
  return px;
}

// ─────────────────────────────────── compiler ────────────────────────────────
function rasterToMap(px) {
  const map = new Uint8Array(20 * 18);
  for (let ty = 0; ty < 18; ty++) for (let tx = 0; tx < 20; tx++) {
    const t = new Uint8Array(64);
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) t[y * 8 + x] = px[(ty * 8 + y) * WIDTH + tx * 8 + x];
    map[ty * 20 + tx] = addTile(t, true);
  }
  return map;
}

const rasters = {
  title: titleRaster(),
  play: playRaster(),
  over: cardRaster('LIGHTS OUT', 2, 46),
  clear: cardRaster('NIGHT CLEAR', 2, 46)
};
const maps = {};
// ── Fixed tile block (shared by every screen): blank, font, sprites ─────────
// Per-screen background art is packed separately and loaded alongside this
// block, giving each scene its own 192-tile budget instead of sharing 256.
const fixedTiles = [blank];
const fontLookup = new Uint8Array(128);
for (const ch of Object.keys(GLYPHS)) {
  if (ch === ' ') { fontLookup[32] = 0; continue; }
  fontLookup[ch.charCodeAt(0)] = fixedTiles.length;
  fixedTiles.push(fontTile(ch));
}
function appendSprite(p) { return fixedTiles.push(p) - 1; }
const LAYOUT = {};
LAYOUT.playerA = tilesFromSprite16(playerSprite(false)).map(appendSprite);
LAYOUT.playerB = tilesFromSprite16(playerSprite(true)).map(appendSprite);
LAYOUT.spark = SPARKS.map(appendSprite);
LAYOUT.moth = MOTHS.map(appendSprite);
LAYOUT.ember = EMBERS.map(appendSprite);

const FIXED_COUNT = fixedTiles.length;
const BG_BUDGET = 256 - FIXED_COUNT;
const TILE_COUNT = 256;
if (FIXED_COUNT > 96) throw new Error(`fixed tile block too large: ${FIXED_COUNT}`);

function tileDistance(a, b) {
  let d = 0;
  for (let i = 0; i < 64; i++) d += Math.abs(a[i] - b[i]);
  return d;
}

// Medoid clustering: only when a scene exceeds its tile budget. Every kept
// tile is an original tile from that scene, so no synthetic texture appears.
function clusterTiles(raw, K, name) {
  const N = raw.length;
  const dist = new Uint16Array(N * N);
  for (let i = 0; i < N; i++) for (let j = i + 1; j < N; j++) {
    const d = tileDistance(raw[i], raw[j]);
    dist[i * N + j] = d; dist[j * N + i] = d;
  }
  const sumDist = i => { let s = 0; for (let j = 0; j < N; j++) s += dist[i * N + j]; return s; };
  let first = 0, best = Infinity;
  for (let i = 0; i < N; i++) { const s = sumDist(i); if (s < best) { best = s; first = i; } }
  const med = [first];
  const chosen = new Uint8Array(N); chosen[first] = 1;
  const nearest = new Uint16Array(N);
  for (let i = 0; i < N; i++) nearest[i] = dist[i * N + first];
  while (med.length < K) {
    let pick = -1, far = -1;
    for (let i = 0; i < N; i++) if (!chosen[i] && nearest[i] > far) { far = nearest[i]; pick = i; }
    if (pick < 0) break;
    chosen[pick] = 1; med.push(pick);
    for (let i = 0; i < N; i++) { const d = dist[i * N + pick]; if (d < nearest[i]) nearest[i] = d; }
  }
  const assign = new Uint8Array(N);
  for (let iter = 0; iter < 12; iter++) {
    let changed = 0;
    for (let i = 0; i < N; i++) {
      let bi = 0, bd = Infinity;
      for (let c = 0; c < med.length; c++) { const d = dist[i * N + med[c]]; if (d < bd) { bd = d; bi = c; } }
      if (assign[i] !== bi) { assign[i] = bi; changed++; }
    }
    for (let c = 0; c < med.length; c++) {
      const members = [];
      for (let i = 0; i < N; i++) if (assign[i] === c) members.push(i);
      if (!members.length) continue;
      let bm = med[c], bs = Infinity;
      for (const cand of members) {
        let s = 0; for (const m of members) s += dist[cand * N + m];
        if (s < bs) { bs = s; bm = cand; }
      }
      if (bm !== med[c]) { med[c] = bm; changed++; }
    }
    if (!changed) break;
  }
  let errPixels = 0, errTiles = 0, maxErr = 0;
  for (let i = 0; i < N; i++) {
    const d = dist[i * N + med[assign[i]]];
    if (d) { errTiles++; errPixels += d; maxErr = Math.max(maxErr, d); }
  }
  console.log(`  ${name}: merged ${errTiles}/${N} tiles into medoids · mean Δ/merged tile ${(errPixels / Math.max(1, errTiles)).toFixed(2)} px-levels · max Δ ${maxErr}`);
  return { assign, reps: med.map(i => raw[i]) };
}

function packScene(name, px) {
  const seen = new Map();
  const raw = [];
  const cells = new Int16Array(360);
  let ci = 0;
  for (let ty = 0; ty < 18; ty++) for (let tx = 0; tx < 20; tx++) {
    const t = new Uint8Array(64);
    let nonblank = false;
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
      const v = px[(ty * 8 + y) * WIDTH + tx * 8 + x];
      t[y * 8 + x] = v;
      if (v) nonblank = true;
    }
    if (!nonblank) { cells[ci++] = -1; continue; }
    const k = tileKey(t);
    let idx = seen.get(k);
    if (idx === undefined) { idx = raw.length; seen.set(k, idx); raw.push(t); }
    cells[ci++] = idx;
  }
  let assign = raw.map((_, i) => i);
  let reps = raw;
  if (raw.length > BG_BUDGET) ({ assign, reps } = clusterTiles(raw, BG_BUDGET, name));
  const map = new Uint8Array(360);
  for (let i = 0; i < 360; i++) map[i] = cells[i] < 0 ? 0 : FIXED_COUNT + assign[cells[i]];
  const vram = [];
  for (const t of fixedTiles) vram.push(t);
  for (const t of reps) vram.push(t);
  while (vram.length < 256) vram.push(blank);
  console.log(`scene ${name}: ${raw.length} raw tiles → ${reps.length} + ${FIXED_COUNT} shared = ${FIXED_COUNT + reps.length}/256`);
  return { map, vram };
}

const scenes = {};
for (const [name, px] of Object.entries(rasters)) scenes[name] = packScene(name, px);
for (const [name, s] of Object.entries(scenes)) maps[name] = s.map;

const R = v => '$' + (v & 255).toString(16).toUpperCase().padStart(2, '0');
function db(label, bytes, width = 16) {
  let s = `${label}:\n`;
  for (let i = 0; i < bytes.length; i += width) s += '  .db ' + [...bytes.slice(i, i + width)].map(R).join(',') + '\n';
  return s;
}

let inc = '; ── generated by game/build.cjs — do not edit by hand ──\n';
inc += `.equ TILE_COUNT, ${TILE_COUNT}\n`;
inc += `.equ FONT_TABLE_BYTES, 128\n`;
const spr = LAYOUT;
inc += `.equ SPR_PLAYER_A, ${spr.playerA[0]}\n.equ SPR_PLAYER_B, ${spr.playerB[0]}\n`;
inc += `.equ SPR_SPARK_0, ${spr.spark[0]}\n.equ SPR_SPARK_1, ${spr.spark[1]}\n.equ SPR_SPARK_2, ${spr.spark[2]}\n`;
inc += `.equ SPR_MOTH_0, ${spr.moth[0]}\n.equ SPR_MOTH_1, ${spr.moth[1]}\n`;
inc += `.equ SPR_EMBER_0, ${spr.ember[0]}\n.equ SPR_EMBER_1, ${spr.ember[1]}\n`;
inc += `\n; Shared fixed block: ${FIXED_COUNT} tiles (blank + font + sprites)\n`;
inc += '\nfont_table:\n' + db('', fontLookup, 16).replace(/^:\n/, '');
for (const name of ['title', 'play', 'over', 'clear']) {
  inc += `\n; Scene ${name}: 256-tile bank copied to VRAM while the LCD rests\ntiles_${name}:\n`;
  for (let i = 0; i < 256; i++) {
    const p = packTile(scenes[name].vram[i]);
    inc += '  .db ' + [...p].map(R).join(',') + '\n';
  }
}
for (const name of ['title', 'play', 'over', 'clear']) {
  inc += `\nmap_${name}:\n` + db('', maps[name], 20).replace(/^:\n/, '');
}
fs.mkdirSync(path.dirname(OUT_INC), { recursive: true });
fs.writeFileSync(OUT_INC, inc);
fs.writeFileSync(path.join(path.dirname(OUT_INC), 'audio.inc'), audioGen.emit());

// ─────────────────────────────────── assemble ─────────────────────────────────
const asmPath = path.join(ROOT, 'main.asm');
const res = assembleFile(asmPath, { size: 32768 });
const rom = res.rom;

// Cartridge header (patched after assembly because this assembler is logic-only).
const nintendoLogo = Uint8Array.from([
  0xCE,0xED,0x66,0x66,0xCC,0x0D,0x00,0x0B,0x03,0x73,0x00,0x83,0x00,0x0C,0x00,0x0D,
  0x00,0x08,0x11,0x1F,0x88,0x89,0x00,0x0E,0xDC,0xCC,0x6E,0xE6,0xDD,0xDD,0xD9,0x99,
  0xBB,0xBB,0x67,0x63,0x6E,0x0E,0xEC,0xCC,0xDD,0xDC,0x99,0x9F,0xBB,0xB9,0x33,0x3E
]);
rom.set(nintendoLogo, 0x104);
const title = Buffer.from('LUMEN','ascii');
rom.fill(0, 0x134, 0x144); rom.set(title, 0x134);
rom[0x144] = 0x41; rom[0x145] = 0x54; // maker code, arbitrary
rom[0x146] = 0x01;                      // SGB flag: no
rom[0x147] = 0x03;                      // MBC1 + RAM + BATTERY
rom[0x148] = 0x00;                      // 32 KiB
rom[0x149] = 0x02;                      // 8 KiB SRAM
rom[0x14A] = 0x01;                      // non-Japanese
rom[0x14B] = 0x33; rom[0x14C] = 0x00;   // old licensee, version 0
let hc = 0;
for (let i = 0x134; i <= 0x14C; i++) hc = (hc - rom[i] - 1) & 0xFF;
rom[0x14D] = hc;
let gc = 0;
for (let i = 0; i < rom.length; i++) if (i !== 0x14E && i !== 0x14F) gc = (gc + rom[i]) & 0xFFFF;
rom[0x14E] = gc >> 8; rom[0x14F] = gc & 0xFF;

fs.mkdirSync(path.dirname(OUT_ROM), { recursive: true });
fs.writeFileSync(OUT_ROM, rom);
fs.mkdirSync(path.dirname(OUT_JS), { recursive: true });
fs.writeFileSync(OUT_JS,
  '// Generated by game/build.cjs — LUMEN 32 KiB cartridge image\n' +
  'window.LUMEN_ROM_BASE64 = ' + JSON.stringify(Buffer.from(rom).toString('base64')) + ';\n' +
  'window.LUMEN_BUILD = ' + JSON.stringify({ title: 'LUMEN', bytes: rom.length, tiles: TILE_COUNT, codeBytes: res.max }) + ';\n');

console.log(`assembled ${res.max} bytes; tiles ${TILE_COUNT}/256; ROM ${rom.length} bytes; header checksum $${hc.toString(16).padStart(2,'0').toUpperCase()}`);
console.log('map tile ids:', Object.fromEntries(Object.entries(maps).map(([k, m]) => [k, new Set(m).size])));
console.log('sprite ids:', JSON.stringify(LAYOUT));
