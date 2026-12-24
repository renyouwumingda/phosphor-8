/*
 * PHOSPHOR-8 · DMG-01 system core
 * Sharp SM83 CPU + pixel FIFO-equivalent scanline PPU + MBC1 + joypad + serial + timer.
 * No external libraries. Cycles are T-cycles at 4,194,304 Hz.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./cpu.js'), require('./apu.js'));
  } else {
    root.PhosphorGB = factory(root.PhosphorCPU, root.PhosphorAPU);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (CPU, APU) {
  'use strict';
  const WIDTH = 160, HEIGHT = 144, FRAME_CYCLES = 70224;
  // DMG palette: nibble value 0..3 (0 = lightest, 3 = darkest).
  const PALETTES = {
    dmg: ['#e2efc4', '#9bc184', '#4f8a68', '#153a32'],
    pocket: ['#dbe8d0', '#95b783', '#567568', '#26393a'],
    amber: ['#ffe4a3', '#e6ad58', '#a35d28', '#4b2115'],
    lab: ['#def5e5', '#87c8a0', '#3c7e68', '#0b2b2b']
  };

  class GameBoy {
    constructor(romBytes, options = {}) {
      this.options = options;
      this.width = WIDTH; this.height = HEIGHT;
      this.framebuffer = new Uint8Array(WIDTH * HEIGHT); // palette-indexed 0..3
      this.rgba = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
      this.vram = new Uint8Array(0x2000);
      this.wram = new Uint8Array(0x2000);
      this.oam = new Uint8Array(0xA0);
      this.hram = new Uint8Array(0x7F);
      this.io = new Uint8Array(0x80);
      this.paletteName = 'dmg';
      this.cpu = new CPU(this);
      this.apu = options.apu === false ? null : new APU({ sampleRate: options.sampleRate || 48000 });
      this.cart = null;
      this.cycles = 0; this.frameSerial = 0;
      this.totalFrames = 0;
      this.lastFrameCycles = 0;
      this.buttons = { right: false, left: false, up: false, down: false, a: false, b: false, select: false, start: false };
      this.reset();
      if (romBytes) this.loadROM(romBytes, options);
    }

    // ---- cartridge ---------------------------------------------------------
    loadROM(input, options = {}) {
      const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
      if (bytes.length < 0x150) throw new Error('ROM is too short to be a Game Boy cartridge');
      this.options = Object.assign({}, this.options, options);
      let title = '';
      for (let i = 0x134; i < 0x14C; i++) { const c = bytes[i]; if (c === 0) break; if (c >= 32 && c < 127) title += String.fromCharCode(c); }
      const type = bytes[0x147], romCode = bytes[0x148], ramCode = bytes[0x149];
      const bankCounts = [0, 4, 8, 16, 32, 64, 128, 256, 512, 72, 80, 96];
      const ramSizes = [0, 0x800, 0x2000, 0x8000, 0x20000, 0x10000];
      let romBanks = bankCounts[romCode] || Math.max(2, Math.ceil(bytes.length / 0x4000));
      romBanks = Math.max(2, romBanks);
      const image = new Uint8Array(romBanks * 0x4000);
      image.set(bytes.subarray(0, Math.min(bytes.length, image.length)));
      // Header checksum fixes the post-boot A register on hardware.
      let chk = 0; for (let i = 0x134; i <= 0x14C; i++) chk = (chk - bytes[i] - 1) & 0xFF;
      const validHeader = chk === bytes[0x14D];
      const mbcType = (type >= 0x01 && type <= 0x03) ? 'MBC1' : 'ROM';
      this.cart = {
        title: title || options.name || 'UNTITLED', bytes: image, originalBytes: bytes,
        type, typeLabel: type === 0 ? 'ROM ONLY' : type === 1 ? 'MBC1' : type === 2 ? 'MBC1+RAM' : type === 3 ? 'MBC1+RAM+BATTERY' : ('TYPE $' + type.toString(16).toUpperCase()),
        romBanks, ramSize: ramSizes[ramCode] || 0, ramCode, romCode, headerChecksum: chk, validHeader,
        mbc: mbcType, ram: new Uint8Array(Math.max(0x2000, ramSizes[ramCode] || 0)), ramEnabled: mbcType === 'ROM',
        romBankLow: 1, bankHigh: 0, mode: 0, hasBattery: type === 3
      };
      this.reset();
      return this.cart;
    }

    reset() {
      this.cpu.reset();
      this.vram.fill(0); this.wram.fill(0); this.oam.fill(0); this.hram.fill(0); this.io.fill(0);
      this.framebuffer.fill(0);
      this.cycles = 0; this.totalFrames = 0; this.frameSerial = 0;
      // Timer
      this.divCounter = 0; this.timerReload = 0;
      this.tima = 0; this.tma = 0;
      // Serial
      this.sb = 0; this.sc = 0; this.serialClock = 0; this.serialBits = 0; this.serialByte = 0;
      // Joypad
      this.p1Select = 0x30;
      // PPU
      this.lcdc = 0x91; this.statEn = 0; this.scy = 0; this.scx = 0; this.ly = 0; this.lyc = 0;
      this.bgp = 0xFC; this.obp0 = 0xFF; this.obp1 = 0xFF; this.wy = 0; this.wx = 0;
      this.ppuDot = 0; this.ppuMode = 1; this.lycSignal = false; this.windowLine = 0;
      this.ppuStatLine = false;
      this.ie = 0;
      this.io[0x00] = 0xCF; this.io[0x40] = this.lcdc; this.io[0x41] = 0x85; this.io[0x47] = this.bgp; this.io[0x48] = this.obp0; this.io[0x49] = this.obp1;
      this.startLine(true);
      this.frameReady = true;
      if (this.cart) this.cpu.A = this.cart.validHeader ? 0x01 : 0xFF;
      if (this.apu) this.apu.reset();
    }

    // ---- memory bus --------------------------------------------------------
    read(addr) { return this.read8(addr); }
    write(addr, value) { this.write8(addr, value); }
    read8(addr) {
      addr &= 0xFFFF;
      if (addr < 0x8000) return this.readCartROM(addr);
      if (addr < 0xA000) return this.readVRAM(addr);
      if (addr < 0xC000) return this.readCartRAM(addr);
      if (addr < 0xE000) return this.wram[addr - 0xC000];
      if (addr < 0xFE00) return this.wram[addr - 0xE000];
      if (addr < 0xFEA0) return this.readOAM(addr - 0xFE00);
      if (addr < 0xFF00) return 0xFF;
      if (addr < 0xFF80) return this.readIO(addr);
      if (addr < 0xFFFF) return this.hram[addr - 0xFF80];
      return this.ie;
    }
    write8(addr, v) {
      addr &= 0xFFFF; v &= 0xFF;
      if (addr < 0x8000) return this.writeCart(addr, v);
      if (addr < 0xA000) return this.writeVRAM(addr, v);
      if (addr < 0xC000) return this.writeCartRAM(addr, v);
      if (addr < 0xE000) { this.wram[addr - 0xC000] = v; return; }
      if (addr < 0xFE00) { this.wram[addr - 0xE000] = v; return; }
      if (addr < 0xFEA0) return this.writeOAM(addr - 0xFE00, v);
      if (addr < 0xFF00) return;
      if (addr < 0xFF80) return this.writeIO(addr, v);
      if (addr < 0xFFFF) { this.hram[addr - 0xFF80] = v; return; }
      this.ie = v;
    }
    readVRAM(addr) {
      if ((this.lcdc & 0x80) && this.ppuMode === 3) return 0xFF;
      return this.vram[addr - 0x8000];
    }
    writeVRAM(addr, v) { if ((this.lcdc & 0x80) && this.ppuMode === 3) return; this.vram[addr - 0x8000] = v; }
    readOAM(i) { if ((this.lcdc & 0x80) && (this.ppuMode === 2 || this.ppuMode === 3)) return 0xFF; return this.oam[i]; }
    writeOAM(i, v) { if ((this.lcdc & 0x80) && (this.ppuMode === 2 || this.ppuMode === 3)) return; this.oam[i] = v; }

    readCartROM(addr) {
      if (!this.cart) return 0xFF;
      let bank = 0;
      if (addr >= 0x4000) {
        bank = ((this.cart.bankHigh << 5) | this.cart.romBankLow) & (this.cart.romBanks - 1);
        if (this.cart.mbc === 'MBC1' && (bank & 0x1F) === 0) bank = (bank & ~0x1F) | 1;
      } else if (this.cart.mbc === 'MBC1' && this.cart.mode === 1) {
        bank = (this.cart.bankHigh << 5) & (this.cart.romBanks - 1);
      }
      return this.cart.bytes[bank * 0x4000 + (addr & 0x3FFF)] || 0;
    }
    writeCart(addr, v) {
      if (!this.cart) return;
      if (this.cart.mbc === 'MBC1') {
        if (addr < 0x2000) this.cart.ramEnabled = (v & 0x0F) === 0x0A;
        else if (addr < 0x4000) this.cart.romBankLow = v & 0x1F || 1;
        else if (addr < 0x6000) this.cart.bankHigh = v & 0x03;
        else this.cart.mode = v & 1;
      }
    }
    readCartRAM(addr) {
      if (!this.cart) return 0xFF;
      const c = this.cart;
      if (c.mbc === 'ROM') return c.ram.length ? c.ram[(addr - 0xA000) % c.ram.length] : 0xFF;
      if (!c.ramEnabled) return 0xFF;
      const bank = c.mode ? (c.bankHigh % Math.max(1, c.ram.length / 0x2000)) : 0;
      return c.ram[bank * 0x2000 + (addr - 0xA000)] || 0;
    }
    writeCartRAM(addr, v) {
      if (!this.cart) return;
      const c = this.cart;
      if (c.mbc === 'ROM') { if (c.ram.length) c.ram[(addr - 0xA000) % c.ram.length] = v; return; }
      if (!c.ramEnabled) return;
      const bank = c.mode ? (c.bankHigh % Math.max(1, c.ram.length / 0x2000)) : 0;
      c.ram[bank * 0x2000 + (addr - 0xA000)] = v;
    }

    // ---- IO / registers ----------------------------------------------------
    readIO(addr) {
      const r = addr & 0x7F;
      if (this.apu && ((addr >= 0xFF10 && addr <= 0xFF26) || (addr >= 0xFF30 && addr <= 0xFF3F))) return this.apu.read(addr);
      switch (addr) {
        case 0xFF00: return this.readJoypad();
        case 0xFF01: return this.sb;
        case 0xFF02: return this.sc | 0x7E;
        case 0xFF04: return (this.divCounter >> 8) & 0xFF;
        case 0xFF05: return this.tima;
        case 0xFF06: return this.tma;
        case 0xFF07: return (this.io[0x07] & 0x07) | 0xF8;
        case 0xFF0F: return (this.io[0x0F] & 0x1F) | 0xE0;
        case 0xFF40: return this.lcdc;
        case 0xFF41: return 0x80 | (this.statEn & 0x78) | (this.ly === this.lyc ? 0x04 : 0) | ((this.lcdc & 0x80) ? this.ppuMode : 0);
        case 0xFF44: return this.ly;
        case 0xFF45: return this.lyc;
        case 0xFF46: return this.io[0x46] || 0xFF;
        case 0xFF47: return this.bgp;
        case 0xFF48: return this.obp0;
        case 0xFF49: return this.obp1;
        case 0xFF4A: return this.wy;
        case 0xFF4B: return this.wx;
        default: return this.io[r] === undefined ? 0xFF : (this.io[r] | 0);
      }
    }
    writeIO(addr, v) {
      const r = addr & 0x7F;
      if (this.apu && ((addr >= 0xFF10 && addr <= 0xFF26) || (addr >= 0xFF30 && addr <= 0xFF3F))) {
        if (addr >= 0xFF30) this.apu.writeWave(addr, v); else this.apu.write(addr, v);
        if (addr >= 0xFF10 && addr <= 0xFF26) this.io[r] = v;
        return;
      }
      switch (addr) {
        case 0xFF00: this.p1Select = v & 0x30; break;
        case 0xFF01: this.sb = v; break;
        case 0xFF02: this.sc = v; if ((v & 0x81) === 0x81) { this.serialClock = 0; this.serialBits = 0; this.serialByte = 0; } break;
        case 0xFF04: this.divCounter = 0; break;
        case 0xFF05: this.tima = v; this.timerReload = 0; break;
        case 0xFF06: this.tma = v; break;
        case 0xFF07: this.io[0x07] = v & 0x07; break;
        case 0xFF0F: this.io[0x0F] = v & 0x1F; break;
        case 0xFF40: this.writeLCDC(v); break;
        case 0xFF41: this.writeSTAT(v); break;
        case 0xFF44: break; // LY is read-only
        case 0xFF45: this.lyc = v; this.updateLyc(); break;
        case 0xFF46: this.doDMA(v); break;
        case 0xFF47: this.bgp = v; break;
        case 0xFF48: this.obp0 = v; break;
        case 0xFF49: this.obp1 = v; break;
        case 0xFF4A: this.wy = v; break;
        case 0xFF4B: this.wx = v; break;
        default:
          if (addr >= 0xFF10 && addr <= 0xFF26) { this.io[r] = v; if (this.apu) this.apu.write(addr, v); }
          else if (addr >= 0xFF30 && addr <= 0xFF3F) { this.io[r - 0x10] = v; if (this.apu) this.apu.writeWave(addr, v); }
          else this.io[r] = v;
      }
    }
    requestInterrupt(bit) { this.io[0x0F] = (this.io[0x0F] | (1 << bit)) & 0x1F; }
    doDMA(src) {
      const base = src << 8; const tmp = new Uint8Array(160);
      for (let i = 0; i < 160; i++) { let a = (base + i) & 0xFFFF; tmp[i] = (a >= 0xFE00 && a < 0xFEA0) ? 0xFF : this.read8(a); }
      this.oam.set(tmp); this.io[0x46] = src;
    }

    // ---- joypad ------------------------------------------------------------
    setButton(name, pressed) {
      const key = String(name).toLowerCase();
      if (!(key in this.buttons)) return;
      const was = this.buttons[key]; this.buttons[key] = !!pressed;
      if (was !== !!pressed) {
        const dirs = ['right', 'left', 'up', 'down'], acts = ['a', 'b', 'select', 'start'];
        const selected = dirs.includes(key) ? !(this.p1Select & 0x10) : !(this.p1Select & 0x20);
        if (selected && pressed) this.requestInterrupt(4);
      }
    }
    readJoypad() {
      let low = 0x0F;
      if (!(this.p1Select & 0x10)) {
        if (this.buttons.right) low &= ~1; if (this.buttons.left) low &= ~2;
        if (this.buttons.up) low &= ~4; if (this.buttons.down) low &= ~8;
      }
      if (!(this.p1Select & 0x20)) {
        if (this.buttons.a) low &= ~1; if (this.buttons.b) low &= ~2;
        if (this.buttons.select) low &= ~4; if (this.buttons.start) low &= ~8;
      }
      return 0xC0 | this.p1Select | low;
    }

    // ---- PPU ---------------------------------------------------------------
    writeLCDC(v) {
      const wasOn = !!(this.lcdc & 0x80); this.lcdc = v; this.io[0x40] = v;
      const on = !!(v & 0x80);
      if (wasOn && !on) {
        this.ppuDot = 0; this.ly = 0; this.ppuMode = 0; this.windowLine = 0;
        this.framebuffer.fill(0); this.frameReady = true;
      } else if (!wasOn && on) {
        this.ppuDot = 0; this.ly = 0; this.windowLine = 0; this.startLine(true);
      } else if (on) this.updateStatLine();
    }
    writeSTAT(v) { this.statEn = (this.statEn & 0x07) | (v & 0x78); this.io[0x41] = v; }
    updateLyc() {
      const eq = this.ly === this.lyc;
      if (eq && !this.lycSignal && (this.lcdc & 0x80) && (this.statEn & 0x40)) this.requestInterrupt(1);
      this.lycSignal = eq;
    }
    statCondition() {
      if (!(this.lcdc & 0x80)) return false;
      if (this.ppuMode === 0 && (this.statEn & 0x08)) return true;
      if (this.ppuMode === 1 && (this.statEn & 0x10)) return true;
      if (this.ppuMode === 2 && (this.statEn & 0x20)) return true;
      return false;
    }
    checkStatInt() { const active = this.statCondition(); if (active && !this.ppuStatLine) this.requestInterrupt(1); this.ppuStatLine = active; }
    startLine(first) {
      if (!(this.lcdc & 0x80)) return;
      if (this.ly < 144) { this.ppuMode = 2; this.windowLine = 0; this.ppuStatLine = false; this.updateLyc(); this.checkStatInt(); }
    }
    tickPPU(t) {
      if (!(this.lcdc & 0x80)) return;
      for (let i = 0; i < t; i++) {
        this.ppuDot++;
        // Enter modes at exact dot thresholds.
        if (this.ly < 144) {
          if (this.ppuDot === 80) { this.ppuMode = 3; this.ppuStatLine = false; }
          else if (this.ppuDot === 252) { this.renderScanline(this.ly); this.ppuMode = 0; this.ppuStatLine = false; this.checkStatInt(); }
        }
        if (this.ppuDot >= 456) {
          this.ppuDot = 0; this.ly++;
          if (this.ly === 144) {
            this.ppuMode = 1; this.ppuStatLine = false; this.updateLyc(); this.requestInterrupt(0); this.checkStatInt();
          } else if (this.ly > 153) {
            this.ly = 0; this.totalFrames++; this.frameSerial++; this.frameReady = true;
            this.startLine(false);
          } else if (this.ly < 144) {
            this.startLine(false);
          } else {
            this.updateLyc();
          }
        }
      }
    }
    rawPixel(mapBase, px, py) {
      const tx = px >> 3, ty = py >> 3;
      const tile = this.vram[(mapBase + ((ty & 31) << 5) + (tx & 31)) & 0x1FFF];
      const signed = !(this.lcdc & 0x10);
      const base = signed ? 0x1000 + (((tile << 24) >> 24) * 16) : (tile * 16);
      const addr = (base + (py & 7) * 2) & 0x1FFF;
      const lo = this.vram[addr], hi = this.vram[(addr + 1) & 0x1FFF];
      const bit = 7 - (px & 7);
      return ((lo >> bit) & 1) | (((hi >> bit) & 1) << 1);
    }
    renderScanline(y) {
      if (y < 0 || y >= HEIGHT) return;
      const base = y * WIDTH, lcdc = this.lcdc;
      const bgMap = (lcdc & 0x08) ? 0x1C00 : 0x1800;
      const winMap = (lcdc & 0x40) ? 0x1C00 : 0x1800;
      const bgEnabled = !!(lcdc & 0x01), winEnabled = !!(lcdc & 0x20) && !!this.wx && this.wx <= 166;
      const winY = y - this.wy, winActive = winEnabled && bgEnabled && winY >= 0;
      if (winActive) this.windowLine = winY;
      const raw = new Uint8Array(WIDTH);
      for (let x = 0; x < WIDTH; x++) {
        let idx = 0;
        if (bgEnabled) {
          const wxCandidate = x - (this.wx - 7);
          if (winActive && wxCandidate >= 0) idx = this.rawPixel(winMap, wxCandidate, this.windowLine);
          else idx = this.rawPixel(bgMap, (x + this.scx) & 255, (y + this.scy) & 255);
        }
        raw[x] = idx;
        this.framebuffer[base + x] = (this.bgp >> (idx * 2)) & 3;
      }
      if (!(lcdc & 0x02)) return; // sprites disabled
      const h = (lcdc & 0x04) ? 16 : 8;
      const list = [];
      for (let i = 0; i < 40; i++) {
        const o = i * 4, sy = this.oam[o] - 16, sx = this.oam[o + 1] - 8;
        if (y >= sy && y < sy + h) { list.push({ i, sy, sx, tile: this.oam[o + 2], attr: this.oam[o + 3] }); if (list.length === 10) break; }
      }
      // DMG priority: lower X wins; ties go to the lower OAM index.
      list.sort((a, b) => a.sx - b.sx || a.i - b.i);
      const hidden = new Uint8Array(WIDTH); // tracks whether a higher-priority sprite already owns the pixel (even if transparent? transparent pixels are not exclusive)
      for (const s of list) {
        let row = y - s.sy;
        if (s.attr & 0x40) row = h - 1 - row;
        let tile = s.tile;
        if (h === 16) tile = (tile & 0xFE) + (row >= 8 ? 1 : 0);
        row &= 7;
        const addr = tile * 16 + row * 2;
        const lo = this.vram[(addr) & 0x1FFF], hi = this.vram[(addr + 1) & 0x1FFF];
        for (let k = 0; k < 8; k++) {
          const px = s.sx + k; if (px < 0 || px >= WIDTH) continue;
          if (hidden[px]) continue;
          const bit = (s.attr & 0x20) ? k : 7 - k;
          const idx = ((lo >> bit) & 1) | (((hi >> bit) & 1) << 1);
          if (idx === 0) continue; // transparent lets lower-priority sprites show through
          hidden[px] = 1;
          if ((s.attr & 0x80) && raw[px] !== 0) continue; // behind BG
          const pal = (s.attr & 0x10) ? this.obp1 : this.obp0;
          this.framebuffer[base + px] = (pal >> (idx * 2)) & 3;
        }
      }
    }
    toRGBA(paletteName) {
      const name = paletteName || this.paletteName || 'dmg';
      const pal = PALETTES[name] || PALETTES.dmg;
      const rgb = pal.map(h => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)]);
      const out = this.rgba;
      for (let i = 0, j = 0; i < this.framebuffer.length; i++, j += 4) {
        const c = rgb[this.framebuffer[i] & 3];
        out[j] = c[0]; out[j + 1] = c[1]; out[j + 2] = c[2]; out[j + 3] = 255;
      }
      return out;
    }
    screenRGBA() { return this.toRGBA(); }

    // ---- serial ------------------------------------------------------------
    tickSerial(t) {
      if ((this.sc & 0x81) !== 0x81) return;
      this.serialClock += t;
      while (this.serialClock >= 512 && this.serialBits < 8) {
        this.serialClock -= 512;
        this.serialByte = ((this.serialByte << 1) | ((this.sb >> 7) & 1)) & 0xFF;
        this.sb = ((this.sb << 1) | 1) & 0xFF;
        this.serialBits++;
        if (this.serialBits === 8) {
          this.sc &= 0x7F; this.io[0x02] = this.sc;
          this.requestInterrupt(3);
          if (this.options.onSerial) this.options.onSerial(this.serialByte);
          this.lastSerialByte = this.serialByte;
          break;
        }
      }
    }

    // ---- timer -------------------------------------------------------------
    tickTimer(t) {
      const tac = this.io[0x07];
      const bit = [9, 3, 5, 7][tac & 3];
      const mask = 1 << bit, enabled = !!(tac & 4);
      for (let i = 0; i < t; i++) {
        if (this.timerReload > 0) {
          this.timerReload--;
          if (this.timerReload === 0) { this.tima = this.tma; this.requestInterrupt(2); }
        }
        const prev = this.divCounter;
        this.divCounter = (this.divCounter + 1) & 0xFFFF;
        if (!enabled) continue;
        // Falling edge of selected bit (with falling-edge quirk on bit changes).
        if ((prev & mask) && !(this.divCounter & mask)) {
          if (this.tima === 0xFF) {
            this.tima = 0; this.timerReload = 4; // reload after overflow (request raised on reload)
          } else this.tima = (this.tima + 1) & 0xFF;
        }
      }
    }

    // ---- execution ---------------------------------------------------------
    pendingInterrupts() { return (this.io[0x0F] & this.read8(0xFFFF) & 0x1F); }
    serviceInterrupt() {
      const pending = this.pendingInterrupts();
      if (!pending) return 4;
      let bit = 0; while (!(pending & (1 << bit))) bit++;
      this.io[0x0F] &= ~(1 << bit) & 0x1F;
      this.cpu.ime = false; this.cpu.imeDelay = false; this.cpu.halted = false;
      this.cpu.push(this.cpu.PC);
      this.cpu.PC = 0x0040 + bit * 8;
      return 20;
    }
    tick(t) {
      this.cycles += t;
      this.tickPPU(t);
      this.tickTimer(t);
      this.tickSerial(t);
      if (this.apu) this.apu.tick(t);
    }
    step() {
      let t;
      if (this.cpu.stopped) { t = 4; }
      else if (this.cpu.halted) {
        if (!this.pendingInterrupts()) { t = 4; this.cpu.lastCycles = 4; this.tick(4); return 4; }
        this.cpu.halted = false; // waking does not change IME
      }
      if (!(this.cpu.halted && !this.cpu.ime) && this.cpu.ime && !this.cpu.imeDelay && this.pendingInterrupts()) t = this.serviceInterrupt();
      else if (!this.cpu.stopped) t = this.cpu.step();
      else t = 4;
      this.tick(t);
      return t;
    }
    runFrame(maxCycles = 150000) {
      const start = this.frameSerial; let total = 0;
      while (this.frameSerial === start && total < maxCycles) { total += this.step(); }
      this.lastFrameCycles = total;
      return total;
    }
    saveRAM() { return this.cart ? this.cart.ram : new Uint8Array(0); }
    loadSaveRAM(bytes) { if (this.cart && bytes && bytes.length) this.cart.ram.set(bytes.subarray(0, Math.min(bytes.length, this.cart.ram.length))); }
  }
  GameBoy.PALETTES = PALETTES;
  GameBoy.WIDTH = WIDTH; GameBoy.HEIGHT = HEIGHT;
  return GameBoy;
});
