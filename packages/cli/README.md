# SkillHub CLI 0.2.0 Alpha

Manage fixed-version AI Agent Skills with a local project manifest, lockfile, and recoverable deployments. Requires Node.js 22.20+ and Git for remote sources.

```sh
skillhub --help
skillhub init --agent codex,claude-code
skillhub add ./my-skill --dry-run
skillhub add ./my-skill
skillhub list
skillhub verify --fail-on high
skillhub restore --frozen --offline
skillhub versions
skillhub update my-skill --dry-run --patch --fail-on high
skillhub update my-skill --approve <approval-token> --fail-on high
skillhub rollback my-skill --offline
skillhub audit --fail-on high --format sarif
```

The local source folder must contain `SKILL.md` with a matching Skill name and description. Public GitHub sources use `github:owner/repository` with optional `--skill` and `--ref`. `--scope user` manages standard user-level directories; the default scope is the current project. `--cwd` selects a different project root and `--json` emits versioned results.

The CLI uses the public `skills` SDK in an isolated staging directory. It manages actual Agent directories using ownership and content verification, with a write-ahead recovery journal. The local scanner reports heuristic findings. `--dry-run` previews installation and `--fail-on high` enforces a risk threshold. See `skillhub <command> --help` for each command.

The package is an alpha, with Codex, Claude Code and Gemini CLI standard paths as its managed targets. Codex and Gemini share the same physical target. `versions` shows current and historical locked content. Version review tokens bind the exact candidate and requested scan policy. The `audit` command supports JSON/SARIF and optional Cisco Skill Scanner 2.3.3 via `--engine both` with `--scanner-path`. See `skillhub --help` for verified Vercel lock import and further options. Development and source-level verification live in the SkillHub repository.
