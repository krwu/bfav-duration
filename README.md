# fav-duration

统计 Bilibili 指定收藏夹内视频总时长的移动优先 SPA，部署在 **Tencent EdgeOne Makers**。

仓库：<https://gitee.com/krwu/bfav-duration> · 协议：[MIT](./LICENSE)

## 一键部署

[![使用 EdgeOne Makers 部署](https://cdnstatic.tencentcs.com/edgeone/pages/deploy.svg)](https://console.cloud.tencent.com/edgeone/makers/new?repository-url=https%3A%2F%2Fgitee.com%2Fkrwu%2Fbfav-duration&project-name=fav-duration&install-command=npm%20install&build-command=npm%20run%20build&output-directory=dist)

点击按钮 → 登录**你自己的** EdgeOne Makers 账号 → 以本 Gitee 仓库作为部署源 → 点「立即创建」，即可得到一个属于你、可直接使用的实例。

- **零配置**：本项目匿名调用 B 站公开接口，**不需要任何 Token**、环境变量、API Key 或密钥，也不用绑定 KV / Blob / 数据库，因此一键部署不需要额外填任何东西。
- 构建参数（`npm install` / `npm run build` / `dist`）已预填在按钮链接里，同时也在 [`edgeone.json`](./edgeone.json) 中声明，双保险；`cloudFunctions.maxDuration` 已设为 120s，与编排的 105s deadline 匹配，大收藏夹不会被平台默认的 30s 超时掐断。
- 部署完成后建议访问 `https://<你的域名>/api/folders?mid=100000001` 确认 Cloud Functions 已生效（应返回 JSON 而非 HTML）。

> **关于 Gitee**：本项目托管在 [Gitee](https://gitee.com)。EdgeOne Makers 的[导入 Git 仓库](https://pages.edgeone.ai/zh/document/importing-a-git-repository)明确支持 GitHub、GitLab、Bitbucket、**Gitee**、CNB 等提供商；但官方[部署按钮](https://pages.edgeone.ai/zh/document/deploy-button)文档全部以 GitHub 为例，`repository-url` 的措辞也是「其他 GitHub 仓库」。因此按钮对 Gitee 仓库的**自动预填**属于尽力而为：如果打开控制台后没有带出仓库地址，按下面的「手动导入」三步操作即可，效果完全相同。
>
> 国际站用户可把按钮域名换成 `https://edgeone.ai/pages/new`，其余参数不变。

### 手动导入（Gitee，兜底）

1. 在 [EdgeOne Makers 控制台](https://console.cloud.tencent.com/edgeone/makers) 新建项目，代码源选择 **Gitee** 并完成授权。
2. 选择本仓库（或粘贴 `https://gitee.com/krwu/bfav-duration`），分支默认即可。
3. 构建配置填 `npm install` / `npm run build` / 输出目录 `dist`（`edgeone.json` 通常会自动带出），点「立即创建」。

> **仓库地址**：`https://gitee.com/krwu/bfav-duration`（克隆用 `https://gitee.com/krwu/bfav-duration.git`）。按钮里的 `repository-url` 使用不带 `.git` 的仓库页面地址，与官方部署按钮示例的格式一致。

## 功能

- 输入 `mid`（用户 id）→ 拉取该用户的**公开**收藏夹列表供选择；或直接输入 `收藏夹 id` 跳过选择。
- `mid` 会持久化到 `localStorage`，下次打开自动填充（同时记住上次收藏夹 id 与「统计多 P」开关）。
- 可选「统计多 P 时长」：默认关闭，此时多 P 视频只计入第 1P（`x/player/pagelist`）；开启后直接用收藏夹返回的 `duration`（各 P 之和）。
- 结果展示：视频数量、总时长（`时:分:秒`，三段均补零到至少两位）、逐条明细、跳过数与告警。
- 服务端匿名调用 B 站，但发送完整 Ubuntu Chrome 157 浏览器指纹（`Sec-Ch-Ua` / `Sec-Fetch-*` / `Origin` / `Referer` 等）与设备指纹 Cookie；`buvid3` / `b_nut` 取自首次请求 `space.bilibili.com` 的 `Set-Cookie`，`buvid4` / `_uuid` / `buvid_fp` 本地生成。HTTP/2 伪头由 `fetch`(undici) 运行时自动生成。
- 初始化请求为**尽力而为**：B 站对机房/海外 IP 常返回验证码页或 412，此时会容忍非 2xx、解析仍下发的 `Set-Cookie`；若彻底不可达则降级为本地生成的匿名设备指纹继续请求 API，不阻断统计。上游原始错误会显示并写入服务端日志（不含凭据）。

## 目录

```
src/                 React SPA（移动优先），reducer/storage/api/format 均可离线单测
shared/              前后端共用的纯 ESM 模块（时长、汇总、指纹、查询串、校验）
server/              B 站 API 客户端、编排服务、HTTP handlers
cloud-functions/api/ EdgeOne Makers Node.js v20 Cloud Functions（薄壳）
tests/               Vitest 测试 + 取自 docs 真实样本的 fixtures
edgeone.json         buildCommand / outputDirectory / devCommand
```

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

## API

| 端点 | 说明 |
|---|---|
| `GET /api/folders?mid=<mid>` | 列出公开收藏夹 → `{ok, mid, count, folders:[{mediaId, fid, title, mediaCount}]}` |
| `GET /api/summary?mediaId=<id>&allParts=0\|1&mid=<可选>` | 统计 → `{ok, folderTitle, videoCount, countedCount, skippedCount, skipped[], totalSeconds, durationText, items[], partial, warnings[]}` |

输入非法 → `400`；B 站上游错误 → `502`（`error.stage` / `error.code`）；未预期异常 → `500`。
所有响应带 `cache-control: no-store`。

## 测试口径

见 `AGENTS.md`。要点：

- 纯函数全覆盖（正常 / 边界 / 非法 / 回归）；随机数、时钟、sleep 全部注入。
- 外部 API 用**契约一致**的 Mock，fixtures 与真实接口字段结构一致且已脱敏为 fake 值；Mock 只替换 `fetchImpl` 传输边界。
- 全部离线、确定性；`npm test` 必须全绿才能提交。

黄金用例（`tests/server/summary-golden.test.js`）：fixtures 中「示例UP主」收藏夹 29 条、全部单 P、`has_more=false` → `videoCount=29`、`totalSeconds=7447`、`durationText="02:04:07"`、pagelist 调用 0 次。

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

- 匿名只能读取**公开**收藏夹；私密夹 / 不存在的夹会返回 B 站业务错误并展示友好提示。
- 预览域名 `*.edgeone.cool` 的访问链接需要**在真实浏览器中打开**（网关用 JS 校验 `eo_token` 并换取 cookie）；`curl` 会得到 401，属预期行为，不是应用故障。
- 云函数墙钟上限 120s（`edgeone.json` 已显式配置 `maxDuration: 120`），编排带 105s deadline；超时返回 `partial:true` + 告警，结果可能不完整。
- 大收藏夹全量分页 + 逐条 pagelist，使用并发上限 5 与 80~200ms 抖动降低风控概率；`-352` / HTTP 412 会展示「风控校验」提示。
- 数据不落库、不缓存；每次请求都会重新回源取 Cookie。

## 方案与实施记录

完整技术方案、接口契约、风险清单、TDD 阶段与进度见 [`docs/project.md`](./docs/project.md)。接口样本（已脱敏）位于 `tests/fixtures/`。

## License

[MIT](./LICENSE) © 2026 krwu
