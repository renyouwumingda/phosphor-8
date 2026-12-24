/* LUMEN · browser field unit — drives the in-repo PHOSPHOR–8 emulator core. */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const FRAME_MS = 1000 / 60;
  const SAVE_KEY = 'lumen.phosphor8.battery.v1';
  const PALETTE_KEY = 'lumen.phosphor8.palette.v1';
  const PALETTES = ['dmg', 'amber', 'lab'];

  const canvas = $('lcd');
  const ctx2d = canvas.getContext('2d', { alpha: false });
  const imageData = ctx2d.createImageData(160, 144);
  const shell = $('shell');
  const gate = $('powerGate');
  const gateKicker = gate.querySelector('.gate-kicker');
  const gateTitle = $('gateTitle');
  const gateSub = $('gateSub');
  const topStatus = $('topStatus');
  const powerBtn = $('powerBtn');
  const resetBtn = $('resetBtn');
  const powerLabel = $('powerLabel');
  const telemetry = $('telemetry');
  const playStatus = $('playStatus');
  const tNight = $('tNight');
  const tScore = $('tScore');
  const tBest = $('tBest');
  const tOil = $('tOil');
  const tGlow = $('tGlow');
  const glowFill = $('glowFill');
  const glowTrack = $('glowTrack');
  const muteBtn = $('muteBtn');
  const muteText = $('muteText');
  const volume = $('volume');
  const volumeOut = $('volumeOut');
  const batteryNote = $('batteryNote');
  const srStatus = $('srStatus');
  const paletteBtns = Array.from(document.querySelectorAll('[data-palette-btn]'));
  const gameButtons = Array.from(document.querySelectorAll('[data-button]'));

  const audio = {
    ctx: null,
    master: null,
    volume: 0.62,
    muted: false,
    nextTime: 0,
    unavailable: false
  };

  let rom = null;
  let gb = null;
  let running = false;
  let rafId = 0;
  let lastTime = 0;
  let accumulator = 0;
  let frameCount = 0;
  let lastPainted = -1;
  let lastTelemetryAt = 0;
  let lastSaved = null;
  let flashTimer = 0;
  let selectedPalette = 'dmg';

  function announce(message) {
    srStatus.textContent = '';
    window.setTimeout(() => { srStatus.textContent = message; }, 20);
  }

  function bytesFromBase64(text) {
    const raw = window.atob(text);
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }

  function base64FromBytes(bytes) {
    let raw = '';
    const stride = 0x2000;
    for (let i = 0; i < bytes.length; i += stride) {
      raw += String.fromCharCode.apply(null, bytes.subarray(i, Math.min(i + stride, bytes.length)));
    }
    return window.btoa(raw);
  }

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function pad(value, width) { return String(Math.max(0, value)).padStart(width, '0'); }

  /* ---------- palette ---------- */
  function updatePaletteButtons() {
    for (const btn of paletteBtns) {
      const active = btn.dataset.paletteBtn === selectedPalette;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
  }

  function setPalette(name, remember) {
    if (!PALETTES.includes(name)) return;
    selectedPalette = name;
    shell.dataset.palette = name;
    if (gb) {
      gb.paletteName = name;
      paint();
    }
    updatePaletteButtons();
    if (remember) {
      try { window.localStorage.setItem(PALETTE_KEY, name); } catch (_) { /* private mode */ }
    }
  }

  /* ---------- audio ---------- */
  function applyVolume(feedback) {
    if (audio.master && audio.ctx) {
      const target = audio.muted ? 0 : audio.volume;
      audio.master.gain.setTargetAtTime(target, audio.ctx.currentTime, 0.012);
    }
    if (feedback) {
      muteBtn.setAttribute('aria-pressed', String(audio.muted));
      muteBtn.setAttribute('aria-label', audio.muted ? '恢复声音' : '静音');
      muteBtn.title = audio.muted ? '恢复声音' : '静音';
      muteText.textContent = audio.muted ? '已静音' : '声音开';
    }
  }

  function setVolume(percent) {
    const pct = clamp(Math.round(Number(percent) || 0), 0, 100);
    audio.volume = pct / 100;
    volume.value = String(pct);
    volume.style.setProperty('--pct', pct + '%');
    volumeOut.textContent = String(pct);
    if (pct > 0 && audio.muted) setMuted(false);
    else applyVolume(true);
  }

  function setMuted(muted) {
    audio.muted = !!muted;
    applyVolume(true);
  }

  function setupAudio() {
    if (audio.ctx || audio.unavailable) return;
    const AudioCtor = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtor) { audio.unavailable = true; return; }
    try {
      audio.ctx = new AudioCtor({ latencyHint: 'interactive' });
      audio.master = audio.ctx.createGain();
      audio.master.gain.value = audio.muted ? 0 : audio.volume;
      audio.master.connect(audio.ctx.destination);
      audio.nextTime = 0;
    } catch (err) {
      console.warn('LUMEN audio unavailable:', err);
      audio.unavailable = true;
      audio.ctx = null;
      audio.master = null;
    }
  }

  function drainAudio() {
    if (!gb || !gb.apu) return;
    const samples = gb.apu.drainSamples();
    if (!audio.ctx || !audio.master || audio.ctx.state !== 'running') {
      audio.nextTime = 0;
      return;
    }
    if (!samples.length) return;
    try {
      const sampleRate = audio.ctx.sampleRate;
      const buffer = audio.ctx.createBuffer(1, samples.length, sampleRate);
      buffer.getChannelData(0).set(samples);
      const source = audio.ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(audio.master);
      const now = audio.ctx.currentTime;
      if (!audio.nextTime || audio.nextTime < now + 0.004) audio.nextTime = now + 0.055;
      source.start(audio.nextTime);
      audio.nextTime += buffer.duration;
    } catch (err) {
      console.warn('LUMEN audio scheduling failed:', err);
    }
  }

  /* ---------- battery-backed cartridge RAM ---------- */
  function flashBattery() {
    batteryNote.classList.add('is-flash');
    window.clearTimeout(flashTimer);
    flashTimer = window.setTimeout(() => batteryNote.classList.remove('is-flash'), 1000);
  }

  function persistBattery() {
    if (!gb || !gb.cart) return;
    let encoded;
    try { encoded = base64FromBytes(gb.saveRAM()); } catch (_) { return; }
    if (encoded === lastSaved) return;
    try {
      window.localStorage.setItem(SAVE_KEY, encoded);
      lastSaved = encoded;
      flashBattery();
    } catch (_) {
      batteryNote.textContent = '◈ 存档仅本次有效';
      batteryNote.title = '当前浏览器不允许本地存储，电池存档只在本次会话有效';
    }
  }

  /* ---------- engine ---------- */
  function initEngine() {
    setupAudio();
    const rate = audio.ctx ? audio.ctx.sampleRate : 48000;
    gb = new window.PhosphorGB(rom, { sampleRate: rate });
    gb.paletteName = selectedPalette;
    let loadedBattery = false;
    try {
      const stored = window.localStorage.getItem(SAVE_KEY);
      if (stored) {
        const saved = bytesFromBase64(stored);
        if (saved.length === gb.cart.ram.length) {
          gb.loadSaveRAM(saved);
          loadedBattery = true;
        }
      }
    } catch (_) { /* no stored battery available */ }
    lastSaved = base64FromBytes(gb.saveRAM());
    batteryNote.title = loadedBattery
      ? '已读取上次的卡带电池存档；之后自动写入本地'
      : '卡带电池就绪；之后自动写入本地';
    if (audio.unavailable) {
      muteBtn.disabled = true;
      muteText.textContent = '无音频';
      muteBtn.title = '当前浏览器没有可用的 Web Audio';
    }
    applyVolume(true);
    lastPainted = -1;
    paint();
  }

  function paint() {
    if (!gb) return;
    const serial = gb.frameSerial + ':' + gb.paletteName;
    if (serial === lastPainted) return;
    const rgba = gb.toRGBA(gb.paletteName);
    imageData.data.set(rgba);
    ctx2d.putImageData(imageData, 0, 0);
    lastPainted = serial;
  }

  function emulateOneFrame() {
    if (!gb) return;
    gb.runFrame();
    drainAudio();
    frameCount++;
    if (frameCount % 30 === 0) persistBattery();
  }

  function tick(now) {
    if (!running) return;
    const delta = Math.max(0, Math.min(100, now - lastTime));
    lastTime = now;
    accumulator += delta;
    let steps = 0;
    while (accumulator >= FRAME_MS && steps < 3) {
      emulateOneFrame();
      accumulator -= FRAME_MS;
      steps++;
    }
    if (steps === 3 && accumulator > FRAME_MS) accumulator = 0;
    paint();
    if (now - lastTelemetryAt >= 80) updateTelemetry(now);
    rafId = window.requestAnimationFrame(tick);
  }

  /* ---------- power ---------- */
  function updatePowerUI() {
    document.body.classList.toggle('is-live', running);
    powerBtn.setAttribute('aria-pressed', String(running));
    powerBtn.setAttribute('aria-label', running ? '关闭电源' : '接通电源');
    powerLabel.textContent = running ? 'POWER ON' : 'POWER';
    topStatus.textContent = running ? '正在守夜 · LIVE' : (gb ? '已断电 · STANDBY' : '电源关闭 · OFF');
  }

  async function powerOn() {
    if (running) return;
    if (!rom) {
      gateTitle.textContent = '卡带未就绪';
      gateSub.textContent = '请通过本地服务器或完整项目打开此页面';
      return;
    }
    gateTitle.textContent = '正在点亮…';
    try {
      if (!gb) initEngine();
    } catch (err) {
      console.error(err);
      gateTitle.textContent = '启动失败';
      gateSub.textContent = String(err && err.message ? err.message : err);
      return;
    }
    running = true;
    accumulator = 0;
    frameCount = 0;
    gate.classList.add('is-hidden');
    gate.setAttribute('aria-hidden', 'true');
    updatePowerUI();
    updateTelemetry(performance.now());
    announce('电源已接通。LUMEN 卡带开始运行。');
    if (audio.ctx) {
      try { await audio.ctx.resume(); } catch (_) { /* audio may stay suspended */ }
      audio.nextTime = 0;
    }
    if (!running) return;
    lastTime = performance.now();
    rafId = window.requestAnimationFrame(tick);
  }

  function powerOff() {
    if (!running) return;
    running = false;
    window.cancelAnimationFrame(rafId);
    rafId = 0;
    releaseAllInputs();
    persistBattery();
    if (audio.ctx && audio.ctx.state === 'running') {
      audio.ctx.suspend().catch(() => {});
    }
    audio.nextTime = 0;
    gateKicker.textContent = 'STANDBY / 待机';
    gateTitle.textContent = '重新接通电源';
    gateSub.textContent = '游戏停在原处 · 电池存档已保留';
    gate.classList.remove('is-hidden');
    gate.removeAttribute('aria-hidden');
    updatePowerUI();
    updateTelemetry(performance.now());
    announce('电源已关闭。进度暂停在当前帧。');
  }

  function resetGame() {
    resetBtn.classList.add('is-down');
    window.setTimeout(() => resetBtn.classList.remove('is-down'), 130);
    if (!gb || !running) {
      announce('游戏机尚未接通电源。');
      return;
    }
    releaseAllInputs();
    gb.reset();
    gb.paletteName = selectedPalette;
    if (gb.apu) gb.apu.reset();
    audio.nextTime = 0;
    accumulator = 0;
    lastTime = performance.now();
    lastPainted = -1;
    frameCount = 0;
    paint();
    updateTelemetry(performance.now());
    announce('游戏已复位。卡带电池中的最高分仍然保留。');
  }

  /* ---------- telemetry ---------- */
  function setMetric(el, text) {
    if (el.textContent !== text) el.textContent = text;
  }

  function updateTelemetry(now) {
    lastTelemetryAt = now;
    if (!gb || !running) {
      telemetry.dataset.state = 'off';
      setMetric(playStatus, '等待通电');
      setMetric(tNight, '—');
      setMetric(tScore, '—');
      setMetric(tBest, '—');
      setMetric(tOil, '—');
      setMetric(tGlow, '— / —');
      tOil.setAttribute('aria-label', '灯油余量');
      glowFill.style.width = '0%';
      glowTrack.setAttribute('aria-valuenow', '0');
      return;
    }

    const w = gb.wram;
    const state = w[0x0100];
    const paused = !!w[0x0101];
    const score = w[0x0109] | (w[0x010A] << 8);
    const best = w[0x010B] | (w[0x010C] << 8);
    const night = w[0x010D];
    const glow = w[0x010E];
    const target = w[0x010F];
    const oil = clamp(w[0x0110], 0, 3);
    let uiState, status, nightText, oilText, glowText, pct;

    // Losing the last oil drop commits BEST to cartridge RAM inside the game.
    // Flush that commit as soon as the state is observed, rather than waiting
    // for the periodic battery checkpoint half a second later.
    if (state === 3 && telemetry.dataset.state !== 'over') persistBattery();

    if (state === 1) {
      uiState = paused ? 'paused' : 'running';
      status = paused ? '暂停中' : '守夜中';
      nightText = pad(night, 2);
      oilText = '●'.repeat(oil) + '○'.repeat(3 - oil);
      glowText = glow + ' / ' + target;
      pct = target > 0 ? clamp(glow / target * 100, 0, 100) : 0;
    } else if (state === 2) {
      uiState = 'clear';
      status = '此夜已明';
      nightText = pad(night, 2);
      oilText = '●'.repeat(oil) + '○'.repeat(3 - oil);
      glowText = glow + ' / ' + target;
      pct = 100;
    } else if (state === 3) {
      uiState = 'over';
      status = '灯熄了';
      nightText = pad(night, 2);
      oilText = '●'.repeat(oil) + '○'.repeat(3 - oil);
      glowText = target > 0 ? glow + ' / ' + target : '— / —';
      pct = target > 0 ? clamp(glow / target * 100, 0, 100) : 0;
    } else {
      uiState = 'running';
      status = '等待开始';
      nightText = '—';
      oilText = '—';
      glowText = '— / —';
      pct = 0;
    }

    telemetry.dataset.state = uiState;
    setMetric(playStatus, status);
    setMetric(tNight, nightText);
    setMetric(tScore, pad(score, 5));
    setMetric(tBest, pad(best, 5));
    setMetric(tOil, oilText);
    tOil.setAttribute('aria-label', state >= 1 ? '灯油余量 ' + oil + ' / 3' : '灯油余量');
    setMetric(tGlow, glowText);
    glowFill.style.width = pct.toFixed(1) + '%';
    glowTrack.setAttribute('aria-valuenow', String(Math.round(pct)));
  }

  /* ---------- input ---------- */
  function paintButton(name, down) {
    for (const el of gameButtons) {
      if (el.dataset.button === name) el.classList.toggle('is-down', !!down);
    }
  }

  function pressButton(name, down) {
    if (!gb) return;
    gb.setButton(name, !!down);
    paintButton(name, down);
  }

  function releaseAllInputs() {
    if (gb) {
      for (const name of ['left', 'right', 'a', 'start']) gb.setButton(name, false);
    }
    for (const el of gameButtons) el.classList.remove('is-down');
  }

  function bindTouchInput() {
    for (const el of gameButtons) {
      const name = el.dataset.button;
      let keyboardPulse = 0;
      const down = (event) => {
        if (!running) return;
        if (event.pointerType === 'mouse' && event.button !== 0) return;
        event.preventDefault();
        try { el.setPointerCapture(event.pointerId); } catch (_) {}
        pressButton(name, true);
      };
      const up = (event) => {
        if (!running) { el.classList.remove('is-down'); return; }
        if (event) event.preventDefault();
        pressButton(name, false);
      };
      el.addEventListener('pointerdown', down);
      el.addEventListener('pointerup', up);
      el.addEventListener('pointercancel', up);
      el.addEventListener('lostpointercapture', () => { if (running) pressButton(name, false); });
      el.addEventListener('contextmenu', (event) => event.preventDefault());
      // Space / screen-reader activation arrives as a keyboard-only click.
      el.addEventListener('click', (event) => {
        if (!running || event.detail !== 0) return;
        el.classList.add('is-down');
        window.clearTimeout(keyboardPulse);
        pressButton(name, true);
        keyboardPulse = window.setTimeout(() => { if (running) pressButton(name, false); }, 130);
      });
    }
  }

  const KEYMAP = {
    ArrowLeft: 'left',
    ArrowRight: 'right',
    KeyZ: 'a',
    KeyJ: 'a',
    Enter: 'start',
    NumpadEnter: 'start'
  };

  function keyAllowed(event) {
    const target = event.target;
    if (!target || target === document.body) return true;
    if (target.isContentEditable) return false;
    return !/^(INPUT|TEXTAREA|SELECT|OPTION)$/.test(target.tagName || '');
  }

  function bindKeyboard() {
    window.addEventListener('keydown', (event) => {
      const name = KEYMAP[event.code];
      if (!name || !keyAllowed(event)) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      event.preventDefault();
      if (event.repeat || !running) return;
      pressButton(name, true);
    });
    window.addEventListener('keyup', (event) => {
      const name = KEYMAP[event.code];
      if (!name || !keyAllowed(event)) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      event.preventDefault();
      if (!running) return;
      pressButton(name, false);
    });
    window.addEventListener('blur', releaseAllInputs);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        releaseAllInputs();
        if (running) persistBattery();
      }
    });
    window.addEventListener('beforeunload', () => { if (running) persistBattery(); });
  }

  /* ---------- boot ---------- */
  try {
    const storedPalette = window.localStorage.getItem(PALETTE_KEY);
    if (PALETTES.includes(storedPalette)) selectedPalette = storedPalette;
  } catch (_) { /* palette falls back to dmg */ }
  shell.dataset.palette = selectedPalette;
  updatePaletteButtons();
  updatePowerUI();
  updateTelemetry(0);
  applyVolume(true);
  volume.style.setProperty('--pct', Math.round(audio.volume * 100) + '%');

  try {
    if (!window.LUMEN_ROM_BASE64) throw new Error('ROM data missing');
    rom = bytesFromBase64(window.LUMEN_ROM_BASE64);
    if (rom.length !== 32768) throw new Error('unexpected cartridge size ' + rom.length);
  } catch (err) {
    console.error(err);
    gateTitle.textContent = '卡带未就绪';
    gateSub.textContent = '请确认项目文件完整，然后重新打开页面';
  }

  gate.addEventListener('click', () => { powerOn(); });
  powerBtn.addEventListener('click', () => { if (running) powerOff(); else powerOn(); });
  resetBtn.addEventListener('click', resetGame);
  muteBtn.addEventListener('click', () => { setMuted(!audio.muted); });
  volume.addEventListener('input', () => { setVolume(volume.value); });
  for (const btn of paletteBtns) {
    btn.addEventListener('click', () => setPalette(btn.dataset.paletteBtn, true));
  }
  bindTouchInput();
  bindKeyboard();
})();
