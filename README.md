# fav-duration

统计 Bilibili 指定收藏夹内视频总时长的移动优先 SPA，可部署在 **Tencent EdgeOne Makers**、**阿里云 ESA 函数和 Pages** 或 **Cloudflare Workers**。EdgeOne / ESA 运行时为 **Node.js 24.18.0**；Cloudflare Workers 运行在标准 Web API（`workerd`）上，业务代码三端共用，且不依赖任何平台专用 npm 包。

仓库：<https://gitee.com/krwu/bfav-duration> · 协议：[MIT](./LICENSE)

## 一键部署（EdgeOne Makers）

[![使用 EdgeOne Makers 部署](https://cdnstatic.tencentcs.com/edgeone/pages/deploy.svg)](https://console.cloud.tencent.com/edgeone/makers/new?repository-url=https%3A%2F%2Fgitee.com%2Fkrwu%2Fbfav-duration&project-name=fav-duration&install-command=npm%20install&build-command=npm%20run%20build&output-directory=dist)

点击按钮 → 登录**你自己的** EdgeOne Makers 账号 → 以本 Gitee 仓库作为部署源 → 点「立即创建」，即可得到一个属于你、可直接使用的实例。

- **零配置**：本项目匿名调用 B 站公开接口，**不需要任何 Token**、环境变量、API Key 或密钥，也不用绑定 KV / Blob / 数据库，因此一键部署不需要额外填任何东西。
- 构建参数（`npm install` / `npm run build` / `dist`）已预填在按钮链接里，同时也在 [`edgeone.json`](./edgeone.json) 中声明，双保险。
- 部署完成后建议访问 `https://<你的域名>/api/folders?mid=100000001` 确认 Cloud Functions 已生效（应返回 JSON 而非 HTML；未携带访问凭据时是 `403` JSON，属预期）。

> **关于 Gitee**：本项目托管在 [Gitee](https://gitee.com)。EdgeOne Makers 的[导入 Git 仓库](https://pages.edgeone.ai/zh/document/importing-a-git-repository)明确支持 GitHub、GitLab、Bitbucket、**Gitee**、CNB 等提供商；但官方[部署按钮](https://pages.edgeone.ai/zh/document/deploy-button)文档全部以 GitHub 为例，`repository-url` 的措辞也是「其他 GitHub 仓库」。因此按钮对 Gitee 仓库的**自动预填**属于尽力而为：如果打开控制台后没有带出仓库地址，按下面的「手动导入」三步操作即可，效果完全相同。
>
> 国际站用户可把按钮域名换成 `https://edgeone.ai/pages/new`，其余参数不变。

### 手动导入（Gitee，兜底）

1. 在 [EdgeOne Makers 控制台](https://console.cloud.tencent.com/edgeone/makers) 新建项目，代码源选择 **Gitee** 并完成授权。
2. 选择本仓库（或粘贴 `https://gitee.com/krwu/bfav-duration`），分支默认即可。
3. 构建配置填 `npm install` / `npm run build` / 输出目录 `dist`（`edgeone.json` 通常会自动带出），点「立即创建」。

> **仓库地址**：`https://gitee.com/krwu/bfav-duration`（克隆用 `https://gitee.com/krwu/bfav-duration.git`）。按钮里的 `repository-url` 使用不带 `.git` 的仓库页面地址，与官方部署按钮示例的格式一致。

## 部署到阿里云函数和 Pages

1. 开通 [ESA 函数和 Pages](https://help.aliyun.com/zh/edge-security-acceleration/esa/user-guide/what-is-functions-and-pages/)。
2. 打开控制台 **边缘计算和 AI → 函数和 Pages → 创建**，选择导入 Git 仓库（产品支持 **Gitee** 与 GitHub）。
3. 选择本仓库，生产分支 `main`。构建命令与静态目录已写在 [`esa.jsonc`](./esa.jsonc)（`npm install` / `npm run build` / `./dist`，入口 `./esa/index.js`），一般无需再填。
4. 构建环境的 Node.js 版本由 [`package.json`](./package.json) 的 `engines.node` 固定为 `24.18.0`。
5. 开始部署。同样不需要 Token、环境变量、KV 或数据库。

部署完成后访问 `https://<你的域名>/api/folders?mid=100000001`，应返回 JSON 而不是 HTML（未携带访问凭据时是 `403` JSON，属预期）。预览域名需要控制台给出的临时 token，在浏览器里打开。

本地可用 `npx esa-cli dev` 联调（无需登录即可调试）。线上发布用 `esa-cli commit` / `esa-cli deploy`，需要阿里云 AK/SK，不要把密钥写入仓库。

## 部署到 Cloudflare Workers

静态页面由 Workers Static Assets 托管，`/api/*` 由 [`cloudflare/index.js`](./cloudflare/index.js) 处理，配置见 [`wrangler.jsonc`](./wrangler.jsonc)（`assets.directory` 为 `./dist`，`not_found_handling` 为 `single-page-application`，`run_worker_first` 为 `["/api/*"]`，保证直接访问 `/api/*` 得到 JSON 而不是 `index.html`）。

```bash
npm install
npm run build
npx wrangler login          # 或在 CI 中注入 CLOUDFLARE_API_TOKEN，切勿写入仓库
npx wrangler deploy
```

- 本项目是纯 npm 项目，**没有**把 `wrangler` 写进依赖，一律用 `npx wrangler …`，避免拖慢 EdgeOne / ESA 的 `npm install`。
- 本地联调：`npm run build && npx wrangler dev`（默认 `http://127.0.0.1:8787/`）。
- 同样不需要 KV / 数据库 / 必填环境变量，也不需要 `nodejs_compat`。
- **Git 自动部署**：Cloudflare Workers Builds 目前只支持 GitHub / GitLab，**不支持 Gitee**。托管在 Gitee 时请用上面的 CLI 部署；若镜像到 GitHub / GitLab，构建命令填 `npm run build`，部署命令填 `npx wrangler deploy`。
- 可选：`npx wrangler secret put RATE_LIMIT_SECRET` 设置访问凭据的签名密钥（见下文），不设置时使用内置兜底密钥。
- 冒烟：`curl -i -c jar.txt https://<你的域名>/api/ticket`，再 `curl -b jar.txt 'https://<你的域名>/api/folders?mid=100000001'`。

## 访问凭据与限频

为避免同一用户连续统计大量收藏夹触发 B 站风控，三个平台共用同一套限频：

1. 页面打开时请求 `GET /api/ticket`，写入一个 `HttpOnly` 的会话 Cookie `fav_ticket`（HMAC-SHA256 签名，有效 30 分钟，关闭浏览器即失效）。刷新页面会复用原凭据，**不会重置已用次数**。
2. **按「统计次数」限频**：每开始统计一个收藏夹（`/api/media-page?pn=1`）算 1 次，**10 分钟内最多 5 次**，第 6 次返回 `429` 与 `Retry-After`，页面提示「统计过于频繁，请约 X 分钟后再试」。同一次统计内的翻页与多 P 查询归属于这次统计，不额外计数，所以 167 个视频 / 51 个多 P 的收藏夹整次也只算 1 次。
3. 查询收藏夹 `/api/folders`：10 秒内最多 4 次、10 分钟内最多 15 次。
4. 防绕过：同一 IP 10 分钟内最多领取 5 张凭据、最多开始 10 次统计，另有短时突发上限。没有凭据或没有进行中的统计就直接调用接口会返回 `403`。
5. 状态保存在签名 Cookie 与实例内存中，**不需要 KV / 数据库**。服务端按「Cookie 与内存取较大值」合并，冷启动、多实例都不会被重置。可选环境变量 `RATE_LIMIT_SECRET` 用于生产环境加固签名密钥。

阈值集中在 [`server/rate-limit.js`](./server/rate-limit.js) 的 `DEFAULT_RATE_LIMIT_POLICY`。

## 功能

- 输入 `mid`（用户 id）→ 拉取该用户的**公开**收藏夹列表供选择；或直接输入 `收藏夹 id` 跳过选择。两种输入都支持粘贴**纯数字 id** 或 **B 站链接**：
  - mid：用户个人空间链接，如 `https://space.bilibili.com/1933424790`。
  - 收藏夹：收藏夹链接，如 `https://space.bilibili.com/28802351/favlist?fid=85420451&ftype=create`，或 `https://www.bilibili.com/medialist/detail/ml3949753793`。
- `mid` 与收藏夹 id 会被记住，下次打开自动填充（同时记住「统计多 P」开关）。
- 可选「统计多 P 时长」：默认关闭，此时多 P 视频只计入第 1P；开启后按收藏夹返回的完整时长统计。
- 结果展示：视频数量、总时长（`时:分:秒`）、逐条明细、跳过数与告警。

## 本地开发

```bash
npm install
npm test              # vitest run（全部离线，禁止访问真实 B 站）
npx tsc --noEmit
npm run build         # tsc --noEmit && vite build -> dist/
npm run dev           # Vite 开发服务器
npm run preview       # 预览构建产物
```

EdgeOne 相关（需 CLI ≥ 1.7.0）：

```bash
export PAGES_SOURCE=skills
edgeone makers build                # 本地构建（含云函数打包，无需登录）
edgeone makers dev                  # 本地联调（需登录 / API Token）
```

> 本项目不使用 Blob / KV / AI Gateway，因此不需要 `.env.example`，也不依赖控制台绑定。

## 部署

推荐用上方的 **一键部署** 按钮（无需本地环境、无需凭据）。也可以在本地用 CLI 部署。

### CLI 部署

```bash
export PAGES_SOURCE=skills
# 方式一：已登录
edgeone makers deploy -n fav-duration --json
# 方式二：CI / 非交互（Token 由安全环境变量注入，切勿写入仓库）
export EDGEONE_PAGES_API_TOKEN=...
export EDGEONE_PAGES_API_REGION=china
edgeone makers deploy -n fav-duration --json
# 方式三：免登录（临时项目，60 分钟内可认领）
edgeone makers deploy --anonymous --json
```

`--json` 的最后一行输出 `url`（**含完整 `?eo_token=…&eo_time=…` 查询串，不得截断**）、`projectId`、`deploymentId`、`consoleUrl`。

### 官方参考

- [部署按钮（支持 `repository-url` 等参数）](https://pages.edgeone.ai/zh/document/deploy-button)
- [edgeone.json 配置项](https://pages.edgeone.ai/zh/document/edgeone-json)
- [导入 Git 仓库](https://pages.edgeone.ai/zh/document/importing-a-git-repository)

## 已知限制

- 匿名只能读取**公开**收藏夹；私密夹 / 不存在的夹会显示友好提示。
- 预览域名 `*.edgeone.cool` 的访问链接需要**在真实浏览器中打开**（网关用 JS 校验 `eo_token` 并换取 cookie）；`curl` 会得到 401，属预期行为，不是应用故障。
- 阿里云 ESA 预览域名同样需要控制台下发的临时 token；`curl` 未带 token 时无法访问预览站。
- ESA 单次函数执行的上游 `fetch` 次数有限，Cloudflare Workers 免费版单请求也只有 50 次子请求 / 10ms CPU。页面把收藏夹分页拆成多次短请求（每次只回源一次 B 站），因此大收藏夹也可以统计。原先一次性的 `/api/summary` 已移除。
- 一次统计内的多 P 查询上限为 500 次；超出的多 P 视频会被标记为「跳过」。
- 限频是尽力而为：用户清除 Cookie 后可重新领取凭据，但同一 IP 的领取与统计次数仍有上限；同一 Wi-Fi / NAT 下的多人会共用 IP 额度。

## License

[MIT](./LICENSE) © 2026 krwu
