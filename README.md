<div align="center">

<img src="public/pwa-icon.svg" alt="Meliora" width="100" height="100" />

# Meliora

**可自托管的网页音乐播放器，支持逐字歌词、专辑连播和随节拍变化的封面背景。**

[![License: AGPL v3](https://img.shields.io/badge/License-AGPL%20v3-blue.svg?style=flat-square)](LICENSE)
[![Vue 3](https://img.shields.io/badge/Vue-3.5-42b883?style=flat-square&logo=vue.js&logoColor=white)](https://vuejs.org/)
[![Vite](https://img.shields.io/badge/Vite-8-646cff?style=flat-square&logo=vite&logoColor=white)](https://vite.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-6-3178c6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![PWA](https://img.shields.io/badge/PWA-Ready-5a0fc8?style=flat-square&logo=pwa&logoColor=white)](https://web.dev/progressive-web-apps/)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg?style=flat-square)](CONTRIBUTING.md)

[特性](#features) · [快速开始](#quick-start) · [管理后台](#admin) · [快捷键](#shortcuts) · [部署](#deployment) · [开发](#development) · [路线图](ROADMAP.md)

[在线预览](https://music.abloom.site) · [反馈问题](https://github.com/abloom25/Meliora/issues) · [贡献指南](CONTRIBUTING.md)

</div>

---

<a id="features" name="features"></a>

## ✨ 特性

### 曲库与专辑

- 点击曲库顶部的名称即可**切换歌单或专辑**，也可浏览「全部歌曲」和本地音乐。歌单和当前列表内的歌曲均可搜索。多个来源分别加载，先就绪的曲目可以先听。
- 要**按专辑曲序连播**，先开启「设置 → 播放 → 预加载前后歌曲」。在顺序播放或列表循环下，遇到专辑曲序中相邻的两首时，播放器会优先按原曲边界无缝衔接。下一首尚未就绪时，当前曲目会正常播完。
- 右键点击或长按歌曲，可以**收藏、加入队列或设为下一首**。本机会保存队列、当前曲目和进度，下次打开时可从上次的位置继续听。

### 播放与音效

- **播放模式**包括顺序播放、列表循环、单曲循环和随机播放。可预加载前后歌曲、开启平滑切歌，并选择在加载失败时自动跳到下一首。网络中断时会保留进度并尝试恢复。
- 在「设置 → 播放」开启预加载和**智能混音**后，自动续播会根据两首歌首尾的节拍和能量选择交叠长度，以原速淡入淡出。遇到首尾静音可略过一部分，分析不足时使用较短的过渡。
- **响度均衡**会调低偏响的曲目。开启「按专辑均衡」后，同一张专辑共用增益，保留曲目之间原有的强弱变化。也可以用 10 频段均衡器或预设调整音色。
- **定时关闭**可设 5～90 分钟倒计时。到时可以立即暂停，也可以听完当时的曲目或队列里连续的同专辑曲目。选择「听完本曲」或「听完本专辑」时也可取消倒计时，直接按所选方式停止。

### 歌词与分享

- **逐字歌词**优先采用 AMLL TTML 社区版本，其次采用网易云 YRC 或 QQ 音乐 QRC，也支持增强型 LRC。只有逐行时间信息时，按行高亮。在「设置 → 歌词 → 本曲歌词」可以预览、切换或刷新可用来源。
- 歌词偏早或偏晚时，可以在**时间校准**里按 0.1 秒微调，也可以用「听一句校准」，在听到选中句子的开头时点击「这句现在开始」。校准只作用于本曲的当前歌词源。
- **歌词面板**支持对唱分栏、背景和声、译文、罗马音，以及可调松紧的弹簧滚动。长歌词只渲染可见区域附近的行。开启进度条歌词预览后，悬停即可预览对应时刻。支持 Document Picture-in-Picture 的浏览器还可以打开独立歌词小窗，单独调整字号。
- 打开「分享 → 分享歌词」，或在触屏上长按歌词行，最多可选 6 句制作**歌词卡片**。卡片可附译文、下载为 PNG，也可在浏览器支持时复制或分享图片。
- 有时间信息的选段可复制为**片段链接**，或命名后存入「设置 → 歌词 → 片段书签」。打开片段链接后按播放键即可试听，到选段末尾会暂停。

### 节奏与外观

- **动态封面背景**以你设置的模糊度和饱和度为基准。开启「节奏闪光」后，背景色彩和明暗随音乐起伏，重音处轮廓更清晰。用「节奏强度」控制变化幅度，用「闪光延迟」微调时机。关闭动态封面背景后，仍可让主题色光晕跟随音乐。
- 基础模式默认在浏览器 Worker 中用 HPSS 分析节奏，可调「闪烁频率」。在「设置 → 外观 → 节奏识别」中选择 **Liora · 流光**，手动下载约 10.1 MB 并启用后，播放器会在本机分离人声，让背景跟随伴奏。高亮风格可选「轻柔」「律动」（默认）或「跟拍」，切换时无需重新分析。可随时切回基础模式或删除模型。
- **节拍预分析**在支持分段解码的浏览器中边读边算，优先处理当前播放位置前方的片段，拖动进度条后跟随新位置，空闲时再准备相邻曲目。流式分析支持最长 1 小时、最大 512 MiB 的音源。浏览器或格式不支持时，会在 10 分钟和 64 MiB 以内尝试兼容解码。分析失败不影响播放。
- 播放器支持**全屏与紧凑横屏布局**，移动端操作有触感反馈。可设置闲置 30 秒后隐藏上下控件，也会尊重系统的减少动态效果偏好。

### 本机记录与平台集成

- 在「设置 → 更多」可查看**听歌统计**，或分别管理歌词、节拍分析与模型缓存。节拍缓存可调整容量、按曲清理或优先保留指定曲目。
- 开启**多标签页协调**后，只有一个页面出声。开启「同步所有标签页播放」后，可从任意页面控制同一首歌和进度。开启自动性能调整后，遇到卡顿或缓冲会降低背景动效与预分析负担。
- **PWA** 支持安装到桌面和离线启动，在线播放仍需可用的音源。可通过锁屏或系统媒体控件控制播放。分享整首歌曲时，可调起系统分享面板或复制分享信息。

歌词显示与动画参考了 [Apple Music-like Lyrics（AMLL）](https://github.com/amll-dev/applemusic-like-lyrics) 的弹簧滚动、逐字高亮、对唱与和声，以及前奏和间奏的等待动画。

---

<a id="quick-start" name="quick-start"></a>

## 🚀 快速开始

需要 Node.js 22+ 和 pnpm 11.5.3+。首次在项目根目录运行以下命令，即可在本地体验播放器和管理后台。

```powershell
pnpm install
if (!(Test-Path .dev.vars)) { Copy-Item .dev.vars.example .dev.vars }
pnpm dev:full
```

打开 [本地播放器](http://localhost:5175/) 或[本地管理后台](http://localhost:5175/admin)。Vite 提供页面，并将 `/api/*` 请求转发到 8788 端口的 Wrangler Pages Functions。默认示例使用 `DEVELOPMENT=true`，可以在本地设置管理员密码、添加曲库并保存配置。配置同步方式见[本地配置同步](#local-config)。

只开发前端界面时，运行 `pnpm dev` 即可。测试专辑曲序、歌单详情、平台原生逐字歌词或管理后台时，使用 `pnpm dev:full`。浏览器会将已找到的原生歌词缓存 24 小时，明确未命中缓存 15 分钟。

---

<a id="admin" name="admin"></a>

## ⚙️ 管理后台

### 首次使用

部署后访问站点的 `/admin`。首次打开会在该页面显示初始化表单，设置管理员密码后即可登录。之后可在「安全」页修改密码。

### 后台功能

| 页面           | 用途                                                                                   |
| -------------- | -------------------------------------------------------------------------------------- |
| **站点**       | 设置名称、图标和公开 Meting API 端点，并测试连通性。启用远程曲库时将 API Token 留空    |
| **音乐源**     | 分别启用或关闭远程曲库与本地音乐，保留原有条目                                         |
| **歌单与专辑** | 添加网易云或 QQ 音乐的公开歌单、专辑。网易云专辑使用数字 ID，QQ 专辑支持数字 ID 或 MID |
| **本地音乐**   | 上传音频、封面和歌词，编辑曲目信息                                                     |
| **统计**       | 配置 Umami 或 Google Analytics                                                         |
| **高级**       | 设置 GitHub 代理、预发布更新、自定义 CSS 和 JavaScript                                 |
| **安全**       | 修改管理员密码                                                                         |
| **迁移**       | 导出明文配置 JSON，或导入并检查配置后保存                                              |
| **关于**       | 查看版本、检查更新、同步上游代码                                                       |

上传的站点图标、音频、封面和歌词会先暂存。点击「保存」时，后台用一次 Git 提交写入加密配置和引用的文件，并清理已移除的资源。播放器的公开配置在部署构建时生成，远程歌单则在打开播放器后加载。

### 更新说明

如果仅通过后台维护配置和曲库，可在「关于」页检查更新并同步上游。GitHub Actions 会在临时分支运行测试、类型检查、Lint、格式检查和构建，再合入目标分支的最新提交。验证通过且无冲突时才会推回目标分支。可在后台查看进度或打开 Actions 日志。

更新会保留站点配置、管理员数据、本地音乐和部署仓库的工作流。已经修改过源码的部署请自行合并上游改动。旧版仓库首次切换到这套更新流程时需手动同步工作流，以后的业务代码更新使用 Actions 自带的 `GITHUB_TOKEN`。若目标分支启用了保护规则，需允许 Actions 写入才能完成自动更新。

---

<a id="shortcuts" name="shortcuts"></a>

## ⌨️ 快捷键

| 快捷键        | 操作             |
| ------------- | ---------------- |
| `Space`       | 播放 / 暂停      |
| `←` / `→`     | 后退 / 快进 5 秒 |
| `Shift + ←/→` | 上一曲 / 下一曲  |
| `L`           | 切换歌词面板     |
| `Esc`         | 关闭抽屉 / 弹层  |

焦点在输入框、按钮等交互控件上时，播放快捷键会让出键盘操作。

---

<a id="deployment" name="deployment"></a>

## 🌍 部署

选择部署平台后，按下文配置环境变量并构建站点。

| 平台                 | 一键部署                                                                                                                                                                                                                         |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Vercel**           | [![Deploy](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fabloom25%2FMeliora)                                                                                                |
| **Netlify**          | [![Deploy](https://www.netlify.com/img/deploy/button.svg)](https://app.netlify.com/start/deploy?repository=https://github.com/abloom25/Meliora)                                                                                  |
| **Cloudflare Pages** | [![Deploy to Cloudflare Pages](https://img.shields.io/badge/Deploy-Cloudflare%20Pages-F38020?style=flat-square&logo=cloudflare&logoColor=white)](https://deploy.workers.cloudflare.com/?url=https://github.com/abloom25/Meliora) |

### 环境变量

在部署平台设置以下变量。`GH_TOKEN` 用于后端读写仓库，`CONFIG_ENCRYPTION_KEY` 还须提供给构建环境。

| 变量                    | 用途                                                                                                                   |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `GH_TOKEN`              | 必填。GitHub fine-grained token 需要目标仓库的 Contents 和 Actions 读写权限。classic token 可使用 `repo` 权限          |
| `CONFIG_ENCRYPTION_KEY` | 必填。至少 32 位的强随机密钥，用于配置加解密和会话签名。可独立轮换 `GH_TOKEN`                                          |
| `GH_REPO`               | 目标仓库，格式为 `owner/repo`。Vercel 启用系统环境变量时可自动推导，其他平台需要填写                                   |
| `GH_BRANCH`             | 目标分支。优先使用显式配置，其次是 Vercel 的 `VERCEL_GIT_COMMIT_REF`，最后回退到 `main`                                |
| `GITHUB_PROXY`          | 可选的公网 HTTPS 代理，用于检查和同步上游更新。触发工作流、查询状态仍需能访问 `api.github.com`                         |
| `ADMIN_DISABLED`        | 启用后关闭后台及业务 API，包括专辑曲序、歌单详情和平台原生歌词。播放器仍可使用已构建的配置、公开 Meting 歌单和本地曲目 |
| `DEVELOPMENT`           | 本地开发开关。启用后，后端在内存中保存配置和密码。托管平台的生产环境会忽略这个开关                                     |

两个开关均接受 `true`、`1`、`yes` 或 `on`，忽略大小写。可用下面的命令生成加密密钥。

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

首次部署后及时打开 `/admin` 设置**管理员密码**。密码采用 PBKDF2 哈希（60 万次迭代），管理员数据和站点配置分别使用 AES-GCM 加密保存在 `public/admin.json` 与 `public/config.json`。运行时从 `CONFIG_ENCRYPTION_KEY` 派生 Cookie 签名密钥。后台「迁移」导出的是明文 JSON，请妥善保管。

构建脚本解密站点配置，只将播放器所需的**公开字段**写入前端。启用远程曲库时，请提供无需鉴权、支持浏览器跨域访问的公开 Meting 接口，让 API Token 留空。已有加密配置且构建时缺少正确密钥会导致构建失败。仓库 CI 使用独立的测试配置，部署密钥只需设置在部署平台。

### 各平台说明

三个平台均运行 `pnpm build`，静态输出目录为 `dist`。仓库提供了单页应用回退、安全响应头和 Service Worker 缓存配置。

| 平台             | 配置文件                                                                                   | API 入口                    |
| ---------------- | ------------------------------------------------------------------------------------------ | --------------------------- |
| Vercel           | [vercel.json](vercel.json)，预设 Vite 和 pnpm 安装命令                                     | `api/[...path].ts`          |
| Netlify          | [netlify.toml](netlify.toml)，包含构建环境与 Functions 路由                                | `netlify/functions/api.ts`  |
| Cloudflare Pages | [wrangler.toml](wrangler.toml)、[响应头](public/_headers) 和 [回退规则](public/_redirects) | `functions/api/[[path]].ts` |

Cloudflare Pages 可通过控制台导入仓库，也可在本地构建后使用 `pnpm exec wrangler pages deploy dist`。

---

<a id="development" name="development"></a>

## 🛠️ 开发

```powershell
pnpm dev           # 仅启动 Vite
pnpm dev:full      # 同时启动前端与本地 API
pnpm test          # 单元与组件测试
pnpm test:album    # 在浏览器中验证专辑切歌
pnpm type-check    # TypeScript 类型检查
pnpm lint          # ESLint 检查
pnpm format:check  # Prettier 格式检查
pnpm format        # 应用 Prettier 格式
pnpm build         # 生产构建
```

开发模式下可在「设置 → 更多」开启播放器调试面板，查看播放通道、缓冲余量、切歌与混音状态，以及节拍、预加载队列、歌词、小窗、网络和内存采样。

<a id="local-config" name="local-config"></a>

### 本地配置同步

使用 `DEVELOPMENT=true` 时，重启本地后端会重置内存中的管理员密码和配置。通过 Vite 访问后台并保存时，Vite 会将站点配置保存到 `.meliora/config.local.json`，再从中提取公开字段，生成 `src/generated/public-config.ts`。因此，即使重启后端，本地播放器仍可读到上次保存的曲库。

`.meliora/` 已被 Git 忽略。要从本地副本重新生成前端配置，可运行 `pnpm generate:public-config:dev`。要验证生产写入流程，在 `.dev.vars` 中关闭开发模式，并按[部署说明](#deployment)配置真实仓库、分支、Token 和加密密钥。

### 项目结构

```
src/
├── app/             应用装配与平台、服务实现接线
├── components/      共享 UI 组件(ConfirmModal / ToggleSwitch / Toast 等)
├── composables/     业务 hook(useAudioPlayer / usePlayerLibrary 等)
├── core/            平台无关的音频、歌词、分析、主题与纯函数工具
├── platform/        平台实现、设置存储与浏览器能力
│   └── web/         Web Audio、节拍分析、歌词小窗、全屏、PWA 等
├── stores/          Pinia 状态管理
├── services/        远程 IO 抽象(Meting API / 歌词)
├── router/          播放器、管理后台与 404 路由
├── config/          音乐与歌词运行时配置取用口
├── generated/       构建期生成的公开配置、版本与后台环境状态
├── views/           播放器与 404 页面
├── workers/         流式音频解码、节拍预分析、Liora 推理、主题色提取与封面背景渲染
├── admin/           管理后台(独立子应用)
│   ├── components/  后台 UI 组件
│   ├── views/       后台页面(Setup / Login / Dashboard / About / 配置迁移)
│   ├── composables/ 后台鉴权、暂存、更新状态与消息
│   ├── services/    后台 API 服务
│   └── utils/       CSRF 请求管理
├── tests/           前端单元与交互测试
└── styles/          全局样式与播放器页面的 scoped SCSS

shared/              前后端共享的配置类型、校验与规则
scripts/             构建期配置、版本与 Service Worker 生成脚本

server/              Edge Functions 后端
├── core/            核心逻辑(路由 / 鉴权 / 配置 / 上传)
└── tests/           后端测试

api/                 Vercel Edge Function 入口
functions/           Cloudflare Pages Function 入口
netlify/             Netlify Function 入口
```

提交时 Husky 会自动运行 `lint-staged` 与 `commitlint`。提交信息遵循 [Conventional Commits](https://www.conventionalcommits.org/)。

---

## 🤝 贡献

欢迎贡献代码、文档和反馈。请参阅[贡献指南](CONTRIBUTING.md)和[代码风格与设计规范](agent.md)。

---

## 🙏 致谢

### 歌词效果与内容来源

- 感谢 AMLL 作者与贡献者公开歌词渲染和动画实现，为 Meliora 的歌词面板提供参考。[Apple Music-like Lyrics](https://github.com/amll-dev/applemusic-like-lyrics)
- 感谢逐词歌词的制作者、校对者，以及 AMLL API 和镜像服务的维护者。[AMLL TTML DB](https://github.com/amll-dev/amll-ttml-db)
- 感谢 Meting 及兼容 API 的维护者提供歌单解析工具与接口，供播放器获取曲目信息、播放地址、封面和普通歌词。[Meting](https://github.com/metowolf/Meting)
- 感谢网易云音乐与 QQ 音乐提供歌单、专辑资料与原生逐字歌词。[网易云音乐](https://music.163.com/) · [QQ 音乐](https://y.qq.com/)
- QQ QRC 解码改编自 Robotxm 的 ESLyric-LyricsSource，保留原作者署名、GPL-3.0 许可及其对上游 LDDC 的致谢。[ESLyric-LyricsSource](https://github.com/Robotxm/ESLyric-LyricsSource) · [LDDC](https://github.com/chenmozhijin/LDDC)
- 感谢音乐创作者、歌词贡献者，以及提供本地或自托管音频、封面和歌词的用户。

### 开发支持

特别感谢 [@OnyxAxisOwO](https://github.com/OnyxAxisOwO) 提供 Opus 5 与 Fable 5.1。

特别感谢 [@L33Z22L11](https://github.com/L33Z22L11) 提供 GPT 6 Astra。

以下 AI 模型参与了项目开发，排名不分先后。

- GLM 5.2
- GLM 5.3 Flash
- Opus 5
- Fable 5.1
- GPT 5.5
- GPT 5.6 Sol
- GPT 6 Astra
- GPT 6.2 Astra
- GPT 6.3 Astra
- Kimi K3

---

## 📄 开源许可

[GNU Affero General Public License v3.0 or later](LICENSE) © abloom25

Liora 0.1 使用 Spleeter 的人声权重。详见[模型说明](public/models/liora/notices/liora-model.txt)、[原始许可](public/models/liora/notices/spleeter-LICENSE.txt)、[转换声明](public/models/liora/notices/spleeter-onnx-NOTICE.txt)、[转换许可](public/models/liora/notices/spleeter-onnx-LICENSE.txt)和[编译工具声明](public/models/liora/notices/zig-wasi.txt)。

> AGPL-3.0 要求任何**修改后部署到公网**的衍生版本必须向用户提供完整源代码。如需闭源商业使用，请联系作者协商授权。

---

<div align="center">

如果这个项目对你有帮助，欢迎点亮 ⭐ Star

Made with ♥️ by [abloom25](https://github.com/abloom25)

</div>
