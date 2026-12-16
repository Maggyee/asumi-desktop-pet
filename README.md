# 明日海桌宠

在 Linux 桌面陪伴工作的 Live2D 桌宠。支持冬装、校服、雪景四季，半身和全身分别记住位置与大小。常用操作通过双击打开，右键进入设置和旧聊天。

[使用与实测](docs/Asumi-第四阶段使用与实测.md) · [托盘与自动熄屏](docs/Asumi-托盘与自动熄屏.md) · [面捕与互动](docs/Asumi-第一阶段使用与验收.md) · [音乐与全屏](docs/Asumi-第二阶段日常陪伴.md)

<img src="docs/Asumi-工作快捷面板.png" alt="双击快捷面板，演示双助手工作状态与专注计时" width="350">

## 启动和自测

当前验收环境为 Arch Linux、Niri、DMS、Node.js 24 和 Electron 35。第一次克隆后在仓库根目录运行以下命令。

```bash
npm ci
npm run verify:pet
./start-asumi-pet.sh
```

- `npm run verify:pet` 依次检查桌宠运行时、角色包、自动化测试和生产构建，不会启动摄像头、麦克风或调用 AI。
- 如果 npm 安装完成却缺少 Electron，可以在本机使用已缓存的下载镜像重试。运行 `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ npm ci`，再执行自测。该设置只作用于这一次安装。
- `npm test` 适合修改后的快速检查。启动脚本只在缺少 `dist/` 时自动构建。修改渲染代码后重新构建，再从托盘退出旧进程并启动。已运行时再次点击启动器会显示原窗口。
- 启动时默认恢复上次造型。也可传入 `asumi`、`asumi_school` 或 `shiki`，例如 `./start-asumi-pet.sh shiki`。
- Niri 全屏悬浮层使用 C 编译器、pkg-config、GTK 4 和 gtk4-layer-shell。音乐跟随使用 PipeWire、WirePlumber 与 playerctl。Niri 下使用 gdbus 等待托盘服务就绪。
- 托盘折叠、Dock 过滤、开机自启和锁屏计时属于本机桌面配置。克隆项目不会自动更改桌面或助手的全局设置。可参考[本机配置说明](docs/Asumi-托盘与自动熄屏.md)和 [Niri 浮窗规则示例](config/asumi-pet.example.kdl)。

## 先测哪些场景

| 场景 | 观察要点 | 主要文件 |
| --- | --- | --- |
| 日常锁屏、开机托盘 | 空闲约 10 分钟锁屏，锁屏后约 5 分钟熄屏。检查托盘只出现一个图标 | [桌面配置](docs/Asumi-托盘与自动熄屏.md) · [托盘注册](electron/petTray.cjs) |
| 真实全屏游戏 | 进入和退出时保持位置、追视与面捕，游戏输入不被拦截 | [悬浮层](electron/petLayer.cjs) · [窗口布局](electron/petNiriBounds.cjs) |
| 面捕和表情 | 低头误闭眼次数，暗处采集、识别、渲染各自的帧率 | [面捕补偿](src/engine/petFaceCompensation.ts) · [任务动作](src/engine/petCompanion.ts) |
| 角色与取景 | 三套装扮分别检查半身、全身、发尾和脚底 | [取景](src/engine/petFraming.ts) · [物理](src/engine/physics.ts) |
| 工作与音乐 | 两个助手并行时的确认与完成提醒，视频是否误触律动 | [任务](electron/petWork.cjs) · [播放过滤](electron/petPlayback.cjs) |

保留基线后，每轮只改一个变量。记录 `git rev-parse --short HEAD`、显示缩放、角色、取景、开关、操作步骤和实际结果。涉及性能时保持窗口尺寸一致，连续测三轮，取中位数。

## 开始一次优化

```bash
git status -sb
git switch -c fix/eye-tracking
# 做完这次修改后再执行
npm run verify:pet
git diff --check
git diff --stat
```

选定改动后用 `git add -p` 暂存，新增文件用 `git add -- 文件路径`。核对 `git diff --cached`，再提交并用 `git push -u origin HEAD` 备份分支。需要同时对照基线时，可用 `git worktree add --detach ../asumi-baseline asumi-phase4-20261216` 创建独立工作目录。两个副本仍共用本机桌宠偏好，请依次启动。

## 仓库范围

- 已包含三套装扮的运行资源、角色参数、拼装脚本、Electron 代码、测试与阶段文档。运行和构建不依赖原始分层图。
- 原始分层图 `assets-src/`、本地演示视频、依赖和构建输出继续按 `.gitignore` 留在本机。改动原画、重新拼装前需要单独备份并放回对应的 `assets-src/<角色 ID>/` 目录。
- Codex 与 AGY 的事件登记只在主动运行 `scripts/setup-pet-hooks.py` 时修改本机助手配置。普通启动与自动化测试无需登记。聊天保留现有入口，暂停新开发。

基于 [Misakago / LangCore Live2D Studio](https://github.com/Misakago/langcore-live2d-studio) 的 `9ea8554` 开发。保留[上游说明](README.upstream.md)、[代码许可证](LICENSE)和[上游素材说明](docs/ASSETS_LICENSE.md)。本分支新增的三套角色按各自 `pack.json` 标注用于个人非商业用途。
