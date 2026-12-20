# SkillHub (v0.1.0 Alpha)

Local-first, reproducible management for AI Agent Skills. Manage a project's Skills as locked dependencies, inspect their deployed content, and restore exact versions from another machine.

[简体中文](README.zh-CN.md) · [Architecture](docs/architecture.md) · [Roadmap](docs/roadmap.md)

## Status

This is a locally tested CLI alpha. Codex and Claude Code are the managed targets. The source and Agent registry provider is the published [`skills@1.11.0`](https://github.com/vercel-labs/skills) SDK. The SDK stages content in a temporary project; SkillHub manages the real deployments, immutable cache, local ownership, and transaction recovery.

## Quick start

Requirements: Node.js 22.20 or later, pnpm 11.25, and Git for remote sources.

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

The CLI can be packed locally with `pnpm --filter @skillhub/cli pack`. The resulting tarball installs a standalone `skillhub` executable. npm publication and public package naming are pending.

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

Global options are `--cwd`, `--scope project|user|all`, and `--json`. `scan` and `agents` default to both scopes; other commands default to the project. `--scope all` works with `scan`, `agents` and `list`. `init`, `add`, `restore` and `remove` support `--dry-run`. `add` and `restore` support `--adopt` to take ownership of pre-existing directories only when their content exactly matches the desired digest. The heuristic scanner reports findings with a rule, severity, file and line. `add`, `restore` and `verify` accept `--fail-on high` to enforce a high-severity threshold; install and restore leave Agent directories untouched when the threshold is exceeded.

Exit codes: `0` success, `1` invalid input or operational error, `2` local scan threshold exceeded, `3` ownership, integrity, recovery or lock conflict. JSON responses carry `schemaVersion: 1`. Operational errors appear on stderr.

## Supported targets

| Agent | Project scope | User scope |
| --- | --- | --- |
| Codex | `.agents/skills` | `~/.agents/skills` |
| Claude Code | `.claude/skills` | `~/.claude/skills` |

Shared paths may be visible to additional registered Agents (e.g. Gemini CLI). Each deployment plan reports this potential visibility. Legacy `.codex/skills` paths are included in read-only inventory. The alpha uses standard directory locations; Agent-specific custom roots, nested-scope management and plugin/system discovery are future work.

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

SkillHub tracks ownership locally. Existing unmanaged directories require explicit adoption and must exactly match the lock. Modified directories raise a conflict so their contents can be reviewed before replacement or removal. A fresh clone with committed generated Skill directories can use `restore --frozen --adopt` after inspection. `restore` preserves the manifest and lockfile bytes. Repeating `add` for the same locked source preserves the recorded version; release upgrades and version history will have dedicated commands in v0.2.

## Safety and limits

The scanner is a deterministic heuristic preview, with potential false positives and missed findings. Use `--dry-run` to examine the plan and risk findings before applying it. Staged content is limited to 2,000 filesystem entries, 10 MiB per file, 50 MiB total and a 1 MiB `SKILL.md`. Links, path collisions, nonportable names and special files are rejected. Source retrieval has the resource limits of the SDK; the local content limits apply after staging. The SDK receives telemetry-disabled settings, executes no Skill content in our flow, and will reject unsafe selected Skill links. The CLI does not send Skill contents to an AI service.

Actual file writes use explicit ownership checks, a workspace operation lock, same-filesystem staging and write-ahead recovery. Recovery protects externally modified paths. If the journal reports an unresolved external edit, keep the journal and backup directories and resolve the conflicting content before rerunning `recover`.

## Development

```text
packages/scanner/       Deterministic local risk rules
packages/core/          SDK provider, metadata, cache, inventory and transactions
packages/cli/           Commander CLI and bundled distribution
tests/                  End-to-end CLI fixture tests
examples/               Example Skill
```

```sh
pnpm test
pnpm typecheck
```

Set `SKILLHUB_TEST_NETWORK=1` to include the pinned public GitHub test. The CI workflow runs the normal test suite on Windows, macOS and Linux with Node.js 22 and 24. The current local results and platform limitations are recorded in [docs/verification.md](docs/verification.md).

License: MIT. See [LICENSE](LICENSE), [third-party notices](THIRD_PARTY_NOTICES.md), [contributing](CONTRIBUTING.md) and [security](SECURITY.md).
