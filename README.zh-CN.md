# SkillHub v0.1.0 Alpha

本地优先的跨 Agent Skills 管理工具。通过可移植的配置、固定版本锁文件和实际部署状态，让个人开发者与团队能够复现 AI Agent 的能力环境。

[English](README.md) · [架构](docs/architecture.md) · [开发路线](docs/roadmap.md)

## 快速开始

需要 Node.js 22.20 或更高版本、pnpm 11.25，以及获取 GitHub 来源时所需的 Git。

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

## MVP 功能

- 支持 Codex、Claude Code 的项目级与用户级目录，盘点旧版 Codex 目录；共享 `.agents/skills` 会显示可能受影响的其他 Agent。
- 复用 Vercel `skills@1.11.0` SDK 获取指定的公共 GitHub Skill，记录完整 Git commit；本地单个 Skill 文件夹通过格式校验后导入。
- 复制部署、内容 SHA-256 校验、版本锁文件、固定版本离线恢复。
- 区分托管、外部管理、缺失、修改和冲突状态，保护手工编辑。
- 可预览的操作计划以及带锁、事务日志、暂存、恢复的文件写入流程。
- 本地静态规则检查及 CI 的严重度退出码。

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

`init`、`add`、`restore` 和 `remove` 可加 `--dry-run` 预览。对于内容完全一致的既有目录，可在 `add` 或 `restore` 时显式使用 `--adopt` 接管。重复 `add` 已锁定的相同来源会保持原版本。`add`、`restore` 和 `verify` 支持 `--fail-on high` 风险阻断阈值。

项目提交 `skillhub.json` 和 `skillhub.lock.json`；项目中的 `.skillhub` 保存机器本地状态与操作日志。缓存默认在 `~/.skillhub/objects/sha256`，可用 `SKILLHUB_HOME` 更改。GitHub 来源使用完整 commit 恢复，本地可移植来源需要随项目共享其源文件。哈希覆盖排序后的相对文件路径和原始字节。

## 目前边界

Alpha 采用复制部署和标准 Agent 路径。跨 Agent 共享目录仅表示可能被相应工具发现，实际触发效果以对应 Agent 的运行环境为准。基础安全扫描为启发式规则，风险发现可用于人工审阅；需要阻断 CI 时可选择 `verify --fail-on high`。完整版本差异、专业扫描器、远程搜索及桌面界面将在后续版本交付。

跨平台测试工作流已配置，实际本地验收见 [验证记录](docs/verification.md)。

开源许可证为 MIT，第三方依赖见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
