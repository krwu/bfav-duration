# 开发约束（Node / Vitest 版）

本文件适用于本仓库内的所有代码、测试、配置和文档变更。后续开发必须遵守以下约束。

## 1. 测试是实现的一部分

- 新增或修改任何方法、函数、类方法或业务逻辑时，必须同步新增或更新自动化测试。
- **不依赖外部接口、文件系统、时钟、随机数或进程环境的纯函数**必须有可靠的单元测试，覆盖：
  - 正常输入与预期输出；
  - 边界值；
  - 空值、异常值或非法输入；
  - 已修复缺陷对应的回归用例。
- 不得以「仅人工运行验证」「代码简单」或「调用方已有测试」为由省略纯函数测试。
- 测试必须确定、可重复、**离线**运行；不得访问真实 B 站或任何外部服务。
- 随机数、时钟、sleep 必须通过参数注入（`rng` / `now` / `sleep`），测试传固定值。

## 2. 外部 API 调用必须使用契约一致的 Mock 验证

- 所有依赖外部 HTTP/API 接口的方法或函数必须有自动化测试。
- 测试中的 Mock 响应必须与实际接口的返回格式一致，包括：
  - 顶层字段和嵌套结构；
  - 字段类型（整数、字符串、数组、`null`）；
  - 成功响应的 `code` / `data` 等包装层；
  - 项目需要处理的失败响应、缺字段、空数组和异常响应。
- Mock 数据应来自 `tests/fixtures/` 中与真实接口结构一致的样本（字段、类型、包装层均需对齐，
  且已脱敏为 fake 值）；不得为方便测试而编造与接口契约不一致的简化结构。
- 每个 API 客户端至少覆盖：
  - 成功响应的解析与字段映射；
  - API 业务错误码（`code != 0`，含 `-352` / `-404`）；
  - HTTP/网络错误；
  - 本项目依赖的边界情形（`data: null`、空 `medias`、缺 `duration`、`page` 字段）。
- Mock 应替换**网络传输边界**（`createBiliClient({ fetchImpl })`），而不是替换正在测试的业务解析与错误处理逻辑。

## 3. 测试执行要求

- 所有测试通过 `npm test`（即 `vitest run`，Node 环境）运行。
- 提交前至少运行受改动影响的测试；涉及共享模块、配置、API 客户端或编排逻辑时，必须运行**完整测试集**。
- 提交前另外运行 `npx tsc --noEmit` 与 `npm run build`，确认类型与构建均通过。
- 测试失败时不得提交「已验证」的实现；应先修复代码或更新正确的测试预期。
- 测试命令、结果和未执行测试的原因必须在最终开发说明中如实记录。

## 4. 阶段性本地 Git 提交

- 完成一个可独立验证的关键步骤后，必须先运行对应测试，再创建一次**本地 Git 提交**；不得推送远程仓库，除非用户明确要求。
- 提交信息使用简洁的 **Conventional Commits** 风格，例如：

```text
chore: scaffold project and TDD conventions
feat(core): duration formatting and summary aggregation
feat(fingerprint): Ubuntu Chrome headers and anonymous device cookies
test(api): cover missing favorite resource responses
docs: usage, TDD commands and deployment notes
```

- 提交前检查工作区，确保不包含凭据、Cookie、数据库、日志、缓存、构建产物（`/dist`、`/node_modules`、
  `/.edgeone`）或其他运行期文件。`.gitignore` 已排除这些内容。
- 若 Git 用户身份未配置，应向用户说明这一阻塞项；**不得未经明确授权自行配置 Git 身份**。
- 不得执行会丢失用户工作区内容的 Git 命令（`git reset --hard`、`git checkout -- .`、强制清理未跟踪文件），除非用户明确要求。

## 5. 完成定义

一个开发任务只有在以下条件满足后才可视为完成：

1. 实现与文档/需求口径一致；
2. 新增或变更的纯函数已有可靠离线单元测试；
3. API 相关逻辑已有契约一致的 Mock 测试；
4. 受影响测试已通过，且完整测试集 `npm test` 全绿；
5. 关键步骤已经创建本地 Git 提交，或已明确记录无法提交的原因；
6. 最终说明包含改动文件、验证命令与结果，以及未验证项（如有）。

## 6. 平台约束速查

EdgeOne 与 ESA 运行时统一为 **Node.js 24.18.0**（`package.json` `engines.node` 与 `edgeone.json` `nodeVersion` 必须一致）；Cloudflare Workers 运行在 `workerd` 的标准 Web API 上。

### EdgeOne Makers

- 前端：Vite SPA（React + TS），构建输出 `dist`，`edgeone.json` 不配 `rewrites`（避免遮蔽 `/api/*`）。
- 后端：`cloud-functions/api/*.js`，**必须带 `.js` 扩展名**，导出 `onRequestGet`；
  Node.js 24 运行时，可用 `Response.json()`、全局 `fetch`。
- **不要**用 Edge Functions（V8、无 Node 内置、禁用 `Response.json()`、CPU 200ms）。
- 无数据库；默认零配置部署（`edgeone makers dev` 无需登录），全局风控熔断支持可选 KV 绑定（`BFAV_RISK_KV`），未配置时自动降级到实例内存。
- 云函数墙钟上限 120s。一次性 `/api/summary` 已移除，只提供 `/api/speed`、`/api/ticket`、`/api/folders`、`/api/media-page`、`/api/part-duration`。`/api/speed` 不校验票据、允许任意 Origin，响应 `cache-control: no-cache`。
- 部署前设置 `PAGES_SOURCE=skills`，CLI 需 ≥ 1.7.0；输出访问 URL 必须保留完整查询串。

### 阿里云 ESA 函数和 Pages

- 配置：根目录 `esa.jsonc`，`assets.directory` 为 `./dist`，`notFoundStrategy` 为 `singlePageApplication`，`edgeFunctionFirst` 为 `["/api/*"]`（避免未知 `/api/*` 被 SPA 兜底为 `index.html` 并缓存）。
- 入口：`esa/index.js` 导出 `fetch(request, context, env)`，Node 24 直接加载 ESM，不打包。
- 只路由 `/api/speed`、`/api/ticket`、`/api/folders`、`/api/media-page`、`/api/part-duration`；`/api/summary` 一律 404。
- 单次执行约 10 秒无响应会 504。入口启用完整上游 bootstrap（`www.bilibili.com` 首页 + `finger/spi` + `GenWebTicket` 并按实例缓存复用）、`retries: 0`、`timeoutMs: 8000`；全局风控熔断支持可选 KV（`BFAV_RISK_KV` 绑定或 `EdgeKV` 命名空间环境变量），未配置时自动降级到实例内存。
- 页面在浏览器里分页拉取并本地聚合；支持零配置部署。

### Cloudflare Workers

- 配置：根目录 `wrangler.jsonc`，`main` 为 `./cloudflare/index.js`，`assets.directory` 为 `./dist`，`assets.binding` 为 `ASSETS`，`not_found_handling` 为 `single-page-application`，`run_worker_first` 为 `["/api/*"]`。
- 入口导出 `fetch(request, env, ctx)`（注意参数顺序与 ESA 不同）；只路由 `/api/speed`、`/api/ticket`、`/api/folders`、`/api/media-page`、`/api/part-duration`，未知 `/api/*` 返回 JSON 404 且**绝不**回退到静态资源，其余请求交给 `env.ASSETS.fetch(request)`。
- 策略：启用完整上游 bootstrap 与实例会话缓存、`retries: 1`（对所有 4xx 与风控码绝对 0 重试）、`timeoutMs: 15000`；全局 10 分钟风控熔断仅保存在实例内存（与 EdgeOne / ESA 无 KV 时一致，不使用 `caches.default` 广播，避免单个数据中心被一次上游风控锁住全部用户）。不需要 `nodejs_compat`，`shared/` 与 `server/` 禁止引入 `node:*` 或模块顶层 I/O（有配置测试守护）。
- 项目保持纯 npm：**不得**把 `wrangler`、`edgeone`、`esa-cli` 等平台专用包写进 `dependencies` / `devDependencies`，一律 `npx` 使用。
- `.wrangler/` 已被 `.gitignore` 排除。

### 访问凭据、风控熔断与限频（三端共用）

- `server/ticket.js` 签发 / 校验 `fav_ticket`（HMAC-SHA256，`HttpOnly; SameSite=Lax; Path=/api`，会话 Cookie，有效期 60 分钟）；`server/rate-limit.js` 实现按「统计次数」的限频（10 分钟 5 次，进行中的单轮统计 `activeRunTtlMs` 为 20 分钟，翻页与多 P 查询不额外计数）。
- `server/risk-breaker.js` 实现 10 分钟全局风控熔断：业务接口返回 HTTP 412/429 或业务码 `-352`/`-412` 时立即熔断并清空匿名会话缓存，返回 HTTP 503（`stage: 'risk-control'`，`上游限频，请10分钟后再尝试`）；bootstrap 阶段（首页、`finger/spi`、`GenWebTicket`）的风控只降级跳过（本地指纹 / 无 `bili_ticket`），不触发熔断。
- 前端通过 `localStorage` 持久化 10 分钟风控锁定与 10 分钟 UID 收藏夹列表缓存；限频与会话状态不引入数据库，`RATE_LIMIT_SECRET` 为可选环境变量，缺省使用内置兜底密钥。
- 时钟、随机数全部通过 `deps.now` / `deps.randomBytes` 注入；测试必须使用 `tests/server/helpers.js` 的确定性辅助，不得依赖真实时间。

### 统计交互与 `/api/part-duration` 契约

- 没有「统计多 P 时长」开关：前端先拉完收藏夹视频列表（`src/collect.ts` 的 `collectMediaList`），**仅当存在多 P 视频时**才逐个拉取分P列表（`collectPartGroups`）并展示分P选择层；用户点击「确认统计」后由纯函数 `src/part-selection.ts` 的 `summarizeSelection` 在本地聚合，确认后不再产生网络请求。
- `GET /api/part-duration?bvid=<bvid>` 返回**完整分P列表**：`{ok:true, bvid, parts:[{index, title, duration}], session}`；`duration` 为 `null` 表示上游时长无效（前端标为「时长无效」，不可勾选）；pagelist 为空数组 / 非数组按 `invalid-pagelist` 返回 502。
- 分P选择、默认全选、分组/单 P 勾选与汇总全部是纯函数（`src/part-selection.ts`），必须有离线单测。
