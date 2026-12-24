; ═══════════════════════════════════════════════════════════════════════════
;  PHOSPHOR–8 · DIAG-01 — cartridge-side hardware self-test
;  Assemble with: node game/diag.cjs   → build/DIAG-01.gb + web/diag-rom-data.js
;
;  Nine checks run on the SM83 itself and report twice:
;    · live serial trace (115200-ish via the IP node's onSerial hook in labs)
;    · a final pass/fail test card painted into BG VRAM
;  If a check fails its line reports X and the final map says TEST FAILED.
; ═══════════════════════════════════════════════════════════════════════════
.equ FAILS,     $C100
.equ IRQCOUNT,  $C150

.org $0000
  jp start

.org $0040
  reti

.org $0048
  reti

.org $0050
  jp timer_isr

.org $0058
  reti

.org $0060
  reti

.org $0100
  nop
  jp start

.org $0150
start:
  di
  ld sp,$FFFE
  xor a
  ld (FAILS),a
  ld (IRQCOUNT),a
  ld ($FFFF),a
  ldh ($0F),a
  ldh ($40),a
  ldh ($07),a
  ld hl,banner
  call print

  ld hl,msg_header
  call print
  call check_header
  call report

  ld hl,msg_alu
  call print
  call check_alu
  call report

  ld hl,msg_stack
  call print
  call check_stack
  call report

  ld hl,msg_mem
  call print
  call check_mem
  call report

  ld hl,msg_vram
  call print
  call check_vram
  call report

  ld hl,msg_ppu
  call print
  call check_ppu
  call report

  ld hl,msg_timer
  call print
  call check_timer
  call report

  ld hl,msg_irq
  call print
  call check_irq
  call report

  ld hl,msg_sram
  call print
  call check_sram
  call report

  ld a,(FAILS)
  or a
  jr z,all_good
  ld hl,msg_failed
  call print
  ld a,$01
  call show_screen
  jr finish
all_good:
  ld hl,msg_passed
  call print
  xor a
  call show_screen
finish:
  ld hl,msg_final
  call print
hang:
  halt
  jr hang

; ─────────────────────────── checks (NZ = fail) ───────────────────────────
check_header:
  ld a,($0134)
  cp 'D'
  jr nz,check_header_bad
  ld a,($0135)
  cp 'I'
  jr nz,check_header_bad
  ld a,($0136)
  cp 'A'
  jr nz,check_header_bad
  ld a,($0137)
  cp 'G'
  jr nz,check_header_bad
  xor a
  ret
check_header_bad:
  or $FF
  ret

check_alu:
  ld a,$7F
  add a,$01
  push af
  cp $80
  jr nz,check_alu_bad
  pop bc
  ld a,c
  cp $20
  jr nz,check_alu_bad
  ld a,$80
  add a,$80
  push af
  jr nz,check_alu_bad
  jr nc,check_alu_bad
  pop bc
  ld a,c
  cp $90
  jr nz,check_alu_bad
  ld a,$15
  add a,$27
  daa
  cp $42
  jr nz,check_alu_bad
  xor a
  ret
check_alu_bad:
  or $FF
  ret

check_stack:
  ld bc,$A55A
  push bc
  pop de
  ld a,d
  cp $A5
  jr nz,check_stack_bad
  ld a,e
  cp $5A
  jr nz,check_stack_bad
  ld hl,$FFFF
  inc hl
  ld a,h
  or l
  jr nz,check_stack_bad
  xor a
  ret
check_stack_bad:
  or $FF
  ret

check_mem:
  ld hl,$C123
  ld a,$5A
  ld (hl),a
  ld hl,$E123
  ld a,(hl)
  cp $5A
  jr nz,check_mem_bad
  ld hl,$DFFF
  ld a,$C3
  ld (hl),a
  ld hl,$DFFF
  ld a,(hl)
  cp $C3
  jr nz,check_mem_bad
  ld hl,$FFA5
  ld a,$69
  ld (hl),a
  ld hl,$FFA5
  ld a,(hl)
  cp $69
  jr nz,check_mem_bad
  xor a
  ret
check_mem_bad:
  or $FF
  ret

check_vram:
  xor a
  ldh ($40),a
  ld hl,$8000
  ld a,$A5
  ld (hl),a
  ld a,(hl)
  cp $A5
  jr nz,check_vram_bad
  ld hl,$8123
  ld a,$5A
  ld (hl),a
  ld a,(hl)
  cp $5A
  jr nz,check_vram_bad
  ld hl,$9FFF
  ld a,$3C
  ld (hl),a
  ld a,(hl)
  cp $3C
  jr nz,check_vram_bad
  xor a
  ret
check_vram_bad:
  or $FF
  ret

check_ppu:
  xor a
  ldh ($04),a
  ld a,$91
  ldh ($40),a
  ld bc,0
check_ppu_wait_ly:
  ldh a,($44)
  or a
  jr nz,check_ppu_moving
  dec bc
  ld a,b
  or c
  jr nz,check_ppu_wait_ly
  jr check_ppu_bad
check_ppu_moving:
  cp 144
  jr nc,check_ppu_bad
  ldh a,($40)
  cp $91
  jr nz,check_ppu_bad
  xor a
  ldh ($07),a
  xor a
  ret
check_ppu_bad:
  xor a
  ldh ($40),a
  or $FF
  ret

check_timer:
  xor a
  ldh ($04),a
  ldh ($05),a
  ld a,$05
  ldh ($07),a
  ld bc,0
check_timer_wait_tick:
  ldh a,($05)
  or a
  jr nz,check_timer_seen
  dec bc
  ld a,b
  or c
  jr nz,check_timer_wait_tick
check_timer_bad:
  xor a
  ldh ($07),a
  or $FF
  ret
check_timer_seen:
  xor a
  ldh ($07),a
  ldh a,($07)
  and $04
  jr nz,check_timer_bad
  xor a
  ret

check_irq:
  di
  xor a
  ldh ($0F),a
  ld (IRQCOUNT),a
  ld a,$D0
  ldh ($06),a
  xor a
  ldh ($04),a
  ldh ($05),a
  ld a,$04
  ld ($FFFF),a
  ld a,$05
  ldh ($07),a
  ei
  ld bc,$4000
check_irq_wait_irq:
  ld a,(IRQCOUNT)
  cp $D1
  jr z,check_irq_seen
  dec bc
  ld a,b
  or c
  jr nz,check_irq_wait_irq
check_irq_bad:
  di
  xor a
  ldh ($07),a
  ld ($FFFF),a
  or $FF
  ret
check_irq_seen:
  di
  xor a
  ldh ($07),a
  ld ($FFFF),a
  ldh a,($0F)
  and $04
  jr nz,check_irq_bad
  xor a
  ret

check_sram:
  ld a,$0A
  ld ($0000),a
  ld a,$5A
  ld ($A000),a
  ld a,($A000)
  cp $5A
  jr nz,check_sram_bad
  xor a
  ld ($0000),a
  ld a,($A000)
  cp $FF
  jr nz,check_sram_bad
  xor a
  ret
check_sram_bad:
  xor a
  ld ($0000),a
  or $FF
  ret

timer_isr:
  push af
  ld a,(IRQCOUNT)
  inc a
  ld (IRQCOUNT),a
  pop af
  reti

; ─────────────────────────── serial trace ────────────────────────────────
; A single byte on each line so the terminal parser can also print partial
; diagnostics if a test wedges before its newline.
report:
  jr z,report_ok
  ld a,'X'
  call putc
  ld hl,FAILS
  inc (hl)
  ld hl,newline
  jp print
report_ok:
  ld a,'O'
  call putc
  ld a,'K'
  call putc
  ld hl,newline
  jp print

putc:
  ld b,a
putc_wait:
  ldh a,($02)
  and $80
  jr nz,putc_wait
  ld a,b
  ldh ($01),a
  ld a,$81
  ldh ($02),a
  ret

print:
  ld a,(hl)
  or a
  ret z
  inc hl
  push hl
  call putc
  pop hl
  jr print

; ─────────────────────────── diagnostic card ─────────────────────────────
; A = 0 → pass map; A != 0 → fail map. Copy tiles and 32×32 BG map, LCD on.
show_screen:
  di
  push af
  xor a
  ldh ($40),a
  ld hl,diag_tiles
  ld de,$8000
  ld bc,DIAG_TILES_BYTES
show_screen_copy_tiles:
  ld a,(hl+)
  ld (de),a
  inc de
  dec bc
  ld a,b
  or c
  jr nz,show_screen_copy_tiles
  pop af
  or a
  ld hl,diag_map_fail
  jr nz,show_screen_map_ready
  ld hl,diag_map_pass
show_screen_map_ready:
  ld de,$9800
  ld bc,1024
show_screen_copy_map:
  ld a,(hl+)
  ld (de),a
  inc de
  dec bc
  ld a,b
  or c
  jr nz,show_screen_copy_map
  xor a
  ldh ($42),a
  ldh ($43),a
  ld a,$E4
  ldh ($47),a
  ld a,$91
  ldh ($40),a
  ret

; ─────────────────────────── strings ─────────────────────────────────────
banner:       .asciz "DIAG-01 PHOSPHOR-8 HARDWARE SELFTEST\n"
newline:      .asciz "\n"
msg_header:   .asciz "01 ROM HEADER ....... "
msg_alu:      .asciz "02 CPU ALU + DAA ..... "
msg_stack:    .asciz "03 STACK + 16BIT ..... "
msg_mem:      .asciz "04 WRAM ECHO + HRAM .. "
msg_vram:     .asciz "05 VRAM R/W .......... "
msg_ppu:      .asciz "06 PPU LY + LCDC ..... "
msg_timer:    .asciz "07 TIMER TIMA ........ "
msg_irq:      .asciz "08 TIMER IRQ + RETI .. "
msg_sram:     .asciz "09 MBC1 SRAM ENABLE .. "
msg_passed:   .asciz "DIAG-01 RESULT 9/9 PASS\n"
msg_failed:   .asciz "DIAG-01 RESULT FAIL\n"
msg_final:    .asciz "DIAG-01 HALTED\n"

.include "generated/diag_gfx.inc"
