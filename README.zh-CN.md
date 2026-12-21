# Agent SkillHub (v0.4.0)

**面向 Codex、Claude Code、Gemini CLI、Antigravity 与 Cursor 的跨 Agent Skills 工作台：在线发现市场、存量批量接管、多选安全审阅与离线迁移。**

[English](README.md) · [下载 Windows 桌面版与 CLI](https://github.com/1581691211/agent-skillhub/releases/latest) · [架构说明](docs/architecture.md) · [开发路线](docs/roadmap.md) · [验证记录](docs/verification.md)

## 下载桌面版（Windows x64，免终端）

无需安装 Node.js 或打开 PowerShell，三步即可使用图形工作台：

1. 前往 [GitHub Releases](https://github.com/1581691211/agent-skillhub/releases/latest) 下载 **`SkillHub-*-win32-x64.zip`**（附 `SHA256SUMS.txt` 校验）。
2. 解压到任意本地目录。
3. 双击 **`SkillHub.exe`** 启动（原生中英双语、浅/深/跟随系统主题，自动发现本地项目与用户级 Skills）。

## 真实界面截图

| Discover 技能市场（分类逛榜 + 审阅安装） | 技能库与安全 Markdown 详情检查器 | 多选更新审阅、审核令牌与有界 Diff |
| :---: | :---: | :---: |
| ![Agent SkillHub Discover 技能市场](docs/assets/desktop-discover.png) | ![Agent SkillHub 桌面技能库](docs/assets/desktop-library.png) | ![Agent SkillHub 更新审阅与差异](docs/assets/desktop-review.png) |

## 四大核心能力

- **Discover 在线技能市场（防调包安装）**：一打开即可浏览 `skills.sh` 7 大精选分类榜单并自动展示官方 `SKILL.md` 简介，支持关键词搜索与 GitHub/本地直达；安装前预览精确 commit、SHA-256 树摘要与风险证据，凭审批令牌直接落盘已检快照。
- **存量批量接管向导（Batch Adopt）**：一键扫描本机多 Agent 目录，自动合并同内容目录、高亮同名异容冲突与差异，**绝不自动移动或删除现有文件**，单次 WAL 事务整批收编。
- **多选批量更新与可解释风险证据**：在 Review 中心勾选部分有更新的技能（支持“仅选无新增风险”），以固定快照一次原子更新，同屏呈现脚本/Hook/联网/凭据/命令风险证据与内置/Cisco 2.3.3 审计覆盖。
- **可移植离线包（`.skillhub.zip`）与策略守卫**：零第三方依赖安全 ZIP 编解码（防路径穿越/符号链接/压缩炸弹），导出自动脱敏本机路径，换机断网本地重扫导入并直接通过 `verify --frozen`。

## 兼容性与平台状态

| 形态 / 目标 | 当前状态 |
| --- | --- |
| **CLI (`skillhub`)** | Windows / macOS / Linux × Node.js 22 & 24 三平台 CI 全绿；Release 附独立 `.tgz` 安装包 |
| **桌面 GUI（Windows x64）** | 已发布便携版 `SkillHub.exe`，含真实 Electron 端到端冒烟验证 |
| **桌面 GUI（macOS / Linux）** | CI 已覆盖构建与服务测试，原生桌面安装包后续推出 |
| **托管 Agent** | Codex、Claude Code、Gemini CLI、Antigravity、Cursor（基于 `skills@1.11.0` SDK） |

## CLI 与源码快速开始

直接安装 Release 中的独立 CLI 安装包：

```sh
npm install -g ./skillhub-cli-0.4.0.tgz
skillhub --version
```

或从源码运行（需要 Node.js 22.20+、pnpm 11.25 及 Git）：

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm cli --help
pnpm cli add ./examples/code-review --dry-run
```

预览通过示例 Skill 展示来源、内容摘要、安装位置及风险发现。实际安装到当前项目的流程如下。

```sh
pnpm cli init --agent codex,claude-code
pnpm cli add ./examples/code-review
pnpm cli list
pnpm cli inspect code-review
pnpm cli verify --fail-on high
pnpm cli restore --frozen --offline
pnpm cli remove code-review
```

使用 `--cwd <项目根目录>` 管理其他项目，使用 `--scope user` 管理用户级目录。`--json` 返回结构化结果，适用于 Agent 与 CI。

## 已实现功能

- 支持 Codex、Claude Code、Gemini CLI、Antigravity 的项目级与用户级目录；项目级中 Codex、Gemini CLI 与 Antigravity 共用 `.agents/skills` 物理部署，用户级中 Antigravity 使用专用目录 `~/.gemini/config/skills`，其他可见 Agent 和替代目录通过清单展示。
- 复用 Vercel `skills@1.11.0` SDK 获取指定的公共 GitHub Skill，记录完整 Git commit；本地单个 Skill 文件夹通过格式校验后导入。
- 复制部署、内容 SHA-256 校验、版本锁文件、固定版本离线恢复。
- 区分托管、外部管理、缺失、修改和冲突状态，保护手工编辑。
- 可预览的操作计划以及带锁、事务日志、暂存、恢复的文件写入流程。
- 本地静态规则检查及 CI 的严重度退出码。
- 版本历史、更新文件差异、风险增减、指定历史版本回滚、可选的内容绑定审核令牌。
- 内置/Cisco 审计引擎、JSON 与 SARIF 报告，以及已验证的 Vercel v2 GitHub 项目锁迁移。

| 命令 | 功能 |
| --- | --- |
| `init` | 初始化项目配置和锁文件 |
| `agents` | 查看 Agent 及技能目录 |
| `scan` | 扫描项目和用户目录 |
| `add <source>` | 锁定来源并安装 |
| `list` | 查看实际部署状态 |
| `inspect <name>` | 检查来源、文件与风险发现 |
| `restore --frozen` | 恢复锁定内容 |
| `verify` | 校验完整性并检查策略 |
| `remove <name>` | 卸载托管 Skill |
| `recover` | 恢复中断的写入事务 |
| `versions [name]` | 查看当前与历史版本 |
| `diff <name>` | 预览更新或历史版本的文件与风险变化 |
| `update [name]` | 更新到来源新版本，支持 `--select a,b` 多选、`--all` 全量与 `--stage` 固定快照 |
| `rollback <name>` | 恢复前一版本或 `--to` 指定版本 |
| `audit [name]` | 本地安全审计，可选择 Cisco 与 SARIF |
| `import-lock [file]` | 迁移已固定 commit、已验证摘要的 Vercel v2 项目锁 |
| `adopt [name]` | 原地纳管单个或批量（`--batch`）未跟踪存量 Skill 并写入锁与缓存 |
| `sync <name>` | 单锁条目跨 Agent 事务式同步/增删目标目录 |
| `resolve <name>` | 查看漂移差异与风险变化，或通过 WAL 事务保留/覆盖/备份恢复 |
| `disable` / `enable <name>` | 无损隔离禁用或离线重新启用已锁定 Skill |
| `preset list\|save\|apply\|delete` | 保存并原子切换可锁定场景预设 |
| `policy show\|set` | 配置仓库策略即代码（来源/仓库白名单、最高风险等级、强制审核与完整审计） |
| `verify --frozen` | 严格 CI 冻结校验（拦截漂移、未纳管目录、策略违规与覆盖不足） |
| `check-updates` | 只读监测全部锁定 Skill 的上游/本地更新与新增脚本/风险热点 |
| `discover browse\|search\|inspect\|install` | 逛 `skills.sh` 技能市场、检视精确提交与风险证据并防调包安装 |
| `bundle export\|inspect\|import` | 导出、预检并跨机断网导入 `.skillhub.zip` 可移植离线包 |

`init`、`add`、`restore` 和 `remove` 可加 `--dry-run` 预览。对于内容完全一致的既有目录，可在 `add` 或 `restore` 时显式使用 `--adopt` 接管。重复 `add` 已锁定的相同来源会保持原版本。`add`、`restore` 和 `verify` 支持 `--fail-on high` 风险阻断阈值。

项目提交 `skillhub.json` 和 `skillhub.lock.json`；项目中的 `.skillhub` 保存机器本地状态与操作日志。缓存默认在 `~/.skillhub/objects/sha256`，可用 `SKILLHUB_HOME` 更改。GitHub 来源使用完整 commit 恢复，本地可移植来源需要随项目共享其源文件。哈希覆盖排序后的相对文件路径和原始字节。

## 版本管理与审计体验

```sh
pnpm cli versions
pnpm cli update code-review --dry-run --patch --fail-on high
pnpm cli update code-review --approve <预览生成的令牌> --fail-on high
pnpm cli rollback code-review --dry-run --patch --offline
pnpm cli rollback code-review --offline
pnpm cli audit --fail-on high --format json
```

本地 Skill 的新版本来自原来源文件夹的修改；GitHub 来源从配置 ref 获取内容。固定到完整 commit 的来源可以通过 `--ref <新分支、标签或commit>` 明确选定新版本。`--patch` 会展示原始文本差异，摘要默认显示文件增删改和风险变化。审核令牌包含内容、扫描器版本、发现项与策略；添加 `--require-review` 可在实际操作前要求有效令牌。

审计支持 `--engine builtin|cisco|both` 与 `--format json|sarif`。Cisco 是可选依赖，使用 Python 虚拟环境安装 `cisco-ai-skill-scanner==2.3.3` 后，可以用 `--scanner-path <执行文件路径>` 指定。扫描器未完成时命令返回失败状态。更多细节见英文 README 的审计章节及验证记录。

Vercel 已有项目可用 `pnpm cli import-lock skills-lock.json --agent codex --dry-run` 预览迁移，正式导入可加 `--adopt` 接管内容完全一致的常规目录。原上游锁文件保留。

## 当前界面与边界

v0.3.0 Beta 已新增基于 Electron + React + Vite 的桌面工作台（`apps/desktop`），与 CLI 100% 复用 `@skillhub/core` 数据模型、策略与事务引擎，支持脱离 PowerShell 进行日常管理：

```sh
pnpm desktop:dev      # 构建并启动桌面应用
pnpm desktop:test     # 运行桌面端服务层、安全 Markdown 与视图模型单测
pnpm desktop:smoke    # 启动真实 Electron 完成 5 大视图端到端冒烟
pnpm desktop:pack     # 打包 Windows 独立便携版 apps/desktop/release/SkillHub-win32-x64/SkillHub.exe
```

桌面端包含 **技能库与详情（Library & Detail）**、**发现市场（Discover）**、**项目与离线包迁移（Projects）**、**多选变更审阅与离线回滚（Review）**、**安全审计与 JSON/SARIF 导出（Audit）**、**偏好与 Cisco 扫描器配置（Settings）**，支持浅/深/跟随系统主题与中英双语。桌面工作区列表和偏好保存在 `<SKILLHUB_HOME>/desktop.json`，绝不污染项目仓库。

macOS/Linux 原生桌面打包与 Git 多设备增量同步将在后续版本推进。跨平台测试工作流已配置，实际本地验收见 [验证记录](docs/verification.md)。

开源许可证为 MIT，第三方依赖见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
