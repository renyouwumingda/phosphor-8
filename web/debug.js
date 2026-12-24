/*
 * PHOSPHOR–8 检修台 / offline debugger front end
 * Uses the same UMD cores as the player. No fetch(), no timers beyond RAF,
 * no third-party code. All hex parsing is local and strict.
 */
(function () {
  'use strict';

  const $ = id => document.getElementById(id);
  const hex = (v, n) => (v >>> 0).toString(16).toUpperCase().padStart(n, '0');
  const FRAME_MS = 1000 / 60;
  const MAX_TRACE = 64;
  const R8 = ['B', 'C', 'D', 'E', 'H', 'L', '(HL)', 'A'];
  const R16 = ['BC', 'DE', 'HL', 'SP'];
  const CC = ['NZ', 'Z', 'NC', 'C'];
  const ALU = ['ADD A,', 'ADC A,', 'SUB ', 'SBC A,', 'AND ', 'XOR ', 'OR ', 'CP '];

  const ROMS = {
    diag: { label: 'DIAG–01', tag: 'DIAG-01', title: 'DIAG–01 · 自检卡', source: () => window.DIAG_ROM_BASE64 },
    lumen: { label: 'LUMEN', tag: 'LUMEN', title: 'LUMEN · 游戏卡', source: () => window.LUMEN_ROM_BASE64 }
  };

  function bytesFromBase64(b64) {
    if (typeof b64 !== 'string' || !b64) throw new Error('缺少卡带数据');
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  /* ── state ───────────────────────────────────────────── */
  let gb = null;
  let romKey = 'diag';
  let running = false;
  let rafId = 0;
  let lastTs = 0;
  let accum = 0;
  let lastPaint = 0;
  let pausedReason = 'reset';
  let breakpoint = null;
  let skipBreak = false;
  let palette = 'dmg';
  let serial = [];
  let serialDirty = true;
  let trace = [];
  let traceSeq = 0;
  let memoryTab = 'wram';
  let memoryBase = 0xC000;
  let memoryName = 'WRAM';

  const lcdCtx = $('lcdCanvas').getContext('2d');
  const lcdImage = lcdCtx.createImageData(160, 144);
  const tileCtx = $('tileCanvas').getContext('2d');
  const tileImage = tileCtx.createImageData(256, 96);
  const TILE_RGBA = [
    [5, 18, 13, 255],
    [28, 66, 52, 255],
    [94, 156, 118, 255],
    [208, 242, 184, 255]
  ];

  /* ── SM83 disassembler (all 256 opcodes + CB page) ───── */
  function decodeAt(address) {
    const pc = address & 0xFFFF;
    const bytes = [gb.read8(pc)];
    const u8 = offset => gb.read8((pc + offset) & 0xFFFF);
    const take = count => {
      while (bytes.length < count) bytes.push(u8(bytes.length));
    };
    const d16 = offset => {
      take(offset + 2);
      return u8(offset) | (u8(offset + 1) << 8);
    };
    const rel = offset => {
      take(offset + 1);
      const n = u8(offset);
      return (pc + bytes.length + (n < 128 ? n : n - 256)) & 0xFFFF;
    };
    const signed = v => (v < 128 ? '+' : '-') + hex(Math.abs(v < 128 ? v : v - 256), 2);
    const op = bytes[0];
    let mnemonic = null;

    if (op === 0xCB) {
      take(2);
      const cb = u8(1);
      const reg = R8[cb & 7];
      if (cb < 0x40) mnemonic = ['RLC', 'RRC', 'RL', 'RR', 'SLA', 'SRA', 'SWAP', 'SRL'][(cb >> 3) & 7] + ' ' + reg;
      else if (cb < 0x80) mnemonic = `BIT ${(cb >> 3) & 7},${reg}`;
      else if (cb < 0xC0) mnemonic = `RES ${(cb >> 3) & 7},${reg}`;
      else mnemonic = `SET ${(cb >> 3) & 7},${reg}`;
    } else if (op >= 0x40 && op <= 0x7F) {
      if (op === 0x76) mnemonic = 'HALT';
      else mnemonic = `LD ${R8[(op >> 3) & 7]},${R8[op & 7]}`;
    } else if (op >= 0x80 && op <= 0xBF) {
      mnemonic = ALU[(op >> 3) & 7] + R8[op & 7];
    } else if (op === 0xC0 || op === 0xC8 || op === 0xD0 || op === 0xD8) {
      mnemonic = `RET ${CC[(op - 0xC0) >> 3]}`;
    } else if ((op & 0xC7) === 0xC7) {
      mnemonic = `RST $${hex(op & 0x38, 2)}`;
    } else if (op === 0x00) mnemonic = 'NOP';
    else if (op === 0x10) { take(2); mnemonic = 'STOP 0'; }
    else if (op === 0x07) mnemonic = 'RLCA';
    else if (op === 0x0F) mnemonic = 'RRCA';
    else if (op === 0x17) mnemonic = 'RLA';
    else if (op === 0x1F) mnemonic = 'RRA';
    else if (op === 0x27) mnemonic = 'DAA';
    else if (op === 0x2F) mnemonic = 'CPL';
    else if (op === 0x37) mnemonic = 'SCF';
    else if (op === 0x3F) mnemonic = 'CCF';
    else if (op === 0x08) mnemonic = `LD ($${hex(d16(1), 4)}),SP`;
    else if (op === 0x18) mnemonic = `JR $${hex(rel(1), 4)}`;
    else if (op === 0x20 || op === 0x28 || op === 0x30 || op === 0x38) mnemonic = `JR ${CC[(op >> 3) & 3]},$${hex(rel(1), 4)}`;
    else if (op === 0x02) mnemonic = 'LD (BC),A';
    else if (op === 0x12) mnemonic = 'LD (DE),A';
    else if (op === 0x22) mnemonic = 'LD (HL+),A';
    else if (op === 0x32) mnemonic = 'LD (HL-),A';
    else if (op === 0x0A) mnemonic = 'LD A,(BC)';
    else if (op === 0x1A) mnemonic = 'LD A,(DE)';
    else if (op === 0x2A) mnemonic = 'LD A,(HL+)';
    else if (op === 0x3A) mnemonic = 'LD A,(HL-)';
    else if (op === 0xE0) mnemonic = `LDH ($FF${hex(u8(1), 2)}),A`;
    else if (op === 0xF0) mnemonic = `LDH A,($FF${hex(u8(1), 2)})`;
    else if (op === 0xE2) mnemonic = 'LD ($FF00+C),A';
    else if (op === 0xF2) mnemonic = 'LD A,($FF00+C)';
    else if (op === 0xE8) mnemonic = `ADD SP,${signed(u8(1))}`;
    else if (op === 0xF8) mnemonic = `LD HL,SP${signed(u8(1))}`;
    else if (op === 0xEA) mnemonic = `LD ($${hex(d16(1), 4)}),A`;
    else if (op === 0xFA) mnemonic = `LD A,($${hex(d16(1), 4)})`;
    else if (op === 0xC3) mnemonic = `JP $${hex(d16(1), 4)}`;
    else if (op === 0xC2 || op === 0xCA || op === 0xD2 || op === 0xDA) mnemonic = `JP ${CC[(op >> 3) & 3]},$${hex(d16(1), 4)}`;
    else if (op === 0xCD) mnemonic = `CALL $${hex(d16(1), 4)}`;
    else if (op === 0xC4 || op === 0xCC || op === 0xD4 || op === 0xDC) mnemonic = `CALL ${CC[(op >> 3) & 3]},$${hex(d16(1), 4)}`;
    else if (op === 0xC9) mnemonic = 'RET';
    else if (op === 0xD9) mnemonic = 'RETI';
    else if (op === 0xE9) mnemonic = 'JP HL';
    else if (op === 0xF9) mnemonic = 'LD SP,HL';
    else if (op === 0xF3) mnemonic = 'DI';
    else if (op === 0xFB) mnemonic = 'EI';
    else if (op === 0xC5) mnemonic = 'PUSH BC';
    else if (op === 0xD5) mnemonic = 'PUSH DE';
    else if (op === 0xE5) mnemonic = 'PUSH HL';
    else if (op === 0xF5) mnemonic = 'PUSH AF';
    else if (op === 0xC1) mnemonic = 'POP BC';
    else if (op === 0xD1) mnemonic = 'POP DE';
    else if (op === 0xE1) mnemonic = 'POP HL';
    else if (op === 0xF1) mnemonic = 'POP AF';
    else if ((op & 0xCF) === 0x01) mnemonic = `LD ${R16[(op >> 4) & 3]},$${hex(d16(1), 4)}`;
    else if ((op & 0xCF) === 0x03) mnemonic = `INC ${R16[(op >> 4) & 3]}`;
    else if ((op & 0xCF) === 0x0B) mnemonic = `DEC ${R16[(op >> 4) & 3]}`;
    else if ((op & 0xCF) === 0x09) mnemonic = `ADD HL,${R16[(op >> 4) & 3]}`;
    else if ((op & 0xC7) === 0x04) mnemonic = `INC ${R8[(op >> 3) & 7]}`;
    else if ((op & 0xC7) === 0x05) mnemonic = `DEC ${R8[(op >> 3) & 7]}`;
    else if ((op & 0xC7) === 0x06) mnemonic = `LD ${R8[(op >> 3) & 7]},$${hex(u8(1), 2)}`;

    if (mnemonic === null) {
      mnemonic = `DB $${hex(op, 2)}`;
      bytes.length = 1;
      return { pc, bytes, text: mnemonic, valid: false };
    }
    take(bytes.length);
    return { pc, bytes, text: mnemonic, valid: !/^DB \$/.test(mnemonic) };
  }

  /* ── strict local hex parsing ────────────────────────── */
  function parseHex(raw, max) {
    const s = String(raw || '').trim().replace(/^(0x|\$)/i, '');
    if (!/^[0-9a-f]{1,4}$/i.test(s)) return null;
    const n = parseInt(s, 16);
    return n <= max ? n : null;
  }

  function parseInput(raw, max) {
    return parseHex(raw, max);
  }

  /* ── boot / cartridge switch ─────────────────────────── */
  function cancelLoop() {
    running = false;
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
  }

  function boot(key) {
    cancelLoop();
    romKey = key;
    const rom = ROMS[key];
    const image = bytesFromBase64(rom.source());
    serial = [];
    serialDirty = true;
    trace = [];
    traceSeq = 0;
    skipBreak = false;
    pausedReason = 'reset';
    gb = new window.PhosphorGB(image, {
      apu: false,
      onSerial: byte => {
        serial.push(byte);
        serialDirty = true;
      }
    });
    document.title = `${rom.tag} · 检修台 · PHOSPHOR–8`;
    $('romDiag').classList.toggle('is-active', key === 'diag');
    $('romLumen').classList.toggle('is-active', key === 'lumen');
    $('romDiag').setAttribute('aria-pressed', key === 'diag' ? 'true' : 'false');
    $('romLumen').setAttribute('aria-pressed', key === 'lumen' ? 'true' : 'false');
    $('romLabel').textContent = rom.tag;
    $('memAddr').value = '';
    const pokeNote = $('pokeStatus');
    pokeNote.textContent = '';
    pokeNote.classList.remove('is-warn', 'is-error');
    renderNow();
  }

  /* ── transport ───────────────────────────────────────── */
  function traceStep() {
    const ins = decodeAt(gb.cpu.PC);
    trace.push({ seq: ++traceSeq, pc: ins.pc, text: ins.text });
    if (trace.length > MAX_TRACE) trace.shift();
  }

  /** Execute to the next PPU frame boundary or a stop condition. */
  function runChunk() {
    const start = gb.frameSerial;
    let guard = 0;
    while (gb.frameSerial === start) {
      const pc = gb.cpu.PC;
      if (breakpoint !== null && pc === breakpoint && !skipBreak) return 'breakpoint';
      skipBreak = false;
      traceStep();
      gb.step();
      guard++;
      if (gb.cpu.halted && !gb.pendingInterrupts()) return 'halted';
      if (gb.cpu.stopped) return 'halted';
      if (guard > 180000) break;
    }
    return 'frame';
  }

  function stopReason(result) {
    if (result === 'breakpoint') pausedReason = 'breakpoint';
    else if (result === 'halted') pausedReason = 'halted';
    else pausedReason = 'frame';
  }

  function toggleRun() {
    if (running) {
      cancelLoop();
      pausedReason = 'paused';
      renderNow();
      return;
    }
    if (gb.cpu.halted && !gb.pendingInterrupts()) { pausedReason = 'halted'; renderNow(); return; }
    if (gb.cpu.stopped) { pausedReason = 'halted'; renderNow(); return; }
    running = true;
    pausedReason = 'running';
    skipBreak = breakpoint !== null && gb.cpu.PC === breakpoint;
    lastTs = performance.now();
    accum = 0;
    renderNow();
    rafId = requestAnimationFrame(tick);
  }

  function tick(now) {
    if (!running) return;
    const dt = Math.max(0, Math.min(100, now - lastTs));
    lastTs = now;
    accum += dt;
    let slices = 0;
    while (accum >= FRAME_MS && slices < 2) {
      accum -= FRAME_MS;
      const result = runChunk();
      slices++;
      if (result !== 'frame') {
        cancelLoop();
        stopReason(result);
        renderNow();
        return;
      }
    }
    if (now - lastPaint >= 90) {
      lastPaint = now;
      renderNow();
    }
    rafId = requestAnimationFrame(tick);
  }

  function stepOne() {
    if (running) return;
    skipBreak = false;
    traceStep();
    gb.step();
    pausedReason = (gb.cpu.halted && !gb.pendingInterrupts()) || gb.cpu.stopped ? 'halted' : 'step';
    renderNow();
  }

  function stepFrame() {
    if (running) return;
    skipBreak = breakpoint !== null && gb.cpu.PC === breakpoint;
    const result = runChunk();
    skipBreak = false;
    stopReason(result);
    renderNow();
  }

  /* ── rendering ───────────────────────────────────────── */
  function renderTransport() {
    let label = '待命 · READY';
    let led = '';
    if (running) { label = '运行中 · LIVE'; led = 'is-run'; }
    else if (pausedReason === 'breakpoint') { label = `断点 · $${hex(gb.cpu.PC, 4)}`; led = 'is-break'; }
    else if (pausedReason === 'halted') { label = '停机 · HALT'; led = 'is-halted'; }
    else if (pausedReason === 'paused') { label = '暂停 · PAUSED'; led = 'is-halted'; }
    else if (pausedReason === 'frame') { label = '单帧完成 · FRAME'; led = 'is-frame'; }
    else if (pausedReason === 'step') { label = '单步驻留 · STEP'; led = 'is-frame'; }
    $('benchState').textContent = label;
    $('benchLamp').className = 'lamp ' + led;
    document.body.dataset.state = pausedReason;
    document.body.dataset.rom = romKey;

    $('runBtn').classList.toggle('is-running', running);
    $('runBtn').setAttribute('aria-pressed', running ? 'true' : 'false');
    $('runIcon').textContent = running ? '■' : '▶';
    $('runLabel').textContent = running ? '暂停' : '运行';

    const c = gb.cpu;
    $('regPC').textContent = '$' + hex(c.PC, 4);
    $('regSP').textContent = '$' + hex(c.SP, 4);
    $('regA').textContent = hex(c.A, 2);
    $('regF').textContent = hex(c.F, 2);
    $('regB').textContent = hex(c.B, 2);
    $('regC').textContent = hex(c.C, 2);
    $('regD').textContent = hex(c.D, 2);
    $('regE').textContent = hex(c.E, 2);
    $('regH').textContent = hex(c.H, 2);
    $('regL').textContent = hex(c.L, 2);
    ['Z', 'N', 'H', 'C'].forEach((name, i) => {
      $('flag' + name).classList.toggle('is-on', !!(c.F & (0x80 >> i)));
    });
    const ime = c.ime || c.imeDelay;
    $('regIME').textContent = ime ? 'ON' : 'OFF';
    $('regIME').classList.toggle('is-on', ime);
    const halt = c.halted || c.stopped;
    $('regHALT').textContent = halt ? 'YES' : 'NO';
    $('regHALT').classList.toggle('is-halted', halt);

    $('frameOut').textContent = gb.totalFrames.toLocaleString('en-US');
    $('cyclesOut').textContent = gb.cycles.toLocaleString('en-US');
    $('rxOut').textContent = String(serial.length);

    $('bpClear').disabled = breakpoint === null;
    $('bpStatus').classList.remove('is-warn', 'is-error');
    if (breakpoint === null) {
      $('bpStatus').textContent = '未设断点 · 自由运行';
    } else if (pausedReason === 'breakpoint') {
      $('bpStatus').textContent = `断点命中于 $${hex(breakpoint, 4)} · 单步越过或用 F8 继续`;
      $('bpStatus').classList.add('is-warn');
    } else {
      $('bpStatus').textContent = `已设断 $${hex(breakpoint, 4)} · 执行到该 PC 前停下`;
      $('bpStatus').classList.add('is-warn');
    }
  }

  function renderScreen() {
    lcdImage.data.set(gb.toRGBA(palette));
    lcdCtx.putImageData(lcdImage, 0, 0);
    $('screenMode').textContent = (gb.lcdc & 0x80)
      ? `LCD ON · LY ${String(gb.ly).padStart(3, '0')}`
      : 'LCD OFF · SLEEP';
  }

  function renderSerial() {
    if (serialDirty) {
      let text = '';
      for (const b of serial) {
        if (b === 10) text += '\n';
        else if (b === 13) continue;
        else if (b === 9) text += '\t';
        else if (b === 0) text += '␀';
        else if (b >= 32 && b < 127) text += String.fromCharCode(b);
        else text += '·';
      }
      $('serialOut').textContent = text;
      const out = $('serialOut');
      out.scrollTop = out.scrollHeight;
      serialDirty = false;
    }
    $('serialState').textContent = serial.length ? `RX ${serial.length} B` : (running ? 'LISTENING' : 'IDLE');
  }

  function renderDisassembly() {
    let html = '';
    let addr = gb.cpu.PC & 0xFFFF;
    for (let i = 0; i < 10; i++) {
      const ins = decodeAt(addr);
      const byteText = ins.bytes.map(b => hex(b, 2)).join(' ');
      html += `<div class="dis-row ${i === 0 ? 'is-current' : ''}${ins.valid ? '' : ' is-unknown'}">` +
        `<span class="d-arrow">${i === 0 ? '▸' : ''}</span>` +
        `<span class="d-addr">$${hex(ins.pc, 4)}</span>` +
        `<span class="d-bytes">${byteText}</span>` +
        `<span class="d-ins">${ins.text}</span></div>`;
      addr = (addr + ins.bytes.length) & 0xFFFF;
    }
    $('disList').innerHTML = html;
  }

  function renderTrace() {
    const list = $('traceList');
    if (!trace.length) { list.innerHTML = ''; }
    else {
      const base = traceSeq - trace.length;
      list.innerHTML = trace.map((entry, i) =>
        `<div class="trace-row ${i === trace.length - 1 ? 'is-last' : ''}">` +
        `<span class="r-seq">${String(base + i + 1).padStart(5, '0')}</span>` +
        `<span class="r-pc">$${hex(entry.pc, 4)}</span>` +
        `<span class="r-ins">${entry.text}</span></div>`
      ).join('');
      list.scrollTop = list.scrollHeight;
    }
    $('traceCount').textContent = `${trace.length} / ${MAX_TRACE}`;
  }

  function asciiCell(b) {
    if (b < 32 || b > 126) return '·';
    if (b === 38) return '&amp;';
    if (b === 60) return '&lt;';
    if (b === 62) return '&gt;';
    return String.fromCharCode(b);
  }

  function renderMemory() {
    let html = '';
    for (let r = 0; r < 16; r++) {
      const rowBase = (memoryBase + r * 8) & 0xFFFF;
      let hx = '';
      let asc = '';
      for (let i = 0; i < 8; i++) {
        const b = gb.read8((rowBase + i) & 0xFFFF);
        hx += `<b class="${b === 0 ? 'z' : ''}">${hex(b, 2)}</b>`;
        asc += asciiCell(b);
      }
      html += `<div class="mem-row"><span class="mem-addr">$${hex(rowBase, 4)}</span>` +
        `<span class="mem-hex">${hx}</span><span class="mem-ascii">${asc}</span></div>`;
    }
    $('memDump').innerHTML = html;
    const mapped = regionForAddress(memoryBase);
    $('memRegion').textContent = (mapped ? memoryName : 'MEM') +
      (memoryBase === defaultBase(memoryTab) ? '' : ` · $${hex(memoryBase, 4)}`);
  }

  function defaultBase(tab) {
    return { wram: 0xC000, hram: 0xFF80, vram: 0x8000, oam: 0xFE00, io: 0xFF00, rom: 0x0000 }[tab] || 0xC000;
  }

  /** The address map decides which instrument tab owns a manually entered address. */
  function regionForAddress(addr) {
    const a = addr & 0xFFFF;
    if (a <= 0x7FFF) return 'rom';
    if (a >= 0x8000 && a <= 0x9FFF) return 'vram';
    if ((a >= 0xC000 && a <= 0xDFFF) || (a >= 0xE000 && a <= 0xFDFF)) return 'wram';
    if (a >= 0xFE00 && a <= 0xFE9F) return 'oam';
    if ((a >= 0xFF00 && a <= 0xFF7F) || a === 0xFFFF) return 'io';
    if (a >= 0xFF80 && a <= 0xFFFE) return 'hram';
    return null;
  }

  function activateMemoryTab(tab, clearInput) {
    const btn = document.querySelector(`.mem-tab[data-mem="${tab}"]`);
    if (!btn) return;
    memoryTab = tab;
    memoryBase = parseInt(btn.dataset.base, 16);
    memoryName = btn.textContent.trim();
    document.querySelectorAll('.mem-tab').forEach(b => {
      const active = b === btn;
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    if (clearInput) $('memAddr').value = '';
    $('memAddr').placeholder = hex(memoryBase, 4);
  }

  function renderTiles() {
    const vram = gb.vram;
    const data = tileImage.data;
    for (let idx = 0; idx < 384; idx++) {
      const col = idx & 31;
      const row = Math.floor(idx / 32);
      const base = idx * 16;
      for (let y = 0; y < 8; y++) {
        const lo = vram[base + y * 2];
        const hi = vram[base + y * 2 + 1];
        for (let x = 0; x < 8; x++) {
          const bit = 7 - x;
          const ci = ((lo >> bit) & 1) | (((hi >> bit) & 1) << 1);
          const c = TILE_RGBA[ci];
          const p = ((row * 8 + y) * 256 + col * 8 + x) * 4;
          data[p] = c[0]; data[p + 1] = c[1]; data[p + 2] = c[2]; data[p + 3] = 255;
        }
      }
    }
    tileCtx.putImageData(tileImage, 0, 0);
    tileCtx.save();
    tileCtx.strokeStyle = 'rgba(168,239,145,.16)';
    tileCtx.lineWidth = 1;
    tileCtx.beginPath();
    for (let x = 0; x <= 32; x++) { tileCtx.moveTo(x * 8 + 0.5, 0); tileCtx.lineTo(x * 8 + 0.5, 96); }
    for (let y = 0; y <= 12; y++) { tileCtx.moveTo(0, y * 8 + 0.5); tileCtx.lineTo(256, y * 8 + 0.5); }
    tileCtx.stroke();
    tileCtx.restore();
  }

  function renderNow() {
    if (!gb) return;
    renderTransport();
    renderScreen();
    renderSerial();
    renderDisassembly();
    renderTrace();
    renderMemory();
    renderTiles();
  }

  /* ── UI events ───────────────────────────────────────── */
  $('romDiag').addEventListener('click', () => { if (romKey !== 'diag') boot('diag'); });
  $('romLumen').addEventListener('click', () => { if (romKey !== 'lumen') boot('lumen'); });
  $('runBtn').addEventListener('click', toggleRun);
  $('stepBtn').addEventListener('click', stepOne);
  $('frameBtn').addEventListener('click', stepFrame);
  $('resetBtn').addEventListener('click', () => boot(romKey));
  $('serialClear').addEventListener('click', () => {
    serial = [];
    serialDirty = true;
    $('serialOut').textContent = '';
    renderNow();
  });

  document.querySelectorAll('.pal-dot').forEach(btn => btn.addEventListener('click', () => {
    palette = btn.dataset.palette;
    document.querySelectorAll('.pal-dot').forEach(b => {
      const active = b === btn;
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    renderScreen();
  }));

  $('bpSet').addEventListener('click', () => {
    const n = parseHex($('bpAddr').value, 0xFFFF);
    if (n === null) {
      $('bpStatus').textContent = '地址格式无效 · 请输入 1–4 位十六进制（0000–FFFF）';
      $('bpStatus').classList.remove('is-warn');
      $('bpStatus').classList.add('is-error');
      $('bpAddr').focus();
      return;
    }
    breakpoint = n;
    $('bpAddr').value = hex(n, 4);
    skipBreak = false;
    renderNow();
  });
  $('bpAddr').addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); $('bpSet').click(); } });
  $('bpClear').addEventListener('click', () => {
    breakpoint = null;
    skipBreak = false;
    $('bpAddr').value = '';
    renderNow();
  });

  document.querySelectorAll('.mem-tab').forEach(btn => btn.addEventListener('click', () => {
    activateMemoryTab(btn.dataset.mem, true);
    renderNow();
  }));

  $('memGoForm').addEventListener('submit', ev => {
    ev.preventDefault();
    const n = parseHex($('memAddr').value, 0xFFFF);
    if (n === null) {
      $('pokeStatus').textContent = '查看地址无效 · 请输入 1–4 位十六进制（0000–FFFF）';
      $('pokeStatus').classList.remove('is-warn');
      $('pokeStatus').classList.add('is-error');
      return;
    }
    const target = n & 0xFFF8;
    const owner = regionForAddress(target);
    if (owner && owner !== memoryTab) activateMemoryTab(owner, false);
    memoryBase = target;
    $('memAddr').value = hex(memoryBase, 4);
    $('pokeStatus').classList.remove('is-error', 'is-warn');
    $('pokeStatus').textContent = `已定位 $${hex(memoryBase, 4)} · 显示 128 字节窗口`;
    renderNow();
  });

  $('pokeBtn').addEventListener('click', () => {
    const addr = parseInput($('pokeAddr').value, 0xFFFF);
    const val = parseInput($('pokeVal').value, 0xFF);
    const status = $('pokeStatus');
    status.classList.remove('is-warn', 'is-error');
    if (addr === null || val === null) {
      status.textContent = '写入参数无效 · 地址 1–4 位、数值 1–2 位十六进制';
      status.classList.add('is-error');
      return;
    }
    gb.write8(addr, val);
    const rb = gb.read8(addr);
    status.textContent = `$${hex(addr, 4)} ← $${hex(val, 2)} · 回读 $${hex(rb, 2)}${rb === val ? ' ✓' : ' （总线未接受：ROM/MBC/只读区）'}`;
    if (rb !== val) status.classList.add('is-warn');
    renderNow();
  });
  $('pokeAddr').addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); $('pokeBtn').click(); } });
  $('pokeVal').addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); $('pokeBtn').click(); } });

  document.addEventListener('keydown', ev => {
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
    if (ev.target instanceof Element && ev.target.closest('input,textarea,select')) return;
    if (ev.key === 'F7') { ev.preventDefault(); stepOne(); }
    else if (ev.key === 'F8') { ev.preventDefault(); toggleRun(); }
    else if (ev.key === 'F9') { ev.preventDefault(); stepFrame(); }
  });

  window.addEventListener('beforeunload', cancelLoop);

  boot('diag');
})();
