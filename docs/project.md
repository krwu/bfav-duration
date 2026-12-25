# fav-duration —— B 站收藏夹视频时长统计（技术方案与实施记录）

> 状态：**方案定稿，进入实施**
> **Phase 12 更新**：一次性 `/api/summary`（含 `server/summary-service.js`、`cloud-functions/api/summary.js`、前端 `getSummary`）已**移除**；新增 `GET /api/ticket` 访问凭据与按统计次数限频（`server/ticket.js`、`server/rate-limit.js`）；新增 Cloudflare Workers 适配（`wrangler.jsonc`、`cloudflare/index.js`）。下文 §1–§11 为历史实施记录，凡提到 `/api/summary` / `computeSummary` 处均以本条与 §13 为准。
> **Phase 13 更新**：「统计多 P 时长」开关已**移除**；改为先拉取收藏夹视频列表，**存在多 P 视频时**才展示分P选择层，用户确认后再做最终统计；`/api/part-duration` 返回完整分P列表。详见 §14，凡提到 `allParts` / `config` 步骤处均以 §14 为准。
> 目标平台：Tencent EdgeOne Makers 与阿里云 ESA 函数和 Pages（全栈、移动布局优先 SPA，Node.js 24.18.0）
> 接口契约：见本文 §2；接口样本（已脱敏为 fake 值）见 `tests/fixtures/`
> 平台约束参考：EdgeOne Makers 官方文档与技能包；阿里云 ESA 函数和 Pages 文档

---

## 0. 需求与已锁定决策

### 0.1 功能

1. 初始状态用户提供 `mid`（用户 id）或 `收藏夹 id`；若提供过 `mid`，持久化到 localStorage 并自动填充。
2. `mid` 模式：拉取该用户的公开收藏夹列表供选择；`收藏夹 id` 模式：直接进入统计。
3. 拉取收藏夹视频列表后，**若存在多 P 视频**则展示分P选择层（默认全选），用户确认后再做最终统计；没有多 P 视频时直接出结果（见 §14）。
4. 统计完成显示「视频数量」与「时长（`小时:分:秒`）」。
5. 服务端匿名调用 B 站，但提供完整 Ubuntu Chrome 浏览器指纹与设备指纹；Cookies 使用首次请求 B 站设置的值。

### 0.2 已确认的 8 项决策

| # | 决策 |
|---|---|
| 1 | **Vite SPA(React+TS) + Node.js 24**；静态 `dist` + EdgeOne `cloud-functions/api/*.js` + ESA `esa/index.js` |
| 2 | **Vitest + 严格契约 Mock**（口径见 `AGENTS.md`）+ **git init** + 分阶段 Conventional Commits |
| 3 | **每次回源 `space.bilibili.com/<mid>` 抓 `Set-Cookie` 的 `buvid3`/`b_nut`** + **本地生成 `buvid4`/`_uuid`/`buvid_fp`** 一并发送 |
| 4 | **HTTP/2 伪头交给 fetch/undici 运行时自动生成**；显式补齐全部普通头并单测断言；代码中**不**手写 `:authority` 等 |
| 5 | **`page>1` 判定多 P**；默认只统计 1P → `x/player/pagelist?bvid=` 取 `data[0].duration`；开启「统计多 P」→ 直接用 `medias[].duration` |
| 6 | **浏览器分页**（`/api/media-page` + 可选 `/api/part-duration`）+ **受控并发(5)+抖动**；EdgeOne 仍保留一次性 `/api/summary`（105s deadline） |
| 7 | **聚合 + 明细 + 跳过数**；localStorage 存 `mid` / `mediaId` / `allParts` |
| 8 | 交付到 **代码 + 真实部署**（含本地 dev 预览与线上冒烟） |

### 0.3 实施铁律

- **功能正确性必须由测试确认**，不得仅凭代码/注释判断「已完成」。
- 每个阶段：先写测试跑红 → 实现跑绿 → 重构 → 全量 `npm test` → 本地 Git 提交。
- 所有测试离线、确定性、可重复；**禁止**访问真实 B 站；Mock 打在传输边界。

---

## 1. 总体架构

```
浏览器(移动优先 SPA)
   /                    静态: dist/index.html + assets
   /api/folders         Node.js 24 入口（EdgeOne onRequestGet / ESA fetch）
   /api/media-page          └─► 一页收藏夹列表
   /api/part-duration       └─► 一条 pagelist
   （浏览器 flattenMedias + buildSummary）
EdgeOne 另保留 /api/summary 一次性编排（105s deadline）
```

**选型理由**：纯 SPA 无需 SSR，Vite 构建到 `dist` 无需平台适配器。两端都是 Node.js 24（`fetch` / `Response.json()`）。ESA 单次执行的上游 `fetch` 次数有限，页面把统计拆成短请求；EdgeOne 云函数仍提供一次性 `/api/summary`。前后端同源，无需 CORS。`edgeone.json` 不配 `rewrites`；ESA 用 `notFoundStrategy: singlePageApplication` 只接管导航请求。

### 1.1 目录结构

```
fav-duration/
├── AGENTS.md                    # Node/Vitest 版 TDD 约定
├── README.md                    # 用法 / 测试 / 部署说明
├── package.json                 # type: module；engines.node 24.18.0
├── vite.config.ts               # base: process.env.EDGEONE_PREVIEW_ASSET_PREFIX
├── tsconfig.json                # allowJs: true（复用 shared/*.js）
├── vitest.config.ts
├── edgeone.json                 # buildCommand / outputDirectory / nodeVersion 24.18.0
├── esa.jsonc                    # ESA Pages：dist + SPA + entry ./esa/index.js
├── esa/index.js                 # Node 24 fetch 路由（短 API）
├── .gitignore                   # node_modules/ dist/ .edgeone/ coverage/ .env
├── index.html                   # 最后写（技能包要求）
├── src/                         # 前端 TS/TSX
│   ├── main.tsx  App.tsx  styles.css
│   ├── reducer.ts               # 纯状态机（可离线单测）
│   ├── api.ts                   # /api/* 封装 + 错误归一化
│   ├── collect-summary.ts       # 浏览器分页编排
│   ├── storage.ts               # localStorage（可注入 store，try/catch 降级）
│   └── format.ts                # 前端展示层格式化
├── shared/                      # 前后端共用，ESM .js + JSDoc（无 Node/浏览器 API）
│   ├── duration.js              # formatHMS / sumSeconds
│   ├── summary.js               # resolveDuration / buildSummary
│   ├── fingerprint.js           # UA / buildApiHeaders / buildNavHeaders / genUuid / genBuvidFp / buildCookie
│   ├── bili-query.js            # x-bili-* / web_location 查询串
│   ├── session.js               # 匿名 Cookie ↔ x-fav-session
│   └── types.js                 # JSDoc typedef
├── server/                      # 后端逻辑，ESM .js（可独立 Vitest）
│   ├── bili-client.js           # bootstrap / fetchFolders / fetchMediaPage / fetchFirstPartDuration
│   ├── summary-service.js       # 一次性分页编排 + 并发池 + deadline + 汇总
│   ├── handlers.js              # folders / summary / media-page / part-duration
│   └── concurrency.js           # mapWithConcurrency（纯函数，注入 sleep）
├── cloud-functions/
│   └── api/
│       ├── folders.js           # 薄壳: onRequestGet → handleFolders
│       ├── summary.js           # 薄壳: onRequestGet → handleSummary
│       ├── media-page.js        # 薄壳: onRequestGet → handleMediaPage
│       └── part-duration.js     # 薄壳: onRequestGet → handlePartDuration
├── tests/
│   ├── fixtures/                # 逐字段照抄 docs 真实样本并脱敏
│   │   ├── init-set-cookie.json
│   │   ├── folders.json
│   │   ├── resource-list-p1.json
│   │   └── pagelist.json
│   ├── config.test.ts           # 结构契约
│   ├── shared/*.test.ts
│   ├── server/*.test.js
│   └── client/*.test.ts
└── scripts/
    └── sync-server.mjs          # R1 兜底：把 shared/ + server/ 复制进 cloud-functions/lib/
```

> `shared/` 与 `server/` 用 **ESM `.js` + JSDoc**，而非 `.ts`：Vitest、Vite(`allowJs`)、Node 云函数三方都能直接 import，不需要为云函数做 TS 转译。

### 1.2 运行时与配置

| 项 | 值 |
|---|---|
| `package.json` | `type: module`；`engines.node: 24.18.0`；`dev: vite --host 0.0.0.0`；`build: tsc --noEmit && vite build`；`test: vitest run` |
| 依赖 | 前端 `react`/`react-dom`；devDeps `vite`/`@vitejs/plugin-react`/`typescript`/`vitest`/`@types/*`。**云函数零 npm 依赖**（只用全局 `fetch`/`Response`/`URLSearchParams`） |
| `edgeone.json` | `{"buildCommand":"npm run build","outputDirectory":"dist","devCommand":"npm run dev","nodeVersion":"24.18.0"}` |
| `esa.jsonc` | `entry: ./esa/index.js`，`assets.directory: ./dist`，`notFoundStrategy: singlePageApplication` |
| `vite.config.ts` | `base: process.env.EDGEONE_PREVIEW_ASSET_PREFIX`（未定义时 Vite 视为 `/`，部署无需特例） |
| `.gitignore` | `node_modules/ dist/ .edgeone/ coverage/ .env .DS_Store`（`.edgeone/` 可能含 `--local` 凭据，必须排除） |
| `.env.example` | **不需要**——本应用不使用 AI Gateway |

---

## 2. B 站接口契约与指纹规范

### 2.1 请求头（`shared/fingerprint.js`）

| Header | 值 |
|---|---|
| `user-agent` | `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.8103.79 Safari/537.36`（需求给定，逐字符断言） |
| `sec-ch-ua` | `"Chromium";v="157", "Google Chrome";v="157", "Not_A Brand";v="99"`（主版本与 UA 的 157 一致） |
| `sec-ch-ua-mobile` | `?0` |
| `sec-ch-ua-platform` | `"Linux"`（**不是 Windows**） |
| `sec-fetch-dest/mode/site` | `empty` / `cors` / `same-site` |
| `accept` / `accept-language` | `*/*` / `zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7` |
| `priority` / `dnt` | `u=1, i` / `1` |
| `origin` | `https://space.bilibili.com`（接口一、三）；pagelist 用 `https://www.bilibili.com` |
| `referer` | 接口一：`https://space.bilibili.com/<mid>/favlist?ftype=create`；接口三：`.../favlist?fid=<info.fid>&ftype=create`；pagelist：`https://www.bilibili.com/video/<bvid>/`；无 mid 时降级 `https://space.bilibili.com/` |
| `cookie` | 见下 |

**Cookie 构造**（`buildCookie(harvested, generated, now)`）：

- 回源 `Set-Cookie` 采集：`buvid3`、`b_nut`（`response.headers.getSetCookie()`，回退 `get('set-cookie')` 拆分）
- 本地生成：`buvid4 = <UUID><7位HEX>infoc`、`_uuid` 同格式、`buvid_fp = 32位小写HEX`
- `b_nut` 缺失时用注入的 `now = floor(Date.now()/1000)`
- 顺序固定 `buvid3; b_nut; buvid4; _uuid; buvid_fp`
- **安全回归断言**：绝不含 `SESSDATA`/`bili_jct`/`DedeUserID`/`DedeUserID__ckMd5`/`bili_ticket`/`sid`/`b_lsid`
- **确定性**：`genUuid(rng)`、`genBuvidFp(rng)`、`buildCookie(..., now)` 全部注入 `rng`/`now`

**:authority / :method / :path / :scheme**：由 `fetch`(undici) 的 HTTP/2 层自动生成。单测**显式断言生成的 header 对象里不含任何以 `:` 开头的键**，防止误当成普通头写入。

### 2.2 四个请求

| # | 用途 | 方法与 URL |
|---|---|---|
| 0 | 初始化取 Cookie | `GET https://space.bilibili.com/<mid>`（仅有收藏夹 id 时用 `https://space.bilibili.com/`）。**只读 header，不解析 body**——docs 样本返回验证码页，但 `Set-Cookie` 已设置。**容忍非 2xx（412/验证码/403），单次短超时(6s)；彻底失败时降级为本地生成指纹，不阻断流程**（见 §12） |
| 1 | 收藏夹列表 | `GET https://api.bilibili.com/x/v3/fav/folder/created/list-all?up_mid=<mid>&web_location=333.1387&x-bili-locale-json=…&x-bili-device-req-json=…` |
| 2 | 收藏夹视频列表 | `GET https://api.bilibili.com/x/v3/fav/resource/list?media_id=<id>&pn=<n>&ps=36&keyword=&order=mtime&type=0&tid=0&platform=web&web_location=333.1387&x-bili-locale-json=…&x-bili-device-req-json=…` |
| 3 | 分P列表 | `GET https://api.bilibili.com/x/player/pagelist?bvid=<bvid>`（仅当收藏夹中存在 `page>1` 的视频时逐个调用） |

`x-bili-locale-json` 与 `x-bili-device-req-json` 按 docs 原样 URL 编码，单测断言**解码后 JSON 深相等**：

```json
{"c_locale":{"language":"zh","script":"Hans"},"always_translate":false}
{"platform":"web","device":"pc","spmid":"333.1387","mobi_app":"web_cn"}
```

### 2.3 响应字段映射与错误码

| 接口 | 采用字段 |
|---|---|
| 接口一 | `data.count`、`data.list[].{id, fid, mid, title, media_count}` → `folders: [{mediaId: id, fid, title, mediaCount}]`。注意 **`id` 才是 `media_id`**，`fid` 只用于 Referer |
| 接口二 | `data.info.{id, fid, mid, title, media_count}`、`data.medias[]`、`data.has_more`；每条 `{id(aid), bvid, title, cover, page, duration, upper, attr, ugc.first_cid, fav_time}` |
| 接口三 | `data[]` 的每一项 → `{index: page, title: part, duration}`；`duration` 非正数 / 非数字时置 `null`（前端标为「时长无效」，不可勾选）；`data` 为空数组或非数组 → `invalid-pagelist` |

**兼容与口径**：

- 正文写 `pages`、样本是 `page` → 读取 `media.page ?? media.pages ?? 1`，fixtures 断言真实字段名为 `page`
- `medias[].duration` 对多 P 是**各 P 之和**；单 P 即该视频时长 → 单 P 直接用列表 `duration`，多 P 用 pagelist 中**用户勾选分P之和**（见 §14）
- `duration <= 0` / 缺失 / pagelist 失败 → 标记 `skipped`（不硬失败）

**错误码处理**：`code != 0`（`-352`/`-412` 风控、`-404`/`62002` 失效、私密夹/不存在）→ 结构化上游错误；HTTP 412 / 非 2xx → 上游错误；fetch 抛错/超时 → 重试 2 次指数退避后仍失败 → 上游错误。

---

## 3. 服务端设计

### 3.1 模块划分与依赖注入

- `server/bili-client.js`：唯一网络出口。导出 `createBiliClient({ fetchImpl = fetch, now, rng })`，把所有 HTTP 调用收拢到传输边界。**测试只替换 `fetchImpl`，不替换解析/错误处理逻辑**。
- `server/summary-service.js`：`computeSummary(input, deps)`，`deps` 注入 `client` / `now` / `sleep` / `config`，全程离线可测。
- `server/handlers.js`：`handleFolders(request, deps)` / `handleSummary(request, deps)`，返回标准 `Response`。
- `cloud-functions/api/folders.js` / `summary.js`：**薄壳**，仅 `onRequestGet(ctx) → handleXxx(ctx.request)`。

### 3.2 关键纯函数（全部必须有离线单测）

| 函数 | 职责 |
|---|---|
| `formatHMS(sec)` | `小时:分:秒`，三段均补零到至少两位、小时可 >24（`02:04:07`、`25:01:01`）；非法输入抛 `RangeError` |
| `sumSeconds(values)` | 跳过非有限值/负值 |
| `parseSetCookie(headers)` | 从 `getSetCookie()` 数组或合并串提取 `name=value`，忽略 Path/Domain/Expires |
| `genUuid(rng)` / `genBuvidFp(rng)` | 确定性生成设备指纹 |
| `buildCookie(...)` | 合并采集值 + 本地生成值，剥离身份字段 |
| `buildApiHeaders(...)` / `buildNavHeaders(...)` | 完整头集合，Referer 随 mid/fid/bvid 变化 |
| `biliQuery(params)` | 构造含 `web_location` 与两个 `x-bili-*-json` 的查询串 |
| `parseMidInput(value)` | 纯数字 mid 或 `space.bilibili.com/<mid>` 个人空间链接 → mid；其余 → null |
| `parseMediaIdInput(value)` | 纯数字 / 带 `?fid=` 的收藏夹链接 / `/ml<id>` medialist 链接 → `{mediaId, mid}`；其余 → null。favlist 链接的 `fid` 按用户输入口径**直接作为 mediaId**，不做 folders 映射 |
| `resolveSubmission(raw, mode)` | 第一屏提交决策：产出可持久化的纯数字 `normalized`；favId 模式下透传链接中的 mid；各模式只认自己的链接类型 |
| `resolveDuration(media, {allParts, p1Duration})` | 纯决策：`{seconds, source:'list'|'pagelist'|'skipped', reason}` |
| `buildSummary(pages, enriched, opts)` | 纯聚合：`{videoCount, countedCount, skipped[], totalSeconds, durationText, items[], partial, warnings[]}` |
| `mapWithConcurrency(items, limit, fn, sleep)` | 并发池，断言 in-flight ≤ limit |
| `parseInput(searchParams)` | `mid`/`mediaId` 正整数校验、`allParts` 解析（`1/true` 开，其余关） |

### 3.3 编排流程（`computeSummary`）

```
1. bootstrap(mid?)                      → {buvid3, b_nut} → buildCookie + 本地指纹
2. pages = []
   for pn = 1..MAX_PAGES:
       page = fetchMediaPage(mediaId, pn, cookie)
       pages.push(page)
       if (!page.has_more) break
       若累计 medias > MAX_MEDIAS 或 now()-start > DEADLINE → partial=true 并 break
3. medias = 去重(aid) 后的全部条目
4. 若 allParts=false:
       targets = medias.filter(m => m.page > 1)
       p1 = await mapWithConcurrency(targets, CONCURRENCY, m => fetchFirstPartDuration(m.bvid), jitter)
   else: 不发起任何 pagelist（单测断言调用次数 = 0）
5. enriched = medias.map(m => resolveDuration(m, {allParts, p1Duration: p1.get(m.bvid)}))
6. return buildSummary(pages, enriched, {partial, deadlineHit})
```

### 3.4 常量

| 常量 | 值 | 理由 |
|---|---|---|
| `PS` | `36` | docs 给定 |
| `MAX_PAGES` | `60` | 防 `has_more` 异常死循环 |
| `MAX_MEDIAS` | `2000` | 兜底上限 |
| `CONCURRENCY` | `5` | 防风控 |
| `JITTER_MS` | `80~200` | 防风控 |
| `DEADLINE_MS` | `105_000` | 云函数墙钟 120s，留 15s 收尾 |
| `UPSTREAM_TIMEOUT_MS` | `15000` | 单次 B 站 API 请求（跨区域出海需要余量）；bootstrap 单独用 6s |
| `RETRY` | `2` 次指数退避 | 网络抖动 |

### 3.5 错误与响应约定

| 场景 | HTTP | Body |
|---|---|---|
| 参数非法（mid/mediaId 非正整数） | `400` | `{ok:false, error:{stage:'input', message:'…'}}` |
| 上游 B 站错误 / 网络失败 | `502` | `{ok:false, error:{stage:'bootstrap'|'folders'|'media'|'pagelist', code, message}}` |
| 成功 | `200` | `{ok:true, ...}` |
| deadline 触发 | `200` | `ok:true` + `partial:true` + `warnings:['已统计前 N 条，建议缩小范围']` |

所有响应带 `content-type: application/json` 与 `cache-control: no-store`。**使用 `Response.json()`**（Cloud Functions 支持；Edge Functions 禁用）。

### 3.6 黄金端到端用例（来自 docs 样本）

docs 的 `resource/list` 样本：29 条、`media_count=29`、全部 `page:1`、`has_more=false`，Σ`duration` = **7447 秒**。

> 期望：`allParts=0` → `videoCount=29`、`countedCount=29`、`skipped=0`、`pagelist` 调用 **0 次**、`durationText = "02:04:07"`（7447 = 2×3600 + 4×60 + 7）。
> 这条用例同时验证：分页终止、多 P 分支不触发、求和、格式化。作为 `tests/server/summary-golden.test.js` 的离线断言基线。

---

## 4. 前端设计（移动优先）

**纯状态机 `src/reducer.ts`**（抽出来才能离线单测）：

```
idle ─(选择输入模式: mid | favId)─► input
input ─(SUBMIT_MID)─► loadingFolders ─► selectFolder ─(SELECT_FOLDER)─► loading
input ─(SUBMIT_FAVID)─────────────────────────────────────────────────► loading
loading ─(MEDIA_LIST_OK)─► 无多P: result ｜ 有多P: loading(分P) ─(PARTS_READY)─► selectParts
selectParts ─(TOGGLE_PART / SET_GROUP_SELECTION / SET_ALL_SELECTION)─► selectParts
selectParts ─(确认统计 → SUMMARY_OK)─► result ─(BACK_TO_SELECTION)─► selectParts
loading ─(SUMMARY_FAIL)─► error ─(重试 / 重新输入)
```

- **Step 1**：分段控件「按 mid」/「按收藏夹 id」+ 输入框；`mid` 从 localStorage 自动填充。两种输入都支持粘贴**纯数字 id** 或 **B 站链接**（`src/input.ts` 的 `resolveSubmission` 统一解析并归一化）：
  - mid：`space.bilibili.com/<mid>` 个人空间链接，取路径首段为 mid。
  - favId：`.../favlist?fid=<id>` 取 `fid` 为 mediaId 并透传路径里的 mid；`.../medialist/detail/ml<id>` 取 `ml` 后数字为 mediaId。各模式只认自己的链接类型，粘错类型给针对性提示。
  - 提交后输入框归一化为纯数字，localStorage 只存数字；服务端 API 契约不变。
  `mid` 模式先调 `/api/folders?mid=` 列出公开收藏夹（卡片：标题 + `media_count`）；`favId` 模式直接开始拉取视频列表。
- **Step 2（仅存在多 P 视频时）**：分P选择层——每个多 P 视频一组（组级复选框 + 逐 P 复选框）、「全选 / 全不选」、实时汇总「已选 x / y 个分P，合计 H:M:S」，默认全选；点击「确认统计」后才做最终统计。
- **Loading**：进度文案（读取列表 / 查询分P）+ 禁用按钮。
- **Result**：收藏夹标题 → 两张大卡片「视频数量」「总时长 `H:M:S`」→ 明细列表（标题 / bvid / 分 P 数 / 采用时长 / 标签 `全片时长`·`已选分P`·`已跳过`）→ 跳过数与告警 → 「重新选择分P」（仅多 P 收藏夹）「重新统计」「更换收藏夹」。
- **Error**：友好文案（风控、私密夹、网络）+ 重试。
- **CSS**：`viewport` meta、`max-width:480px` 居中容器、≥44px 点击区、底部 sticky 操作条、`safe-area-inset`、系统字体。
- **localStorage**（`src/storage.ts`，可注入 store + try/catch）：`favdur.mid`、`favdur.mediaId`（+ 风控锁定与收藏夹列表缓存）；读取时校验类型。
- **`src/api.ts`**：`getFolders(mid)` / `getMediaPage(...)` / `getPartList(...)`，统一把 `502`/网络错误归一成可展示消息。
- `index.html` **最后写**，Vite 的 `base` 负责预览前缀。

---

## 5. 部署方案

```bash
export PAGES_SOURCE=skills
npm install -g edgeone@latest        # 必须 ≥ 1.7.0，先 edgeone -v 验证
edgeone whoami --json                # true=已登录 / false=未登录 / null=验证失败
```

- **本地预览**：`edgeone makers dev` → `http://127.0.0.1:8088/`（需登录）。非交互环境用以下等价验证：
  1. `edgeone makers build` 生成 `.edgeone/cloud-functions/api-node/index.mjs`，运行后对真实 B 站接口做端到端冒烟；
  2. `npm run preview` 对静态产物做 HTTP 冒烟。
- **部署**：`edgeone makers deploy --json`（已登录）或 `edgeone makers deploy --anonymous --json`（免登录，60 分钟有效 + 认领链接）。本轮实际用用户提供的 API Token（`EDGEONE_PAGES_API_TOKEN` + `EDGEONE_PAGES_API_REGION=china`）执行 `edgeone makers deploy -n fav-duration --json`。
- **URL 铁律**：输出必须包含完整 `?eo_token=…&eo_time=…`，**任何位置都不得截断**；放在回复顶部并 pin 到预览面板。
- **线上冒烟**：
  ```bash
  curl '<完整URL>/api/folders?mid=100000001'
  curl '<完整URL>/api/summary?mediaId=900000001&allParts=0'   # 期望 29 / 02:04:07
  curl '<完整URL>/api/summary?mediaId=900000001&allParts=1'   # 对照
  ```
  再用移动端浏览器走完整流程。
- **README** 记录：用法、`npm test`、`npm run build`、dev/deploy 命令、已知口径。

> ✅ **R1 风险已排除**：`edgeone makers build` 产物 `.edgeone/cloud-functions/api-node/index.mjs`（约 4400 行）把 `server/` + `shared/` 全部内联，包含 `Chrome/157.0.8103.79`、`computeSummary`、`fetchAllMediaPages`、`x/player/pagelist` 等标记；`config.json` 生成 `^/api/folders$`、`^/api/summary$` 两条路由。直接运行该产物并对真实 B 站接口冒烟全部 200。因此**不需要** `scripts/sync-server.mjs` 兜底。

---

## 6. TDD 实施步骤（8 个阶段）

> 前置：`git init`（已授权）；先检查 `git config user.name/email`，**若未配置则停下请用户设置，不擅自写入**。提交信息用 Conventional Commits；提交前检查工作区不含凭据、`dist/`、`.edgeone/`、日志。

| Phase | 内容 | 测试先行 | 提交 |
|---|---|---|---|
| 0 | 骨架与 TDD 约定：`AGENTS.md`、各配置、`.gitignore` | `tests/config.test.ts` 结构契约 | `chore: scaffold project and TDD conventions` |
| 1 | 纯函数：时长与汇总 | `duration.test.ts`、`summary.test.ts` | `feat(core): duration formatting and summary aggregation` |
| 2 | 指纹 / 请求头 / Cookie | `fingerprint.test.ts`、`bili-query.test.ts` | `feat(fingerprint): Ubuntu Chrome headers and anonymous device cookies` |
| 3 | B 站 API 客户端（契约一致 Mock） | `tests/fixtures/*` + `bili-client.test.js` | `feat(bili): anonymous API client with contract mocks` |
| 4 | 统计编排 | `concurrency.test.js`、`summary-service.test.js`、`summary-golden.test.js` | `feat(summary): full pagination and controlled-concurrency P1 resolution` |
| 5 | 云函数 HTTP 入口 | `handlers.test.js` | `feat(api): /api/folders and /api/summary cloud functions` |
| 6 | 前端 | `storage.test.ts`、`api-client.test.ts`、`reducer.test.ts` | `feat(ui): mobile-first SPA with persisted inputs and result details` |
| 7 | 本地 dev 联调 | 浏览器走完整流程 + `/api/*` 返回 JSON 验证 | — |
| 8 | 构建与真实部署 | 线上 curl 冒烟 + 移动端全流程 | `docs: usage, TDD commands and deployment notes` |

每阶段：**红 → 绿 → 重构 → 全量 `npm test` → 本地提交**。

---

## 7. 测试矩阵

| 测试文件 | 类型 | 覆盖要点 |
|---|---|---|
| `tests/config.test.ts` | 结构契约 | 构建配置、`.js` 扩展名、`onRequestGet` 导出 |
| `tests/shared/duration.test.ts` | 纯函数 | 格式化、求和、边界、非法输入 |
| `tests/shared/summary.test.ts` | 纯函数 | 时长决策、聚合、跳过、明细 |
| `tests/shared/fingerprint.test.ts` | 纯函数 | UA/头集合/伪头回归/Cookie/确定性 RNG |
| `tests/shared/bili-query.test.ts` | 纯函数 | `x-bili-*-json` 编码 |
| `tests/server/concurrency.test.js` | 纯函数 | 并发上限、失败不中断 |
| `tests/server/bili-client.test.js` | 契约 Mock | 4 个接口的解析/错误码/网络错误/重试/分页 |
| `tests/server/summary-service.test.js` | 编排 | 分页/并发/异常/deadline |
| `tests/server/summary-golden.test.js` | 黄金基线 | docs 样本 → `29 / 02:04:07` |
| `tests/server/handlers.test.js` | HTTP 入口 | 校验、状态码、错误映射 |
| `tests/client/storage.test.ts` | 纯函数 | localStorage 降级与默认值 |
| `tests/client/api-client.test.ts` | Mock | 错误归一化 |
| `tests/client/reducer.test.ts` | 纯函数 | 状态机全转换 |

**纪律**：全部离线、确定性、可重复；**绝不**访问真实 B 站；Mock 响应取自 `tests/fixtures/` 中脱敏的 docs 真实样本；Mock 打在 `fetchImpl` 传输边界。

---

## 8. 风险与缓解

| 风险 | 影响 | 缓解 |
|---|---|---|
| 云函数跨目录 import 未被独立打包 | `/api/*` 404/HTML | R1：dev + 部署双重验证；`scripts/sync-server.mjs` 兜底 |
| 函数文件无 `.js` 扩展名 | 静默回退 `index.html` | `tests/config.test.ts` 结构契约断言 |
| 误用 Edge Functions | `Response.json()` 不可用、200ms CPU | 明确用 Cloud Functions(Node.js 24)，代码注释锁定 |
| 120s 墙钟超时 | 大夹统计中断 | `DEADLINE_MS=105s` + `partial:true` + warning |
| B 站风控 `-352` / HTTP 412 | 采集中断 | 并发 5 + 80~200ms 抖动 + 2 次指数退避 + 友好提示 |
| `page` vs `pages` 字段名 | 多 P 漏判 | 兼容 `page ?? pages ?? 1`，fixtures 断言真实字段 |
| `duration` 多 P 语义误解 | 时长翻倍 | `allParts=true` 直接用 `duration`；`false` 且多 P 才覆盖 P1 |
| **线上初始化请求被风控/拦截** | 两个 API 全部 502「无法初始化 B 站会话」 | 见 §12：容忍非 2xx、单次短超时、失败降级本地指纹、上游错误透出与日志 |
| 随机性破坏测试确定性 | 测试 flaky | 所有 `rng`/`now`/`sleep` 注入 |
| `rewrites` 遮蔽 `/api/*` | API 失效 | 本项目无客户端路由，**不配 rewrites** |
| 部署 URL 被截断 → 401 | 无法访问 | 完整输出 `?eo_token=…` |
| Git 身份未配置 | 无法提交 | 停下请用户配置，不擅自 `git config` |
| `--local` 凭据入库 | 泄密 | `.gitignore` 排除 `.edgeone/`；提交前逐项检查 |

---

## 9. 完成定义（见 `AGENTS.md` 第 5 节）

1. 实现与需求口径一致（含 8 项锁定决策）
2. 所有新增/变更纯函数有可靠离线单测（正常 / 边界 / 非法 / 回归）
3. API 相关逻辑有契约一致 Mock 测试（成功 / 业务错误码 / 网络错误 / 缺字段 / 空数组 / 边界）
4. `npm test` 全绿，命令与结果如实记录
5. 每个可独立验证阶段已创建本地 Git 提交，或记录无法提交的原因
6. 最终说明包含改动文件、验证命令与结果、未验证项
7. 真实部署成功；本地构建产物对真实 B 站接口端到端冒烟 `29 / 02:04:07` 通过（`edgeone makers dev` 因非交互环境认证限制改用等价验证，线上预览域名需浏览器打开）

---

## 10. 采用的默认口径（如与预期不符请指出）

1. `H:M:S`：**三段均补零到至少两位**（用户确认），小时允许 >24（如 `25:01:01`）→ `02:04:07`。
2. 「视频数量」= `medias.length`（收藏夹内全部条目），另给 `countedCount` 与 `skipped`；跳过的仍计入数量。
3. 查询参数：`allParts=1` 开、`0`/缺省 关；`mid` 对 `/api/summary` 为可选透传。
4. 无 mid 时初始化 URL 用 `https://space.bilibili.com/`。
5. 前端测试用 pure reducer/logic + dev 手动 UI 验收；不引入 jsdom。
6. 部署方式：**用户确认提供 EdgeOne Pages API Token**（写入 `/tmp/opencode/edgeone-token`，600 权限），region `china`，项目名 `fav-duration`；不采用免登录部署。

---

## 11. 线上故障复盘与修复（Phase 8.5）

**现象**：部署后浏览器端无论输入 mid 还是收藏夹 id，均显示「无法初始化 B 站会话，请稍后重试」。用户提供 EdgeOne Makers 日志：

```
Makers request path: https://fav-duration-vaal97es.edgeone.cool/api/folders?mid=28802351 |statusCode=502|
Makers request path: https://fav-duration-vaal97es.edgeone.cool/api/summary?mediaId=85420451&allParts=0 |statusCode=502|
```

**定位**：该文案只由 `normalizeError` 的 `stage === 'bootstrap'` 分支产生，即**首次回源 `space.bilibili.com`** 抛错。本地运行**同一份构建产物**对真实 B 站接口全部 200，故差异来自线上运行时：

- 项目部署在 **global（海外）区域**（`--area` 仅支持 `global`/`overseas`，无法切到中国节点）；B 站对中国站点海外机房 IP 常返回 **HTTP 412 / 验证码页**。
- 旧实现把初始化请求的任何非 2xx 当成致命错误（`transport` 的 `!response.ok`），并重试 3 次后抛 `BiliApiError('bootstrap', ...)` → 502。而文档里初始化请求本来就返回验证码页，它唯一的用途只是拿 `Set-Cookie`。

**修复（TDD，测试先行跑红 → 实现跑绿）**：

1. `bootstrap` 用 `requireOk: false`：412/403/验证码页只要能拿到响应头就解析 `Set-Cookie`。
2. `bootstrap` 改为**单次、6s 短超时**（`attempts: 1`），彻底失败时 `catch` 降级为**本地生成的匿名设备指纹** Cookie（`buvid3`/`buvid4`/`_uuid`/`buvid_fp`），不阻断后续 API 调用。需求中「Cookies 使用首次请求 B 站设置的值」仍是主路径，降级仅为容错。
3. 业务 API 超时由 8s 提到 **15s**（跨区域余量），重试策略不变（仅网络/HTTP 错误重试，业务 `code != 0` 不重试）。
4. 前端 `normalizeError` 对 bootstrap **透出上游原始 message**（原来被硬编码文案吞掉）；服务端 `upstreamResponse` 增加**不含凭据**的 `console.error` 诊断日志。
5. 新增/更新 6 项回归测试：412 仍取到 Cookie、403 降级本地指纹、网络失败降级且只尝试 1 次、日志安全、业务 API 的 412 仍致命、超时常量、bootstrap 错误透出。

**验证**：`npm test` 250/250 全绿、`tsc --noEmit`、`npm run build`、`edgeone makers build` 均通过；重新生成本地产物对真实 B 站回归 `29 / 02:04:07`、folders 200；重新部署 `deploymentId=dpj8uzvjthgf`。

**线上验证**：重新部署 `deploymentId=dpj8uzvjthgf` 后，浏览器端成功拉取收藏夹，故障消除。初始化页被拦时降级为本地生成的匿名设备指纹后，`api.bilibili.com` 仍可正常访问。

---

## 11.5 CI/CD 部署策略

- **生产环境**：EdgeOne Makers 关联 Gitee 仓库，由 `release` 分支自动部署。
- **预览环境**：EdgeOne 原生预览自动部署关闭；由部署钩子（Webhook，指定 `main` 分支）触发。
- **Gitee 流水线**：仅 `main` 分支触发，包含两个独立 step：
  1. `ci`（`build@nodejs`，Node `24.22.1`）：`npm config set cache ~/.npm`、`npm ci`、`npm test`。
  2. `trigger_preview_deploy`（`build@nodejs`）：`curl -fsS -X POST "${EDGEONE_WEBHOOK_URL}"`。独立于 CI，不依赖 npm 依赖或构建产物。
- **凭据**：Webhook 完整 URL 存于 Gitee Go 密文通用变量 `EDGEONE_WEBHOOK_URL`，经 `ref_variable` 注入；流水线仅引用变量，不回显 URL。
- **环境归属**：部署钩子不指定环境，未分配环境的分支归入预览环境。

---

## 12. 实施进度

> 注：为满足脱敏要求，提交历史已整体覆盖为**单个干净根提交**。下表中的阶段与结果保留作实施记录，
> 其中列出的 hash 为覆盖前的旧提交标识，已不在当前仓库中。

| Phase | 状态 | 测试结果 | 提交 |
|---|---|---|---|
| 0 | ✅ 完成 | `npm test` 5/5；`tsc --noEmit` 通过 | `ad76417` |
| 1 | ✅ 完成 | `npm test` 52/52；`tsc --noEmit` 通过 | `d210e9a` |
| 2 | ✅ 完成 | `npm test` 87/87；`tsc --noEmit` 通过 | `95a0368` |
| 3 | ✅ 完成 | `npm test` 116/116；`tsc --noEmit` 通过 | `d950fab` |
| 4 | ✅ 完成 | `npm test` 141/141；黄金用例 `29 / 2:04:07` 通过（当时口径） | `81faa49` |
| 5 | ✅ 完成 | `npm test` 180/180；`tsc --noEmit` 通过 | `810683e` |
| 6 | ✅ 完成 | `npm test` 244/244；`tsc --noEmit`、`npm run build` 通过 | `970e332` |
| 6.5 | ✅ 完成 | 用户确认「时长补零到两位」：`npm test` 245/245；重新构建后真实接口验证 `02:04:07` / `01:06:27` / `34:39:02` | `f47847a` |
| 7 | ✅ 完成 | `edgeone makers dev` 被 CLI 认证硬阻断；改用 `makers build` 产物本地运行 + 真实 B 站端到端冒烟；R1 已排除；静态侧 Vite preview HTTP 200 | — |
| 8 | ✅ 完成 | `edgeone makers deploy -n fav-duration --json` → `status:success`，projectId `makers-14iavqobssgp`；`npm test` 245/245、`npm run build` 通过 | — |
| 8.5 | ✅ 完成 | 线上 bootstrap 502 故障修复（§11）：`npm test` 250/250、`tsc --noEmit`、`npm run build`、`makers build` 通过；本地真实 B 站回归 `02:04:07`；重新部署 `deploymentId=dpj8uzvjthgf`，**浏览器端已确认可拉取收藏夹** | `8ad61b5` |
| 9 | ✅ 完成 | README 一键部署按钮（**Gitee** + 中国站控制台，含手动导入兜底）；`edgeone.json` 补 `installCommand`/`nodeVersion`/`cloudFunctions.maxDuration=120`（修平台默认 30s 超时）；新增 12 项契约测试。`npm test` 262/262、`edgeone validate` 无警告、build/`makers build` 通过；重新部署 `deploymentId=dpgr9kiy47r6` | `d3fce17` |
| 10 | ✅ 完成 | 真实仓库地址 `https://gitee.com/krwu/bfav-duration.git` 替换占位符；补充 MIT `LICENSE` + `package.json license`；**重写全部提交**为当前 git 配置身份、默认分支改 `main`；`npm test` 265/265、`edgeone validate` 无警告、build 通过 | `42fa92e` |
| 11 | ✅ 完成 | Gitee Go 流水线：Gitee Go 语法重写、Node 版本 `24.22.1`、npm 缓存、`ref_variable` 注入 token、按分支切换环境（main→preview / release→production / 其它跳过）。`npm test` 368/368、`tsc --noEmit`、`npm run build`、`edgeone validate` 通过 | `8c145ec` |
| 11.5 | ✅ 完成 | CI/CD 部署策略落地（见 §11.5：release 自动部署生产、main webhook 部署预览）。`npm test` 368/368、tsc/build/validate 通过 | — |

> 注：Phase 10 用 `git filter-branch` 重写了全部历史提交的 author/committer（统一为当前配置
> `krwu <12476+krwu@user.noreply.gitee.com>`），旧对象已 `gc --prune=now` 清理。上表 hash 均为重写后的新值。
> 远程 `origin` 的 fetch 为 `https://gitee.com/krwu/bfav-duration.git`、push 为 `git@gitee.com:krwu/bfav-duration.git`（SSH 已认证、免凭据）。**已推送** `main`（14 个提交，公开仓库，Gitee 页面已确认 README / MIT / 分支均正确）；本地未跟踪的 `.agents/` 与 `skills-lock.json` 为原有文件，未纳入版本管理。

**Phase 7 真实 B 站端到端冒烟记录**（运行 `.edgeone/cloud-functions/api-node/index.mjs`，非自动化测试）：

| 请求 | 结果 |
|---|---|
| `/api/folders?mid=100000001` | 200，`示例UP主`(29) / `历史`(3) |
| `/api/summary?mediaId=900000001&allParts=0` | 200，`29` 条 / `02:04:07`，pagelist 0 次 |
| `/api/summary?mediaId=900000001&allParts=1` | 200，`29` 条 / `02:04:07` |
| `/api/summary?mediaId=900000002&allParts=0` | 200，`3` 条 / `01:06:27`，**3 次真实 pagelist** |
| `/api/summary?mediaId=900000002&allParts=1` | 200，`3` 条 / `34:39:02`，pagelist 0 次 |
| `mediaId=abc` / 缺参 / `mid=abc` | 400 结构化错误 |

**验证状态**：线上浏览器端访问已由用户确认成功（收藏夹列表可拉取）。`curl` 直连预览域名返回 401 `X-EOP-MSG: wrong token` 属技能包已记录的预期行为（网关需要浏览器校验 `eo_token`），非应用故障。功能正确性由 250 项离线测试 + 上述真实 B 站接口端到端冒烟 + 线上浏览器确认共同确认。


---

## 13. Phase 12：Cloudflare Workers、移除 `/api/summary`、访问凭据与限频

### 13.1 变更

| 项 | 内容 |
|---|---|
| 移除 `/api/summary` | 删除 `cloud-functions/api/summary.js`、`server/summary-service.js`、`handleSummary`、`parseAllParts`、前端 `getSummary`。三端对 `/api/summary` 一律 404。黄金用例（29 条 / `02:04:07`、多 P `02:00:58`）迁移为 `collectSummary` → handlers → `createBiliClient` 的全链路离线测试 |
| Cloudflare Workers | `wrangler.jsonc`（Static Assets + `run_worker_first: ["/api/*"]` + `ASSETS` 绑定）+ `cloudflare/index.js`（`fetch(request, env, ctx)`，`localSessionOnly: true`、`retries: 1`、`timeoutMs: 15000`）。`shared/` 与 `server/` 仅用标准 Web API，无需 `nodejs_compat`；项目不引入任何平台专用 npm 依赖 |
| 访问凭据 | `GET /api/ticket` 写入 `fav_ticket`（HMAC-SHA256 签名，`HttpOnly; SameSite=Lax; Path=/api`，会话 Cookie，有效 30 分钟）；已有有效凭据时直接复用，刷新页面不重置计数 |
| 限频 | **按统计次数**：`/api/media-page?pn=1` 开始一次统计并计 1 次，10 分钟内最多 5 次；`pn>1` 与 `/api/part-duration` 必须有进行中的统计（否则 403），不额外计次。`/api/folders`：10 秒 4 次 / 10 分钟 15 次。同 IP：10 分钟 5 张新凭据、10 次统计，10 秒突发 80 次 |
| 状态存放 | 签名 Cookie + 实例内存，按「时间戳多重集取较大计数」合并；无 KV / 数据库。可选环境变量 `RATE_LIMIT_SECRET` |
| 前端 | `acquireTicket()`，请求带 `credentials: 'same-origin'`，凭据缺失 / 过期（403 `auth`）时自动补领并重试一次，429 不重试；多 P 并发 3、抖动 150~300ms，翻页间隔 100~200ms |

### 13.2 接口矩阵

| 接口 | EdgeOne | ESA | Cloudflare |
|---|---|---|---|
| `/api/ticket` | `cloud-functions/api/ticket.js` | `esa/index.js` | `cloudflare/index.js` |
| `/api/folders` | `cloud-functions/api/folders.js` | `esa/index.js` | `cloudflare/index.js` |
| `/api/media-page` | `cloud-functions/api/media-page.js` | `esa/index.js` | `cloudflare/index.js` |
| `/api/part-duration` | `cloud-functions/api/part-duration.js` | `esa/index.js` | `cloudflare/index.js` |
| `/api/summary` | 已删除 | 404 | 404 |

### 13.3 已知取舍

- 单次统计的多 P 查询上限 500 次；`maxMedias` 为 2000 时极端情况下超出部分的多 P 视频会被标记为「跳过」。
- 限频是尽力而为：清除 Cookie 可重新领取凭据，但同 IP 的领取与统计次数仍有上限；同一 NAT 下的多人共用 IP 额度。
- `server/bili-client.js` 的 `fetchAllMediaPages` 已无生产调用方，仅保留其单元测试。

---

## 14. Phase 13：去掉「统计多 P 时长」开关，改为分P选择后统计

参考 `../scripts/bilibili-medialist-duration.user.js` 的交互：先拉取收藏夹视频列表，**只有存在多 P 视频时**才展示分P选择层，用户勾选确认后再做最终统计。

### 14.1 变更

| 项 | 内容 |
|---|---|
| 移除开关 | 删除 `config` 步骤、「统计多 P 时长」复选框、`TOGGLE_ALL_PARTS`、`state.allParts` 与 `favdur.allParts` 持久化；选择收藏夹 / 提交收藏夹 id 后**直接**开始拉取视频列表 |
| 动态分P选择 | 列表拉完后用 `multiPartMedias(medias)` 判断：没有多 P 视频 → 直接出结果（0 次 pagelist）；有多 P 视频 → 逐个拉取分P列表后进入 `selectParts` 步骤 |
| 选择层 | 每个多 P 视频一组：组级复选框（含半选态）、逐 P 复选框、「全选 / 全不选」、实时汇总「已选 x / y 个分P，合计 H:M:S」；时长无效的分P不可勾选；分P获取失败的视频标注原因且不计入统计 |
| 最终统计 | 用户点击「确认统计」后由纯函数 `summarizeSelection()` 在浏览器本地聚合：单 P 用列表 `duration`，多 P 用**已勾选分P之和**；未勾选任何分P → `skipped`（`reason: 'no-part-selected'`） |
| 默认值 | 所有时长有效的分P**默认全选**（与用户脚本一致） |
| 接口契约 | `GET /api/part-duration?bvid=` 由「只返回第 1P 时长」改为返回**完整分P列表** `{ok:true, bvid, parts:[{index,title,duration}], session}`；`duration` 为 `null` 表示上游时长无效；pagelist 为空数组 / 非数组仍按 `invalid-pagelist` 报 502 |
| 客户端模块 | `src/collect-summary.ts` → `src/collect.ts`：`collectSummary()` 拆成 `collectMediaList()`（分页）与 `collectPartGroups()`（分P，串行 + 抖动 + 长停顿）；新增纯函数模块 `src/part-selection.ts` |
| 结果页 | 多 P 视频展示「已选 n/N P」与所选分P明细；新增「重新选择分P」入口 |

### 14.2 状态机

```
input ─(SUBMIT_MID)─► loadingFolders ─► selectFolder ─(SELECT_FOLDER)─► loading
input ─(SUBMIT_FAVID)─────────────────────────────────────────────────► loading
loading ─(MEDIA_LIST_OK + 无多P)─► result
loading ─(MEDIA_LIST_OK + 有多P)─► loading(parts) ─(PARTS_READY)─► selectParts
selectParts ─(TOGGLE_PART / SET_GROUP_SELECTION / SET_ALL_SELECTION)─► selectParts
selectParts ─(确认统计 → SUMMARY_OK)─► result ─(BACK_TO_SELECTION)─► selectParts
loading ─(SUMMARY_FAIL)─► error ─(重试 / 重新输入)
```

### 14.3 已知取舍

- 分P阶段串行（`concurrency: 1`）并沿用抖动与长停顿，优先避免风控；单次统计的多 P 查询上限仍为 500 次。
- 分P列表在展示选择层之前就已全部拉取，因此「确认统计」不再产生任何网络请求，也不会额外消耗统计次数。
- 旧的 `favdur.allParts` localStorage 键不再读写，遗留值被忽略。
