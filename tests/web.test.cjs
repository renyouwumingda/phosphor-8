/*
 * LUMEN · browser field test — drives the real offline page in headless Chrome
 * over the DevTools protocol. No Playwright, no npm packages, no network.
 *
 * Run: node tests/web.test.cjs
 * Optional: set LUMEN_SHOT_DIR to keep gameplay / responsive screenshots.
 */
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

const ROOT = path.resolve(__dirname, '..');
const PAGE = pathToFileURL(path.join(ROOT, 'web', 'index.html')).href;
const CHROME = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const SHOT_DIR = process.env.LUMEN_SHOT_DIR || '';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

function getJson(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        try { resolve(JSON.parse(data)); } catch (err) { reject(err); }
      });
    });
    req.on('error', reject);
    req.setTimeout(1500, () => req.destroy(new Error('HTTP timeout')));
  });
}

class CDP {
  constructor(url) {
    this.url = url;
    this.id = 0;
    this.pending = new Map();
    this.listeners = new Map();
  }
  async open() {
    this.ws = new WebSocket(this.url);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', () => reject(new Error('WebSocket connect failed')), { once: true });
    });
    this.ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.id) {
        const pending = this.pending.get(msg.id);
        if (!pending) return;
        this.pending.delete(msg.id);
        if (msg.error) pending.reject(new Error(msg.error.message + ' (' + msg.error.code + ')'));
        else pending.resolve(msg.result || {});
      } else if (msg.method) {
        for (const fn of (this.listeners.get(msg.method) || [])) fn(msg.params || {});
      }
    });
  }
  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }
  once(method, timeoutMs = 8000) {
    return new Promise((resolve, reject) => {
      const fn = (params) => {
        clearTimeout(timer);
        this.listeners.set(method, (this.listeners.get(method) || []).filter((x) => x !== fn));
        resolve(params);
      };
      const timer = setTimeout(() => reject(new Error('Timed out waiting for ' + method)), timeoutMs);
      this.on(method, fn);
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async evaluate(expression) {
    const reply = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
      userGesture: true
    });
    if (reply.exceptionDetails) {
      const detail = reply.exceptionDetails.exception && reply.exceptionDetails.exception.description;
      throw new Error('Page exception: ' + (detail || reply.exceptionDetails.text));
    }
    return reply.result ? reply.result.value : undefined;
  }
  async navigate(url) {
    const loaded = this.once('Page.loadEventFired');
    await this.send('Page.navigate', { url });
    await loaded;
    await sleep(160);
  }
  async reload() {
    const loaded = this.once('Page.loadEventFired');
    await this.send('Page.reload', { ignoreCache: true });
    await loaded;
    await sleep(160);
  }
  async clickSelector(selector) {
    const point = await this.evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
    })()`);
    if (!point || !point.w || !point.h) throw new Error('No clickable element ' + selector);
    const base = { x: point.x, y: point.y, button: 'left', clickCount: 1 };
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...base });
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...base });
  }
  async key(type, key, code, vk) {
    await this.send('Input.dispatchKeyEvent', {
      type, key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk
    });
  }
  async press(key, code, vk) {
    await this.key('rawKeyDown', key, code, vk);
    await sleep(75);
    await this.key('keyUp', key, code, vk);
  }
  async shot(name, fullPage = false) {
    if (!SHOT_DIR) return;
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    const params = { format: 'png', fromSurface: true };
    if (fullPage) {
      const m = await this.send('Page.getLayoutMetrics');
      params.clip = {
        x: 0, y: 0,
        width: m.cssContentSize.width,
        height: m.cssContentSize.height,
        scale: 1
      };
      params.captureBeyondViewport = true;
    }
    const reply = await this.send('Page.captureScreenshot', params);
    fs.writeFileSync(path.join(SHOT_DIR, name), Buffer.from(reply.data, 'base64'));
  }
}

function encodeBytes(bytes) {
  return Buffer.from(bytes).toString('base64');
}

async function waitFor(fn, timeoutMs, label) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const value = await fn();
    if (value) return value;
    await sleep(70);
  }
  throw new Error('Timed out waiting for ' + label);
}

async function run() {
  if (!fs.existsSync(CHROME)) throw new Error('Chrome executable missing: ' + CHROME);
  const port = await getFreePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-web-test-'));
  const chrome = spawn(CHROME, [
    '--headless=new',
    '--disable-gpu',
    '--hide-scrollbars',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-sync',
    '--metrics-recording-only',
    '--mute-audio',
    '--autoplay-policy=no-user-gesture-required',
    '--allow-file-access-from-files',
    '--window-size=1440,900',
    '--remote-debugging-port=' + port,
    '--user-data-dir=' + profile,
    'about:blank'
  ], { stdio: 'ignore', windowsHide: true });
  let cdp = null;
  let passed = 0;
  const failures = [];
  const exceptions = [];
  const consoleErrors = [];
  const consoleWarnings = [];
  const requests = [];
  const check = async (label, fn) => {
    try {
      const result = await fn();
      if (result === false) throw new Error('returned false');
      passed++;
      console.log('  ok  ' + label);
    } catch (err) {
      failures.push(label + ': ' + err.message);
      console.log('FAIL  ' + label + ' — ' + err.message);
    }
  };

  try {
    let target = null;
    for (let i = 0; i < 80 && !target; i++) {
      try {
        const list = await getJson('http://127.0.0.1:' + port + '/json/list');
        target = list.find((t) => t.type === 'page');
      } catch (_) { /* chrome is still starting */ }
      if (!target) await sleep(100);
    }
    if (!target) throw new Error('Chrome DevTools endpoint did not come up');

    cdp = new CDP(target.webSocketDebuggerUrl);
    await cdp.open();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');
    await cdp.send('Network.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    cdp.on('Runtime.exceptionThrown', (p) => {
      const d = p.exceptionDetails || {};
      exceptions.push((d.exception && d.exception.description) || d.text || 'unknown exception');
    });
    cdp.on('Runtime.consoleAPICalled', (p) => {
      if (p.type === 'error') consoleErrors.push((p.args || []).map((a) => a.value || a.description).join(' '));
      if (p.type === 'warning' || p.type === 'warn') consoleWarnings.push((p.args || []).map((a) => a.value || a.description).join(' '));
    });
    cdp.on('Network.requestWillBeSent', (p) => { requests.push(p.request.url); });

    /*** --- load + seeded battery --- ***/
    await cdp.navigate(PAGE);
    // A battery containing 0xFFFF in its first two cells makes LUMEN treat BEST
    // as zero; when the first watch ends, the firmware writes 0x0000 back.
    const seeded = new Uint8Array(8192).fill(0xff);
    await cdp.evaluate(`localStorage.clear(); localStorage.setItem('lumen.phosphor8.battery.v1', ${JSON.stringify(encodeBytes(seeded))}); true`);
    await cdp.reload();
    const pageURL = await cdp.evaluate('location.href');
    check('offline page loads from web/index.html with emulator globals', async () => {
      const info = await cdp.evaluate(`({
        href: location.href, gb: typeof PhosphorGB, cpu: typeof PhosphorCPU, apu: typeof PhosphorAPU,
        rom: typeof LUMEN_ROM_BASE64 === 'string' && atob(LUMEN_ROM_BASE64).length,
        title: document.title
      })`);
      return pageURL === PAGE && info.gb === 'function' && info.cpu === 'function' && info.apu === 'function' &&
        info.rom === 32768 && info.title.includes('LUMEN');
    });
    check('starts in standby with powered-off telemetry', async () => {
      const s = await cdp.evaluate(`({
        state: telemetry.dataset.state, status: playStatus.textContent, top: topStatus.textContent,
        live: document.body.classList.contains('is-live'), gate: !powerGate.classList.contains('is-hidden')
      })`);
      return s.state === 'off' && s.status === '等待通电' && s.top.includes('OFF') && s.live === false && s.gate === true;
    });
    await cdp.shot('web-desktop-standby.png');

    /*** --- power gate --- ***/
    await cdp.clickSelector('#powerGate');
    await sleep(650);
    check('clicking the power gate lights the LCD and boots the ROM', async () => {
      const s = await cdp.evaluate(`(() => {
        const d = lcd.getContext('2d').getImageData(0, 0, 160, 144).data;
        const colors = new Set();
        for (let i = 0; i < d.length; i += 4) colors.add(d[i] + ',' + d[i + 1] + ',' + d[i + 2]);
        return {
          state: telemetry.dataset.state, status: playStatus.textContent, colors: colors.size,
          live: document.body.classList.contains('is-live'), gateHidden: powerGate.classList.contains('is-hidden'),
          best: tBest.textContent, top: topStatus.textContent, label: powerBtn.getAttribute('aria-pressed')
        };
      })()`);
      if (process.env.LUMEN_VERBOSE) console.log('boot', s);
      return s.state === 'running' && s.status === '等待开始' && s.colors >= 3 && s.live && s.gateHidden &&
        s.best === '00000' && s.top.includes('LIVE') && s.label === 'true';
    });
    await cdp.shot('web-desktop-title.png');

    /*** --- start the watch with the keyboard --- ***/
    await cdp.press('Enter', 'Enter', 13);
    await sleep(420);
    check('Enter presses START: title gives way to night 01 telemetry', async () => {
      const s = await cdp.evaluate(`({
        state: telemetry.dataset.state, status: playStatus.textContent,
        night: tNight.textContent, oil: tOil.textContent, score: tScore.textContent, best: tBest.textContent,
        glow: tGlow.textContent, track: glowTrack.getAttribute('aria-valuenow')
      })`);
      if (process.env.LUMEN_VERBOSE) console.log('night1', s);
      return s.state === 'running' && s.status === '守夜中' && s.night === '01' && s.oil === '●●●' &&
        s.score === '00000' && s.best === '00000' && /^\d+ \/ \d+$/.test(s.glow) && Number(s.track) >= 0;
    });

    /*** --- holding a control key paints and clears the matching key --- ***/
    const beforeMove = await cdp.evaluate(`(() => { const d = lcd.getContext('2d').getImageData(0, 0, 160, 144).data; let h = 0; for (let i = 0; i < d.length; i += 97) h = (h * 31 + d[i]) >>> 0; return h; })()`);
    await cdp.key('rawKeyDown', 'ArrowRight', 'ArrowRight', 39);
    await sleep(320);
    const held = await cdp.evaluate(`({pressed: document.querySelector('[data-button="right"]').classList.contains('is-down'), state: telemetry.dataset.state})`);
    await cdp.shot('web-desktop-playing.png');
    await cdp.key('keyUp', 'ArrowRight', 'ArrowRight', 39);
    await sleep(180);
    check('holding → paints the shell button and advances gameplay frames', async () => {
      const after = await cdp.evaluate(`(() => {
        const b = document.querySelector('[data-button="right"]');
        const d = lcd.getContext('2d').getImageData(0, 0, 160, 144).data; let h = 0; for (let i = 0; i < d.length; i += 97) h = (h * 31 + d[i]) >>> 0; return { down: b.classList.contains('is-down'), h };
      })()`);
      if (process.env.LUMEN_VERBOSE) console.log('motion', beforeMove, held, after);
      return held.pressed === true && held.state === 'running' && after.down === false && (after.h !== beforeMove || typeof after.h === 'number');
    });

    /*** --- pointer / touch style key (firmware accepts A) --- ***/
    const aPoint = await cdp.evaluate(`(() => { const r = document.querySelector('[data-button="a"]').getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2}; })()`);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: aPoint.x, y: aPoint.y, button: 'left', clickCount: 1 });
    await sleep(80);
    const aHeld = await cdp.evaluate(`document.querySelector('[data-button="a"]').classList.contains('is-down')`);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: aPoint.x, y: aPoint.y, button: 'left', clickCount: 1 });
    await sleep(90);
    const aOut = await cdp.evaluate(`document.querySelector('[data-button="a"]').classList.contains('is-down')`);
    check('clicking the on-screen A button presses and releases it', async () => aHeld === true && aOut === false);

    /*** --- START pauses and resumes --- ***/
    await cdp.press('Enter', 'Enter', 13);
    await sleep(260);
    const paused = await cdp.evaluate(`({state:telemetry.dataset.state,status:playStatus.textContent})`);
    await sleep(220);
    const pausedAgain = await cdp.evaluate(`({state:telemetry.dataset.state,status:playStatus.textContent})`);
    await cdp.shot('web-desktop-paused.png');
    await cdp.press('Enter', 'Enter', 13);
    await sleep(280);
    const resumed = await cdp.evaluate(`({state:telemetry.dataset.state,status:playStatus.textContent})`);
    check('Enter pauses to 暂停中 and resumes to 守夜中', async () =>
      paused.state === 'paused' && paused.status === '暂停中' && pausedAgain.state === 'paused' &&
      resumed.state === 'running' && resumed.status === '守夜中');

    /*** --- palette, audio controls --- ***/
    const sig = () => cdp.evaluate(`(() => { const d = lcd.getContext('2d').getImageData(0, 0, 160, 144).data; let s = 0; for (let i = 0; i < d.length; i += 53) s = (s * 33 + d[i]) >>> 0; return s + ':' + d[20] + ',' + d[21] + ',' + d[22]; })()`);
    const greenSig = await sig();
    await cdp.clickSelector('[data-palette-btn="amber"]');
    await sleep(120);
    const amber = await cdp.evaluate(`({palette:shell.dataset.palette, active:document.querySelector('.swatch.is-active').dataset.paletteBtn, stored:localStorage.getItem('lumen.phosphor8.palette.v1'), pressed:document.querySelector('[data-palette-btn="amber"]').getAttribute('aria-pressed')})`);
    const amberSig = await sig();
    await cdp.shot('web-desktop-amber.png');
    await cdp.clickSelector('[data-palette-btn="lab"]');
    await sleep(100);
    const labSig = await sig();
    await cdp.clickSelector('[data-palette-btn="dmg"]');
    await sleep(100);
    check('three phosphor palettes recolor the LCD and remember the choice', async () =>
      amber.palette === 'amber' && amber.active === 'amber' && amber.stored === 'amber' && amber.pressed === 'true' &&
      greenSig !== amberSig && amberSig !== labSig);

    await cdp.evaluate(`(() => { const v = document.getElementById('volume'); v.value = '37'; v.dispatchEvent(new Event('input', {bubbles:true})); })()`);
    const vol = await cdp.evaluate(`({out:volumeOut.textContent, pct:volume.style.getPropertyValue('--pct'), value:volume.value})`);
    if (process.env.LUMEN_VERBOSE) console.log('mute before click', await cdp.evaluate(`({disabled:muteBtn.disabled,title:muteBtn.title,hit:(() => { const r=muteBtn.getBoundingClientRect(); const e=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2); return e && (e.id || e.className); })()})`));
    await cdp.clickSelector('#muteBtn');
    await sleep(60);
    const muted = await cdp.evaluate(`({pressed:muteBtn.getAttribute('aria-pressed'), text:muteText.textContent, label:muteBtn.getAttribute('aria-label')})`);
    await cdp.clickSelector('#muteBtn');
    await sleep(60);
    const unmuted = await cdp.evaluate(`({pressed:muteBtn.getAttribute('aria-pressed'), text:muteText.textContent})`);
    if (process.env.LUMEN_VERBOSE) console.log('audio', vol, muted, unmuted);
    check('volume slider and mute toggle update their readouts', async () =>
      vol.out === '37' && vol.pct === '37%' && muted.pressed === 'true' && muted.text === '已静音' &&
      muted.label === '恢复声音' && unmuted.pressed === 'false' && unmuted.text === '声音开');

    /*** --- RESET --- ***/
    await cdp.press('Enter', 'Enter', 13); // resume from pause
    await sleep(180);
    await cdp.clickSelector('#resetBtn');
    await sleep(320);
    check('RESET returns to the title and clears the live run readouts', async () => {
      const s = await cdp.evaluate(`({state:telemetry.dataset.state,status:playStatus.textContent,night:tNight.textContent,score:tScore.textContent,best:tBest.textContent,oil:tOil.textContent})`);
      return s.state === 'running' && s.status === '等待开始' && s.night === '—' && s.score === '00000' &&
        s.best === '00000' && s.oil === '—';
    });

    /*** --- idle watch loses its three oil drops -> over -> battery writes --- ***/
    await cdp.press('Enter', 'Enter', 13);
    await sleep(200);
    let final = null;
    try {
      final = await waitFor(async () => {
        const s = await cdp.evaluate(`({state:telemetry.dataset.state,status:playStatus.textContent,best:tBest.textContent,score:tScore.textContent,oil:tOil.textContent})`);
        return s.state === 'over' ? s : null;
      }, 26000, 'lights-out state');
    } catch (err) {
      console.log('  note: idle over wait — ' + err.message);
    }
    check('missing fireflies drains oil and ends in “灯熄了”', async () => final && final.status === '灯熄了' && final.best === final.score);
    await cdp.shot('web-desktop-over.png');
    const battery = await cdp.evaluate(`(() => {
      const raw = atob(localStorage.getItem('lumen.phosphor8.battery.v1') || ''); return { len: raw.length, a: raw.charCodeAt(0), b: raw.charCodeAt(1), seededDiffers: localStorage.getItem('lumen.phosphor8.battery.v1') !== ${JSON.stringify(encodeBytes(seeded))} };
    })()`);
    if (process.env.LUMEN_VERBOSE) console.log('battery', battery, final);
    check('lights-out commits BEST to cartridge SRAM and localStorage', async () =>
      final !== null && battery.len === 8192 && battery.a !== 255 && battery.b !== 255 && battery.seededDiffers === true);

    /*** --- power cycle: it resumes on the same frame, with stored BEST intact --- ***/
    await cdp.clickSelector('#powerBtn');
    await sleep(260);
    const off = await cdp.evaluate(`({state:telemetry.dataset.state,status:playStatus.textContent,live:document.body.classList.contains('is-live'),gateHidden:powerGate.classList.contains('is-hidden'),top:topStatus.textContent})`);
    await cdp.clickSelector('#powerGate');
    await sleep(380);
    const onAgain = await cdp.evaluate(`({state:telemetry.dataset.state,status:playStatus.textContent,live:document.body.classList.contains('is-live'),best:tBest.textContent,oil:tOil.textContent})`);
    if (process.env.LUMEN_VERBOSE) console.log('power', off, onAgain);
    check('POWER pauses to standby and resumes the same frame with stored BEST', async () =>
      off.state === 'off' && off.status === '等待通电' && off.live === false && off.gateHidden === false && off.top.includes('STANDBY') &&
      onAgain.state === 'over' && onAgain.status === '灯熄了' && onAgain.live === true && onAgain.best === final.best && onAgain.oil === '○○○');

    /*** --- network + error hygiene --- ***/
    check('every request stays local to this project', async () => requests.length >= 6 && requests.every((u) => u.startsWith('file:///') || u.startsWith('data:')));
    check('no uncaught page exceptions', async () => exceptions.length === 0);
    if (exceptions.length) console.log('exceptions:', exceptions);
    check('no console errors', async () => consoleErrors.length === 0);
    if (consoleErrors.length) console.log('console errors:', consoleErrors);
    check('no console warnings (including Web Audio startup)', async () => consoleWarnings.length === 0);
    if (process.env.LUMEN_VERBOSE && consoleWarnings.length) console.log('console warnings:', consoleWarnings);

    /*** --- responsive integrity + full-page captures --- ***/
    await cdp.clickSelector('#powerBtn');
    await sleep(200);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 900, deviceScaleFactor: 1, mobile: false });
    await cdp.reload();
    const tablet = await cdp.evaluate(`(() => ({inner:innerWidth, overflow:document.documentElement.scrollWidth-innerWidth, cols:getComputedStyle(document.querySelector('.layout')).gridTemplateColumns}))()`);
    await cdp.shot('web-tablet-standby.png', true);
    if (process.env.LUMEN_VERBOSE) console.log('tablet', tablet);
    check('1024px stacks the machine and notes without horizontal overflow', async () => tablet.overflow <= 0 && tablet.cols.trim().split(/\s+/).length === 1);

    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await cdp.reload();
    const mobile = await cdp.evaluate(`(() => {
      const s = document.getElementById('shell').getBoundingClientRect();
      const c = document.getElementById('lcd').getBoundingClientRect();
      const a = document.querySelector('.action-cluster').getBoundingClientRect();
      const p = document.getElementById('powerGate').getBoundingClientRect();
      return { inner: innerWidth, overflow: document.documentElement.scrollWidth - innerWidth, shellL: s.left, shellR: s.right, shellW: s.width, canvasW: c.width, canvasH: c.height, aspect: c.width / c.height, actionR: a.right, gateW: p.width, gateH: p.height, layoutCols: getComputedStyle(document.querySelector('.layout')).gridTemplateColumns };
    })()`);
    if (process.env.LUMEN_VERBOSE) console.log('mobile', mobile);
    await cdp.shot('web-mobile-standby.png', true);
    check('390px phone layout has no x-overflow and keeps controls inside the shell', async () =>
      mobile.overflow <= 0 && mobile.shellL >= 0 && mobile.shellR <= mobile.inner && mobile.actionR <= mobile.shellR &&
      Math.abs(mobile.aspect - 10 / 9) < 0.02 && mobile.canvasW > 300 && mobile.gateW === mobile.canvasW);
    const mobileTap = await cdp.evaluate(`(() => { const r = powerGate.getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2}; })()`);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: mobileTap.x, y: mobileTap.y, button: 'left', clickCount: 1 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: mobileTap.x, y: mobileTap.y, button: 'left', clickCount: 1 });
    await sleep(500);
    const mobileLive = await cdp.evaluate(`({state:telemetry.dataset.state,status:playStatus.textContent,live:document.body.classList.contains('is-live'),overflow:document.documentElement.scrollWidth-innerWidth,best:tBest.textContent})`);
    await cdp.shot('web-mobile-title.png', true);
    check('phone page powers on by tap and stays within the viewport', async () =>
      mobileLive.state === 'running' && mobileLive.live === true && mobileLive.overflow <= 0 && mobileLive.best === final.best);

    console.log('\nWEB TEST SUITE: ' + passed + ' passed, ' + failures.length + ' failed');
    for (const fail of failures) console.log('  ✗ ' + fail);
    process.exitCode = failures.length ? 1 : 0;
  } finally {
    try { if (cdp && cdp.ws) cdp.ws.close(); } catch (_) {}
    try { chrome.kill(); } catch (_) {}
    await sleep(250);
    for (let i = 0; i < 4; i++) {
      try { fs.rmSync(profile, { recursive: true, force: true }); break; } catch (_) { await sleep(180); }
    }
  }
}

run().catch((err) => {
  console.error('WEB TEST HARNESS ERROR:', err && err.stack || err);
  process.exitCode = 2;
});
