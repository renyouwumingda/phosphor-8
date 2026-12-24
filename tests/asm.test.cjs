'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { Assembler, assembleFile, evalExpr } = require(path.join(__dirname, '..', 'tools', 'sm83asm.js'));
let passed = 0;
function eq(a, b, m) { passed++; assert.deepStrictEqual(a, b, m); }
function asm(src) {
  const f = path.join(__dirname, '.asm-test-' + process.pid + '.s');
  fs.writeFileSync(f, src); try { return assembleFile(f, { size: 65536 }); } finally { fs.unlinkSync(f); }
}
// Expressions
eq(evalExpr('$FF + 1', {}, true), 0x100); eq(evalExpr('(2 + 3) * 4', {}, true), 20); eq(evalExpr('LOW($1234)', {}, true), 0x34); eq(evalExpr('HIGH($1234)', {}, true), 0x12); eq(evalExpr('%1010 | 1', {}, true), 11); eq(evalExpr('5 - 8', {}, true), -3); eq(evalExpr("'A'", {}, true), 65);
// Encodings
let r = asm(`
.equ TARGET, $1234
.org $0100
start:
  nop
  ld a,b
  ld (hl),$42
  ld bc, TARGET
  ld sp,$FFFE
  inc (hl)
  dec c
  inc bc
  dec sp
  add a,c
  adc a,$10
  sub b
  sbc a,$20
  and %1010
  xor c
  or $0F
  cp (hl)
  add hl,de
  add sp,-4
  ld hl,sp+8
  push af
  pop bc
  rlca
  rrca
  rla
  rra
  daa
  cpl
  scf
  ccf
  rlc b
  rrc (hl)
  rl c
  rr d
  sla e
  sra h
  swap l
  srl a
  bit 3,(hl)
  res 0,a
  set 7,b
  jp TARGET
  jp nz, TARGET
  jp hl
  call TARGET
  call z, TARGET
  ret
  ret nc
  reti
  rst $38
  jr start
  jr c, start
  ld (bc),a
  ld (de),a
  ld (hl+),a
  ld (hl-),a
  ld a,(bc)
  ld a,(de)
  ld a,(hl+)
  ld a,(hl-)
  ld ($C000),a
  ld a,($C123)
  ld ($C123),sp
  ld sp,hl
  ldh ($80),a
  ldh a,($80)
  ld (c),a
  ld a,(c)
  di
  ei
  halt
  stop
  nop
`);
const exp = [0x00,0x78,0x36,0x42,0x01,0x34,0x12,0x31,0xFE,0xFF,0x34,0x0D,0x03,0x3B,0x81,0xCE,0x10,0x90,0xDE,0x20,0xE6,0x0A,0xA9,0xF6,0x0F,0xBE,0x19,0xE8,0xFC,0xF8,0x08,0xF5,0xC1,0x07,0x0F,0x17,0x1F,0x27,0x2F,0x37,0x3F,0xCB,0x00,0xCB,0x0E,0xCB,0x11,0xCB,0x1A,0xCB,0x23,0xCB,0x2C,0xCB,0x35,0xCB,0x3F,0xCB,0x5E,0xCB,0x87,0xCB,0xF8,0xC3,0x34,0x12,0xC2,0x34,0x12,0xE9,0xCD,0x34,0x12,0xCC,0x34,0x12,0xC9,0xD0,0xD9,0xFF,0x18,0xAE,0x38,0xAC,0x02,0x12,0x22,0x32,0x0A,0x1A,0x2A,0x3A,0xEA,0x00,0xC0,0xFA,0x23,0xC1,0x08,0x23,0xC1,0xF9,0xE0,0x80,0xF0,0x80,0xE2,0xF2,0xF3,0xFB,0x76,0x10,0x00,0x00];
eq(r.symbols.START, 0x0100); eq(r.symbols.TARGET, 0x1234); eq(r.symbols.BC, undefined);
for (let i = 0; i < exp.length; i++) eq(r.rom[0x100 + i], exp[i], `opcode byte ${i} at ${(0x100 + i).toString(16)}`);
// data directives & forward label
r = asm(`
.org $0200
msg: .db "Hi",0
  .dw msg, $1234
  .ascii "A"
  .asciz "B"
  .fill 3, $EE
  jp msg
`);
eq([...r.rom.slice(0x200, 0x200 + 15)], [72,105,0,0,2,0x34,0x12,65,66,0,0xEE,0xEE,0xEE,0xC3,0x00]); eq(r.rom[0x20F], 0x02); eq(r.symbols.MSG, 0x200);
// Include
const inc = path.join(__dirname, '.asm-inc-' + process.pid + '.inc'); fs.writeFileSync(inc, '.db $AA\n');
r = asm(`.org $0300\n.include ".asm-inc-${process.pid}.inc"\n.db $BB\n`); eq([...r.rom.slice(0x300, 0x302)], [0xAA, 0xBB]); fs.unlinkSync(inc);
// Error reporting
assert.throws(() => asm('.org $0100\n  ld xyz,a\n'.replace('xyz,a', '(hl),(hl)')), /LD \(HL\),\(HL\)/);
// Long relative branch at boundary accepted
r = asm('.org $0000\n jr target\n .fill 127,0\ntarget: nop\n'); eq(r.rom[0], 0x18); eq(r.rom[1], 0x7F);
assert.throws(() => asm('.org $0000\n jr target\n .fill 128,0\ntarget: nop\n'), /relative jump out of range/);
eq(passed, passed); console.log(`ASM TEST SUITE: ${passed} assertions PASS`);
