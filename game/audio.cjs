'use strict';
/* Original LUMEN score and SFX, compiled to byte streams for the SM83 sound engine. */

const NAMES = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
function n(name) {
  const m = /^([A-G])(#|b)?(-?\d)$/.exec(name);
  if (!m) throw new Error('bad note ' + name);
  return NAMES[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0) + (parseInt(m[3], 10) + 1) * 12;
}
const freq = m => 440 * Math.pow(2, (m - 69) / 12);
function sqReg(m) { return Math.round(2048 - 131072 / freq(m)) & 0x7FF; }
function waveReg(m) { return Math.round(2048 - 65536 / freq(m)) & 0x7FF; }
function hex8(v) { return '$' + (v & 255).toString(16).toUpperCase().padStart(2, '0'); }

function streamBytes(events, kind) {
  // events: [midi | null, frames]
  const out = [];
  for (const [note, frames] of events) {
    if (!(frames > 0)) throw new Error('bad duration ' + frames);
    if (note == null) out.push(frames, 0, 0);
    else {
      const reg = (kind === 'wave' ? waveReg : sqReg)(note);
      out.push(frames, reg & 0xFF, 0x80 | ((reg >> 8) & 7));
    }
  }
  out.push(0);
  return out;
}
function noiseBytes(events) {
  const out = [];
  for (const [frames, env, poly, trigger] of events) {
    if (!(frames > 0)) throw new Error('bad noise duration');
    out.push(frames, env, poly, trigger ? 0x80 : 0);
  }
  out.push(0);
  return out;
}
function noiseFromHits(totalFrames, hits) {
  hits.sort((a, b) => a.at - b.at);
  const ev = []; let cursor = 0;
  for (const h of hits) {
    if (h.at < cursor) throw new Error('overlapping noise hits');
    if (h.at > cursor) ev.push([h.at - cursor, 0, 0, 0]);
    ev.push([h.dur, h.env, h.poly, 1]);
    cursor = h.at + h.dur;
  }
  if (cursor < totalFrames) ev.push([totalFrames - cursor, 0, 0, 0]);
  return noiseBytes(ev);
}

const CHORDS = {
  Am: { root: n('A2'), arp: [n('A3'), n('C4'), n('E4'), n('A4')] },
  F: { root: n('F2'), arp: [n('F3'), n('A3'), n('C4'), n('F4')] },
  C: { root: n('C3'), arp: [n('G3'), n('C4'), n('E4'), n('G4')] },
  G: { root: n('G2'), arp: [n('G3'), n('B3'), n('D4'), n('G4')] },
  Dm: { root: n('D2'), arp: [n('D3'), n('F3'), n('A3'), n('D4')] },
  Em: { root: n('E2'), arp: [n('E3'), n('G3'), n('B3'), n('E4')] }
};
const PROG = ['Am', 'F', 'C', 'G', 'Am', 'F', 'Dm', 'Em'];

function validateBars(bars, units = 8) {
  for (let i = 0; i < bars.length; i++) {
    const sum = bars[i].reduce((a, b) => a + b[1], 0);
    if (Math.abs(sum - units) > 1e-9) throw new Error(`bar ${i + 1} sums to ${sum}, expected ${units}`);
  }
}

const TITLE_MELODY = [
  [['E5', 2], ['A5', 1], ['G5', 1], ['E5', 2], ['D5', 1], ['C5', 1]],
  [['F5', 2], ['E5', 1], ['C5', 1], ['D5', 2], ['E5', 2]],
  [['G5', 2], ['E5', 1], ['G5', 1], ['A5', 2], ['G5', 2]],
  [['D5', 2], ['G5', 1], ['A5', 1], ['B5', 2], ['G5', 1], ['E5', 1]],
  [['A5', 2], ['G5', 1], ['E5', 1], ['C5', 2], ['D5', 1], ['E5', 1]],
  [['F5', 2], ['A5', 1], ['C6', 1], ['A5', 2], ['G5', 1], ['F5', 1]],
  [['D5', 2], ['F5', 1], ['A5', 1], ['G5', 2], ['F5', 1], ['D5', 1]],
  [['E5', 2], ['G5', 1], ['B5', 1], ['A5', 1], ['G5', 1], ['E5', 2]]
];
const GAME_MELODY = [
  [['E5', 1], ['A5', 1], ['C6', 1], ['B5', 1], ['A5', 1], ['G5', 1], ['E5', 2]],
  [['F5', 1], ['A5', 1], ['C6', 1], ['A5', 1], ['G5', 2], ['F5', 1], ['E5', 1]],
  [['E5', 1], ['G5', 1], ['C6', 1], ['E6', 1], ['D6', 1], ['C6', 1], ['G5', 2]],
  [['D5', 1], ['G5', 1], ['B5', 1], ['D6', 1], ['C6', 1], ['B5', 1], ['A5', 1], ['G5', 1]],
  [['C6', 1], ['E6', 1], ['A5', 1], ['C6', 1], ['B5', 1], ['A5', 1], ['G5', 1], ['E5', 1]],
  [['F5', 1], ['A5', 1], ['C6', 2], ['A5', 1], ['F5', 1], ['G5', 2]],
  [['D5', 1], ['F5', 1], ['A5', 1], ['D6', 1], ['C6', 1], ['A5', 1], ['F5', 1], ['D5', 1]],
  [['E5', 1], ['G5', 1], ['B5', 1], ['E6', 1], ['D6', 1], ['B5', 1], ['G5', 1], ['B5', 1]]
];
validateBars(TITLE_MELODY); validateBars(GAME_MELODY);

function buildSong(melody, unit) {
  const ch1 = [];
  for (const bar of melody) for (const [note, u] of bar) ch1.push([n(note), Math.round(u * unit)]);
  const ch2 = [], bass = [];
  const arpPattern = [0, 1, 2, 1, 0, 1, 2, 3];
  const bassShape = [0, 0, 12, 0, 7, 0, 12, 7];
  for (let b = 0; b < 8; b++) {
    const c = CHORDS[PROG[b]];
    for (let k = 0; k < 8; k++) ch2.push([c.arp[arpPattern[k]], unit]);
    for (let k = 0; k < 8; k++) bass.push([c.root + bassShape[k], unit]);
  }
  const noise = [];
  for (let bar = 0; bar < 8; bar++) {
    const start = bar * 8 * unit;
    for (let u = 0; u < 8; u++) {
      if (unit === 16) {
        if (u % 2 === 0) noise.push({ at: start + u * unit, dur: 2, env: 0x70, poly: 0x22 });
      } else {
        if (u % 2 === 0) noise.push({ at: start + u * unit, dur: 3, env: 0x90, poly: 0x54 });
        else noise.push({ at: start + u * unit, dur: 2, env: 0x70, poly: 0x21 });
      }
    }
  }
  return {
    ch1: streamBytes(ch1, 'pulse'),
    ch2: streamBytes(ch2, 'pulse'),
    wave: streamBytes(bass, 'wave'),
    noise: noiseFromHits(8 * 8 * unit, noise)
  };
}

const titleSong = buildSong(TITLE_MELODY, 16);
const gameSong = buildSong(GAME_MELODY, 14);

// Short string-like chirps: two to five events, ch2 only.
function sfx(events) { return streamBytes(events.map(([nm, f]) => [nm ? n(nm) : null, f]), 'pulse'); }
const catchRoots = ['C5', 'D5', 'E5', 'G5', 'A5', 'C6', 'D6', 'E6'];
const catchSounds = catchRoots.map((root) => {
  const m = n(root);
  const midiName = mm => {
    const names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
    return [names[mm % 12] + (Math.floor(mm / 12) - 1), 0];
  };
  // streamBytes expects note names, so build register values explicitly via a tiny name lookup.
  const reg = m2 => sqReg(m2);
  const a = m, b = m + 7, c = m + 12;
  const out = [];
  for (const [mm, f] of [[a, 3], [b, 4], [c, 11]]) { const r = reg(mm); out.push(f, r & 255, 0x80 | ((r >> 8) & 7)); }
  out.push(0);
  return out;
});
const SFX = {
  sfx_start: sfx([['C5', 4], ['E5', 4], ['G5', 4], ['C6', 10]]),
  sfx_miss: sfx([['G5', 4], ['E5', 4], ['C5', 6], ['G4', 14]]),
  sfx_pause: sfx([['E5', 3], ['C5', 7]]),
  sfx_clear: sfx([['A5', 5], ['C6', 5], ['E6', 5], ['A6', 7], ['E6', 5], ['A6', 20]]),
  sfx_over: sfx([['A5', 8], ['G5', 8], ['E5', 8], ['D5', 8], ['C5', 12], ['A4', 24]]),
  sfx_high: sfx([['E6', 4], ['A6', 4], ['C7', 5], ['A6', 5], ['C7', 14]])
};

function bytes(label, arr) {
  let s = label + ':\n';
  for (let i = 0; i < arr.length; i += 16) s += '  .db ' + arr.slice(i, i + 16).map(hex8).join(',') + '\n';
  return s;
}
function emit() {
  let s = '; ── generated by game/audio.cjs — original score for LUMEN ──\n\n';
  for (const [prefix, song] of [['song_title', titleSong], ['song_game', gameSong]]) {
    for (const ch of ['ch1', 'ch2', 'wave', 'noise']) s += bytes(`${prefix}_${ch}`, song[ch]) + '\n';
  }
  s += 'song_table:\n';
  for (const prefix of ['song_title', 'song_game']) s += `  .dw ${prefix}_ch1, ${prefix}_ch2, ${prefix}_wave, ${prefix}_noise\n`;
  s += '\n';
  for (const [label, arr] of Object.entries(SFX)) s += bytes(label, arr) + '\n';
  for (let i = 0; i < catchSounds.length; i++) s += bytes(`sfx_catch_${i}`, catchSounds[i]) + '\n';
  s += 'sfx_catch_table:\n';
  for (let i = 0; i < catchSounds.length; i += 4) s += '  .dw ' + catchSounds.map((_, k) => k).slice(i, i + 4).map(k => `sfx_catch_${k}`).join(', ') + '\n';
  s += '\nwave_pattern:\n  .db ' + [0x02,0x46,0x8A,0xCE,0xFE,0xEC,0xA8,0x64,0x24,0x46,0x8A,0xCE,0xDE,0xBA,0x86,0x42].map(hex8).join(',') + '\n';
  return s;
}
module.exports = { emit };
