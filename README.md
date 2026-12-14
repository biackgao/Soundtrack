# 声轨 · Soundtrack

> 基于 [`CharlesPikachu/musicdl`](https://github.com/CharlesPikachu/musicdl) 构建的 Windows 桌面音乐播放器（C# WinForms + WebView2 桌面壳 + Python/Flask 本地服务 + 原生暗夜霓虹电台界面）。

- **当前版本**：`v1.8.0`
- **作者**：[biackgao](https://github.com/biackgao)
- **开源仓库**：https://github.com/biackgao/Soundtrack
- **运行平台**：Windows 10 22H2+ / Windows 11（x64）

---

## 核心特性

### 视觉与交互
- **暗夜霓虹电台界面**：深紫夜色基底与暖琥珀珊瑚渐变，切歌时自动从专辑封面采样 4 色主调，通过 CSS `@property` 与 15fps 四色流光流体背景平滑过渡环境氛围光；支持 4 款点击切换的实时频谱（对称波形 / 极光曲线 / LED 柱 / 极简细线 / 关闭）与 64 段波形进度条。
- **网易云风沉浸式黑胶舞台 & GPU WebGL2「PV 剧场」**：底栏旋转黑胶封面一键展开全屏舞台，支持 **「标准 / 黑胶 / 歌词（经典 · 流光 · 剧场 · 律动）/ PV」** 四模式与 4 秒无操作纯享自动隐藏；其中 **「PV 剧场」** 基于离线 MIT 版 **PixiJS v8 + WebGL2（`#version 300 es`）** 自研 5 套极简画廊级 60fps 动态排版（**绘光 / 商籁 / 点阵 3D 点云 / 时计中央星轨双翼天文仪 / 回环 3D 轨道光刃**）。
- **真全屏（`F11`）与 Windows 动态桌面壁纸模式**：原生桌面壳支持无边框覆盖任务栏的 `F11` 真全屏，以及通过 `Progman / WorkerW` 将 PV 剧场嵌入 Windows 桌面图标底层的动态音乐壁纸（兼容 Win10 / Win11 24H2，托盘一键退出还原）。
- **羽化歌词 & 桌面浮层歌词 & 迷你模式**：支持逐字/逐行高亮、原文与翻译配对、≥4 秒长间奏呼吸光点、独立透明置顶桌面歌词浮层，以及置顶迷你条模式（`476×92` 含单行歌词）。
- **自定义中英文字体**：侧栏「字体设置」支持独立导入 `.ttf / .otf / .woff / .woff2 / .ttc` 中文字体与英文字体，提供实时双语预览与一键恢复默认。

### 搜索、播放与曲库
- **多音源同曲折叠、软后缀宽松匹配与网易云 320k 直取**：聚合搜索多平台音源并折叠同一录音，支持剥离 `(原创)/(cover ...)/插曲/OST` 等软后缀同时严格保留 `Live / Remix / 伴奏` 硬变体；带 `netease_id` 的网易云曲目支持本机游客态 320k 直取含逐字/翻译歌词，遇版权限制无缝回落多源搜索；提供「原唱置顶」开关、单曲**手动置顶**与**多选批量操作**。
- **全曲库自由拖动排序 & 歌手/专辑详情页 & 听歌统计**：「我的喜欢」「最近播放」「本地音乐」及全部自建/导入歌单均支持拖拽与 `Alt + ↑ / ↓` 排序与实时筛选；内置歌手/专辑详情页与事件驱动听歌统计仪表盘。
- **10 段图形 EQ、定时关闭、输出设备切换与按容量预缓存**：内置 10 段 Web Audio EQ（7 套预设、按输出设备记忆）、定时关闭（含 8 秒淡出）、`setSinkId` 输出设备切换、Windows SMTC 媒体控制与任务栏缩略图按钮、按容量预缓存（`256 MB ～ 2 GB` + LRU）、双轨淡出/淡入切歌与 ITU-R BS.1770-4（`-14 LUFS`）响度均衡。
- **6 平台公开歌单导入 & `.m3u8`/`.csv` 导入导出**：支持导入网易云、QQ、酷狗、汽水、酷我、咪咕公开歌单及封面，支持标准 `.m3u8` / `.csv` 导出与本地导入。
- **每日推荐（三榜 + 个人口味 Top 10）与本地 FFmpeg 声学引擎**：欧美、华语、全球三榜 + 「为你推荐」个人口味 Top 10（熟悉/均衡/探索三档）；本地音乐支持 FFmpeg 6 维声学特征提取（相似歌 & 本地声学电台）及内嵌/外部封面与同步歌词自动补全。
- **WebDAV / Subsonic 私有云曲库 & 内置 OpenSubsonic 1.16.1 本地桥接**：既可连接远程 WebDAV / Navidrome 服务器听歌，也可通过内置 `127.0.0.1:8765/rest/*` OpenSubsonic 接口将声轨曲库与搜索直连第三方视觉客户端。
- **只读网易云评论 & HiFiNi 个人 Cookie 隔离接入 & ZIP 备份恢复**：支持只读网易云评论抽屉、个人 DPAPI 隔离绑定夸克/HiFiNi/WebDAV 凭据，以及带预览确认的 ZIP 歌单/本地库备份恢复。

### 数据隐私与性能
- **单盘便携数据模式（零 C 盘写入）**：安装时可勾选便携模式（或在程序目录放置 `portable-data.flag` / `data\` 目录），将 WebView2、本地库、音频缓存、下载目录、自定义字体、临时目录与加密凭据全部存于程序目录 `data\` 下；老版本升级默认沿用原目录不丢歌单。
- **个人夸克网盘隔离绑定**：支持用户绑定自己的夸克账号，凭据通过 Windows DPAPI 仅限当前系统用户加密保存，绝不进入安装包、备份或诊断导出。
- **全链路 CPU 占用优化**：待机/最小化自动暂停 CSS 动画与主窗口歌词帧、暂停 1.5 秒自动挂起 WebAudio `AudioContext`、底部频谱支持点击一键节能开关、歌词 30fps 节流、后端搜索前台礼让调度。

---

## 下载与安装（普通用户）

1. 前往本仓库右侧 **[Releases](https://github.com/biackgao/Soundtrack/releases)** 页面下载最新版安装包（例如 `1.8.0声轨.exe`）。
2. 双击运行安装向导（可自由选择 D 盘 / E 盘安装目录，并按需勾选「单盘便携数据模式」）。
3. 首次安装末尾会联网从 PyPI 和 GitHub 拉取并校验固定版本 `musicdl 2.14.2` 上游组件；如遇网络波动已内置 4 次重试与系统代理提示。

---

## 目录结构

```text
Soundtrack/
├── soundtrack_launcher.py          # Python / Flask 本地服务主入口（含网易云 320k 直取与歌词补齐）
├── soundtrack_playlist_import.py   # 6 平台公开歌单导入与封面抓取
├── soundtrack_local_library.py     # 本地音乐索引与音频流服务
├── soundtrack_local_meta.py        # 本地封面与同步歌词自动补全（内嵌/侧边/lrclib）
├── soundtrack_acoustic.py          # 本地 FFmpeg 声学向量分析与 64 段波形提取
├── soundtrack_personal.py          # 个人口味每日推荐（Top 10 四路召回）
├── soundtrack_catalog.py           # 歌手与专辑详情聚合接口
├── soundtrack_hifini.py            # HiFiNi 个人 Cookie 隔离搜索与试听
├── soundtrack_webdav.py            # WebDAV / Subsonic 私有云曲库客户端
├── soundtrack_subsonic.py          # 本地 OpenSubsonic 1.16.1 桥接服务
├── soundtrack_backup.py            # ZIP 备份预览、打包与合并恢复
├── soundtrack_charts.py            # 每日推荐榜单与数据源自检探活
├── soundtrack_secrets.py           # Windows DPAPI 隔离凭据存储与便携路径解析
├── soundtrack_fonts.py             # 自定义中英文字体管理接口
├── soundtrack_comments.py          # 纯只读网易云公开评论代理
├── soundtrack-ui/                  # 网页前端界面（含 WebGL2 PV 剧场、离线 PixiJS v8、EQ/统计/黑胶舞台）
├── desktop/                        # C# WinForms + WebView2 桌面外壳与透明桌面歌词源码
├── installer/                      # Inno Setup 安装脚本、净包校验与上游拉取脚本
├── requirements.txt                # Python 依赖清单
└── LICENSE                         # MIT 许可证
```

---

## 本地开发与构建

### 1. 运行 Python 本地后端与网页界面
需提前准备 Python 3.12（64 位），并在项目根目录执行：

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
```

同时需要准备上游 `CharlesPikachu/musicdl`（`v2.14.2`）示例入口 `source/examples/claudeai-modern-web-music-player/app.py`（或参考 `installer/materialize_soundtrack_components.py` 自动拉取校验）。完成后启动：

```powershell
.\.venv\Scripts\python.exe soundtrack_launcher.py
```

### 2. 编译 C# 桌面外壳（Windows .NET Framework 4.8）
将 Microsoft.Web.WebView2（`Microsoft.Web.WebView2.Core.dll`、`Microsoft.Web.WebView2.WinForms.dll`、`WebView2Loader.dll`）放置到运行目录后，使用 `.NET Framework 4.0` `csc.exe` 编译：

```powershell
C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe /nologo /target:winexe /platform:x64 /optimize+ /codepage:65001 `
  /out:声轨.exe /win32icon:desktop\soundtrack.ico `
  /r:System.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll /r:System.Web.Extensions.dll `
  /r:soundtrack-runtime\Microsoft.Web.WebView2.Core.dll `
  /r:soundtrack-runtime\Microsoft.Web.WebView2.WinForms.dll `
  desktop\SoundtrackLauncher.cs desktop\DesktopLyricsOverlay.cs
```

### 3. 可选媒体工具
如需支持公开非加密 HLS 流或扩展音源解析，可将对应平台官方构建的 `ffmpeg.exe`（GyanD essentials）、`node/node.exe`（Node.js 20+）等工具放入运行目录的 `tools/` 文件夹下。

---

## 致谢与引用项目（Acknowledgements & Licenses）

本项目站在众多优秀开源项目的肩膀上构建，特此向以下上游项目与作者致谢：

### 1. 核心上游依赖（直接基于）
| 项目 | 作用 | 许可证 |
| --- | --- | --- |
| [CharlesPikachu/musicdl](https://github.com/CharlesPikachu/musicdl)（`v2.14.2`） | 多平台音乐搜索客户端与原始 Web 播放器示例（`claudeai-modern-web-music-player`）基础 | PolyForm Noncommercial 1.0.0（**仅限非商业用途**） |
| [Flask](https://github.com/pallets/flask) | 本地回环 HTTP/SSE 后端服务框架 | BSD-3-Clause |
| [ytmusicapi](https://github.com/sigma67/ytmusicapi) | 每日推荐曲目元数据补全 | MIT |
| [Requests](https://github.com/psf/requests) / [Beautiful Soup](https://www.crummy.com/software/BeautifulSoup/) | HTTP 请求与公开页面解析 | Apache-2.0 / MIT |
| [Microsoft Edge WebView2](https://developer.microsoft.com/microsoft-edge/webview2/) | Windows 桌面窗口内置渲染内核 | Microsoft WebView2 SDK License |
| [PixiJS](https://github.com/pixijs/pixijs)（`v8.23.0`） | 离线前端 WebGL2 渲染运行时支持 | MIT |

### 2. 安装包内置运行环境与媒体工具
| 项目 | 用途 | 许可证 |
| --- | --- | --- |
| [Python 3.12](https://www.python.org/) | 嵌入式 Python 运行环境 | PSF License |
| [FFmpeg](https://ffmpeg.org/)（[GyanD builds](https://www.gyan.dev/ffmpeg/builds/)） | 公开非加密 HLS（`.m3u8`）音频流解码与播放 | GNU GPL v3 |
| [Node.js](https://github.com/nodejs/node) | 上游音源提取辅助运行时 | MIT |
| [N_m3u8DL-RE](https://github.com/nilaoda/N_m3u8DL-RE) | 媒体流工具支持 | MIT |
| [Bento4](https://github.com/axiomatic-systems/Bento4) | 媒体工具链组件 | GNU GPL v2 |

### 3. 思路参考（未直接复制代码）
- [spotDL](https://github.com/spotDL/spotify-downloader)：参考了跨源曲目时长相似度匹配思路。
- [Monochrome](https://github.com/monochrome-music/monochrome)：参考了同曲录音匹配思路（未接入其在线服务）。
- [Folia Major](https://github.com/chthollyphile/folia-major)：参考了极简纯黑文字 PV 动态排版与沉浸式歌词舞台视觉灵感（全部着色器与排版均使用原生 WebGL2/JS 独立自研，未复制其任何 AGPL 代码）。

---

## 开源许可与免责声明

- **本项目自有代码**（C# 桌面外壳、Python 扩展模块、前端新增模块与样式）采用 **MIT License** 开源（见 [`LICENSE`](LICENSE)）。
- **整包运行与分发**须同时遵守上游 [`CharlesPikachu/musicdl`](https://github.com/CharlesPikachu/musicdl) 的 **PolyForm Noncommercial 1.0.0** 协议（**禁止商业用途**）及 `FFmpeg`（GPL v3）等第三方组件各自的开源许可证；完整随包声明见 [`installer/soundtrack_distribution_notices.txt`](installer/soundtrack_distribution_notices.txt)。
- **免责声明**：本软件仅供个人学习、技术研究与本地音乐管理使用，不存储、不分发任何受版权保护的音频内容，请遵守各音乐平台服务条款并支持正版音乐。
