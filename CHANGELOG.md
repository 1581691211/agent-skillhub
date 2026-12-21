# Changelog

## 0.3.0 — Desktop Beta

- Added read-only Core helpers `projectSummary` and bounded `readSkillFile` for safe GUI inspection.
- Added the `apps/desktop` Electron + React + Vite + TypeScript desktop workbench with sandboxed preload IPC, native file/folder pickers, and atomic `<SKILLHUB_HOME>/desktop.json` preferences storage.
- Implemented all five v0.3 Beta views: **Library & Detail** (3-pane workbench, safe Markdown preview without raw HTML or auto-loaded remote images, bounded file viewer), **Projects** (multi-project switcher, embedded install wizard with dry-run plan preview, restore, verify, recover, Vercel v2 lock import, uninstall), **Review** (sticky approval-token header, risk delta, bounded unified diff, version history & offline rollback), **Audit** (builtin/Cisco coverage gate, severity filters, JSON/SARIF export), and **Settings** (system/light/dark theme, ZH/EN i18n, optional Cisco scanner config).
- Added real Electron end-to-end smoke verification (`pnpm desktop:smoke`) and deterministic Windows portable packaging (`pnpm desktop:pack` → `SkillHub.exe`).

## 0.2.0 — Alpha

- Added local version history, `versions`, `update`, `diff`, and explicit/offline `rollback`.
- Added bounded unified text patches, risk deltas, and optional review tokens tied to exact versions, scan results and policy.
- Added a dedicated `audit` command with JSON/SARIF, severity gating and optional Cisco Scanner 2.3.3 integration.
- Added verified Vercel v2 GitHub lock migration and Gemini CLI shared target support.
- Preserved v0.1 metadata compatibility and the existing transactional ownership protections.

## 0.1.0 — Alpha

- Added a modular TypeScript workspace and installable CLI package.
- Integrated the published `skills` SDK for Agent definitions and isolated, pinned GitHub Skill acquisition.
- Added project/user scope, locked versions, SHA-256 content cache, frozen restore, inventory and explicit adoption.
- Added dry-run deployment plans, ownership protection, per-workspace locks and recoverable transactions.
- Added local heuristic findings and configurable `add`, `restore` and `verify` policy thresholds.
- Added end-to-end fixtures, a sample Skill, bilingual documentation and cross-platform CI configuration.
