# AGENTS.md

LocalPorter 是一个零依赖的 Node.js 局域网 / 公网隧道文件互传工具：主机运行 `node server.js`，同一局域网或经内置隧道（SSH / Cloudflare / 自定义命令）连入的其他设备用浏览器打开地址，即可双向互传文件。

## Setup commands

- 环境要求：Node.js ≥ 18；无第三方依赖，**不需要** `npm install`
- 启动（局域网）：`npm start`（等价 `node server.js`；`--no-open` 不自动开浏览器，`-p <端口>` 指定端口，默认 8787）
- 启动并开启隧道：`npm run start:tunnel`（默认 SSH 隧道；Cloudflare：`node server.js --tunnel`；自定义：`--tunnel-cmd "<命令>"`，`{port}` 会替换为本地端口）
- 测试：`npm test`（Node 内置测试运行器 `node --test`）
- 无 build / lint / typecheck 脚本，不要引入构建步骤或 npm 依赖

## Project layout

- `server.js` — 全部服务端逻辑（静态文件、SSE、上传/下载/撤回、公网隧道、主机凭据、设备名解析）
- `lib/tunnel.js` — 隧道公网地址解析与 cloudflared / ssh 可执行文件查找
- `lib/device-name.js` — 系统计算机名规范化、反向 DNS / NetBIOS 查询
- `public/` — 零构建前端（`index.html`、`styles.css`、原生 JS `app.js`）
- `test/*.test.mjs` — 自动化测试；`fixtures/fake-tunnel.mjs` — 测试用伪隧道程序
- `bin/cloudflared.exe` — 内置的 Cloudflare 官方签名便携版（Windows x64）
- `screenshots/` — README 用截图（只允许占位主机名 / 示例 IP）
- `start.bat`、`start-tunnel.bat`、`allow-firewall.bat`、`remove-firewall.bat` — Windows 批处理（GBK 编码）

## Code style

- 服务端与测试使用 ESM（`"type": "module"`），只允许 Node 内置模块（`node:*`），不要新增依赖
- 2 空格缩进、单引号、分号；前端 `public/app.js` 为无构建的原生 JS（IIFE + `var`/`function`），不要改用打包器
- 界面文案与注释使用中文；`.bat` 文件必须保持 GBK 编码 + CRLF
- 前端 DOM 用 `textContent` / `h()` 构建，禁止把用户数据拼进 `innerHTML`

## Testing instructions

- 运行 `npm test`，改动后必须全部通过（当前 15 项：API/传输/设备名/隧道解析与生命周期）
- 新增行为要补对应 `test/*.test.mjs`；测试夹具必须放在 `fixtures/`，不要放进 `test/`（`node --test` 会把 `test/` 下所有文件当测试执行）
- 涉及隧道/上传的测试用随机端口（`--port 0`）与 `fixtures/fake-tunnel.mjs`；测试环境变量：`LOCALPORTER_TUNNEL_PROBE=0`、`LOCALPORTER_TUNNEL_TIMEOUT_MS`
- 前端交互（发送确认弹窗、Ctrl+V 粘贴、拖拽）没有自动化测试，改动后需在真实浏览器实测

## 版本与提交流程（每次改动都必须执行）

- 只要项目有改动，收尾时必须：**升级版本号 → 提交 git → 推送到 GitHub**（`origin/main`），不要留下未提交的改动
- 版本号按语义化版本自动升级：新增功能（`feat`）升 minor；缺陷修复（`fix`）升 patch；纯文档 / 测试 / 配置（`docs` / `chore` / `test`）升 patch；不兼容变更升 major
- 版本号出现在以下位置，必须同步修改：`package.json`、`server.js` 的 `APP.version`、`public/index.html` 页脚 `footer-ver`、`test/api.test.mjs` 中的版本断言
- 提交信息用 Conventional Commits（`feat:` / `fix:` / `docs:` / `chore:` / `test:`，可加 emoji，如 `✨ feat: ...`），首行 ≤ 72 字符；一次提交只做一件事
- 提交前先跑 `npm test` 并确保全部通过
- 默认分支 `main`，直接提交并推送到 `origin/main`；如以后接入协作者再改用分支 + PR
- 本机访问 GitHub 需经 Clash 代理，仓库本地已配置 `http.proxy` / `https.proxy`（`http://127.0.0.1:7897`），直接 `git push` 即可

## Security

- 不要把真实主机名、局域网 IP、隧道域名、`?host=` 主机凭据、个人路径写进代码、文档、测试或截图；示例只用保留地址（`127.0.0.1`、`192.168.1.x`、`203.0.113.9`）和占位名（`DESKTOP-8H2K4LP`）
- 主机凭据每次启动随机生成（`?host=` → HttpOnly Cookie），只在本机有效；不要硬编码或持久化
- 暂存文件只放系统临时目录并在退出时删除；不要往项目目录写用户文件
