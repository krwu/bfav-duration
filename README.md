# fav-duration

统计 Bilibili 指定公开收藏夹内视频总时长的移动优先 SPA，支持部署到 **Tencent EdgeOne Makers**、**阿里云 ESA 函数和 Pages** 或 **Cloudflare Workers**。

仓库：<https://gitee.com/krwu/bfav-duration>（克隆：`https://gitee.com/krwu/bfav-duration.git`）· 协议：[MIT](./LICENSE)

## 功能

- **两种查询入口**：
  - 按用户 `mid`：输入数字 UID 或个人空间链接（如 `https://space.bilibili.com/1933424790`），列出该用户的公开收藏夹供选择。
  - 按收藏夹 ID：直接输入数字 ID 或收藏夹链接（如 `https://space.bilibili.com/28802351/favlist?fid=85420451&ftype=create`、`https://www.bilibili.com/medialist/detail/ml3949753793`）开始统计。
- **分P选择后统计**：拉取收藏夹视频列表后，只有**存在多 P 视频**时才会展示分P选择层（默认全选，可按视频或逐 P 勾选，实时显示「已选 x / y 个分P，合计时长」），点击「确认统计」后才做最终统计；没有多 P 视频的收藏夹直接出结果，不产生任何分P查询。
- **自动记忆偏好与本地缓存**：记住上次使用的 `mid` 与收藏夹 ID；按 UID 查询到的公开收藏夹列表在浏览器 `localStorage` 中缓存 10 分钟，相同 UID 10 分钟内直接取本地列表，不重复请求上游。
- **统计结果与明细**：展示视频数量、总时长（`时:分:秒`）、逐条视频明细（多 P 视频列出所选分P）、跳过数量及告警提示。
- **降频与风控熔断保护**：服务端优先通过上游 bootstrap 补齐设备指纹与 `bili_ticket`，前端自动拉长翻页与多 P 查询间隔；bootstrap 阶段（首页 / `finger/spi` / `GenWebTicket`）遇到风控时仅降级为本地指纹继续，不触发熔断；一旦业务接口触发风控（HTTP 412/429 或业务码 `-352`/`-412`），服务端立即停止重试并熔断 10 分钟（提示「上游限频，请10分钟后再尝试」），前端同步锁定 10 分钟避免重复触发。
- **零配置**：默认无需填写 B 站账号 Cookie、Token、KV 或数据库；仅支持读取公开收藏夹。

## 手动部署

三个平台均支持零配置部署（不强制环境变量或 KV / 数据库；可选设置 `RATE_LIMIT_SECRET` 环境变量加固访问限频签名）。

> **全局 10 分钟风控熔断存储说明（可选增强）**：
> - **EdgeOne Makers / 阿里云 ESA**：未配置 KV 时自动降级使用实例内存保存熔断状态；如需在多实例或冷启动间严格共享 10 分钟全局熔断，可绑定各平台免费额度的 KV（见下文对应章节）。
> - **Cloudflare Workers**：默认与 EdgeOne / ESA 未配 KV 时一致，熔断状态保存在实例内存中，不通过 `caches.default` 广播到整个数据中心（避免海外机房出口偶发 bootstrap 风控锁住全部用户）。

### 1. 腾讯云 EdgeOne Makers

#### 方式 A：控制台导入 Git 仓库

1. 在 [EdgeOne Makers 控制台](https://console.cloud.tencent.com/edgeone/makers) 新建项目，代码源选择 **Gitee**（或 GitHub）并完成授权。
2. 选择本仓库，分支选择 `main`。
3. 确认构建配置（[`edgeone.json`](./edgeone.json) 通常会自动识别）：
   - 安装命令：`npm install`
   - 构建命令：`npm run build`
   - 输出目录：`dist`
   - Node 版本：`24.18.0`
4. 点击创建并等待部署完成。

#### 可选配置：开启 10 分钟全局熔断跨实例持久化（KV）

未配置 KV 时，10 分钟限频熔断仅在当前运行实例内生效；如需跨实例及冷启动全局生效，可按以下步骤绑定平台免费 KV：

1. 在 EdgeOne 控制台进入 **KV 存储**，创建一个命名空间（名称可自定义，例如 `bfav`）。
2. 进入本项目的 **设置 → KV 存储绑定**，将刚创建的命名空间绑定到本项目，**变量名填写 `BFAV_RISK_KV`**。
3. 重新部署项目即可生效。

#### 方式 B：使用 EdgeOne CLI

```bash
npm install
export PAGES_SOURCE=skills
edgeone makers deploy -n fav-duration
```

### 2. 阿里云 ESA 函数和 Pages

#### 方式 A：控制台导入 Git 仓库

1. 开通 [ESA 函数和 Pages](https://help.aliyun.com/zh/edge-security-acceleration/esa/user-guide/what-is-functions-and-pages/)。
2. 进入 **边缘计算和 AI → 函数和 Pages → 创建**，选择导入 Git 仓库（支持 Gitee / GitHub）。
3. 选择本仓库与 `main` 分支，确认配置（已声明在 [`esa.jsonc`](./esa.jsonc) 与 [`package.json`](./package.json)）：
   - 安装命令：`npm install`
   - 构建命令：`npm run build`
   - 静态资源目录：`./dist`
   - 函数入口：`./esa/index.js`
   - Node 版本：`24.18.0`
4. 开始部署并等待完成。

#### 可选配置：开启 10 分钟全局熔断跨实例持久化（EdgeKV）

未配置 KV 时，10 分钟限频熔断仅在当前运行实例内生效；如需跨实例及冷启动全局生效，可按以下步骤配置平台免费 EdgeKV：

1. 在 ESA 控制台进入 **边缘存储（EdgeKV）**，创建一个命名空间（名称可自定义，例如 `bfav`）。
2. 进入本项目的 **设置 → 环境变量**，新增变量 **`BFAV_RISK_KV`**，值填写刚创建的命名空间名称（例如 `bfav`）。
3. 重新部署项目即可生效。

#### 方式 B：使用 ESA CLI

```bash
npm install
npm run build
npx esa-cli commit
npx esa-cli deploy
```

### 3. Cloudflare Workers

#### 方式 A：使用 Wrangler CLI（推荐，Gitee 仓库适用）

```bash
npm install
npm run build
npx wrangler login          # 或在环境变量中注入 CLOUDFLARE_API_TOKEN
npx wrangler deploy
```

配置文件为 [`wrangler.jsonc`](./wrangler.jsonc)（静态目录 `./dist`，Worker 入口 `./cloudflare/index.js`）。全局 10 分钟风控熔断使用实例内存，无需配置 KV 绑定，也不会把单次上游风控广播到整个数据中心。

#### 方式 B：Cloudflare Workers Builds（GitHub / GitLab 镜像适用）

Cloudflare Workers Builds 暂不支持直接关联 Gitee；若将仓库镜像到 GitHub 或 GitLab，可在 Cloudflare Dashboard 关联仓库并填写：

- 构建命令：`npm run build`
- 部署命令：`npx wrangler deploy`

## 本地开发

```bash
npm install
npm test              # 运行离线单元测试
npx tsc --noEmit      # TypeScript 类型检查
npm run build         # 构建到 dist/
npm run dev           # 启动 Vite 开发服务器
```

`npm run dev`（以及 `npm run preview`）会在 Vite 之前挂载本地 API 中间件（[`dev/api-middleware.ts`](./dev/api-middleware.ts)），
直接用 [`server/handlers.js`](./server/handlers.js) 处理 `/api/speed`、`/api/ticket`、`/api/folders`、`/api/media-page`、
`/api/part-duration`；未知的 `/api/*` 返回 JSON 404，**不会**被 SPA fallback 兜底成 `index.html`。
本地限频、风控熔断与匿名会话缓存都保存在开发服务器进程内存中，重启即清空。

## License

[MIT](./LICENSE) © 2026 krwu
