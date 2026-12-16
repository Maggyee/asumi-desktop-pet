# 桌宠开源生态调研、现状体检与第四阶段重构优化方案（Codex 执行文档）

> **文档用途**：本文件汇总了对开源桌宠生态的横向调研、对当前桌面运行实例（`langcore-live2d-studio` 独立桌宠，运行 `--standalone --character=shiki` 并包含 `asumi` / `asumi_school` / `shiki` 三套模型）的实测性能体检、源码级痛点诊断与用户真实使用反馈，整理为可直接交由 **Codex** 分阶段落地的重构与优化规格书。
>
> **日期**：2026-12-14\
> **运行环境**：Arch Linux + Wayland（Niri 合成器，2560×1600 @ 1.5x）+ PipeWire + Electron 独立桌宠

---

## 一、开源桌宠生态横向调研结论

对 2025–2026 年主流开源桌宠 / 虚拟桌面伴侣项目（`VPet`、`wl_shimeji`、`BongoCat`、`Mate-Engine`、`Open-LLM-VTuber`、`Project AIRI`、`Inochi2D`）调研后的核心发现：

| 路线 | 代表项目 | 优势 | 行业共性短板 |
|---|---|---|---|
| 传统 2D 养成 | `LorisYounger/VPet` (C#/WPF) | Steam 创意工坊生态极强 | 仅限 Windows、帧动画缓存卡顿、无骨骼物理 |
| 原生像素 Wayland | `CluelessCatBurger/wl_shimeji` (C) | 内存极低，原生 `wlr-layer-shell` | 仅序列帧小人，无 Live2D/表情/口型 |
| 键鼠轻量挂件 | `ayangweb/BongoCat` (Tauri v2) | 内存 ~30–50MB，键鼠反应即时 | 功能单一，多屏/高 DPI/全屏游戏偶发遮挡 |
| 3D VRM 伴侣 | `shinyflvre/Mate-Engine` | 开源替代 DesktopMate，支持 `.vrm` | GPU/VRAM 占用高，Linux/Wayland 兼容差 |
| AI 语音伴侣 | `Open-LLM-VTuber`、`moeru-ai/airi` | ASR→LLM→TTS 链路完整，探索 MCP | Electron 内存重、语音延迟 3–5s、早期紧耦合被迫重构 |
| 无闭源 2D 自研 | `Inochi2D`、**本项目** | **零 Cubism 闭源依赖与授权隐患** | 需要自建工具链与体验打磨 |

### 行业 5 大普遍陷阱（本项目必须规避）
1. **常驻功耗失衡**：渲染空转 + 多 WebView 导致后台挂机吃 200–400MB RAM 与高 CPU。
2. **Wayland / 透明穿透难题**：矩形盒拦截点击、高频切换穿透闪烁、跨应用鼠标与全屏置顶受限。
3. **“阉割版聊天框”陷阱**：在桌宠里塞一个比网页/IDE 更难用的纯文本聊天窗，用户三天就弃用。
4. **过度防御/合规表单化 UX**：反复弹窗授权、重启丢配置、每条手动勾选记忆，彻底破坏“陪伴感”。
5. **代码紧耦合膨胀**：把窗口、系统适配、状态机、UI、AI 全部堆在单文件里导致后续难以演进。

---

## 二、当前桌面实例实测体检与源码级诊断

### 2.1 当前已具备的突出优势（重构时务必保留）
- **三套无闭源依赖的自研全身/半身模型**：`asumi`（冬装）、`asumi_school`（校服）、`shiki`（雪景四季），均支持 `portraitHeight: 1152` 半身/全身切换。
- **Linux / Wayland / Niri 深度原生工程**：
  - `electron/waylandEvdevCursor.cjs`：跨应用全局鼠标追视；
  - `electron/petNiriBounds.cjs`：Niri 浮动窗口逻辑坐标恢复与布局持久化；
  - `electron/pet-layer.c` + `electron/petLayer.cjs`：基于 `gtk4-layer-shell` 的全屏覆盖层与独立输入穿透气泡。
- **成熟的本地外设与生态基础**：PipeWire 实时音乐节拍律动（`electron/petMusic.cjs` + `pw-record`）、本地安全鉴权 MCP 通道（`electron/petAgent.cjs` + `scripts/pet-mcp.mjs`）、Web Worker 离线程面捕（`src/engine/faceTracker.worker.ts`）。

### 2.2 实测资源开销与性能瓶颈（2026-12-14 现场采样）

采样运行中实例（`electron/pet-main.cjs --standalone --character=shiki`）：
- **Electron 进程组**：实际独占内存 **PSS ≈ 326 MB**（RSS 合计 ~747 MB），桌面正常待机时 **CPU 占用 ≈ 20.6%**（渲染进程 `11.7%` + GPU 进程 `5.9%` + 主进程 `3.0%`）；
- **`pet-layer`**：RSS `66.6 MB`，CPU `~1.0%`；
- **`pw-record`**：PSS `2.5 MB`，CPU `0.3%`；
- **`scripts/pet-mcp.mjs`**：3 个独立客户端进程各占 ~56 MB RSS。

**导致待机高 CPU 的 4 个直接代码根因：**
1. **同步 GPU 管线停顿（最严重）**：`src/PetApp.tsx:1182-1188` 在鼠标移动时每 `20ms` 调用 `rendererRef.current.isOpaqueAtClientPoint(...)`，底层在 `src/engine/webglRenderer.ts:2968-2976` 直接调用 **`gl.readPixels(glX, glY, 1, 1, ...)`**。这是同步阻塞管线指令，会强制冲刷 WebGL 渲染队列并等待 GPU 回传，直接推高渲染进程与 GPU 进程 CPU。
2. **默认未启用阶梯待机降频**：`~/.config/asumi-desktop-pet/pet-preferences.json` 中 `powerSave: false`；`src/PetApp.tsx:916-925` 在非节能模式下最低也是 **30 fps**，只要电脑有音频播放（`musicFollow: true` 且 `music.active`），渲染帧率就锁在 **60 fps**，缺乏“久未操作降频至 12–15 fps / 完全遮挡或锁屏 0 fps”的自动节能策略。
3. **16ms 永久轮询唤醒主进程**：`electron/pet-main.cjs:873-899` 的 `cursorTimer` 以固定 `16ms`（60Hz）`setInterval` 持续唤醒主进程，即便鼠标长时间静止仍在空转。
4. **`pet-layer` 覆盖层四次数据搬运**：`electron/petLayer.cjs:70-73` 强制 `GSK_RENDERER=cairo`（纯 CPU 绘制），覆盖模式下每帧执行 `GPU 回读 → IPC → stdin 管道拷贝 → Cairo 重建 GdkMemoryTexture`，且未对静止/重复帧做去重。

### 2.3 当前聊天 / 授权 / 记忆模块的致命体验问题（用户核心反馈）

用户原话总结：
> “现在的聊天我觉得也很鸡肋：1）本地的我是不会用的；2）API 和 Codex / AGY 找不到比起直接使用 Codex / AGY 或者网页聊天的优势；3）每次授权和记忆我也觉得很鸡肋。”

对应源码级根因完全吻合：
1. **所谓“本地聊天”实为正则剧本**（`electron/petDialogue.cjs`、`electron/petQuick.cjs`）：写死了猜拳/抱抱/肉包等触发词，输入正常自然语言就回复*“这句我还没听懂”*；唯一有价值的番茄钟计时/提醒被埋在假聊天里，反而不如直接做快捷入口。
2. **API / Codex / AGY 聊天窗 = 全面阉割版套壳**（`electron/petChat.cjs:97-119`、`electron/petChatWindow.cjs`）：
   - 调 `codex` / `agy` CLI 时每轮冷启动，主动禁用所有工具、联网、读文件、MCP 与持久化历史；
   - 界面为 436×622 纯 `textContent` 气泡，不支持 Markdown/代码/图片，默认 `$('context').checked = false`（单轮失忆），关窗即清；
   - 返回后只靠正则匹配 `comfort`/`cheer`/`nod` 三个动作，**既无语音/口型同步，又无桌面情境感知**，完全不如直接用原版 Codex / AGY / 网页聊天。
3. **反人类的重复授权与手动勾记忆**（`electron/petChatWindow.cjs:10, 129-139`、`electron/pet-chat.cjs:80-126, 228-273`）：
   - `assistant` 授权和 API 配置只存内存，重启即丢失，每次都要重新点同意/重配；
   - 记忆需手动逐条维护（上限 20 条），且发 AI 消息时不自动生效，必须每次点「选择记忆」→ 逐条打勾 → 发完该条后 `clearSelection()`（`pet-chat.cjs:273`）**立刻清空勾选**，下一句要再重新勾一遍。

### 2.4 其余结构性短板
- **MCP 能力面过窄**（`electron/petAgent.cjs:8-9`、`scripts/pet-mcp.mjs`）：目前仅暴露 3 动作（`nod`/`tilt`/`celebrate`）和 5 状态（`idle`/`thinking`/`working`/`listening`/`error`），外部主力 AI 无法控制切换角色/服装、切换表情预设或半身/全身模式。
- **核心文件过度膨胀**：`electron/pet-main.cjs` 已达 **1534 行（55KB）**、`src/PetApp.tsx` 已达 **1370 行**，职责混杂，继续叠加功能极易失控。
- **桌面物理与融入感仍有提升空间**：缺少拖到屏幕边缘时的**贴边探头（Edge Peek）**、鼠标靠近防遮挡的**半透明避让（Ghost Fade）**、拎起拖动时的**惯性甩动物理**，以及基于 Linux MPRIS 的切歌/歌名感知。

---

## 三、产品重构原则（先做减法，再做不可替代的差异化）

> **核心定位原则**：\
> 桌宠**绝不**在“打字聊天 / 问答 / 写代码”上与 Codex、Antigravity 或网页 Chat 竞争。\
> 桌宠唯一不可替代的价值是：**极低功耗的桌面常驻伴随感 + 作为主力 AI（AGY/Codex）与操作系统状态的“具身物理终端”**。

因此第四阶段重构坚持两条主线：
1. **大减法**：彻底砍掉鸡肋的内置聊天窗、本地正则假聊天、阉割版 `codex`/`agy` CLI 包装、重复内存授权与逐条勾选记忆表单；把有用的番茄钟/定时提醒收拢为轻量托盘/快捷键操作。
2. **强差异化**：把工程投入全部聚焦到网页/IDE 给不了的能力——**超低功耗渲染（待机 CPU < 5%）+ 3 套模型 MCP/场景联动 + MPRIS 音乐与工作流陪伴 + 贴边/惯性物理手感**。

---

## 四、给 Codex 的分阶段重构与优化任务清单

请按 **W1 → W2 → W3 → W4 → W5** 顺序推进，每个阶段完成后独立验证测试与构建。

### Workstream 1（P0 · 性能与功耗重构，目标：桌面待机总 CPU < 5%）

#### W1.1 彻底消除每 20ms 的同步 `gl.readPixels` 阻塞
- **涉及文件**：`src/engine/webglRenderer.ts`、`src/PetApp.tsx`
- **问题定位**：`webglRenderer.ts:2956-2978` 的 `isOpaqueAtClientPoint()` 同步调用 `gl.readPixels(1×1)`，每次鼠标移动触发 GPU pipeline stall。
- **改造方案**：
  - 方案 A（推荐，最简单可靠）：维护一张低分辨率 CPU 侧 Alpha 命中缓冲（如 `96×128` 或 `128×170` `Uint8Array`），或直接在 CPU 侧根据各可见部件当前变换后的屏幕包围盒 + 部件离线 Alpha 位图做 O(1) 像素采样；如果保留 GPU 回读采样，则只在角色切换、缩放/窗口 resize 或动画发生大位移后低频更新一次低分辨率离屏 FBO 命中图（例如最多 2–4 Hz，且仅在指针处于窗口内时更新），日常 `mousemove` 命中判断只读 CPU 内存数组，**完全零 `gl.readPixels` 阻塞**。
  - 保留原有 `alphaThreshold` 语义与边缘平滑防抖（退出穿透加 `80–120ms` 延迟防闪烁）。

#### W1.2 自适应阶梯帧率调度（默认开启，无需用户手动找省电开关）
- **涉及文件**：`src/PetApp.tsx`（L914-928）、`electron/petPreferences.cjs`
- **改造方案**：
  - 细分渲染帧率档位：
    - **高响应档（60 fps）**：摄像头面捕运行中、用户正在拖拽/缩放、正在触摸交互、正在播放一次性动作/表情过渡；
    - **律动档（30 fps）**：音乐节拍活跃（`music.active`）或全屏游戏覆盖层活跃；
    - **常规待机档（20 fps）**：鼠标最近 2 秒内移动过（追视中）；
    - **深度静默待机档（12–15 fps）**：超过 3 秒无鼠标/触摸/音乐/Agent 活动，仅维持呼吸与偶发眨眼；
    - **零功耗休眠档（0 fps）**：窗口不可见、最小化、系统锁屏/挂起，或处于全屏免打扰且未开启游戏覆盖层时，**直接暂停 `requestAnimationFrame` 循环**（通过事件唤醒，不再每帧进回调空跑 `if (now < nextFrame) return`）。
  - 注意：`dt` 步长上限需适配 `12–15 fps`（保证物理弹簧阻尼在低帧率下仍采用子步进或稳定积分，不发散、不抖动）。

#### W1.3 事件驱动的 `evdev` 鼠标推送（替代 16ms 永久轮询）
- **涉及文件**：`electron/waylandEvdevCursor.cjs`、`electron/pet-main.cjs`（L873-899）
- **改造方案**：
  - 给 `createWaylandEvdevCursorWatcher` 增加可选的 `onMove` 回调（或节流发射器）：仅当 `/dev/input/event*` 真实收到位移事件且位移 ≥ `0.5px` 时，按最大 `30–60Hz` 节流推送 `pet:cursor-tick` 到渲染进程；
  - 鼠标静止时**零定时器唤醒**，彻底停掉 16ms 空转 `setInterval`。

#### W1.4 验收指标
- 桌宠开启 `shiki` + `musicFollow: true`（无音频播放时）在 Niri 桌面静止 10 秒后，Electron 全部子进程合计 CPU 降至 **< 5%**（当前实测 `~20.6%`）；
- 鼠标在角色表面快速划过时，穿透明确准确、无卡顿、无闪烁。

---

### Workstream 2（P0 · 彻底清理鸡肋聊天/授权/记忆体系，精简交互入口）

- **涉及文件**：
  - 移除或归档下线：`electron/petChat.cjs`、`electron/pet-chat.cjs`、`electron/pet-chat.html`、`electron/pet-chat.css`、`electron/petChatWindow.cjs`、`electron/petDialogue.cjs`、`electron/petQuick.cjs`、`electron/petRecall.cjs`、`electron/petMemory.cjs`（以及对应纯聊天测试与设置页中的聊天/记忆/授权标签页）；
  - 精简联动：`electron/pet-main.cjs`、`electron/petMenu.cjs`、`electron/pet-settings.cjs`、`electron/pet-settings.html`、`src/PetApp.tsx`、`electron/pet-preload.cjs`、`src/types/petBridge.ts`。
- **具体清理与保留边界**：
  1. **完整移除**内置聊天窗口、本地正则剧本对话、阉割版 `codex`/`agy` CLI 代理、内存态重复授权页面、逐条勾选记忆 UI 与相关 IPC 通道；
  2. **保留并精简真正好用的离线陪伴能力**：
     - 番茄钟专注 / 休息节奏（`petCompanion.cjs`）直接通过托盘菜单、右键菜单或快捷键一键启停；
     - 桌面状态气泡（`pet:bubble` / `pet-layer` 气泡）继续保留，专用于 **MCP 主力 AI 状态播报、番茄钟节点提示、切歌提示与触摸轻互动反馈**；
     - 触摸互动（摸头/戳脸/拖动）保留细腻的动作与微表情反馈；
  3. **清理孤儿配置与测试**：
     - 不再读写 `pet-memory.json`（不删除用户已有旧文件，静默忽略即可）；
     - 清理或更新受影响的单元测试，确保 `npm test` 全部通过且无死代码残留。
- **可选预留（暂不实现，保持架构干净）**：若未来用户需要真正的语音/看屏多模态 AI 陪伴，应作为独立外置 MCP Agent 或独立插件通过标准 MCP 协议接入桌宠，不再把聊天 UI 与模型 SDK 硬编码进桌宠壳体。

---

### Workstream 3（P1 · 玩活 3 套模型：扩展 MCP 控制面 + MPRIS 音乐感知 + 场景自动换装）

#### W3.1 扩展 `asumi-pet` MCP 协议（让 Codex / Antigravity 能完整驱动桌宠）
- **涉及文件**：`electron/petAgent.cjs`、`scripts/pet-mcp.mjs`、`electron/pet-main.cjs`、`src/PetApp.tsx`
- **新增工具（保持原有严格 schema 校验、白名单与本地 token 鉴权）**：
  1. `avatar_set_character({ characterId })`：白名单切换已注册角色/服装（如 `asumi` / `asumi_school` / `shiki`）；
  2. `avatar_set_expression({ expression })`：切换角色支持的表情预设（如 `neutral` / `happy` / `shy` / `surprised` / `sleepy` / `focused`）；
  3. `avatar_set_framing({ fullBody })`：切换半身特写 ↔ 全身立绘模式；
  4. 扩展 `avatar_perform` 动作库：在 `nod` / `tilt` / `celebrate` 基础上增加 `wave`（招手）、`shy`（害羞微低头）、`listen`（侧耳倾听）。
- **同时优化 `scripts/pet-mcp.mjs`**：确保客户端断开或空闲时零 CPU，并检查 `avatar_get_capabilities` 返回当前角色列表、当前角色 ID、当前是否全身态与可用表情。

#### W3.2 接入 Linux MPRIS 音乐元数据 + 可选场景自动换装
- **涉及文件**：新增 `electron/petMpris.cjs`，联动 `electron/petMusic.cjs`、`electron/petCompanion.cjs`、`electron/petPreferences.cjs`
- **设计要点**：
  - 使用轻量只读监听（如 `playerctl --follow` 或 `dbus-monitor` 监听 `org.mpris.MediaPlayer2.Player` 的 `PlaybackStatus` 与 `Metadata`，无 `playerctl` 时优雅降级不报错）；
  - 切歌时在气泡轻柔闪现 3 秒歌名/歌手（可开关，默认非全屏时展示），播放时驱动 `petMusic` 律动、暂停时立刻释放 `pw-record` 或静默降频；
  - 提供可选偏好项 **「场景自动换装」（默认关闭，由用户开启）**：
    - 检测到正在听歌（持续 > 5s）→ 可自动切换为 `shiki`（雪景四季）；
    - 开启专注模式 / 白天工作时段 → 可切换为 `asumi_school`（校服）；
    - 夜间休息或天冷时段 → 可切换为 `asumi`（冬装斗篷）。
    - 手动在托盘切换角色时，本会话内暂停自动换装覆盖，尊重用户手动选择。

#### W3.3 核查 3 套模型的透眉与视觉细节
- **涉及文件**：`public/characters/{asumi,asumi_school,shiki}/rig.json`、`src/engine/webglRenderer.ts`
- **要求**：核查 3 套角色的 `brow_L` / `brow_R` 渲染层级与透明度，确保在正常正面与转头视角下实现与原画一致的细腻“透眉”效果（不被刘海硬遮死，也不过度生硬突兀）。

---

### Workstream 4（P1 · 桌面融入感与活体物理升级）

- **涉及文件**：`src/engine/petInteraction.ts`、`src/engine/physics.ts`、`src/engine/petMotion.ts`、`src/PetApp.tsx`、`electron/pet-main.cjs`
- **3 项高感知体验打磨**：
  1. **鼠标防遮挡幽灵淡出（Ghost Fade，可选开关）**：当开启点击穿透锁（`clickThroughLocked`）且鼠标滑到角色不透明区域上方（意味着用户在操作角色背后的代码/窗口）时，画布平滑降透明度至 `0.22–0.30`，鼠标移开后 `300ms` 平滑恢复 `1.0`，彻底解决桌宠挡文字痛点。
  2. **拖曳惯性甩动物理**：拖动角色移动窗口时，将窗口位移速度/加速度平滑注入 `Live2DPhysicsEngine`（头发、丝带、裙摆与全身模式下的双腿产生自然滞后摆动，松手后阻尼回正）。
  3. **眼球微扫视（Saccade）与自然眨眼节律**：静止超过 2.5 秒时，眼球偶尔做极小幅度的自然微扫视与不规则连眨（每 6–8 次眨眼中偶发 1 次快速双击眨眼），消除“机械时钟感”。

---

### Workstream 5（P2 · 架构模块化拆分与 `pet-layer` 传输减负）

#### W5.1 拆分膨胀单文件
- 将 `electron/pet-main.cjs`（1534 行）按单一职责拆分为清晰模块：
  - `electron/petStaticServer.cjs`（`--standalone` 本地静态服）
  - `electron/petNiriController.cjs`（Niri socket 轮询、窗口定位、全屏检测）
  - `electron/petTrayController.cjs`（托盘与右键菜单状态同步）
  - `electron/petMainWindow.cjs`（主窗口创建、Win32/Wayland 透明与穿透状态机）
  - `electron/pet-main.cjs` 仅保留简洁的启动编排（目标控制在 350 行以内）。
- 将 `src/PetApp.tsx`（1370 行）中的 WebGL 渲染循环、鼠标命中/穿透状态机拆为独立自定义 Hook 或 engine controller。

#### W5.2 优化 `pet-layer` 帧传输
- **涉及文件**：`electron/petLayer.cjs`、`electron/pet-layer.c`、`src/PetApp.tsx`
- **优化点**：
  - 在 `PetApp.tsx` 响应 `pet:layer-pull` 时，仅当自上次发送后确实执行了新渲染帧（`renderSerial` 变化）才回读发送，静止帧直接跳过；
  - 评估在 `pet-layer.c` 与 `petLayer.cjs` 之间改用双缓冲 `memfd` / tmpfs 共享内存（或在维持管道简单性的前提下降低非活跃期推送帧率至 15fps），避免每次全量拷贝。

---

## 五、红线约束与验收标准（Codex 执行必读）

### 红线约束（绝对不可破坏）
1. **保持零闭源 Live2D 依赖**：不得引入 `live2dcubismcore` 或任何专有二进制；不得修改既有资产源图（`assets-src/`）。
2. **保持隐私与本地安全**：不得在后台静默截屏、不得静默录音；MCP 协议继续绑定 `127.0.0.1` + 64 位随机 hex token + `0o600` session 文件 + 严格字段白名单。
3. **保持 Niri / Wayland 兼容性**：不得破坏 `~/.config/niri/asumi-pet.kdl`、`start-asumi-pet.sh`、开机自启、`evdev` 全局追视与 `pet-layer` 全屏气泡/覆盖层。
4. **保持资产包解耦校验通过**：`public/characters/{asumi,asumi_school,shiki}` 必须继续满足 `npm run check:packs`。

### 每阶段必须跑通的自动化验证命令
```bash
cd ~/文档/live2d/langcore-live2d-studio
npm run check:packs
npm run build
npm test
```

### 性能与体验实测验收（完成后在 Niri 下实测对比）
1. **CPU 对比**：记录改造前/后静止 15 秒时 `ps -eo pid,pcpu,rss,comm`（目标：Electron 进程组总 CPU 从 `~20.6%` 降至 **`< 5%`**）；
2. **内存对比**：记录 `/proc/<pid>/smaps_rollup` 的 `Pss` 合计（确保移除聊天窗口与死模块后无内存泄漏且常驻内存稳中有降）；
3. **交互回归**：验证穿透锁 + 幽灵淡出、全局跨窗追视、3 套角色切换（`asumi` / `asumi_school` / `shiki`）、半身/全身切换、MCP 工具调用、PipeWire/MPRIS 音乐律动与全屏免打扰均正常。
