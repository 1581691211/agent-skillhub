# Agent SkillHub (v0.4.0)

**Discover, batch-adopt, review, lock, and offline-migrate AI agent skills across Codex, Claude Code, Gemini CLI, Antigravity, and Cursor.**

[简体中文](README.zh-CN.md) · [Latest Release (Windows x64 + CLI)](https://github.com/1581691211/agent-skillhub/releases/latest) · [Architecture](docs/architecture.md) · [Roadmap](docs/roadmap.md) · [Verification](docs/verification.md)

## Download Desktop App (Windows x64)

No PowerShell or Node.js setup required for daily Skill management:

1. Download **`SkillHub-*-win32-x64.zip`** (and optional `SHA256SUMS.txt`) from [GitHub Releases](https://github.com/1581691211/agent-skillhub/releases/latest).
2. Extract the archive to any folder.
3. Double-click **`SkillHub.exe`** to open the desktop workbench (Chinese/English, Light/Dark/System themes).

## Screenshots

| Discover Marketplace (`skills.sh` + Safe Review) | Library & Safe Markdown Inspector | Update Review, Approval Token & Unified Diff |
| :---: | :---: | :---: |
| ![Agent SkillHub Discover Marketplace](docs/assets/desktop-discover.png) | ![Agent SkillHub Desktop Library & Detail](docs/assets/desktop-library.png) | ![Agent SkillHub Desktop Review & Diff](docs/assets/desktop-review.png) |

## Why Agent SkillHub

- **Marketplace discovery with TOCTOU-safe installs**: Browse curated `skills.sh` categories with official descriptions, inspect exact commits, SHA-256 tree digests, scripts/hooks/risks, and deploy the exact verified cached snapshot via WAL transaction.
- **Zero-risk onboarding & multi-select review**: Batch-adopt existing untracked Skills in-place (never moving or deleting user files, surfacing same-name/different-digest conflicts explicitly), and multi-select updates with frozen snapshots and structured risk evidence.
- **Portable offline migration & CI reproducibility**: Export and offline-import `.skillhub.zip` bundles (hardened against zip-slip, symlinks, zip bombs and policy weakening), pin versions in `skillhub.json` / `skillhub.lock.json`, and enforce exact state in CI with `skillhub verify --frozen`.

## Platform & Agent Matrix

| Surface / Target | Current Status |
| --- | --- |
| **CLI (`skillhub`)** | Verified on Windows, macOS and Linux CI (Node.js 22 & 24); installable `.tgz` attached on Releases |
| **Desktop GUI (Windows x64)** | Published portable `SkillHub.exe` with live Electron E2E smoke checks |
| **Desktop GUI (macOS / Linux)** | Build & service tests verified in CI; native desktop packaging planned |
| **Managed Agents** | Codex, Claude Code, Gemini CLI, Antigravity, Cursor (backed by [`skills@1.11.0`](https://github.com/vercel-labs/skills) SDK) |

## CLI & Developer Quick Start

Requirements for CLI / source builds: Node.js 22.20+, pnpm 11.25, and Git for remote sources.

Install the standalone CLI tarball from [Releases](https://github.com/1581691211/agent-skillhub/releases/latest):

```sh
npm install -g ./skillhub-cli-0.4.0.tgz
skillhub --version
```

Or run from source:

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm cli --help
pnpm cli add ./examples/code-review --dry-run
```

The preview uses the included example and reports intended paths, digest and findings. To install the example into the current project, run:

```sh
pnpm cli init --agent codex,claude-code
pnpm cli add ./examples/code-review
pnpm cli list
pnpm cli inspect code-review
pnpm cli verify --fail-on high
pnpm cli restore --frozen --offline
pnpm cli remove code-review
```

For a different project, add `--cwd <project-root>` to the command. To manage user-wide installations, select `--scope user` explicitly.

Public GitHub sources accept `github:owner/repo`, `https://github.com/owner/repo`, or repository shorthand. Select a Skill when the repository contains several. A missing `--ref` resolves the current default-branch commit. A supplied branch/tag or full commit is resolved to a fixed commit.

```sh
pnpm cli add github:vercel-labs/skills --skill find-skills --ref 97dc068369c333513f644050f39315cb745d73d4 --agent codex --dry-run
```

The CLI can be packed locally with `pnpm --filter @skillhub/cli pack`. The resulting tarball installs a standalone `skillhub` executable via `npm install -g <tarball>`. It can be run from PowerShell, CMD, Bash or an IDE terminal. npm publication and public package naming are pending.

### Desktop GUI (Windows Beta)

Run or package the Electron desktop workbench without needing PowerShell for day-to-day Skill operations:

```sh
pnpm desktop:dev      # Build and launch Electron desktop app
pnpm desktop:test     # Run desktop service, preferences, SafeMarkdown and view-model tests
pnpm desktop:smoke    # Run real Electron E2E smoke across all 5 views
pnpm desktop:pack     # Produce standalone portable apps/desktop/release/SkillHub-win32-x64/SkillHub.exe
```

The desktop app provides **Library & Detail**, **Projects**, **Review**, **Audit**, and **Settings** with Light/Dark/System themes and Chinese/English UI. Desktop preferences and saved project paths are stored in `<SKILLHUB_HOME>/desktop.json` without modifying project Git repositories.

## Commands

| Command | Purpose |
| --- | --- |
| `init` | Create the project manifest and lockfile |
| `agents` | Discover managed paths and report shared visibility |
| `scan` | Discover project and user Skills, including legacy Codex directories |
| `add <source>` | Stage a selected Skill, record its digest and deploy copies |
| `list` | Show actual deployment status |
| `inspect <name>` | Inspect files, source metadata and local heuristic findings |
| `restore --frozen` | Reconcile the entire locked project, with optional `--offline` |
| `verify` | Check deployments and optionally enforce `--fail-on high` |
| `remove <name>` | Remove an owned Skill and update the manifest and lock |
| `recover` | Recover an interrupted operation; writes also attempt recovery automatically |
| `versions [name]` | Show locked content versions and local history; `history` is an alias |
| `update [name]` | Fetch and audit updated content; supports `--select a,b`, `--all`, and `--stage` frozen snapshots |
| `diff <name>` | Preview file and risk differences; add `--patch` to see bounded text patches |
| `rollback <name>` | Apply an earlier recorded version; `--to` accepts an ID, full digest or commit |
| `audit [name]` | Scan deployed Skills with builtin, Cisco or both engines; JSON and SARIF output |
| `import-lock [file]` | Migrate a verified Vercel v2 GitHub project lockfile |
| `adopt [name]` | Register one or a batch (`--batch`) of existing untracked Skills in-place into lockfile/cache |
| `sync <name>` | Transactionally update target Agents for a locked Skill |
| `resolve <name>` | Inspect drift diff/risk or resolve via WAL (`keep-local`, `restore-locked`, `fork-backup`) |
| `disable` / `enable <name>` | Non-destructively quarantine or re-enable a locked Skill without deleting lock/history |
| `preset list\|save\|apply\|delete` | Save and atomically switch lockable Skill presets |
| `policy show\|set` | Configure repository Policy-as-Code (`maxSeverity`, `allowedSources`, `allowedRepos`, `requireReview`, `requireCompleteAudit`) |
| `verify --frozen` | Strict CI gate failing on drift, untracked Skills, policy violations or incomplete audit |
| `check-updates` | Read-only check across all locked Skills for upstream/local changes and risk highlights |
| `discover browse\|search\|inspect\|install` | Browse/search `skills.sh`, inspect exact commit/digest/risk evidence, and install reviewed snapshots |
| `bundle export\|inspect\|import` | Export, verify, and offline-import portable `.skillhub.zip` bundles across machines |

Global options are `--cwd`, `--scope project|user|all`, and `--json`. `scan` and `agents` default to both scopes; other commands default to the project. `--scope all` works with `scan`, `agents` and `list`. Mutating deployment commands support `--dry-run`, and install/restore/update/rollback/import support `--adopt` for identical pre-existing content. The security scanner reports rule, severity, applicable file and line. `add`, `restore`, `update`, `rollback`, `import-lock`, `audit` and `verify` accept an explicit `--fail-on high` threshold.

Exit codes: `0` success, `1` invalid input, operational error or incomplete requested audit, `2` scan threshold exceeded, `3` ownership, integrity, recovery or lock conflict. JSON responses carry `schemaVersion: 1`. Operational errors appear on stderr.

## Supported targets

| Agent | Project scope | User scope |
| --- | --- | --- |
| Codex | `.agents/skills` | `~/.agents/skills` |
| Claude Code | `.claude/skills` | `~/.claude/skills` |
| Gemini CLI | `.agents/skills` (shared) | `~/.agents/skills` (shared) |
| Antigravity | `.agents/skills` (shared) | `~/.gemini/config/skills` |
| Cursor | `.agents/skills` (shared) | `~/.cursor/skills` |

Codex, Gemini CLI, Antigravity and Cursor share `.agents/skills` in project scope, so one deployment plan step covers all requested shared Agents. In user scope, Antigravity uses `~/.gemini/config/skills` and Cursor uses `~/.cursor/skills`, while Codex and Gemini share `~/.agents/skills`. Alternate `.codex/skills`, `.gemini/skills` and project `.cursor/skills` paths are included in read-only inventory. Custom roots, nested-scope management and plugin/system discovery are future work.

## Reproducibility and ownership

Commit `skillhub.json` and `skillhub.lock.json` to version control. A lock records the source, exact Git commit (for remote sources), Skill path, target agents, and a versioned SHA-256 digest of relative filenames and exact file bytes. The digest is independent of timestamps, empty directories and filesystem modes. Treat line ending changes as content changes. For portable local sources, commit the corresponding source folder too. External local sources remain recoverable from a matching cache or source path.

```text
project/
  skillhub.json
  skillhub.lock.json
  .skillhub/             local state, lock and recovery journal (ignored)
  .agents/skills/        deployed copies
  .claude/skills/        deployed copies
```

The standard content cache is `~/.skillhub/objects/sha256/`. `SKILLHUB_HOME` overrides the data directory. `SKILLHUB_USER_HOME` supplies an alternate user-scope root for isolated testing or an explicitly selected environment.

SkillHub tracks ownership locally. Existing unmanaged directories require explicit adoption and must exactly match the lock. Modified directories raise a conflict so their contents can be reviewed before replacement or removal. A fresh clone with committed generated Skill directories can use `restore --frozen --adopt` after inspection. `restore` preserves the manifest and lockfile bytes. Repeating `add` for the same locked source preserves the recorded version. The v0.2 CLI reads v0.1 state and records baseline history when updating an existing version for the first time; use v0.2 for subsequent management.

## Review, update and rollback

```sh
pnpm cli versions code-review
pnpm cli update code-review --dry-run --patch --fail-on high
pnpm cli update code-review --approve <approval-token> --fail-on high
pnpm cli rollback code-review --dry-run --offline --patch
pnpm cli rollback code-review --offline
```

For local Skills, edit the original source folder to create a new version. Remote updates resolve the configured ref again; a source pinned to a commit remains pinned until `--ref <branch|tag|commit>` selects another ref. Review tokens bind the old/new source and content, scanner versions, findings and severity threshold. Use `--require-review` to require a matching token before changes are applied; keep the same engine and threshold used by preview. History is stored in local state, content snapshots in the verified cache. Default rollback selects the previous distinct version and keeps the current requested Agents. `--to` chooses an exact history ID, full digest or commit. `--offline` retrieves historical content from the cache or an exact available local copy.

File summaries are available by default. `--patch` explicitly includes raw UTF-8 changes (including potentially sensitive text). Patches have per-file, total, time and file-count bounds; summaries identify omitted patches. Risk comparison matches equal engine/rule/severity/path/message findings across versions, so movement of an otherwise identical finding between lines is treated as retained.

## Security audit and lock migration

```sh
pnpm cli audit --fail-on high --format json
pnpm cli audit code-review --format sarif --output audit.sarif
pnpm cli import-lock skills-lock.json --agent codex --dry-run
```

For professional local analysis, install [Cisco Skill Scanner](https://github.com/cisco-ai-defense/skill-scanner) 2.3.3 in a Python virtual environment:

```sh
python -m venv .scanner-venv
# Activate the environment for your shell, then:
python -m pip install cisco-ai-skill-scanner==2.3.3
skill-scanner --version
pnpm cli audit --engine both --fail-on high
```

An absolute executable can be provided with `--scanner-path` or `SKILLHUB_CISCO_SCANNER`. Each requested engine receives verified temporary content. Cisco runs with local core analyzers, and the CLI normalizes its JSON output without copying snippets or descriptions containing potentially sensitive content. Coverage failure, timeout or unsupported scanner version yields an incomplete audit and a failing exit code. `add`, `restore`, `diff`, `update`, `rollback` and `import-lock` also accept `--engine both` to inspect candidate contents using both engines before deploying them.

Vercel import supports project lockfile version 2 with a public GitHub source, fixed full commit and verified whole-folder hash. The original Vercel hash is checked using its compatible CRLF and exclusion rules; the resulting SkillHub lock uses its own raw-byte digest. Existing directories require explicit `--adopt` with identical content, and existing links, renamed/version-1/unverified/file-only/subagent or other source types require manual migration. The upstream lockfile remains intact.

## Safety and limits

The scanner is a deterministic heuristic preview, with potential false positives and missed findings. Use `--dry-run` to examine the plan and risk findings before applying it. Staged content is limited to 2,000 filesystem entries, 10 MiB per file, 50 MiB total and a 1 MiB `SKILL.md`. Links, path collisions, nonportable names and special files are rejected. Source retrieval has the resource limits of the SDK; the local content limits apply after staging. The SDK receives telemetry-disabled settings, executes no Skill content in our flow, and will reject unsafe selected Skill links. The CLI does not send Skill contents to an AI service.

Actual file writes use explicit ownership checks, a workspace operation lock, same-filesystem staging and write-ahead recovery. Recovery protects externally modified paths. If the journal reports an unresolved external edit, keep the journal and backup directories and resolve the conflicting content before rerunning `recover`.

## Development

```text
packages/scanner/       Deterministic local risk rules and optional Cisco adapter
packages/core/          SDK provider, metadata, cache, inventory, read-only GUI helpers and transactions
packages/cli/           Commander CLI and bundled distribution
apps/desktop/           Electron + React + Vite desktop GUI, restricted IPC and Windows packager
tests/                  End-to-end CLI fixture tests
examples/               Example Skill
```

```sh
pnpm test
pnpm typecheck
```

Set `SKILLHUB_TEST_NETWORK=1` to include pinned GitHub source and real SDK lock migration tests. Set `SKILLHUB_TEST_CISCO` to an absolute Cisco 2.3.3 executable for a real integration test. The CI workflow is configured for the normal test suite on Windows, macOS and Linux with Node.js 22 and 24. Local results and platform verification are recorded in [docs/verification.md](docs/verification.md).

License: MIT. See [LICENSE](LICENSE), [third-party notices](THIRD_PARTY_NOTICES.md), [contributing](CONTRIBUTING.md) and [security](SECURITY.md).
