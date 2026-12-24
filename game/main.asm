; ═══════════════════════════════════════════════════════════════════════════
;  L U M E N  ·  Keeper of the Marsh
;  An original Game Boy cartridge for the PHOSPHOR-8 system.
;  SM83 assembly source, hand-written for the in-repo sm83asm assembler.
; ═══════════════════════════════════════════════════════════════════════════

; ─── PPU / memory map ────────────────────────────────────────────────────────
.equ OAM_SHADOW, $C000
.equ V_STATE,    $C100      ; 0 title · 1 watch · 2 clear · 3 lights out
.equ V_PAUSED,   $C101
.equ V_INPUT,    $C102
.equ V_PREV,     $C103
.equ V_NEW,      $C104
.equ V_FRAME,    $C105
.equ V_FRAME_HI, $C106
.equ V_RNG,      $C107
.equ V_PLAYERX,  $C108
.equ V_SCORE_LO, $C109
.equ V_SCORE_HI, $C10A
.equ V_HIGH_LO,  $C10B
.equ V_HIGH_HI,  $C10C
.equ V_NIGHT,    $C10D
.equ V_GLOW,     $C10E
.equ V_TARGET,   $C10F
.equ V_OIL,      $C110
.equ V_COMBO,    $C111
.equ V_SPAWN_T,  $C112
.equ V_HUD_DIRTY,$C113
.equ V_PROMPT_ON,$C114
.equ V_BLINK_T,  $C115
.equ V_BONUS_LO, $C116
.equ V_BONUS_HI, $C117
.equ V_DIGIT,    $C118
.equ V_TMP0,     $C119
.equ V_TMP1,     $C11A
.equ V_SLOT_IDX, $C11B
.equ V_NEW_BEST, $C11C
.equ V_BLINK_DIRTY, $C11D
.equ V_DRAW_RAM, $C11E        ; redirect draw_string into the HUD row buffer
.equ V_HUD_READY, $C11F       ; completed shadow rows awaiting a vblank commit
.equ NUM_BUF,    $C1B0
.equ HUD_BUF,    $C1C0        ; 2 rows × 20 tile indices, safe WRAM

; audio state — page 1
.equ A_CH1_PTR,    $C140
.equ A_CH1_START,  $C142
.equ A_CH1_TIMER,  $C144
.equ A_CH2_PTR,    $C145
.equ A_CH2_START,  $C147
.equ A_CH2_TIMER,  $C149
.equ A_WAVE_PTR,   $C14A
.equ A_WAVE_START, $C14C
.equ A_WAVE_TIMER, $C14E
.equ A_NOISE_PTR,  $C14F
.equ A_NOISE_START,$C151
.equ A_NOISE_TIMER,$C153
.equ A_SFX_PTR,    $C154
.equ A_SFX_TIMER,  $C156
.equ A_SFX_ACTIVE, $C157
.equ A_MUSIC_ON,   $C158

.equ FIRE_BASE,  $C200      ; 8 particles × 8 bytes
.equ MAX_FIRE,   8
.equ PLAYER_Y,   110
.equ PLAYER_MAXX, 142
.equ PLAYER_MINX, 2
.equ CATCH_Y,    110
.equ MISS_Y,     120

; ─── reset / vectors ─────────────────────────────────────────────────────────
.org $0000
  di
  jp boot

.org $0040
  reti

.org $0050
boot:
  di
  ld sp, $DFFF
  xor a
  ldh ($40), a                 ; display off while building the world

  ; clear VRAM (8 KiB)
  ld hl, $8000
  ld bc, $2000
boot_clr_vram:
  xor a
  ld (hl+), a
  dec bc
  ld a, b
  or c
  jr nz, boot_clr_vram

  call zero_oam
  call clear_fireflies

  ; DMG monochrome palette, inverted for a night-first picture
  ld a, $1B
  ldh ($47), a                 ; BGP: 0→darkest, 1→dark, 2→light, 3→palest
  ldh ($48), a                 ; OBP0
  ldh ($49), a                 ; OBP1
  xor a
  ldh ($42), a
  ldh ($43), a

  ; park the OAM DMA trampoline in HRAM
  ld hl, dma_code
  ld de, $FF80
  ld c, 10
boot_dma_copy:
  ld a, (hl+)
  ld (de), a
  inc de
  dec c
  jr nz, boot_dma_copy
  call $FF80                   ; run the OAM DMA trampoline in HRAM

  ; cartridge SRAM on (MBC1), recover best watch
  ld a, $0A
  ld ($0000), a
  ld a, ($A000)
  ld b, a
  ld a, ($A001)
  cp $FF
  jr nz, boot_best_hi_ok
  ld a, b
  cp $FF
  jr nz, boot_best_hi_ok
  xor a
  ld b, a
boot_best_hi_ok:
  ld a, b
  ld (V_HIGH_LO), a
  xor a
  ld (V_DRAW_RAM), a
  ld (V_HUD_READY), a
  ld a, ($A001)
  cp $FF
  jr nz, boot_best_store
  xor a
boot_best_store:
  ld (V_HIGH_HI), a

  xor a
  ld (V_STATE), a
  ld (V_PAUSED), a
  ld (V_PREV), a
  ld (V_INPUT), a
  ld (V_NEW), a
  ld (V_FRAME), a
  ld (V_FRAME_HI), a
  ld (V_SCORE_LO), a
  ld (V_SCORE_HI), a
  ld (V_GLOW), a
  ld (V_NIGHT), a
  ld (V_OIL), a
  ld (V_COMBO), a
  ld (V_HUD_DIRTY), a
  ld (V_BLINK_DIRTY), a
  ld (V_NEW_BEST), a
  ld a, $A7
  ld (V_RNG), a

  call audio_init
  call enter_title
  jp main_loop

dma_code:
  ; ld a,$C0 ; ldh ($46),a ; ld a,40 ; .wait: dec a ; jr nz,.wait ; ret
  .db $3E, $C0, $E0, $46, $3E, $28, $3D, $20, $FD, $C9

; ─── cartridge header (patched by build.cjs) ────────────────────────────────
.org $0100
  nop
  jp start
.org $0104
  .fill $4C, 0

; ─── main program ───────────────────────────────────────────────────────────
.org $0150
start:
  jp boot                      ; cartridge entry runs the cold-start init

; ═══════════════════════════════════════════════════════════════════════════
;  FRAME LOOP
; ═══════════════════════════════════════════════════════════════════════════
main_loop:
  call wait_vblank
  call $FF80                   ; OAM DMA (shadow $C000)
  call vblank_tasks
  call read_input
  call tick_update
  ld a, (V_PAUSED)
  or a
  jr nz, main_skip_audio
  call audio_update
main_skip_audio:
  jr main_loop

wait_vblank:
  ldh a, ($44)
  cp 144
  jr nz, wait_vblank
; Stay here until the PPU leaves row 144. Without this falling edge the
; main loop can run several times during one VBlank, advancing the spawn
; clock and every firefly more than once per displayed frame.
wait_vblank_exit:
  ldh a, ($44)
  cp 144
  jr z, wait_vblank_exit
  ret

vblank_tasks:
  ld a, (V_HUD_READY)
  or a
  jr z, vblank_check_hud
  xor a
  ld (V_HUD_READY), a
  ld a, (V_STATE)
  cp 1
  jr nz, vblank_check_hud
  call hud_commit
vblank_check_hud:
  ld a, (V_HUD_DIRTY)
  or a
  jr z, vblank_check_blink
  xor a
  ld (V_HUD_DIRTY), a
  ld a, (V_STATE)
  cp 1
  jr nz, vblank_check_blink
  call hud_prepare
vblank_check_blink:
  ld a, (V_BLINK_DIRTY)
  or a
  jr z, vblank_tasks_done
  xor a
  ld (V_BLINK_DIRTY), a
  ld a, (V_STATE)
  cp 0
  jr nz, vblank_tasks_done
  ld a, (V_PROMPT_ON)
  or a
  jr z, vblank_prompt_blank
  ld hl, str_prompt
  ld b, 14
  ld c, 5
  call draw_string
  ret
vblank_prompt_blank:
  ld hl, str_blank11
  ld b, 14
  ld c, 5
  call draw_string
vblank_tasks_done:
  ret

; ═══════════════════════════════════════════════════════════════════════════
;  INPUT — active-high nibble: right 1 left 2 up 4 down 8 | A 16 B 32 sel 64 start 128
; ═══════════════════════════════════════════════════════════════════════════
read_input:
  ld a, $20                    ; select direction switches
  ldh ($00), a
  ldh a, ($00)
  cpl
  and $0F
  ld b, a
  ld a, $10                    ; select action switches
  ldh ($00), a
  ldh a, ($00)
  cpl
  and $0F
  swap a
  or b
  ld c, a                      ; C = current
  ld a, (V_PREV)
  cpl
  and c                        ; newly pressed = current & ~previous
  ld (V_NEW), a
  ld a, c
  ld (V_INPUT), a
  ld (V_PREV), a
  ret

; ═══════════════════════════════════════════════════════════════════════════
;  STATE DISPATCH
; ═══════════════════════════════════════════════════════════════════════════
tick_update:
  ld a, (V_STATE)
  or a
  jp z, tick_title
  cp 1
  jp z, tick_play
  cp 2
  jp z, tick_clear
  jp tick_over

tick_title:
  ld a, (V_BLINK_T)
  dec a
  ld (V_BLINK_T), a
  jr nz, title_poll_input
  ld a, 30
  ld (V_BLINK_T), a
  ld a, (V_PROMPT_ON)
  xor 1
  ld (V_PROMPT_ON), a
  ld a, 1
  ld (V_BLINK_DIRTY), a
title_poll_input:
  ld a, (V_NEW)
  and $90                      ; A or START
  ret z
  jp start_game

tick_clear:
  ld a, (V_NEW)
  and $90
  ret z
  jp next_night

tick_over:
  ld a, (V_NEW)
  and $80                      ; START
  ret z
  jp enter_title

tick_play:
  ld a, (V_PAUSED)
  or a
  jr z, play_running
  ld a, (V_NEW)
  and $80
  ret z
  xor a
  ld (V_PAUSED), a
  ld a, 1
  ld (V_HUD_DIRTY), a
  ld a, 1
  call audio_play_song
  ret

play_running:
  ld a, (V_NEW)
  and $80
  jr z, play_no_pause
  ld a, 1
  ld (V_PAUSED), a
  call audio_stop_music
  ld a, 1
  ld (V_HUD_DIRTY), a
  ret
play_no_pause:
  ; 16-bit frame clock (only low byte used for lantern shimmer)
  ld hl, V_FRAME
  inc (hl)
  jr nz, play_frame_ok
  inc hl
  inc (hl)
play_frame_ok:
  ; ── oar strokes: D-pad left / right, 2 pixels per frame
  ld a, (V_INPUT)
  and $03
  cp 1
  jr nz, play_check_left
  ld a, (V_PLAYERX)
  cp PLAYER_MAXX
  jr nc, play_move_done
  add a, 2
  ld (V_PLAYERX), a
  jr play_move_done
play_check_left:
  cp 2
  jr nz, play_move_done
  ld a, (V_PLAYERX)
  cp PLAYER_MINX + 2
  jr c, play_move_done
  sub 2
  ld (V_PLAYERX), a
play_move_done:

  ; ── spawn clock
  ld a, (V_SPAWN_T)
  dec a
  ld (V_SPAWN_T), a
  jr nz, play_no_spawn
  call spawn_firefly
  call reset_spawn_delay
play_no_spawn:
  call update_fireflies
  ld a, (V_STATE)
  cp 1
  ret nz
  ld a, (V_PAUSED)
  or a
  ret nz
  call build_oam
  ret

; ═══════════════════════════════════════════════════════════════════════════
;  SCREEN TRANSITIONS
; ═══════════════════════════════════════════════════════════════════════════
lcd_off:
  xor a
  ldh ($40), a
  ret
lcd_on:
  ld a, $93                    ; LCD on · BG tiles $8000/map $9800 · 8×8 OBJ on
  ldh ($40), a
  ret

enter_title:
  xor a
  ld (V_STATE), a
  ld (V_PAUSED), a
  ld (V_NEW_BEST), a
  ld (V_HUD_DIRTY), a
  ld (V_HUD_READY), a
  ld (V_BLINK_DIRTY), a
  ld (V_GLOW), a
  ld (V_COMBO), a
  ld (V_OIL), a
  call zero_oam
  call clear_fireflies
  call lcd_off
  ld hl, tiles_title
  call load_tiles
  ld hl, map_title
  call load_map_data
  ; live text over the title art (safe while LCD is resting)
  ld hl, str_subtitle
  ld b, 9
  ld c, 1
  call draw_string
  ld hl, str_prompt
  ld b, 14
  ld c, 5
  call draw_string
  ld hl, str_credit
  ld b, 16
  ld c, 0
  call draw_string
  call lcd_on
  ld a, 1
  ld (V_PROMPT_ON), a
  ld a, 30
  ld (V_BLINK_T), a
  ld a, 1
  ld (V_FRAME), a
  ld a, 0
  call audio_play_song         ; 0 = title nocturne
  ret

start_game:
  ld a, 1
  ld (V_NIGHT), a
  ld a, 10
  ld (V_TARGET), a
  xor a
  ld (V_GLOW), a
  ld (V_COMBO), a
  ld (V_SCORE_LO), a
  ld (V_SCORE_HI), a
  ld (V_NEW_BEST), a
  ld a, 3
  ld (V_OIL), a
  ld a, 72
  ld (V_PLAYERX), a
  ld a, 30
  ld (V_SPAWN_T), a
  ld a, 1
  ld (V_STATE), a
  xor a
  ld (V_PAUSED), a
  ld (V_BLINK_DIRTY), a
  ld (V_HUD_DIRTY), a
  ld (V_HUD_READY), a
  call zero_oam
  call clear_fireflies
  call lcd_off
  ld hl, tiles_play
  call load_tiles
  ld hl, map_play
  call load_map_data
  call lcd_on
  ld a, 1
  ld (V_HUD_DIRTY), a
  ld a, 1
  call audio_play_song         ; 1 = watch theme
  ld hl, sfx_start
  call sfx_play
  ret

next_night:
  ld a, (V_NIGHT)
  inc a
  ld (V_NIGHT), a
  ; target = 3 × night + 7  (10, 13, 16, …)
  ld b, a
  add a, a
  add a, b
  add a, 7
  ld (V_TARGET), a
  xor a
  ld (V_GLOW), a
  ld (V_COMBO), a
  ld (V_PAUSED), a
  ld (V_HUD_DIRTY), a
  ld (V_HUD_READY), a
  ld a, 1
  ld (V_STATE), a
  ld a, 72
  ld (V_PLAYERX), a
  ld a, 28
  ld (V_SPAWN_T), a
  call zero_oam
  call clear_fireflies
  call lcd_off
  ld hl, tiles_play
  call load_tiles
  ld hl, map_play
  call load_map_data
  call lcd_on
  ld a, 1
  ld (V_HUD_DIRTY), a
  ld a, 1
  call audio_play_song
  ret

enter_clear:
  ld a, 2
  ld (V_STATE), a
  xor a
  ld (V_PAUSED), a
  ld (V_HUD_DIRTY), a
  ld (V_HUD_READY), a
  call zero_oam
  call clear_fireflies
  call lcd_off
  ld hl, tiles_clear
  call load_tiles
  ld hl, map_clear
  call load_map_data
  call render_clear_text
  call lcd_on
  call audio_stop_music
  ld hl, sfx_clear
  call sfx_play
  ret

enter_over:
  ; commit best watch to battery-backed SRAM
  ld a, (V_HIGH_LO)
  ld ($A000), a
  ld a, (V_HIGH_HI)
  ld ($A001), a
  ld a, 3
  ld (V_STATE), a
  xor a
  ld (V_PAUSED), a
  ld (V_HUD_DIRTY), a
  ld (V_HUD_READY), a
  call zero_oam
  call clear_fireflies
  call lcd_off
  ld hl, tiles_over
  call load_tiles
  ld hl, map_over
  call load_map_data
  call render_over_text
  call lcd_on
  call audio_stop_music
  ld hl, sfx_over
  call sfx_play
  ret

; ═══════════════════════════════════════════════════════════════════════════
;  PARTICLES — 8 bytes each: active, x, y, type, drift, phase, vy, spare
; ═══════════════════════════════════════════════════════════════════════════
clear_fireflies:
  ld hl, FIRE_BASE
  ld b, MAX_FIRE * 8
  xor a
cf_loop:
  ld (hl+), a
  dec b
  jr nz, cf_loop
  ret

zero_oam:
  ld hl, OAM_SHADOW
  ld b, 160
  xor a
zo_loop:
  ld (hl+), a
  dec b
  jr nz, zo_loop
  ret

rand8:
  ld a, (V_RNG)
  ld b, a
  add a, a                     ; 2x
  add a, a                     ; 4x
  add a, b                     ; 5x
  inc a
  ld (V_RNG), a
  ret

reset_spawn_delay:
  ; base = 54 − 4 × night, floor 20; + (rand & 7)
  ld a, (V_NIGHT)
  ld b, a
  add a, a
  add a, a                     ; 4 × night
  ld b, a
  ld a, 54
  sub b
  jr c, rsd_floor
  cp 20
  jr nc, rsd_ok
rsd_floor:
  ld a, 20
rsd_ok:
  ld b, a
  push bc
  call rand8
  pop bc
  and $07
  add a, b
  ld (V_SPAWN_T), a
  ret

spawn_firefly:
  ld hl, FIRE_BASE
  ld b, MAX_FIRE
sf_find:
  ld a, (hl)
  or a
  jr z, sf_found
  inc hl
  inc hl
  inc hl
  inc hl
  inc hl
  inc hl
  inc hl
  inc hl
  dec b
  jr nz, sf_find
  ret
sf_found:
  ; keep pointer HL to the free slot while choosing its fate
  push hl
  call rand8
  and $7F
  add a, 12
  ld c, a                      ; x in 12..139
  call rand8
  ld b, a                      ; fate / speed seed
  ; type: <18 ember · <75 moth · else spark
  ld a, b
  cp 18
  jr c, sf_ember
  cp 75
  jr c, sf_moth
  ; spark
  pop hl
  ld a, 1
  ld (hl+), a                  ; active
  ld a, c
  ld (hl+), a                  ; x
  xor a
  ld (hl+), a                  ; y
  ld a, 1
  ld (hl+), a                  ; type 1=spark? types are 0 spark,1 moth,2 ember
  dec hl
  dec hl
  dec hl
  dec hl                       ; rewind to active: easier fill sequentially again
  ld a, 1
  ld (hl+), a
  ld a, c
  ld (hl+), a
  xor a
  ld (hl+), a
  ld a, 0
  ld (hl+), a                  ; type spark = 0
  ; drift from seed bits: 0 left · 1 stay · 2 right
  ld a, b
  and $03
  cp 3
  jr nz, sf_spark_drift
  ld a, 1
sf_spark_drift:
  ld (hl+), a                  ; drift
  xor a
  ld (hl+), a                  ; phase
  ld a, b
  and $01
  inc a                        ; vy 1 or 2
  ld (hl+), a
  ret

sf_moth:
  pop hl
  ld a, 1
  ld (hl+), a
  ld a, c
  ld (hl+), a
  xor a
  ld (hl+), a
  ld a, 1
  ld (hl+), a
  ld a, b
  and $02
  jr nz, sf_moth_still
  ld a, b
  and $01
  add a, a                     ; 0 or 2
  jr sf_moth_drift
sf_moth_still:
  ld a, 1
sf_moth_drift:
  ld (hl+), a
  xor a
  ld (hl+), a
  ld a, 1
  ld (hl+), a                  ; moths drift slowly, worth 2
  ret

sf_ember:
  pop hl
  ld a, 1
  ld (hl+), a
  ld a, c
  ld (hl+), a
  xor a
  ld (hl+), a
  ld a, 2
  ld (hl+), a
  ld a, b
  and $03
  cp 3
  jr nz, sf_ember_drift
  ld a, 1
sf_ember_drift:
  ld (hl+), a
  xor a
  ld (hl+), a
  ld a, 2
  ld (hl+), a                  ; embers fall faster, worth 3
  ret

; ─── per-frame particle simulation ───────────────────────────────────────────
; HL = FIRE_BASE + V_SLOT_IDX × 8
fire_slot_addr:
  ld a, (V_SLOT_IDX)
  add a, a
  add a, a
  add a, a
  ld e, a
  ld d, 0
  ld hl, FIRE_BASE
  add hl, de
  ret

update_fireflies:
  xor a
  ld (V_SLOT_IDX), a
uf_loop:
  call fire_slot_addr
  ld a, (hl)
  or a
  jp z, uf_next
  ; age phase
  push hl
  ld de, 5
  add hl, de
  inc (hl)
  pop hl
  ; y += vy
  push hl
  ld de, 2
  add hl, de
  ld c, (hl)
  ld de, 4
  add hl, de
  ld a, (hl)
  add a, c
  ld c, a
  pop hl
  push hl
  ld de, 2
  add hl, de
  ld (hl), c
  pop hl
  ld a, c
  cp CATCH_Y
  jr c, uf_drift_phase
  ; horizontal overlap with the little skiff?
  push hl
  inc hl
  ld a, (hl)
  pop hl
  ld b, a
  ld a, (V_PLAYERX)
  add a, 14
  cp b
  jr c, uf_drift_phase
  ld a, b
  add a, 7
  ld b, a
  ld a, (V_PLAYERX)
  inc a
  ld c, a
  ld a, b
  cp c
  jr c, uf_drift_phase
  ; caught
  push hl
  ld de, 3
  add hl, de
  ld a, (hl)
  inc a
  ld (V_TMP0), a
  pop hl
  xor a
  ld (hl), a
  ld a, (V_TMP0)
  call on_catch
  ld a, (V_STATE)
  cp 1
  ret nz
  jp uf_next
uf_drift_phase:
  call fire_slot_addr
  ld de, 5
  add hl, de
  ld a, (hl)
  and 1
  jr nz, uf_check_miss
  call fire_slot_addr
  ld de, 4
  add hl, de
  ld a, (hl)
  cp 1
  jr z, uf_check_miss
  cp 0
  jr z, uf_drift_left
  call fire_slot_addr
  inc hl
  ld a, (hl)
  cp 146
  jr nc, uf_bounce_left
  inc a
  ld (hl), a
  jr uf_check_miss
uf_bounce_left:
  dec hl
  ld de, 4
  add hl, de
  xor a
  ld (hl), a
  jr uf_check_miss
uf_drift_left:
  call fire_slot_addr
  inc hl
  ld a, (hl)
  cp 8
  jr c, uf_bounce_right
  dec a
  ld (hl), a
  jr uf_check_miss
uf_bounce_right:
  dec hl
  ld de, 4
  add hl, de
  ld a, 2
  ld (hl), a
uf_check_miss:
  call fire_slot_addr
  push hl
  ld de, 2
  add hl, de
  ld a, (hl)
  pop hl
  cp MISS_Y
  jr c, uf_next
  xor a
  ld (hl), a
  call on_miss
  ld a, (V_STATE)
  cp 1
  ret nz
uf_next:
  ld a, (V_SLOT_IDX)
  inc a
  ld (V_SLOT_IDX), a
  cp MAX_FIRE
  jp c, uf_loop
  ret


; ═══════════════════════════════════════════════════════════════════════════
;  RULES & SCORING
; ═══════════════════════════════════════════════════════════════════════════
on_catch:
  ; A = value (1 spark · 2 moth · 3 ember)
  ld (V_TMP0), a
  ; streak
  ld a, (V_COMBO)
  inc a
  jr nz, oc_combo_ok
  ld a, 255
oc_combo_ok:
  ld (V_COMBO), a
  ; multiplier = 1 + combo >> 2, ceiling 8
  srl a
  srl a
  inc a
  cp 8
  jr c, oc_mul_ok
  ld a, 8
oc_mul_ok:
  ld b, a
  ld a, b
  ld (V_TMP1), a
  ; points = value × 10 × multiplier
  ld a, (V_TMP0)
  ld c, a
  add a, c
  add a, c
  add a, c
  add a, c
  add a, c
  add a, c
  add a, c
  add a, c
  add a, c                      ; ×10
  ld d, a
  ld hl, 0
  ld a, (V_TMP1)
  ld b, a
oc_points_loop:
  ld a, l
  add a, d
  ld l, a
  ld a, h
  adc a, 0
  ld h, a
  dec b
  jr nz, oc_points_loop
  call add_score_hl
  ; glow
  ld a, (V_GLOW)
  ld b, a
  ld a, (V_TMP0)
  add a, b
  ld (V_GLOW), a
  ; chirp pitched by the current streak
  ld a, (V_COMBO)
  call sfx_catch_play
  call set_hud_dirty
  ; enough light gathered?
  ld a, (V_GLOW)
  ld b, a
  ld a, (V_TARGET)
  cp b
  jr c, oc_goal_reached        ; gathered more than required
  ret nz                       ; target still above gathered glow
oc_goal_reached:
  ; night complete
  call compute_bonus_hl
  ld a, l
  ld (V_BONUS_LO), a
  ld a, h
  ld (V_BONUS_HI), a
  call add_score_hl
  ld a, (V_OIL)
  cp 3
  jr nc, oc_oil_done
  inc a
  ld (V_OIL), a
oc_oil_done:
  call enter_clear
  ret

compute_bonus_hl:
  ; bonus = night × 100 + oil × 50
  ld hl, 0
  ld a, (V_NIGHT)
  ld b, a
cb_night_loop:
  ld de, 100
  add hl, de
  dec b
  jr nz, cb_night_loop
  ld a, (V_OIL)
  ld b, a
cb_oil_loop:
  ld de, 50
  add hl, de
  dec b
  jr nz, cb_oil_loop
  ret

add_score_hl:
  ld a, (V_SCORE_LO)
  add a, l
  ld e, a
  ld a, (V_SCORE_HI)
  adc a, h
  jr c, as_overflow
  ld (V_SCORE_HI), a
  ld a, e
  ld (V_SCORE_LO), a
  jr as_check_best
as_overflow:
  ld a, $FF
  ld (V_SCORE_LO), a
  ld (V_SCORE_HI), a
as_check_best:
  call update_high_if_better
  ret

update_high_if_better:
  ld a, (V_SCORE_HI)
  ld b, a
  ld a, (V_HIGH_HI)
  cp b
  jr c, uhb_update
  jr nz, uhb_no
  ld a, (V_SCORE_LO)
  ld c, a
  ld a, (V_HIGH_LO)
  cp c
  jr c, uhb_update
uhb_no:
  ret
uhb_update:
  ld a, (V_SCORE_LO)
  ld (V_HIGH_LO), a
  ld a, (V_SCORE_HI)
  ld (V_HIGH_HI), a
  ld a, 1
  ld (V_NEW_BEST), a
  ret

on_miss:
  ld a, (V_OIL)
  dec a
  ld (V_OIL), a
  xor a
  ld (V_COMBO), a
  ld hl, sfx_miss
  call sfx_play
  call set_hud_dirty
  ld a, (V_OIL)
  or a
  ret nz
  call enter_over
  ret

set_hud_dirty:
  ld a, 1
  ld (V_HUD_DIRTY), a
  ret

; ═══════════════════════════════════════════════════════════════════════════
;  OAM COMPOSITOR
; ═══════════════════════════════════════════════════════════════════════════
build_oam:
  call zero_oam
  ld de, OAM_SHADOW
  ; choose lantern frame (opens every 16 frames)
  ld a, (V_FRAME)
  and $10
  jr z, bo_small_lantern
  ld a, SPR_PLAYER_B
  jr bo_lantern_chosen
bo_small_lantern:
  ld a, SPR_PLAYER_A
bo_lantern_chosen:
  ld c, a
  ; top-left
  ld a, PLAYER_Y + 16
  ld (de), a
  inc de
  ld a, (V_PLAYERX)
  add a, 8
  ld (de), a
  inc de
  ld a, c
  ld (de), a
  inc de
  xor a
  ld (de), a
  inc de
  ; top-right
  ld a, PLAYER_Y + 16
  ld (de), a
  inc de
  ld a, (V_PLAYERX)
  add a, 16
  ld (de), a
  inc de
  ld a, c
  inc a
  ld (de), a
  inc de
  xor a
  ld (de), a
  inc de
  ; bottom-left
  ld a, PLAYER_Y + 24
  ld (de), a
  inc de
  ld a, (V_PLAYERX)
  add a, 8
  ld (de), a
  inc de
  ld a, c
  add a, 2
  ld (de), a
  inc de
  xor a
  ld (de), a
  inc de
  ; bottom-right
  ld a, PLAYER_Y + 24
  ld (de), a
  inc de
  ld a, (V_PLAYERX)
  add a, 16
  ld (de), a
  inc de
  ld a, c
  add a, 3
  ld (de), a
  inc de
  xor a
  ld (de), a
  inc de

  ld hl, FIRE_BASE
  ld b, MAX_FIRE
bo_fire_loop:
  ld a, (hl)
  or a
  jr z, bo_fire_skip
  inc hl
  ld a, (hl)
  add a, 8
  ld c, a                      ; C = OAM x
  inc hl
  ld a, (hl)
  add a, 16
  ld (de), a                   ; OAM y
  inc de
  ld a, c
  ld (de), a                   ; OAM x
  inc de
  inc hl                       ; → type (base+3)
  ld a, (hl)
  ld (V_TMP0), a
  inc hl
  inc hl
  ld a, (hl)                   ; phase
  ld (V_TMP1), a
  ; choose tile id
  ld a, (V_TMP0)
  or a
  jr nz, bo_not_spark
  ld a, (V_TMP1)
  srl a
  srl a
  and $03
  cp 3
  jr nz, bo_spark_ok
  ld a, 1
bo_spark_ok:
  add a, SPR_SPARK_0
  jr bo_tile_ready
bo_not_spark:
  cp 1
  jr nz, bo_is_ember
  ld a, (V_TMP1)
  srl a
  srl a
  and $01
  add a, SPR_MOTH_0
  jr bo_tile_ready
bo_is_ember:
  ld a, (V_TMP1)
  srl a
  srl a
  and $01
  add a, SPR_EMBER_0
bo_tile_ready:
  ld (de), a
  inc de
  xor a
  ld (de), a                   ; attributes
  inc de
  inc hl
  inc hl
  inc hl                       ; HL = base+8
  dec b
  jr nz, bo_fire_loop
  ret
bo_fire_skip:
  inc hl
  inc hl
  inc hl
  inc hl
  inc hl
  inc hl
  inc hl
  inc hl
  dec b
  jr nz, bo_fire_loop
  ret

; ═══════════════════════════════════════════════════════════════════════════
;  TEXT & NUMBER PLUMBING
; ═══════════════════════════════════════════════════════════════════════════
; HL = zero-terminated ASCII, B = row (0..17), C = col (0..19)
draw_string:
  ld a, (V_DRAW_RAM)
  or a
  jr z, ds_vram_dest
  push hl
  ld a, b
  sub 16
  ld l, a
  ld h, 0
  ld d, h
  ld e, a                       ; DE = row - 16
  add hl, hl
  add hl, hl                    ; 4 × row
  add hl, de                    ; 5 × row
  add hl, hl
  add hl, hl                    ; 20 × row
  ld de, HUD_BUF
  add hl, de
  ld e, c
  ld d, 0
  add hl, de
  ld d, h
  ld e, l                      ; DE = destination inside HUD_BUF
  pop hl
  jr ds_loop
ds_vram_dest:
  ld a, b
  or a
  jr z, ds_col
  ld e, $00
  ld d, $98
ds_row:
  ld a, e
  add a, 32
  ld e, a
  ld a, d
  adc a, 0
  ld d, a
  dec b
  jr nz, ds_row
  jr ds_col_add
ds_col:
  ld de, $9800
ds_col_add:
  ld a, e
  add a, c
  ld e, a
  ld a, d
  adc a, 0
  ld d, a
ds_loop:
  ld a, (hl)
  or a
  ret z
  inc hl
  push hl
  push de
  ld h, 0
  ld l, a
  ld de, font_table
  add hl, de
  ld a, (hl)
  pop de
  ld (de), a
  inc de
  pop hl
  jr ds_loop

; Build both HUD rows in WRAM. RAM writes work in every PPU mode; this may
; take longer than VBlank, so the small copy to VRAM happens next frame.
hud_prepare:
  ld a, 1
  ld (V_DRAW_RAM), a
  call render_hud
  xor a
  ld (V_DRAW_RAM), a
  ld a, 1
  ld (V_HUD_READY), a
  ret

; Copy the 40 shadow tiles to BG rows 16 and 17. Fits comfortably in VBlank.
hud_commit:
  ld hl, HUD_BUF
  ld de, $9A00
  ld b, 20
hc_row16:
  ld a, (hl+)
  ld (de), a
  inc de
  dec b
  jr nz, hc_row16
  ld de, $9A20
  ld b, 20
hc_row17:
  ld a, (hl+)
  ld (de), a
  inc de
  dec b
  jr nz, hc_row17
  ret

; HL = value, writes five decimal digits + NUL to NUM_BUF
format_u16:
  ld de, NUM_BUF
  ld bc, 10000
  call fmt_digit
  ld bc, 1000
  call fmt_digit
  ld bc, 100
  call fmt_digit
  ld bc, 10
  call fmt_digit
  ld bc, 1
  call fmt_digit
  xor a
  ld (de), a
  ret

; HL = remaining value, BC = place, DE = dest; appends one digit
fmt_digit:
  xor a
  ld (V_DIGIT), a
fd_loop:
  ld a, h
  cp b
  jr c, fd_done
  jr nz, fd_sub
  ld a, l
  cp c
  jr c, fd_done
fd_sub:
  ld a, l
  sub c
  ld l, a
  ld a, h
  sbc a, b
  ld h, a
  ld a, (V_DIGIT)
  inc a
  ld (V_DIGIT), a
  jr fd_loop
fd_done:
  ld a, (V_DIGIT)
  add a, $30
  ld (de), a
  inc de
  ret

; draw five-digit number at row B, col C.  HL = value on entry.
draw_number:
  push bc
  call format_u16
  pop bc
  ld hl, NUM_BUF
  jp draw_string

; draw last two digits of an already formatted NUM_BUF at row B, col C
draw_tail2:
  ld hl, NUM_BUF + 3
  jp draw_string

; draw "NIGHT n" style two-digit night where value is A
draw_byte2:
  push bc
  ld l, a
  ld h, 0
  call format_u16
  pop bc
  ld hl, NUM_BUF + 3
  jp draw_string

render_hud:
  ; clear both HUD rows to keep pause/resume transitions seamless
  ld hl, str_blank20
  ld b, 16
  ld c, 0
  call draw_string
  ld hl, str_blank20
  ld b, 17
  ld c, 0
  call draw_string
  ld a, (V_PAUSED)
  or a
  jr z, rh_playing
  ld hl, str_paused
  ld b, 16
  ld c, 7
  call draw_string
  ld hl, str_resume
  ld b, 17
  ld c, 2
  call draw_string
  ret
rh_playing:
  ; row 16: NIGHT 01     SCORE 00000
  ld hl, str_night
  ld b, 16
  ld c, 0
  call draw_string
  ld a, (V_NIGHT)
  ld b, 16
  ld c, 6
  call draw_byte2
  ld hl, str_score
  ld b, 16
  ld c, 9
  call draw_string
  ld a, (V_SCORE_LO)
  ld l, a
  ld a, (V_SCORE_HI)
  ld h, a
  ld b, 16
  ld c, 15
  call draw_number
  ; row 17: GLOW 03/12    OIL ***
  ld hl, str_glow
  ld b, 17
  ld c, 1
  call draw_string
  ld a, (V_GLOW)
  ld b, 17
  ld c, 6
  call draw_byte2
  ld hl, str_slash
  ld b, 17
  ld c, 8
  call draw_string
  ld a, (V_TARGET)
  ld b, 17
  ld c, 9
  call draw_byte2
  ld hl, str_oil
  ld b, 17
  ld c, 12
  call draw_string
  ; oil pips: pick string from table by V_OIL (1..3)
  ld a, (V_OIL)
  or a
  jr z, rh_no_oil
  cp 4
  jr c, rh_oil_ok
  ld a, 3
rh_oil_ok:
  dec a
  add a, a
  add a, a                     ; ×4 bytes per string (3 chars + NUL)
  ld e, a
  ld d, 0
  ld hl, oil_strings
  add hl, de
  ld b, 17
  ld c, 16
  jp draw_string
rh_no_oil:
  ld hl, str_dashes
  ld b, 17
  ld c, 16
  jp draw_string

render_clear_text:
  ld hl, str_bonus
  ld b, 9
  ld c, 4
  call draw_string
  ld a, (V_BONUS_LO)
  ld l, a
  ld a, (V_BONUS_HI)
  ld h, a
  ld b, 9
  ld c, 11
  call draw_number
  ld hl, str_score
  ld b, 10
  ld c, 4
  call draw_string
  ld a, (V_SCORE_LO)
  ld l, a
  ld a, (V_SCORE_HI)
  ld h, a
  ld b, 10
  ld c, 10
  call draw_number
  ld hl, str_restored
  ld b, 12
  ld c, 4
  call draw_string
  ld hl, str_press_a
  ld b, 14
  ld c, 6
  call draw_string
  ret

render_over_text:
  ld hl, str_sleeps
  ld b, 9
  ld c, 2
  call draw_string
  ld hl, str_score
  ld b, 10
  ld c, 4
  call draw_string
  ld a, (V_SCORE_LO)
  ld l, a
  ld a, (V_SCORE_HI)
  ld h, a
  ld b, 10
  ld c, 10
  call draw_number
  ld hl, str_best
  ld b, 11
  ld c, 4
  call draw_string
  ld a, (V_HIGH_LO)
  ld l, a
  ld a, (V_HIGH_HI)
  ld h, a
  ld b, 11
  ld c, 9
  call draw_number
  ld a, (V_NEW_BEST)
  or a
  jr z, ro_no_best
  ld hl, str_newbest
  ld b, 12
  ld c, 5
  call draw_string
ro_no_best:
  ld hl, str_prompt
  ld b, 14
  ld c, 5
  call draw_string
  ret

; ═══════════════════════════════════════════════════════════════════════════
;  MAP LOADER — 18 rows × 20 tiles copied into a 32-column VRAM tilemap
; ═══════════════════════════════════════════════════════════════════════════
load_tiles:
  ld de, $8000
  ld bc, TILE_COUNT * 16
lt_loop:
  ld a, (hl+)
  ld (de), a
  inc de
  dec bc
  ld a, b
  or c
  jr nz, lt_loop
  ret

load_map_data:
  xor a
  ldh ($42), a
  ldh ($43), a
  ld de, $9800
  ld b, 18
lmd_row:
  push bc
  ld c, 20
lmd_col:
  ld a, (hl+)
  ld (de), a
  inc de
  dec c
  jr nz, lmd_col
  pop bc
  ld a, e
  add a, 12
  ld e, a
  ld a, d
  adc a, 0
  ld d, a
  dec b
  jr nz, lmd_row
  ret

; ═══════════════════════════════════════════════════════════════════════════
;  STRINGS
; ═══════════════════════════════════════════════════════════════════════════
str_subtitle: .asciz "KEEPER OF THE MARSH"
str_prompt:   .asciz "PRESS START"
str_credit:   .asciz "PHOSPHOR-8 ORIGINAL"
str_night:    .asciz "NIGHT "
str_score:    .asciz "SCORE "
str_glow:     .asciz "GLOW "
str_oil:      .asciz "OIL "
str_slash:    .asciz "/"
str_dashes:   .asciz "---"
str_paused:   .asciz "PAUSED"
str_resume:   .asciz "START TO RESUME"
str_bonus:    .asciz "BONUS +"
str_restored: .asciz "OIL RESTORED"
str_press_a:  .asciz "PRESS A"
str_sleeps:   .asciz "THE MARSH SLEEPS"
str_best:     .asciz "BEST "
str_newbest:  .asciz "NEW BEST!"
str_blank11:  .asciz "           "
str_blank20:  .asciz "                    "
oil_strings:
  .asciz "*  "
  .asciz "** "
  .asciz "***"

; ═══════════════════════════════════════════════════════════════════════════
;  SOUND — wave RAM, pulse / wave / noise music, SFX overlay
; ═══════════════════════════════════════════════════════════════════════════
audio_init:
  ld a, $80
  ldh ($26), a                 ; NR52: power on, all channels available
  xor a
  ldh ($10), a                 ; NR10 no sweep
  ld hl, $FF30
  ld de, wave_pattern
  ld b, 16
ai_wave:
  ld a, (de)
  ld (hl+), a
  inc de
  dec b
  jr nz, ai_wave
  ld a, $77
  ldh ($24), a                 ; NR50 full volume both speakers
  ld a, $FF
  ldh ($25), a                 ; NR51 all channels in stereo field
  call audio_silence
  ret

audio_silence:
  xor a
  ldh ($10), a
  ldh ($11), a
  ldh ($12), a
  ldh ($13), a
  ldh ($14), a
  ldh ($16), a
  ldh ($17), a
  ldh ($18), a
  ldh ($19), a
  ldh ($1A), a
  ldh ($1B), a
  ldh ($1C), a
  ldh ($1D), a
  ldh ($1E), a
  ldh ($20), a
  ldh ($21), a
  ldh ($22), a
  ldh ($23), a
  ldh ($24), a
  ld a, $77
  ldh ($24), a
  ret

audio_stop_music:
  xor a
  ld (A_MUSIC_ON), a
  ld (A_SFX_ACTIVE), a
  ld (A_CH1_TIMER), a
  ld (A_CH2_TIMER), a
  ld (A_WAVE_TIMER), a
  ld (A_NOISE_TIMER), a
  call audio_silence
  ret

; A = song id (0 title · 1 watch)
audio_play_song:
  push af
  call audio_silence
  xor a
  ld (A_SFX_ACTIVE), a
  ld (A_SFX_TIMER), a
  ld (A_CH1_TIMER), a
  ld (A_CH2_TIMER), a
  ld (A_WAVE_TIMER), a
  ld (A_NOISE_TIMER), a
  pop af
  add a, a
  add a, a
  add a, a                     ; ×8 bytes per song entry
  ld e, a
  ld d, 0
  ld hl, song_table
  add hl, de
  ld a, (hl)
  ld (A_CH1_START), a
  ld (A_CH1_PTR), a
  inc hl
  ld a, (hl)
  ld (A_CH1_START + 1), a
  ld (A_CH1_PTR + 1), a
  inc hl
  ld a, (hl)
  ld (A_CH2_START), a
  ld (A_CH2_PTR), a
  inc hl
  ld a, (hl)
  ld (A_CH2_START + 1), a
  ld (A_CH2_PTR + 1), a
  inc hl
  ld a, (hl)
  ld (A_WAVE_START), a
  ld (A_WAVE_PTR), a
  inc hl
  ld a, (hl)
  ld (A_WAVE_START + 1), a
  ld (A_WAVE_PTR + 1), a
  inc hl
  ld a, (hl)
  ld (A_NOISE_START), a
  ld (A_NOISE_PTR), a
  inc hl
  ld a, (hl)
  ld (A_NOISE_START + 1), a
  ld (A_NOISE_PTR + 1), a
  ld a, 1
  ld (A_MUSIC_ON), a
  ret

sfx_play:
  ld a, l
  ld (A_SFX_PTR), a
  ld a, h
  ld (A_SFX_PTR + 1), a
  xor a
  ld (A_SFX_TIMER), a
  ld a, 1
  ld (A_SFX_ACTIVE), a
  ; silence current ch2 note so the chirp starts clean
  xor a
  ldh ($16), a
  ldh ($17), a
  ldh ($18), a
  ldh ($19), a
  ret

sfx_catch_play:
  ; A = combo; choose one of 8 rising sparkle chirps
  dec a
  and $07
  add a, a
  ld e, a
  ld d, 0
  ld hl, sfx_catch_table
  add hl, de
  ld a, (hl)
  ld (V_TMP1), a
  inc hl
  ld a, (hl)
  ld h, a
  ld a, (V_TMP1)
  ld l, a
  jp sfx_play

; ─── frame callbacks ─────────────────────────────────────────────────────────
audio_update:
  ld a, (A_MUSIC_ON)
  or a
  jr z, au_sfx_only
  call audio_ch1_update
  call audio_ch2_or_sfx
  call audio_wave_update
  call audio_noise_update
  ret
au_sfx_only:
  ld a, (A_SFX_ACTIVE)
  or a
  ret z
  call audio_sfx_update
  ret

audio_ch2_or_sfx:
  ld a, (A_SFX_ACTIVE)
  or a
  jp nz, audio_sfx_update
  ; fall through to ch2

audio_ch2_update:
  ld a, (A_CH2_TIMER)
  or a
  jr z, ach2_read
  dec a
  ld (A_CH2_TIMER), a
  ret
ach2_read:
  ld a, (A_CH2_PTR)
  ld l, a
  ld a, (A_CH2_PTR + 1)
  ld h, a
  ld a, (hl)
  or a
  jr nz, ach2_have_dur
  ld a, (A_CH2_START)
  ld l, a
  ld a, (A_CH2_START + 1)
  ld h, a
  ld a, (hl)
ach2_have_dur:
  dec a
  ld (A_CH2_TIMER), a
  inc hl
  ld c, (hl)
  inc hl
  ld b, (hl)
  inc hl
  ld a, l
  ld (A_CH2_PTR), a
  ld a, h
  ld (A_CH2_PTR + 1), a
  bit 7, b
  jr z, ach2_rest
  ld a, $40                    ; 25% duty, open gate
  ldh ($16), a
  ld a, $C1                    ; volume 12, decaying pluck
  ldh ($17), a
  ld a, c
  ldh ($18), a
  ld a, b
  ldh ($19), a
  ret
ach2_rest:
  xor a
  ldh ($17), a
  ldh ($19), a
  ret

audio_ch1_update:
  ld a, (A_CH1_TIMER)
  or a
  jr z, ach1_read
  dec a
  ld (A_CH1_TIMER), a
  ret
ach1_read:
  ld a, (A_CH1_PTR)
  ld l, a
  ld a, (A_CH1_PTR + 1)
  ld h, a
  ld a, (hl)
  or a
  jr nz, ach1_have_dur
  ld a, (A_CH1_START)
  ld l, a
  ld a, (A_CH1_START + 1)
  ld h, a
  ld a, (hl)
ach1_have_dur:
  dec a
  ld (A_CH1_TIMER), a
  inc hl
  ld c, (hl)
  inc hl
  ld b, (hl)
  inc hl
  ld a, l
  ld (A_CH1_PTR), a
  ld a, h
  ld (A_CH1_PTR + 1), a
  bit 7, b
  jr z, ach1_rest
  ld a, $80                    ; 50% square
  ldh ($11), a
  ld a, $D2                    ; warm envelope, short decay
  ldh ($12), a
  ld a, c
  ldh ($13), a
  ld a, b
  ldh ($14), a
  ret
ach1_rest:
  xor a
  ldh ($12), a
  ldh ($14), a
  ret

audio_wave_update:
  ld a, (A_WAVE_TIMER)
  or a
  jr z, aw_read
  dec a
  ld (A_WAVE_TIMER), a
  ret
aw_read:
  ld a, (A_WAVE_PTR)
  ld l, a
  ld a, (A_WAVE_PTR + 1)
  ld h, a
  ld a, (hl)
  or a
  jr nz, aw_have_dur
  ld a, (A_WAVE_START)
  ld l, a
  ld a, (A_WAVE_START + 1)
  ld h, a
  ld a, (hl)
aw_have_dur:
  dec a
  ld (A_WAVE_TIMER), a
  inc hl
  ld c, (hl)
  inc hl
  ld b, (hl)
  inc hl
  ld a, l
  ld (A_WAVE_PTR), a
  ld a, h
  ld (A_WAVE_PTR + 1), a
  bit 7, b
  jr z, aw_rest
  ld a, $80                    ; wave DAC on
  ldh ($1A), a
  ld a, $40                    ; 50% output, sits beneath the melody
  ldh ($1C), a
  ld a, c
  ldh ($1D), a
  ld a, b
  ldh ($1E), a
  ret
aw_rest:
  xor a
  ldh ($1A), a
  ldh ($1C), a
  ldh ($1E), a
  ret

audio_noise_update:
  ld a, (A_NOISE_TIMER)
  or a
  jr z, an_read
  dec a
  ld (A_NOISE_TIMER), a
  ret
an_read:
  ld a, (A_NOISE_PTR)
  ld l, a
  ld a, (A_NOISE_PTR + 1)
  ld h, a
  ld a, (hl)
  or a
  jr nz, an_have_dur
  ld a, (A_NOISE_START)
  ld l, a
  ld a, (A_NOISE_START + 1)
  ld h, a
  ld a, (hl)
an_have_dur:
  dec a
  ld (A_NOISE_TIMER), a
  inc hl
  ld c, (hl)                   ; NR42 envelope
  inc hl
  ld b, (hl)                   ; NR43 poly
  inc hl
  ld e, (hl)                   ; NR44 control / trigger
  inc hl
  ld a, l
  ld (A_NOISE_PTR), a
  ld a, h
  ld (A_NOISE_PTR + 1), a
  bit 7, e
  jr z, an_rest
  ld a, c
  ldh ($21), a
  ld a, b
  ldh ($22), a
  ld a, e
  ldh ($23), a
  ret
an_rest:
  xor a
  ldh ($21), a
  ldh ($22), a
  ldh ($23), a
  ret

audio_sfx_update:
  ld a, (A_SFX_TIMER)
  or a
  jr z, asfx_read
  dec a
  ld (A_SFX_TIMER), a
  ret
asfx_read:
  ld a, (A_SFX_PTR)
  ld l, a
  ld a, (A_SFX_PTR + 1)
  ld h, a
  ld a, (hl)
  or a
  jr z, asfx_finish
  dec a
  ld (A_SFX_TIMER), a
  inc hl
  ld c, (hl)
  inc hl
  ld b, (hl)
  inc hl
  ld a, l
  ld (A_SFX_PTR), a
  ld a, h
  ld (A_SFX_PTR + 1), a
  ld a, $80                    ; bright 50% duty
  ldh ($16), a
  ld a, $F2                    ; full voice, soft decay
  ldh ($17), a
  ld a, c
  ldh ($18), a
  ld a, b
  ldh ($19), a
  ret
asfx_finish:
  xor a
  ld (A_SFX_ACTIVE), a
  ld (A_CH2_TIMER), a
  ldh ($16), a
  ldh ($17), a
  ldh ($18), a
  ldh ($19), a
  ret

; ─── generated score, map and tile data ──────────────────────────────────────
.include "generated/audio.inc"
.include "generated/gfx.inc"
