# PHOSPHOR–8 · LUMEN 守夜人 & 检修台

一台写在浏览器里的原创掌机，一张能真的在自研 SM83 模拟器上运行的 32 KiB 卡带，以及一间能拆开每一步的离线检修台。

当前版本：**v1.0.0**（首个公开版本，MIT 许可）。

**《LUMEN · KEEPER OF THE MARSH》** 是一个关于萤火与长夜的小游戏：入夜以后，沼泽只剩月光和守夜人的灯。左右移灯，接住坠落的萤火，别让三滴灯油都冷掉；攒满整夜的荧光，第二天夜里的光会更多。卡带用自研汇编器从源码构建，网页里的掌机则直接把同一份 ROM 放进自研 CPU / APU / PPU 运行。

整个项目是零依赖的原生 JavaScript、汇编与 CSS：没有 CDN、网络字体、统计脚本、框架或第三方 ROM。双击 `web/index.html` 就能离线玩，打开 `web/debug.html` 则进入深墨绿仪表面板的检修台；`docs/shots/` 里的图片全部由真实页面渲染截取。

![桌面端启动页：左侧手持机、右侧实时读数与守夜手记](docs/shots/web-desktop-standby.png)

## 三分钟上手

1. 用 Chrome / Edge 直接打开 [`web/index.html`](web/index.html)，或在本目录起一个本地静态服务：`python -m http.server 8080`，访问 `http://localhost:8080/web/`（请把项目根目录作为服务根，不要只把 `web/` 当根目录）。
2. 点一下虚化的屏幕或机身的 **POWER** 接通电源，游戏机启动并进入卡带标题。
3. 按 **Enter**（或点琥珀色 **START** / 屏幕的 `PRESS START`）开始第一夜。
4. 用 **← / →** 或按屏幕下方左右键追萤火；停到萤火落下的位置，灯会把它托住，右下角的小人物会把光带回来。

| 操作 | 键盘 | 机身 / 触屏 |
|---|---|---|
| 左右移动 | `←` `→` | 方向键左右 |
| A · 确认 / 接光辅助 | `Z` 或 `J` | 酒红色 **A** |
| START · 开始 / 暂停 / 继续 | `Enter`（含小键盘 Enter） | 琥珀色 **START** |
| 复位到标题 | — | 深色 **RESET**（保留最高分） |
| 断电 | — | 深色 **POWER**（亮红灯时按一下断电，再按恢复） |

注意：游戏端是**短按**语义，网页用真实 `keydown` 保持与 `keyup` 释放模拟。焦点不在输入控件时键盘才驱动掌机；静音按钮与音量滑块处理完点击不会误触 A。

## 游戏里有什么

- **一夜十粒光**：接光积攒 GLOW，攒满过关（`NIGHT CLEAR`）；下一夜所需荧光更多，节奏逐步变快。分数随接光与夜数上涨。
- **三滴灯油的安全绳**：漏掉一粒就暗一滴油，灯油还按亮度映射为实心 / 空心圆点；三滴都冷掉出现 `LIGHTS OUT`，同时记下本局分数与最高分，`NEW BEST!` 会亮起。按 START 可再守一夜。
- **暂停与自绘状态**：START 暂停时屏幕上是原创点阵字 `PAUSED START TO RESUME`，右侧读数同步显示「暂停中」；断电进待机，再开机继续原帧。
- **能记住的卡带**：游戏通过 MBC1 SRAM 的两个字节保存最高分；网页在最高分提交/断电/切后台/关闭页面时把电池 RAM 存进 `localStorage`，刷新后依然显示你打出的 BEST。全新访客从零开始，预置存档只出现在测试脚本的隔离浏览器里。
- **三套磷光配色**：苔绿、琥珀、实验冷白。切换即时重绘整个 160×144 屏幕，并记住选择；机身和页面保持同一套墨绿工业设计。
- **有声音**：模拟器 APU 按 48 kHz 产出 4 个声道的混合样本，网页通过 Web Audio 排队播放；卡带里是生成式点阵标题曲、夜行环境声、接光与过关/熄灯音效。音量滑块与静音键控制主增益，首次开机手势解锁音频，无控制台警告。

## 检修台 · INSTRUMENT WORKBENCH

[`web/debug.html`](web/debug.html) 是一张独立、全离线的硬件工作台。它不复用游戏页面那张精心布置的“掌机外壳”，而是把同一颗 `PhosphorGB` 内核接上八块可读仪表面板：处理器、运行控制、点阵示波窗、串口电传终端、存储窥镜、图块底片、当前反汇编、指令轨迹。右侧留白处镶嵌一张「台边笔记」，把复位、断点和 POKE 的语义写在手边。

![检修台 1440px：DIAG-01 执行至 HALT，屏幕、串口、反汇编、轨迹和存储窗同步](docs/shots/debug-1440-diag-pass.png)

- **两盘卡带，同一颗 CPU**：`DIAG-01 自检卡` 与 `LUMEN 游戏卡` 可以在顶栏切换。切换或复位会换上全新机器、清空串口/轨迹；不是把同一画面的假读数换个标签。
- **DIAG–01 真执行**：自检程序写在 [`game/diag.asm`](game/diag.asm)，由自研汇编器组装成 32 KiB 卡带。运行时在 LCD 上逐行打印九项检查，串口同时吐出 `01 ROM HEADER` 至 `09 MBC1 SRAM ENABLE`、`RESULT 9/9 PASS`、`HALTED`；`web/debug.html` 的八个面板读的是这次真实运行的结果。
- **停在哪里，看得见**：`F7` 单步、`F8` 运行/暂停、`F9` 推进恰好一个 PPU 帧；也可点面板按钮。反汇编窗跟随 PC 并高亮当前指令，轨迹环保留最近 64 条（含 PC、机器码长度与助记符），串口保留原始 TX 字节，RX 计数按真实输出长度更新。`HALT` 置位时 PC 停在下一条指令，不是空转假死。
- **断点在执行之前**：写入 1–4 位十六进制地址后按 `设断`，运行到该地址会先停住，PC 仍指向断点本身；此时单步越过它，指令才执行。清断点、命中断点、手动暂停和自然停机在顶栏用不同灯色与状态字区分。
- **存储窥镜不是展示图**：`WRAM / HRAM / VRAM / OAM / IO / ROM` 六个标签切换默认页；地址框接受 1–4 位十六进制，`查看` 会把窗口对齐到该地址并自动选中其真实归属页。`POKE` 把值写进当前总线并立刻回读；只读区回读不符会明示。十六进制与右侧 ASCII 同帧刷新。
- **点阵、底片与磷光**：`点阵示波窗` 是 PPU 的 160×144 帧缓冲，三颗调色板圆点只改变玻璃染色，不写机器状态；`图块底片` 直接铺设 VRAM 的 384 个 8×8 图块（32×12 对齐网格）以观察字形与 tile 索引。
- **仪表室美学**：深墨绿控制室、琥珀色读数与磷光苔绿点阵；等宽机器铭牌配宋体标题、刻度角标、扫描线与细噪点，均为原生 CSS 与内联 SVG/canvas。桌面 1440px 三列，1024px 两列重排，390px 单列且无横向滚动；控件有可见焦点、ARIA 状态与 `prefers-reduced-motion` 降级。
- **离线验收**：真实无头 Chrome 经 CDP 用真实鼠标与键盘走完整台机器，共 29 项检查，覆盖引导、单步、单帧、整机跑到 HALT、断点、POKE、区域自动归属、切卡、LUMEN 连续运行/暂停/恢复、三档布局及零外网请求/零运行异常。

实机截图：[桌面端全页](docs/shots/debug-1440-diag-pass.png) · [1024px 两列](docs/shots/debug-1024-diag.png) · [390px 单列](docs/shots/debug-390-diag.png) · [LUMEN 实时运行](docs/shots/debug-1440-lumen-run.png) · [琥珀调色板](docs/shots/debug-1440-amber.png)

> 范围说明：检修台是**可运行的步进实验机**。CPU 自检由真实运行的自检卡带给出；串口、MBC1、定时器、中断、扫描线级 PPU 都直接驱动。它不是 Blargg 全套认证兼容性套件，也不声称覆盖全部市售硬件的边角时序或模拟真实硬件的模拟精度。

## 画面与工程细节

| 页面 | 内容 |
|---|---|
| 桌面端待机 | 断电的玻璃反光、浮起的电源图标、右侧四格读数与三则守夜手记 |
| 桌面端游玩 | 亮起的 160×144 灰阶 LCD 经染色成为苔绿/琥珀/冷白屏幕，外壳压纹、丝印与旋钮层次完整 |
| 平板与手机 | 1024px 及以下改为纵向排布：掌机、读数、手记依次排列；390px 手机没有横向滚动条，按键仍留在塑料壳轮廓内 |

![游戏中的苔绿屏幕与实时读数](docs/shots/web-desktop-playing.png)
![琥珀磷光配色](docs/shots/web-desktop-amber.png)
![灯熄后提交 BEST 的游戏结束画面](docs/shots/web-desktop-over.png)

- **外壳不是贴图**：`web/style.css` 用 CSS 渐变、噪点、细描边、柔光与 box-shadow 塑造雾绿塑料、玻璃屏、遮光黑边、酒红 A 键、琥珀 START 与右下扬声器孔；像素屏幕保持 `image-rendering: pixelated`，显示控件提供可见焦点、ARIA 标签与 `prefers-reduced-motion` 适配。
- **屏幕就是真实模拟输出**：`web/player.js` 把 ROM 交给 `PhosphorGB`，由 CPU 执行卡带代码、PPU 逐扫描线生成 160×144 帧缓冲，再把四灰阶映射为所选磷光色。右侧读数直接读游戏 WRAM，不是另一套假动画。
- **离线优先**：页面不含任何外链资源；内嵌 ROM 数据由构建脚本从同一份汇编源码产出。

## 架构

```
phosphor/
├─ src/                 零依赖的掌机硬件模型
│  ├─ cpu.js            SM83 指令解释器（含前缀指令、标志、中断与计时）
│  ├─ apu.js            4 声道音频、帧序列器、48 kHz 混音
│  └─ gb.js             32 KiB ROM + MBC1 电池 SRAM、PPU、定时器、输入、帧驱动
├─ game/
│  ├─ main.asm          卡带游戏逻辑、UI、存档、渲染与音序（原创 SM83 汇编）
│  ├─ diag.asm          DIAG-01 自检卡：九项硬件检查、点阵字与通过/失败画面
│  ├─ build.cjs         像素素材 atelier + 两遍汇编 + 卡带头/校验和
│  ├─ diag.cjs          DIAG-01 素材/汇编/内嵌网页数据生成
│  ├─ audio.cjs         卡带音序与波形生成
│  └─ generated/        gfx.inc / audio.inc（由 build.cjs 产出）
├─ tools/
│  ├─ sm83asm.js        两遍式 SM83 汇编器（.org/.equ/.include/宏指令）
│  └─ shot.cjs          把模拟器帧缓冲导出成放大 PNG 的开发工具
├─ web/
│  ├─ index.html        语义化离线外壳：手持机、读数、手记、音频与配色
│  ├─ style.css         响应式工业设计
│  ├─ player.js         开机/输入/60 Hz 调度/Web Audio/SRAM 持久化
│  ├─ debug.html        八面板离线检修台语义结构
│  ├─ debug.css         墨绿仪表室 / 琥珀读数 / 响应式与台边笔记
│  ├─ debug.js          SM83 反汇编、断点、单步/单帧、串口、存储/图块渲染
│  ├─ rom-data.js       内嵌 LUMEN ROM（构建产物）
│  └─ diag-rom-data.js  内嵌 DIAG-01 ROM（构建产物）
├─ build/LUMEN.gb       32 KiB 可启动卡带镜像（构建产物）
├─ build/DIAG-01.gb     32 KiB 自检卡带镜像（构建产物）
├─ tests/               node 自带 assert 的回归测试，无需安装任何包
└─ docs/shots/          Chrome 真实渲染的游戏与检修台截图
```

## 重新构建与验证

要求：Node.js 18+（本机是 24），浏览器回归测试另外需要本机 Chrome、Chromium 或 Edge。测试会按平台查找常见安装位置，也可用环境变量 `CHROME_PATH`（或 `CHROME_BIN`）指定浏览器可执行文件。

```powershell
# 从汇编与素材代码重建卡带和内嵌网页 ROM
node game/build.cjs
node game/diag.cjs

# 分别运行各层回归
node tests/asm.test.cjs
node tests/cpu.test.cjs
node tests/apu.test.cjs
node tests/system.test.cjs
node tests/game.test.cjs

# 无头 Chrome 走真实点击/键盘/重载；LUMEN_SHOT_DIR 可把截图另存到指定目录
node tests/web.test.cjs
# 检修台真实浏览器套件；同时刷新 docs/shots/debug-*.png
$env:DEBUG_SHOT_DIR = 'docs/shots'; node tests/debug.test.cjs
```

浏览器套件用 Node 内置 WebSocket 直连 DevTools Protocol，不需要 Playwright、npm install 或外网。它在临时用户配置里完成整个流程：从待机点电源、进入游戏、按住方向键验证帧推进与虚拟 A 键、暂停/恢复、三配色、音量静音、RESET、漏光耗尽、`LIGHTS OUT` 写 SRAM+localStorage、断电恢复原帧、刷新后 BEST 仍在、全程无异常/错误/警告、无外网请求，以及 1024px 与 390px 响应式检查。

`debug.test.cjs` 自起临时 Chrome 配置，直接打开 `file://` 页面，验证：引导、反汇编、单步 NOP/JP、单帧、CPU READY/RUN/PAUSE/HALT 状态、DIAG 九项通过并 HALT、LCD 真实着色、调色板不碰 ROM 状态、串口清屏、断点地址校验/命中/单步越过/恢复、POKE 校验与总线回读、内存页自动归属、LUMEN 换卡与连续运行、两档窄屏无横向溢出、全程无外部请求与控制台异常。除分层单元测试外，检修台还实测收齐 308 字节串口输出。

本次交付最后一次运行：汇编 / CPU / APU / 系统 / 游戏测试全部通过；`web.test.cjs` 19 项通过、0 失败；`debug.test.cjs` 29 项通过、0 失败。截图在 `docs/shots/`。

## 版本管理

每次更新都要提交到本地 Git。先完成验证，再用 `git status` 核对并只暂存本次改动；不把临时文件、密钥或浏览器临时配置入库。交付前确认工作区干净，最新提交对应本次更新。只做本地提交，不擅自推送或改写历史。

## 原创说明

本项目的模拟器源码、汇编器、卡带程序、点阵字、沼泽场景、角色与萤火精灵、标题字标与音效都由本工程内的代码生成或手写；没有复制 Nintendo 的 ROM、字库、图片或音频。`LUMEN` 是为这台自研掌机制作的原创卡带，与任何商业游戏或硬件厂商无关。

## 许可证

本项目以 [MIT License](LICENSE) 开源。你可以使用、复制、修改、合并、发布、分发、再许可或出售本项目的副本，条件是在副本或重要部分中保留版权声明与许可声明。
