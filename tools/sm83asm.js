#!/usr/bin/env node
'use strict';
/*
 * sm83asm — small, dependency-free two-pass assembler for the PHOSPHOR-8 project.
 * Supports the complete LR35902 instruction set used by hand-written ROMs here,
 * labels, expressions, .org/.equ/.db/.dw/.ascii/.fill and .include.
 */
const fs = require('fs');
const path = require('path');

const R8 = { B: 0, C: 1, D: 2, E: 3, H: 4, L: 5, '(HL)': 6, A: 7 };
const R16 = { BC: 0, DE: 1, HL: 2, SP: 3 };
const R16S = { BC: 0, DE: 1, HL: 2, AF: 3 };
const CC = { NZ: 0, Z: 1, NC: 2, C: 3 };
const S = v => String(v == null ? '' : v);

function stripComment(line) {
  let q = null, out = '';
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { out += c; if (c === '\\' && i + 1 < line.length) { out += line[++i]; continue; } if (c === q) q = null; }
    else if (c === '"' || c === "'") { q = c; out += c; }
    else if (c === ';') break;
    else out += c;
  }
  return out;
}
function splitArgs(s) {
  if (!s.trim()) return [];
  const out = []; let cur = '', depth = 0, q = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { cur += c; if (c === '\\' && i + 1 < s.length) cur += s[++i]; else if (c === q) q = null; continue; }
    if (c === '"' || c === "'") { q = c; cur += c; continue; }
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    if (c === ',' && depth === 0) { out.push(cur.trim()); cur = ''; } else cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}
function unquote(s) {
  s = s.trim();
  if ((s[0] === '"' || s[0] === "'") && s[s.length - 1] === s[0]) {
    const q = s[0]; let r = '';
    for (let i = 1; i < s.length - 1; i++) {
      let c = s[i];
      if (c === '\\' && i + 1 < s.length - 1) {
        c = s[++i];
        if (c === 'n') c = '\n'; else if (c === 'r') c = '\r'; else if (c === 't') c = '\t'; else if (c === '0') c = '\0';
      }
      r += c;
    }
    return r;
  }
  return s;
}
class Expr {
  constructor(text, symbols, strict, pc) { this.s = text; this.i = 0; this.symbols = symbols; this.strict = strict; this.pc = pc; }
  ws() { while (this.i < this.s.length && /\s/.test(this.s[this.i])) this.i++; }
  peek() { this.ws(); return this.s[this.i]; }
  starts(word) { this.ws(); return this.s.slice(this.i, this.i + word.length).toUpperCase() === word; }
  parse() { const v = this.expr(0); this.ws(); if (this.i < this.s.length) throw new Error(`bad expression near "${this.s.slice(this.i)}"`); return v; }
  expr(minp) {
    let left = this.unary();
    for (;;) {
      this.ws(); let op = null, prec = 0, len = 1;
      const rest = this.s.slice(this.i);
      for (const [tok, p] of [['<<', 4], ['>>', 4], ['+', 6], ['-', 6], ['*', 7], ['/', 7], ['%', 7], ['&', 3], ['|', 1], ['^', 2]]) {
        if (rest.startsWith(tok) && p >= minp && tok.length >= len) { op = tok; prec = p; len = tok.length; break; }
      }
      if (!op) break;
      // For same precedence left associative, guard against >= minp issue by checking p > minp - 1; accept and increment.
      this.i += len; const right = this.expr(prec + 1);
      switch (op) {
        case '+': left += right; break; case '-': left -= right; break; case '*': left *= right; break; case '/': left = Math.trunc(left / right); break; case '%': left = left % right; break;
        case '<<': left <<= right; break; case '>>': left >>= right; break; case '&': left &= right; break; case '|': left |= right; break; case '^': left ^= right; break;
      }
    }
    return left;
  }
  unary() {
    this.ws();
    if (this.s[this.i] === '+') { this.i++; return this.unary(); }
    if (this.s[this.i] === '-') { this.i++; return -this.unary(); }
    if (this.s[this.i] === '~') { this.i++; return ~this.unary(); }
    if (this.starts('LOW(')) { this.i += 4; const v = this.expr(0); if (this.s[this.i++] !== ')') throw new Error('expected )'); return v & 0xFF; }
    if (this.starts('HIGH(')) { this.i += 5; const v = this.expr(0); if (this.s[this.i++] !== ')') throw new Error('expected )'); return (v >> 8) & 0xFF; }
    if (this.s[this.i] === '(') { this.i++; const v = this.expr(0); this.ws(); if (this.s[this.i++] !== ')') throw new Error('expected )'); return v; }
    const rest = this.s.slice(this.i);
    let m;
    if ((m = rest.match(/^\$([0-9A-Fa-f]+)/))) { this.i += m[0].length; return parseInt(m[1], 16); }
    if ((m = rest.match(/^0x([0-9A-Fa-f]+)/i))) { this.i += m[0].length; return parseInt(m[1], 16); }
    if ((m = rest.match(/^%([01]+)/))) { this.i += m[0].length; return parseInt(m[1], 2); }
    if ((m = rest.match(/^([0-9]+)/))) { this.i += m[0].length; return parseInt(m[1], 10); }
    if ((m = rest.match(/^'(.)'/))) { this.i += m[0].length; return m[1].charCodeAt(0); }
    if (rest[0] === '$') { this.i++; return this.pc; }
    if ((m = rest.match(/^[A-Za-z_.][A-Za-z0-9_.]*/))) {
      const name = m[1] || m[0]; this.i += m[0].length; const key = m[0].toUpperCase();
      if (key in this.symbols) return this.symbols[key];
      if (this.strict) throw new Error(`undefined symbol ${m[0]}`);
      return 0;
    }
    throw new Error(`unexpected expression: "${rest}"`);
  }
}
function evalExpr(text, symbols, strict, pc = 0) { return new Expr(text, symbols, strict, pc).parse() & 0xFFFFFFFF; }

function parseOperand(raw) {
  const t = raw.trim(); const u = t.toUpperCase().replace(/\s+/g, '');
  if (u in R8) return { kind: 'r8', code: R8[u], key: u };
  if (u in R16) return { kind: 'r16', code: R16[u], key: u };
  if (u in R16S) return { kind: 'r16s', code: R16S[u], key: u };
  if (u in CC) return { kind: 'cc', code: CC[u], key: u };
  if (t.startsWith('(') && t.endsWith(')')) {
    const inner = t.slice(1, -1).trim(), ui = inner.toUpperCase().replace(/\s+/g, '');
    if (ui === 'HL') return { kind: 'r8', code: 6, key: '(HL)' };
    if (ui === 'BC') return { kind: 'mem16', key: '(BC)' };
    if (ui === 'DE') return { kind: 'mem16', key: '(DE)' };
    if (ui === 'HL+') return { kind: 'memHL', mode: 'inc' };
    if (ui === 'HL-') return { kind: 'memHL', mode: 'dec' };
    if (ui === 'C') return { kind: 'memC' };
    return { kind: 'memAbs', expr: inner };
  }
  return { kind: 'imm', expr: t };
}

class Assembler {
  constructor(opts = {}) { this.opts = opts; this.symbols = Object.create(null); this.rom = new Uint8Array(opts.size || 65536); this.max = 0; this.pass = 1; this.pc = 0; this.lines = []; this.included = []; }
  error(msg, file, ln) { throw new Error(`${file || 'source'}:${ln || '?'}: ${msg}`); }
  preprocess(file) {
    const full = path.resolve(file); const key = full.toUpperCase();
    if (this.included.includes(key)) throw new Error('recursive include: ' + file);
    this.included.push(key);
    const src = fs.readFileSync(full, 'utf8').split(/\r?\n/);
    const base = path.dirname(full);
    for (let i = 0; i < src.length; i++) {
      let line = stripComment(src[i]).trim(); if (!line) continue;
      const inc = line.match(/^\.include\s+"([^"]+)"/i);
      if (inc) { this.preprocess(path.join(base, inc[1])); continue; }
      this.lines.push({ text: line, file: full, ln: i + 1 });
    }
    this.included.pop();
  }
  emitByte(v) { if (this.pass === 2) { if (this.pc >= this.rom.length) throw new Error('ROM image overflow at $' + this.pc.toString(16)); this.rom[this.pc] = v & 0xFF; } this.pc = (this.pc + 1) & 0xFFFF; if (this.pass === 2 && this.pc - 1 > this.max) this.max = this.pc; }
  emitWord(v) { this.emitByte(v & 255); this.emitByte((v >> 8) & 255); }
  byteU8(expr, strict = this.pass === 2) { return evalExpr(expr, this.symbols, strict, this.pc) & 255; }
  byteS8(expr, strict = this.pass === 2) { let v = evalExpr(expr, this.symbols, strict, this.pc); if (strict && (v < -128 || v > 127)) throw new Error(`8-bit immediate out of range: ${v} (${expr})`); return v & 255; }
  word16(expr, strict = this.pass === 2) { let v = evalExpr(expr, this.symbols, strict, this.pc); if (strict && (v < -32768 || v > 65535)) throw new Error(`16-bit immediate out of range: ${v}`); return v & 0xFFFF; }
  rel8(expr, pcAfter, strict) { let target = evalExpr(expr, this.symbols, strict, this.pc); let d = target - pcAfter; if (strict && (d < -128 || d > 127)) throw new Error(`relative jump out of range: ${d} from $${this.pc.toString(16)} to $${target.toString(16)}`); return d & 255; }
  directive(m, line) {
    const name = m[1].replace(/^\./, '').toLowerCase(), rest = (m[2] !== undefined ? m[2] : line.slice(m[0].length)).trim();
    if (name === 'org') { this.pc = evalExpr(rest, this.symbols, true, this.pc) & 0xFFFF; return; }
    if (name === 'equ') { const [sym, ex] = splitArgs(rest); const k = sym.trim().toUpperCase(); if (this.pass === 1) this.symbols[k] = evalExpr(ex, this.symbols, true, this.pc) & 0xFFFFFFFF; return; }
    if (name === 'size') { const v = evalExpr(rest, this.symbols, true, this.pc); if (this.pass === 1) this.rom = new Uint8Array(v); return; }
    if (name === 'db' || name === 'byte') {
      for (const a of splitArgs(rest)) { if (/^["']/.test(a.trim())) { for (const ch of unquote(a)) { const code = ch.codePointAt(0); if (code > 255) throw new Error('non-byte character in .db'); this.emitByte(code); } } else { const v = evalExpr(a, this.symbols, this.pass === 2, this.pc); if (this.pass === 2 && (v < -128 || v > 255)) throw new Error(`.db byte out of range: ${v}`); this.emitByte(v); } } return;
    }
    if (name === 'dw' || name === 'word') { for (const a of splitArgs(rest)) this.emitWord(this.word16(a)); return; }
    if (name === 'ascii' || name === 'asciz') { const s = unquote(rest); for (const ch of s) this.emitByte(ch.codePointAt(0)); if (name === 'asciz') this.emitByte(0); return; }
    if (name === 'fill' || name === 'ds') { const [cnt, val] = splitArgs(rest); const n = evalExpr(cnt, this.symbols, true, this.pc); const v = val ? this.byteU8(val) : 0; if (n < 0) throw new Error('negative fill'); if (this.pass === 2 && this.pc + n > this.rom.length) throw new Error('ROM overflow in fill'); if (this.pass === 2) this.rom.fill(v & 255, this.pc, this.pc + n); this.pc += n; if (this.pass === 2) this.max = Math.max(this.max, this.pc); return; }
    throw new Error('unknown directive .' + name);
  }
  encode(mn, args) {
    const op = parseOperand, need = n => { if (args.length !== n) throw new Error(`${mn} expects ${n} operand(s), got ${args.length}`); };
    const r8 = raw => { const o = op(raw); if (o.kind !== 'r8') throw new Error(`expected 8-bit register/memory, got ${raw}`); return o.code; };
    const cc = raw => { const u = raw.trim().toUpperCase(); if (u in CC) return CC[u]; throw new Error('condition code expected, got ' + raw); };
    const emitOp = v => this.emitByte(v);
    const cb = (base, r) => { emitOp(0xCB); emitOp(base | r8(r)); };
    switch (mn) {
      case 'nop': need(0); emitOp(0x00); return;
      case 'halt': need(0); emitOp(0x76); return;
      case 'stop': emitOp(0x10); emitOp(0x00); return;
      case 'di': need(0); emitOp(0xF3); return;
      case 'ei': need(0); emitOp(0xFB); return;
      case 'reti': need(0); emitOp(0xD9); return;
      case 'rlca': need(0); emitOp(0x07); return; case 'rrca': need(0); emitOp(0x0F); return; case 'rla': need(0); emitOp(0x17); return; case 'rra': need(0); emitOp(0x1F); return;
      case 'daa': need(0); emitOp(0x27); return; case 'cpl': need(0); emitOp(0x2F); return; case 'scf': need(0); emitOp(0x37); return; case 'ccf': need(0); emitOp(0x3F); return;
      case 'ld': {
        need(2); const d = op(args[0]), s = op(args[1]);
        // LD SP,HL / LD SP,HL+ etc
        if (d.kind === 'r16' && d.key === 'SP' && s.kind === 'r16' && s.key === 'HL') { emitOp(0xF9); return; }
        if (d.kind === 'r16' && d.key === 'HL' && /^SP\s*[+\-]/i.test(args[1])) {
          const ex = args[1].replace(/^SP\s*/i, ''); emitOp(0xF8); emitOp(this.byteS8(ex)); return;
        }
        if (d.kind === 'r8' && s.kind === 'r8') { if ((d.code === 6 && s.code === 6)) throw new Error('LD (HL),(HL) is HALT'); emitOp(0x40 | (d.code << 3) | s.code); return; }
        if (d.kind === 'r8' && s.kind === 'imm') { emitOp(0x06 | (d.code << 3)); emitOp(this.byteU8(s.expr)); return; }
        if (d.kind === 'r16' && s.kind === 'imm') { emitOp(0x01 | (d.code << 4)); this.emitWord(this.word16(s.expr)); return; }
        if (d.kind === 'mem16') { if (s.kind === 'r8' && s.code === 7) { emitOp(d.key === '(BC)' ? 0x02 : 0x12); return; } throw new Error(`invalid LD ${d.key},${args[1]}`); }
        if (d.kind === 'memHL') { if (s.kind === 'r8' && s.code === 7) { emitOp(d.mode === 'inc' ? 0x22 : 0x32); return; } throw new Error('invalid LD (HL±),src'); }
        if (d.kind === 'memAbs') { if (s.kind === 'r8' && s.code === 7) { emitOp(0xEA); this.emitWord(this.word16(d.expr)); return; } if (s.kind === 'r16' && s.key === 'SP') { emitOp(0x08); this.emitWord(this.word16(d.expr)); return; } throw new Error('invalid LD (nn),src'); }
        if (d.kind === 'memC') { if (s.kind === 'r8' && s.code === 7) { emitOp(0xE2); return; } throw new Error('invalid LD (C),src'); }
        if (d.kind === 'r8' && d.code === 7 && s.kind === 'mem16') { emitOp(s.key === '(BC)' ? 0x0A : 0x1A); return; }
        if (d.kind === 'r8' && d.code === 7 && s.kind === 'memHL') { emitOp(s.mode === 'inc' ? 0x2A : 0x3A); return; }
        if (d.kind === 'r8' && d.code === 7 && s.kind === 'memAbs') { emitOp(0xFA); this.emitWord(this.word16(s.expr)); return; }
        if (d.kind === 'r8' && d.code === 7 && s.kind === 'memC') { emitOp(0xF2); return; }
        throw new Error(`unsupported LD ${args[0]},${args[1]}`);
      }
      case 'ldh': {
        need(2); const d = op(args[0]), s = op(args[1]);
        if (d.kind === 'memAbs' && s.kind === 'r8' && s.code === 7) { emitOp(0xE0); emitOp(this.byteU8(d.expr)); return; }
        if (d.kind === 'memC' && s.kind === 'r8' && s.code === 7) { emitOp(0xE2); return; }
        if (d.kind === 'r8' && d.code === 7 && s.kind === 'memAbs') { emitOp(0xF0); emitOp(this.byteU8(s.expr)); return; }
        if (d.kind === 'r8' && d.code === 7 && s.kind === 'memC') { emitOp(0xF2); return; }
        throw new Error('unsupported LDH form');
      }
      case 'push': need(1); { const o = op(args[0]); if (!(o.kind === 'r16s' || (o.kind === 'r16' && o.key !== 'SP'))) throw new Error('PUSH expects BC/DE/HL/AF'); emitOp(0xC5 | (o.code << 4)); return; }
      case 'pop': need(1); { const o = op(args[0]); if (!(o.kind === 'r16s' || (o.kind === 'r16' && o.key !== 'SP'))) throw new Error('POP expects BC/DE/HL/AF'); emitOp(0xC1 | (o.code << 4)); return; }
      case 'inc': { need(1); const o = op(args[0]); if (o.kind === 'r8') { emitOp(0x04 | (o.code << 3)); return; } if (o.kind === 'r16') { emitOp(0x03 | (o.code << 4)); return; } throw new Error('bad INC operand'); }
      case 'dec': { need(1); const o = op(args[0]); if (o.kind === 'r8') { emitOp(0x05 | (o.code << 3)); return; } if (o.kind === 'r16') { emitOp(0x0B | (o.code << 4)); return; } throw new Error('bad DEC operand'); }
      case 'add': case 'adc': case 'sub': case 'sbc': case 'and': case 'xor': case 'or': case 'cp': {
        const isAdd = mn === 'add';
        if (isAdd && args.length === 2) {
          const d = op(args[0]), s = op(args[1]);
          if (d.kind === 'r16' && d.key === 'HL' && s.kind === 'r16') { emitOp(0x09 | (s.code << 4)); return; }
          if (d.kind === 'r16' && d.key === 'SP') { emitOp(0xE8); emitOp(this.byteS8(s.expr)); return; }
        }
        let operandRaw = args[args.length - 1]; let base;
        const aForm = args.length === 2 && op(args[0]).kind === 'r8' && op(args[0]).code === 7;
        if (args.length === 2 && !aForm) throw new Error(`${mn} expects A as destination`);
        if (args.length !== 1 && !aForm) throw new Error(`${mn} expects one operand`);
        const s = op(operandRaw);
        const bases = { add: 0x80, adc: 0x88, sub: 0x90, sbc: 0x98, and: 0xA0, xor: 0xA8, or: 0xB0, cp: 0xB8 };
        const imms = { add: 0xC6, adc: 0xCE, sub: 0xD6, sbc: 0xDE, and: 0xE6, xor: 0xEE, or: 0xF6, cp: 0xFE };
        base = bases[mn];
        if (s.kind === 'r8') { emitOp(base | s.code); return; }
        if (s.kind === 'imm') { emitOp(imms[mn]); emitOp(this.byteU8(s.expr)); return; }
        throw new Error(`bad ${mn} operand ${operandRaw}`);
      }
      case 'rlc': case 'rrc': case 'rl': case 'rr': case 'sla': case 'sra': case 'swap': case 'srl': {
        need(1); const bases = { rlc: 0x00, rrc: 0x08, rl: 0x10, rr: 0x18, sla: 0x20, sra: 0x28, swap: 0x30, srl: 0x38 }; cb(bases[mn], args[0]); return;
      }
      case 'bit': case 'res': case 'set': {
        need(2); const bit = evalExpr(args[0], this.symbols, true, this.pc); if (bit < 0 || bit > 7) throw new Error('bit number must be 0..7');
        const bases = { bit: 0x40, res: 0x80, set: 0xC0 }; cb(bases[mn] | (bit << 3), args[1]); return;
      }
      case 'jp': {
        if (args.length === 1) { const o = op(args[0]); if ((o.kind === 'r16' && o.key === 'HL') || o.key === '(HL)') { emitOp(0xE9); return; } emitOp(0xC3); this.emitWord(this.word16(args[0])); return; }
        need(2); const c = cc(args[0]); emitOp(0xC2 | (c << 3)); this.emitWord(this.word16(args[1])); return;
      }
      case 'call': {
        if (args.length === 1) { emitOp(0xCD); this.emitWord(this.word16(args[0])); return; }
        need(2); const c = cc(args[0]); emitOp(0xC4 | (c << 3)); this.emitWord(this.word16(args[1])); return;
      }
      case 'ret': case 'jr': {
        if (mn === 'ret') { if (args.length === 0) { emitOp(0xC9); return; } const c = cc(args[0]); emitOp(0xC0 | (c << 3)); return; }
        if (args.length === 1) { emitOp(0x18); const at = this.pc; this.emitByte(this.rel8(args[0], (at + 1) & 0xFFFF, this.pass === 2)); return; }
        need(2); const c = cc(args[0]); emitOp(0x20 | (c << 3)); const at = this.pc; this.emitByte(this.rel8(args[1], (at + 1) & 0xFFFF, this.pass === 2)); return;
      }
      case 'rst': { need(1); const v = evalExpr(args[0], this.symbols, true, this.pc); if (v < 0 || v > 0x38 || (v & 7)) throw new Error('RST vector must be $00..$38 multiple of 8'); emitOp(0xC7 | v); return; }
      default: throw new Error('unknown mnemonic ' + mn);
    }
  }
  handleLine(line) {
    const { text, file, ln } = line;
    try {
      let rest = text;
      // labels (may be followed by instruction on the same line)
      for (;;) {
        const lm = rest.match(/^([A-Za-z_.][A-Za-z0-9_.]*):\s*/); if (!lm) break;
        const key = lm[1].toUpperCase();
        if (this.pass === 1) { if (key in this.symbols) throw new Error('duplicate symbol ' + lm[1]); this.symbols[key] = this.pc; }
        rest = rest.slice(lm[0].length);
      }
      if (!rest) return;
      const em = rest.match(/^([A-Za-z_.][A-Za-z0-9_.]*)\s*=\s*(.+)$/);
      if (em) { if (this.pass === 1) this.symbols[em[1].toUpperCase()] = evalExpr(em[2], this.symbols, true, this.pc) & 0xFFFFFFFF; return; }
      const dm = rest.match(/^(\.[A-Za-z]+)\b\s*(.*)$/); if (dm) { this.directive(dm, rest); return; }
      const im = rest.match(/^([A-Za-z]+)\b\s*(.*)$/); if (!im) throw new Error('cannot parse: ' + rest);
      const mn = im[1].toLowerCase(); const args = splitArgs(im[2]);
      this.encode(mn, args);
    } catch (e) { this.error(e.message, file, ln); }
  }
  run() {
    for (this.pass = 1; this.pass <= 2; this.pass++) {
      this.pc = 0;
      if (this.pass === 2) { this.rom.fill(0); this.max = 0; }
      for (const ln of this.lines) this.handleLine(ln);
    }
    return this.rom;
  }
  assembleFile(file) { this.preprocess(file); return this.run(); }
}

function assembleFile(file, opts = {}) {
  const asm = new Assembler(opts); const rom = asm.assembleFile(file);
  return { rom, symbols: asm.symbols, max: asm.max, size: opts.size || rom.length };
}
if (require.main === module) {
  const [, , inp, outp] = process.argv;
  if (!inp || !outp) { console.error('usage: sm83asm.js input.s output.gb [size]'); process.exit(2); }
  try {
    const r = assembleFile(path.resolve(inp), { size: process.argv[5] ? parseInt(process.argv[5], 10) : 32768 });
    fs.writeFileSync(path.resolve(outp), Buffer.from(r.rom));
    console.log(`assembled ${r.max} bytes (${r.max} / ${r.size}) -> ${outp}`);
  } catch (e) { console.error('ASSEMBLY ERROR: ' + e.message); process.exit(1); }
}
module.exports = { Assembler, assembleFile, evalExpr, parseOperand };
