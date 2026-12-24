/*
 * PHOSPHOR–8 检修台 · 真实浏览器验收
 * 无依赖：自起离线 file:// 页面，经 CDP 用真实鼠标/键盘走一遍全部控件。
 * Run: node tests/debug.test.cjs
 * Optional screenshots: DEBUG_SHOT_DIR=docs/shots node tests/debug.test.cjs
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
const PAGE = pathToFileURL(path.join(ROOT, 'web', 'debug.html')).href;
const CHROME = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const SHOT_DIR = process.env.DEBUG_SHOT_DIR || '';
const sleep = ms => new Promise(r => setTimeout(r, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => resolve(p)); });
  });
}
function getJson(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, res => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', c => { data += c; });
      res.on('end', () => { try { resolve(JSON.parse(data)); } catch (e) { reject(e); } });
    });
    req.on('error', reject);
    req.setTimeout(1500, () => req.destroy(new Error('timeout')));
  });
}
class CDP {
  constructor(url) { this.url = url; this.id = 0; this.pending = new Map(); this.listeners = new Map(); }
  async open() {
    this.ws = new WebSocket(this.url);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', () => reject(new Error('ws open failed')), { once: true });
    });
    this.ws.addEventListener('message', ev => {
      const m = JSON.parse(String(ev.data));
      if (m.id) {
        const p = this.pending.get(m.id); if (!p) return;
        this.pending.delete(m.id);
        if (m.error) p.reject(new Error(m.error.message)); else p.resolve(m.result || {});
      } else if (m.method) for (const fn of (this.listeners.get(m.method) || [])) fn(m.params || {});
    });
  }
  on(method, fn) { if (!this.listeners.has(method)) this.listeners.set(method, []); this.listeners.get(method).push(fn); }
  once(method, timeoutMs = 8000) {
    return new Promise((resolve, reject) => {
      const fn = p => { clearTimeout(timer); this.listeners.set(method, (this.listeners.get(method) || []).filter(x => x !== fn)); resolve(p); };
      const timer = setTimeout(() => reject(new Error('wait ' + method + ' timeout')), timeoutMs);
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
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true });
    if (r.exceptionDetails) throw new Error('page exception: ' + ((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text));
    return r.result ? r.result.value : undefined;
  }
  async nav(url) {
    const loaded = this.once('Page.loadEventFired');
    await this.send('Page.navigate', { url });
    await loaded;
    await sleep(250);
  }
  async click(sel) {
    const pt = await this.eval(`(() => { const e=document.querySelector(${JSON.stringify(sel)}); if(!e) return null; e.scrollIntoView({block:'center'}); const r=e.getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2,w:r.width,h:r.height}; })()`);
    if (!pt || !pt.w || !pt.h) throw new Error('not clickable: ' + sel);
    const base = { x: pt.x, y: pt.y, button: 'left', clickCount: 1 };
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y });
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...base });
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...base });
    await sleep(35);
  }
  async press(key, code, vk) {
    await this.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
    await sleep(50);
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
  }
  async viewport(width, height) {
    await this.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await sleep(180);
  }
  async shot(name, fullPage = false) {
    if (!SHOT_DIR) return;
    const dir = path.resolve(ROOT, SHOT_DIR);
    fs.mkdirSync(dir, { recursive: true });
    const params = { format: 'png', fromSurface: true };
    if (fullPage) {
      const m = await this.send('Page.getLayoutMetrics');
      params.clip = { x: 0, y: 0, width: m.cssContentSize.width, height: m.cssContentSize.height, scale: 1 };
      params.captureBeyondViewport = true;
    }
    const reply = await this.send('Page.captureScreenshot', params);
    fs.writeFileSync(path.join(dir, name), Buffer.from(reply.data, 'base64'));
  }
}
async function waitFor(fn, label, timeout = 7000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const v = await fn();
    if (v) return v;
    await sleep(60);
  }
  throw new Error('timed out waiting for ' + label);
}

async function run() {
  if (!fs.existsSync(CHROME)) throw new Error('Chrome missing: ' + CHROME);
  const port = await freePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'phosphor-bench-'));
  const chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check',
    '--disable-background-networking', '--disable-component-update', '--disable-sync', '--disable-extensions',
    '--metrics-recording-only', '--mute-audio', '--allow-file-access-from-files',
    '--window-size=1440,900', '--remote-debugging-port=' + port, '--user-data-dir=' + profile, 'about:blank'
  ], { stdio: 'ignore', windowsHide: true });

  let cdp;
  let passed = 0;
  const failures = [];
  const exceptions = [];
  const consoleErrors = [];
  const requests = [];
  const check = async (label, fn) => {
    try { const r = await fn(); if (r === false) throw new Error('returned false'); passed++; console.log('  ok  ' + label); }
    catch (e) { failures.push(label + ': ' + e.message); console.log('FAIL  ' + label + ' — ' + e.message); }
  };
  const text = sel => cdp.eval(`document.querySelector(${JSON.stringify(sel)}).textContent`);
  const attr = (sel, name) => cdp.eval(`document.querySelector(${JSON.stringify(sel)}).getAttribute(${JSON.stringify(name)})`);
  const setVal = (sel, val) => cdp.eval(`document.querySelector(${JSON.stringify(sel)}).value=${JSON.stringify(val)}`);
  const colors = sel => cdp.eval(`(() => { const c=document.querySelector(${JSON.stringify(sel)}); const d=c.getContext('2d').getImageData(0,0,c.width,c.height).data; const s=new Set(); for(let i=0;i<d.length;i+=4) s.add((d[i]<<16)|(d[i+1]<<8)|d[i+2]); return s.size; })()`);
  const hasText = async (sel, part) => (await text(sel)).includes(part);
  const expect = (cond, msg) => { if (!cond) throw new Error(msg); return true; };

  try {
    let target = null;
    for (let i = 0; i < 80 && !target; i++) {
      try { const list = await getJson('http://127.0.0.1:' + port + '/json/list'); target = list.find(t => t.type === 'page'); } catch (_) {}
      if (!target) await sleep(100);
    }
    if (!target) throw new Error('DevTools endpoint did not start');
    cdp = new CDP(target.webSocketDebuggerUrl);
    await cdp.open();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');
    await cdp.send('Network.enable');
    await cdp.viewport(1440, 900);
    cdp.on('Runtime.exceptionThrown', p => { const d = p.exceptionDetails || {}; exceptions.push((d.exception && d.exception.description) || d.text || 'exception'); });
    cdp.on('Runtime.consoleAPICalled', p => { if (p.type === 'error') consoleErrors.push((p.args || []).map(a => a.value || a.description).join(' ')); });
    cdp.on('Network.requestWillBeSent', p => requests.push(p.request.url));

    await cdp.nav(PAGE);

    /* 01 · power-on cockpit */
    await check('boot: DIAG selected, SM83 reset state rendered', async () => {
      expect((await cdp.eval('document.title')).includes('DIAG'), 'title'); expect(await attr('body', 'data-rom') === 'diag', 'rom attr');
      expect(await text('#benchState') === '待命 · READY', 'state'); expect(await text('#regPC') === '$0100', 'PC');
      expect(await text('#regSP') === '$FFFE', 'SP'); expect(await text('#regA') === '01', 'A'); expect(await text('#regF') === 'B0', 'F');
      expect(await text('#regIME') === 'OFF', 'IME'); expect(await text('#regHALT') === 'NO', 'HALT');
      expect(await attr('#runBtn', 'aria-pressed') === 'false', 'run aria'); expect(await text('#romLabel') === 'DIAG-01', 'tag');
      return true;
    });
    await check('boot: disassembler decodes from PC, trace + serial empty', async () => {
      const dis = await text('#disList'); expect(dis.includes('$0100') && dis.includes('NOP'), 'first insn');
      expect(await cdp.eval('document.querySelectorAll("#disList .dis-row").length') === 10, 'ten rows'); expect(await text('#traceCount') === '0 / 64', 'trace count');
      expect(await text('#serialOut') === '', 'serial empty'); expect(await text('#rxOut') === '0', 'rx zero');
      expect(await text('#bpClear') && await cdp.eval('document.querySelector("#bpClear").disabled') === true, 'bp clear disabled');
      expect(await cdp.eval('document.querySelectorAll("#traceList .trace-row").length') === 0, 'no trace rows'); return true;
    });
    await check('boot: memory window shows 16 aligned rows at $C000', async () => {
      expect(await cdp.eval('document.querySelectorAll("#memDump .mem-row").length') === 16, 'row count');
      expect(await text('#memDump .mem-row .mem-addr') === '$C000', 'first address'); expect(await text('#memRegion') === 'WRAM', 'region tag');
      expect(await cdp.eval('Array.from(document.querySelectorAll("#memDump .mem-row:first-child .mem-hex b")).map(x=>x.textContent).join(" ")') === '00 00 00 00 00 00 00 00', 'zero row'); return true;
    });
    await check('boot: canvases have intrinsic 160×144 and 256×96, no page error', async () => {
      expect(await cdp.eval('document.querySelector("#lcdCanvas").width===160 && document.querySelector("#lcdCanvas").height===144'), 'lcd dimensions');
      expect(await cdp.eval('document.querySelector("#tileCanvas").width===256 && document.querySelector("#tileCanvas").height===96'), 'tile dims');
      expect(exceptions.length === 0, 'exceptions: ' + exceptions.join(' | ')); return true;
    });
    await check('layout: desktop 1440 fits horizontally, all eight panels visible', async () => {
      expect(await cdp.eval('document.documentElement.scrollWidth <= window.innerWidth + 1'), 'horizontal overflow');
      expect(await cdp.eval('document.querySelectorAll(".panel").length') === 8, 'panel count');
      const box = await cdp.eval('(() => { const r=document.querySelector(".lcd-frame").getBoundingClientRect(); return {w:r.width,h:r.height}; })()');
      expect(box.w >= 380 && box.w <= 460, 'LCD frame width ' + box.w); return true;
    });
    await cdp.shot('debug-1440-empty.png', true);
    await cdp.shot('debug-1440-view.png');

    /* 02 · single step & decode */
    await check('single-step: NOP advances PC 0100→0101 and appends trace', async () => {
      await cdp.click('#stepBtn'); await sleep(60);
      expect(await text('#regPC') === '$0101', 'PC after NOP'); expect(await text('#benchState') === '单步驻留 · STEP', 'state');
      expect(await text('#traceCount') === '1 / 64', 'trace count'); const row = await text('#traceList .trace-row');
      expect(row.includes('00001') && row.includes('$0100') && row.includes('NOP'), 'trace row: ' + row);
      expect(Number((await text('#cyclesOut')).replace(/,/g, '')) > 0, 'cycles'); return true;
    });
    await check('single-step: disassembly follows PC and decodes JP d16', async () => {
      await cdp.click('#stepBtn'); await sleep(60);
      expect(await text('#regPC') === '$0150', 'PC after JP'); expect(await text('#traceCount') === '2 / 64', 'two rows');
      const last = await cdp.eval('Array.from(document.querySelectorAll("#traceList .trace-row")).at(-1).textContent');
      expect(last.includes('$0101') && last.includes('JP $0150'), 'trace: ' + last);
      const dis = await text('#disList'); expect(dis.includes('$0150') && dis.includes('DI'), 'di at pc');
      expect((await cdp.eval('document.querySelector("#disList .dis-row.is-current .d-addr").textContent')) === '$0150', 'current addr');
      expect((await cdp.eval('document.querySelector("#disList .dis-row.is-current .d-ins").textContent')) === 'DI', 'current insn'); return true;
    });
    await check('single-step: immediate sequence prints LD A,$81 etc. via F7 shortcut', async () => {
      await cdp.eval('document.activeElement && document.activeElement.blur()');
      for (let i = 0; i < 4; i++) await cdp.press('F7', 'F7', 118);
      await sleep(80); expect(await text('#traceCount') === '6 / 64', 'F7×4 → six trace rows');
      const list = await cdp.eval('Array.from(document.querySelectorAll("#traceList .trace-row .r-ins")).map(x=>x.textContent)');
      expect(list.at(-1) === 'LD ($C100),A', 'last: ' + list.at(-1)); return true;
    });

    /* 03 · frame button + reset + run to self-test completion */
    await check('reset: returns to READY, clears trace/serial/cycles', async () => {
      await cdp.click('#resetBtn'); await sleep(80);
      expect(await text('#benchState') === '待命 · READY', 'state'); expect(await text('#regPC') === '$0100', 'PC');
      expect(await text('#traceCount') === '0 / 64', 'trace cleared'); expect(await text('#cyclesOut') === '0', 'cycles'); return true;
    });
    await check('single-frame: F9 runs exactly one PPU frame, PC leaves reset vector', async () => {
      await cdp.eval('document.activeElement && document.activeElement.blur()');
      await cdp.press('F9', 'F9', 120); await sleep(220);
      const pc = await text('#regPC'); expect(pc !== '$0100' && pc.startsWith('$'), 'PC moved: ' + pc);
      expect(await text('#frameOut') === '1', 'one frame'); expect(await text('#benchState') === '单帧完成 · FRAME', 'state');
      expect(Number((await text('#traceCount')).split(' ')[0]) > 20, 'instructions logged'); return true;
    });
    await check('run: DIAG–01 executes to HALT with 9/9 serial result', async () => {
      await cdp.click('#resetBtn'); await sleep(70);
      await cdp.click('#runBtn'); await sleep(40);
      await waitFor(async () => (await text('#benchState')) === '停机 · HALT', 'DIAG halt');
      expect(await attr('#runBtn', 'aria-pressed') === 'false', 'run released'); expect(await text('#runLabel') === '运行', 'run label');
      expect(await text('#regHALT') === 'YES', 'HALT register');
      expect(await cdp.eval('document.querySelector("#benchLamp").classList.contains("is-halted")'), 'lamp halted');
      const out = await text('#serialOut');
      expect(out.includes('DIAG-01 RESULT 9/9 PASS'), '9/9 output: ' + out);
      expect(out.includes('DIAG-01 HALTED'), 'halt banner'); expect(!out.includes('␀'), 'no NUL byte');
      expect(out.includes('06 PPU LY + LCDC ..... OK'), 'PPU report'); expect(out.includes('02 CPU ALU + DAA ..... OK'), 'ALU report');
      expect(Number(await text('#frameOut')) >= 1, 'frame counter'); expect(Number((await text('#rxOut'))) === (await text('#serialOut')).length, 'rx byte count'); return true;
    });
    await check('run: framebuffer + VRAM tile plate are actually populated', async () => {
      const lcdColors = await colors('#lcdCanvas'); expect(lcdColors >= 2, 'LCD colors=' + lcdColors);
      const tileColors = await colors('#tileCanvas'); expect(tileColors >= 2, 'tile colors=' + tileColors);
      const frameHash = await cdp.eval('document.querySelector("#traceList .trace-row.is-last .r-ins").textContent'); expect(frameHash === 'HALT', 'last trace=' + frameHash);
      const tv = await cdp.eval('(() => { const l=document.querySelector("#traceList"),r=l.querySelector(".trace-row.is-last"),a=l.getBoundingClientRect(),b=r.getBoundingClientRect(); return {top:l.scrollTop,sh:l.scrollHeight,ch:l.clientHeight,aTop:a.top,aBottom:a.bottom,bTop:b.top,bBottom:b.bottom}; })()');
      expect(tv.top > 0 && tv.bTop >= tv.aTop - 1 && tv.bBottom <= tv.aBottom + 1, 'latest trace visible ' + JSON.stringify(tv));
      return true;
    });
    await cdp.shot('debug-1440-diag-pass.png', true);
    await check('palette: amber switches LCD colors without touching ROM state', async () => {
      const before = await cdp.eval('(() => { const d=document.querySelector("#lcdCanvas").getContext("2d").getImageData(60,70,1,1).data; return Array.from(d).join(","); })()');
      const pc = await text('#regPC');
      await cdp.click('.pal-dot[data-palette="amber"]'); await sleep(100);
      const after = await cdp.eval('(() => { const d=document.querySelector("#lcdCanvas").getContext("2d").getImageData(60,70,1,1).data; return Array.from(d).join(","); })()');
      expect(before !== after, 'pixel should change palette'); expect(await attr('.pal-dot[data-palette="amber"]', 'aria-pressed') === 'true', 'aria pressed');
      expect(await text('#regPC') === pc, 'PC unchanged'); await cdp.shot('debug-1440-amber.png'); await cdp.click('.pal-dot[data-palette="dmg"]'); return true;
    });
    await check('serial clear empties terminal and RX counter', async () => {
      await cdp.click('#serialClear'); await sleep(80);
      expect(await text('#serialOut') === '', 'terminal not empty'); expect(await text('#rxOut') === '0', 'rx not reset');
      expect(await text('#serialState') === 'IDLE', 'state'); return true;
    });

    /* 04 · breakpoint semantics */
    await check('breakpoint: rejects garbage with visible error, keeps free-run', async () => {
      await cdp.click('#resetBtn'); await sleep(70); await setVal('#bpAddr', 'ZZ'); await cdp.click('#bpSet'); await sleep(50);
      const msg = await text('#bpStatus'); expect(msg.includes('地址格式无效'), msg);
      expect(await cdp.eval('document.querySelector("#bpStatus").classList.contains("is-error")'), 'error class');
      expect(await cdp.eval('document.querySelector("#bpClear").disabled') === true, 'bp still unset'); return true;
    });
    await check('breakpoint: arms at 0101 and fires before JP executes', async () => {
      await setVal('#bpAddr', 'c0'); await cdp.click('#bpSet'); await sleep(60);
      expect(await cdp.eval('document.querySelector("#bpAddr").value') === '00C0', 'normalized input');
      expect((await text('#bpStatus')).includes('已设断 $00C0'), 'arm status');
      await setVal('#bpAddr', '101'); await cdp.click('#bpSet'); await sleep(50);
      expect(await cdp.eval('document.querySelector("#bpAddr").value') === '0101', 'breakpoint normalized 0101');
      await cdp.click('#runBtn'); await sleep(40);
      await waitFor(async () => (await text('#benchState')) === '断点 · $0101', 'breakpoint hit');
      expect(await attr('#runBtn', 'aria-pressed') === 'false', 'stopped');
      expect(await cdp.eval('document.querySelector("#benchLamp").classList.contains("is-break")'), 'break lamp');
      expect(await text('#regPC') === '$0101', 'PC at 0101');
      const rows = await cdp.eval('Array.from(document.querySelectorAll("#traceList .trace-row")).map(r=>r.textContent)');
      expect(rows.length === 1 && rows[0].includes('NOP'), 'JP must not have run: ' + rows.join('|'));
      expect((await text('#bpStatus')).includes('断点命中'), 'hit text'); return true;
    });
    await check('breakpoint: single-step over it executes JP to 0150', async () => {
      await cdp.click('#stepBtn'); await sleep(70);
      expect(await text('#regPC') === '$0150', 'PC'); expect(await text('#benchState') === '单步驻留 · STEP', 'state');
      const last = await cdp.eval('Array.from(document.querySelectorAll("#traceList .trace-row")).at(-1).textContent');
      expect(last.includes('JP $0150'), 'trace: ' + last); return true;
    });
    await check('breakpoint: F8 resumed run reaches HALT and clear disarms', async () => {
      await cdp.eval('document.activeElement && document.activeElement.blur()');
      await cdp.click('#runBtn');
      await waitFor(async () => (await text('#benchState')) === '停机 · HALT', 'resume to halt');
      expect((await text('#serialOut')).includes('DIAG-01 RESULT 9/9 PASS'), 'pass serial after resume');
      await cdp.click('#bpClear'); await sleep(60);
      expect((await text('#bpStatus')).includes('未设断点'), 'cleared'); expect(await cdp.eval('document.querySelector("#bpClear").disabled') === true, 'disabled again');
      expect(await cdp.eval('document.querySelector("#bpAddr").value') === '', 'input cleared'); return true;
    });

    /* 05 · memory inspector */
    await check('memory: POKE rejects incomplete arguments', async () => {
      await cdp.click('#pokeBtn'); await sleep(50);
      const msg = await text('#pokeStatus'); expect(msg.includes('写入参数无效'), msg);
      expect(await cdp.eval('document.querySelector("#pokeStatus").classList.contains("is-error")'), 'error style'); return true;
    });
    await check('memory: POKE $C010 ← $5A lands in bus, read-back and hex dump', async () => {
      await setVal('#pokeAddr', 'c010'); await setVal('#pokeVal', '5a'); await cdp.click('#pokeBtn'); await sleep(80);
      expect(await text('#pokeStatus') === '$C010 ← $5A · 回读 $5A ✓', await text('#pokeStatus'));
      const row = await cdp.eval('(() => { const r=[...document.querySelectorAll("#memDump .mem-row")].find(x=>x.querySelector(".mem-addr").textContent==="$C010"); return r ? Array.from(r.querySelectorAll(".mem-hex b")).map(x=>x.textContent).join(" ") : null; })()');
      expect(row && row.startsWith('5A 00 00 00 00 00 00 00'), 'row=' + row);
      expect((await cdp.eval('(() => { const r=[...document.querySelectorAll("#memDump .mem-row")].find(x=>x.querySelector(".mem-addr").textContent==="$C010"); return r ? r.querySelector(".mem-ascii").textContent.startsWith("Z") : false; })()')), 'ascii Z'); return true;
    });
    await check('memory: region tabs switch window (HRAM at $FF80)', async () => {
      await cdp.click('.mem-tab[data-mem="hram"]'); await sleep(60);
      expect(await text('#memRegion') === 'HRAM', 'tag'); expect(await text('#memDump .mem-row .mem-addr') === '$FF80', 'base');
      expect(await attr('.mem-tab[data-mem="hram"]', 'aria-selected') === 'true', 'aria');
      expect(await attr('.mem-tab[data-mem="wram"]', 'aria-selected') === 'false', 'old tab unselected'); return true;
    });
    await check('memory: address goto aligns and reads back POKE; bad input explained', async () => {
      await setVal('#memAddr', 'c012'); await cdp.click('#memGo'); await sleep(60);
      expect(await text('#memDump .mem-row .mem-addr') === '$C010', 'aligned');
      expect(await text('#memRegion').then(x => x.includes('WRAM')), 'region follows address');
      expect(await attr('.mem-tab[data-mem="wram"]', 'aria-selected') === 'true', 'WRAM tab auto-selected');
      expect(await attr('.mem-tab[data-mem="hram"]', 'aria-selected') === 'false', 'old HRAM tab released');
      expect((await cdp.eval('Array.from(document.querySelectorAll("#memDump .mem-row .mem-hex b")).map(x=>x.textContent).join(" ")')).startsWith('5A'), 'data preserved');
      expect((await text('#pokeStatus')).includes('已定位 $C010'), 'goto status');
      await setVal('#memAddr', 'ghost'); await cdp.click('#memGo'); await sleep(50);
      expect((await text('#pokeStatus')).includes('查看地址无效'), 'bad goto error');
      expect(await cdp.eval('document.querySelector("#pokeStatus").classList.contains("is-error")'), 'error style');
      await cdp.click('#resetBtn'); await sleep(60);
      expect(await text('#pokeStatus') === '', 'reset clears stale note');
      expect(!(await cdp.eval('document.querySelector("#pokeStatus").classList.contains("is-error")')), 'reset clears error style');
      return true;
    });

    /* 06 · cartridge switch + LUMEN live run */
    await check('switch: LUMEN boots clean, DIAG state/serial/trace gone', async () => {
      await cdp.click('#romLumen'); await sleep(220);
      expect(await attr('body', 'data-rom') === 'lumen', 'rom attr'); expect(await text('#romLabel') === 'LUMEN', 'label');
      expect(await text('#regPC') === '$0100', 'PC'); expect(await text('#benchState') === '待命 · READY', 'state');
      expect(await text('#traceCount') === '0 / 64', 'trace'); expect(await text('#serialOut') === '', 'serial');
      expect(await attr('#romLumen', 'aria-pressed') === 'true', 'lumen pressed'); expect(await attr('#romDiag', 'aria-pressed') === 'false', 'diag unpressed');
      expect(await cdp.eval('document.title').then(t => t.includes('LUMEN')), 'title'); return true;
    });
    await check('LUMEN: RUN streams frames continuously with live readable screen', async () => {
      await cdp.click('#runBtn'); await sleep(80);
      expect((await text('#benchState')) === '运行中 · LIVE', 'state ' + await text('#benchState'));
      expect(await attr('#runBtn', 'aria-pressed') === 'true', 'pressed'); expect(await text('#runLabel') === '暂停', 'label');
      await waitFor(async () => Number(await text('#frameOut')) >= 12, '12 frames', 6000);
      expect(Number((await text('#cyclesOut')).replace(/,/g, '')) > 500000, 'cycles');
      expect(Number((await text('#traceCount')).split(' ')[0]) > 0, 'trace live');
      const lcdColors = await colors('#lcdCanvas'); expect(lcdColors >= 3, 'LCD colors ' + lcdColors);
      const tileColors = await colors('#tileCanvas'); expect(tileColors >= 3, 'tile colors ' + tileColors);
      const pc = await text('#regPC'); expect(pc !== '$0100', 'PC running');
      return true;
    });
    await cdp.shot('debug-1440-lumen-run.png');
    await check('LUMEN: pause stops advancement; resume continues', async () => {
      await cdp.click('#runBtn'); await sleep(100);
      expect(await text('#benchState') === '暂停 · PAUSED', 'paused: ' + await text('#benchState'));
      const f1 = Number(await text('#frameOut')); const c1 = await text('#cyclesOut'); const pc1 = await text('#regPC');
      await sleep(300); expect(Number(await text('#frameOut')) === f1, 'frame frozen'); expect(await text('#cyclesOut') === c1, 'cycles frozen'); expect(await text('#regPC') === pc1, 'PC frozen');
      await cdp.click('#runBtn'); await sleep(330);
      expect(Number(await text('#frameOut')) > f1, 'resumed frames'); expect((await text('#benchState')) === '运行中 · LIVE', 'live again');
      await cdp.click('#runBtn'); await sleep(80); expect(await text('#benchState') === '暂停 · PAUSED', 'paused again'); return true;
    });
    await check('switch back: DIAG reachable again and runnable to halt via F7? use button', async () => {
      await cdp.click('#romDiag'); await sleep(220); await cdp.click('#runBtn');
      await waitFor(async () => (await text('#benchState')) === '停机 · HALT', 'halt');
      expect((await text('#serialOut')).includes('RESULT 9/9 PASS'), 'fresh DIAG pass'); return true;
    });

    /* 07 · responsive + offline hygiene */
    await check('responsive 1024: two-column deck stays within viewport', async () => {
      await cdp.viewport(1024, 768); await cdp.click('#resetBtn'); await cdp.click('#runBtn');
      await waitFor(async () => (await text('#benchState')) === '停机 · HALT', 'halt');
      const ow = await cdp.eval('document.documentElement.scrollWidth - window.innerWidth');
      expect(ow <= 1, '1024 overflow=' + ow); expect(await cdp.eval('document.querySelectorAll(".panel").length') === 8, 'panels');
      await cdp.shot('debug-1024-diag.png', true); return true;
    });
    await check('responsive 390: single-column phone view no horizontal scroll', async () => {
      await cdp.viewport(390, 844);
      const ow = await cdp.eval('document.documentElement.scrollWidth - window.innerWidth');
      expect(ow <= 1, '390 overflow=' + ow);
      await cdp.click('#resetBtn'); await cdp.click('#stepBtn'); await sleep(60); expect(await text('#regPC') === '$0101', 'stepper still usable');
      await cdp.shot('debug-390-diag.png', true); return true;
    });
    await cdp.viewport(1440, 900);
    await check('offline: no HTTP(S) requests, no runtime exceptions or console errors', async () => {
      const external = requests.filter(u => !/^(file:|data:)/.test(u));
      expect(external.length === 0, 'external requests: ' + external.join(', '));
      expect(exceptions.length === 0, 'exceptions: ' + exceptions.join(' | '));
      expect(consoleErrors.length === 0, 'console errors: ' + consoleErrors.join(' | ')); return true;
    });
  } catch (e) {
    failures.push('fatal: ' + e.stack);
    console.log('FATAL ' + e.stack);
  } finally {
    try { if (cdp && cdp.ws) cdp.ws.close(); } catch (_) {}
    try { chrome.kill(); } catch (_) {}
    await sleep(200);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch (_) {}
  }
  console.log(`\nDEBUG BENCH TEST: ${passed} passed, ${failures.length} failed, ${requests.length} local requests`);
  if (failures.length) { for (const f of failures) console.log('  ✗ ' + f); process.exit(1); }
}
run().catch(e => { console.error(e); process.exit(1); });
