// Save a Game Boy screen as an enlarged true-colour PNG, with no dependencies.
const fs = require('fs');
const zlib = require('zlib');
const path = require('path');
const GameBoy = require('../src/gb.js');

const CRC = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = (c & 1) ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
  CRC[n] = c >>> 0;
}
function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (const b of buf) c = CRC[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
function chunk(type, data) {
  const t = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])));
  return Buffer.concat([len, t, data, crc]);
}
function encodePNG(width, height, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 2; // 8-bit RGB
  const raw = Buffer.alloc((width * 3 + 1) * height);
  let p = 0;
  for (let y = 0; y < height; y++) {
    raw[p++] = 0;
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      raw[p++] = rgba[i]; raw[p++] = rgba[i + 1]; raw[p++] = rgba[i + 2];
    }
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
function saveFrame(gb, file, scale = 3, palette = 'dmg') {
  const screen = gb.toRGBA(palette);
  const w = gb.width * scale, h = gb.height * scale;
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const si = (((y / scale) | 0) * gb.width + ((x / scale) | 0)) * 4;
      const di = (y * w + x) * 4;
      out[di] = screen[si]; out[di + 1] = screen[si + 1]; out[di + 2] = screen[si + 2]; out[di + 3] = 255;
    }
  }
  fs.writeFileSync(file, encodePNG(w, h, out));
}

if (require.main === module) {
  const [, , out = 'build/screen.png', frames = '120', palette = 'dmg', scale = '3'] = process.argv;
  const rom = fs.readFileSync(path.join(__dirname, '..', 'build', 'LUMEN.gb'));
  const gb = new GameBoy(rom, { apu: false });
  const target = Number(frames);
  let spins = 0;
  while (gb.frameSerial < target && spins++ < target * 4 + 100) gb.runFrame(200000);
  saveFrame(gb, out, Number(scale), palette);
  console.log(`${gb.width}x${gb.height} × ${scale} @ frame ${gb.frameSerial} -> ${out}`);
}

module.exports = { encodePNG, saveFrame };
