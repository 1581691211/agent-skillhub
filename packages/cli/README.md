# SkillHub CLI 0.1.0 Alpha

Manage fixed-version AI Agent Skills with a local project manifest, lockfile, and recoverable deployments. Requires Node.js 22.20+ and Git for remote sources.

```sh
skillhub --help
skillhub init --agent codex,claude-code
skillhub add ./my-skill --dry-run
skillhub add ./my-skill
skillhub list
skillhub verify --fail-on high
skillhub restore --frozen --offline
```

The local source folder must contain `SKILL.md` with a matching Skill name and description. Public GitHub sources use `github:owner/repository` with optional `--skill` and `--ref`. `--scope user` manages standard user-level directories; the default scope is the current project. `--cwd` selects a different project root and `--json` emits versioned results.

The CLI uses the public `skills` SDK in an isolated staging directory. It manages actual Agent directories using ownership and content verification, with a write-ahead recovery journal. The local scanner reports heuristic findings. `--dry-run` previews installation and `--fail-on high` enforces a risk threshold. See `skillhub <command> --help` for each command.

The package is an alpha, with Codex and Claude Code standard paths as its managed targets. Development and source-level verification live in the SkillHub repository.
