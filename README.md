# fav-duration

统计 Bilibili 指定公开收藏夹内视频总时长的移动优先 SPA，支持部署到 **Tencent EdgeOne Makers**、**阿里云 ESA 函数和 Pages** 或 **Cloudflare Workers**。

仓库：<https://gitee.com/krwu/bfav-duration>（克隆：`https://gitee.com/krwu/bfav-duration.git`）· 协议：[MIT](./LICENSE)

## 功能

- **两种查询入口**：
  - 按用户 `mid`：输入数字 UID 或个人空间链接（如 `https://space.bilibili.com/1933424790`），列出该用户的公开收藏夹供选择。
  - 按收藏夹 ID：直接输入数字 ID 或收藏夹链接（如 `https://space.bilibili.com/28802351/favlist?fid=85420451&ftype=create`、`https://www.bilibili.com/medialist/detail/ml3949753793`）开始统计。
- **多 P 时长开关**：默认关闭（多 P 视频只计入第 1P 时长）；开启后按完整分 P 总时长统计。
- **自动记忆偏好**：记住上次使用的 `mid`、收藏夹 ID 及「统计多 P 时长」开关状态。
- **统计结果与明细**：展示视频数量、总时长（`时:分:秒`）、逐条视频明细、跳过数量及告警提示。
- **零配置**：无需填写 B 站账号 Cookie、Token、KV 或数据库；仅支持读取公开收藏夹。

## 手动部署

三个平台均无需配置环境变量或绑定 KV / 数据库（可选设置 `RATE_LIMIT_SECRET` 环境变量加固访问限频签名）。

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

配置文件为 [`wrangler.jsonc`](./wrangler.jsonc)（静态目录 `./dist`，Worker 入口 `./cloudflare/index.js`）。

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

## License

[MIT](./LICENSE) © 2026 krwu
