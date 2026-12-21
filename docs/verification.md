# Verification history

## v0.3.2 Desktop Beta reliability & release hardening verification

Verified locally on Windows (Node.js 24.16.0, pnpm 11.25.0, Electron 45.8.2) and via three-OS GitHub Actions CI (`ubuntu-latest`, `windows-latest`, `macos-latest` × Node.js 22 & 24).

| Check | Result |
| --- | --- |
| Clean TypeScript composite build (`tsc -b --force`) | Pass |
| Desktop unit & service tests (`pnpm desktop:test`) | 28/28 pass (7 test files) |
| Core + CLI E2E suite (`pnpm test`: `tests/mvp.test.ts` + `tests/v031.test.ts`) | 31/31 local pass (including unified policy gate across all mutation paths, disabled rollback invariance, and version sync check; 3 opt-in network/Cisco tests skipped) |
| Windows portable packaging & live Electron smoke (`pnpm desktop:pack` + `smoke.mjs --exe .../SkillHub.exe`) | Pass (`packaged: true`, 25/25 checks, 0 errors) |
| Real Electron GUI screenshot capture (`docs/assets/desktop-library.png`, `desktop-review.png`) | Pass (27/27 smoke checks, 0 errors) |
| Automated release workflow (`.github/workflows/release.yml`) | Tag-triggered 3-OS verify + Windows portable ZIP + CLI `.tgz` + `SHA256SUMS.txt` + build provenance attestation |

## v0.3.1 Desktop Beta governance & lifecycle verification

Verified locally on Windows with Node.js 24.16.0, pnpm 11.25.0 and Electron 45.8.2.

| Check | Result |
| --- | --- |
| Workspace TypeScript composite check (`pnpm typecheck`) | Pass |
| Desktop build (`pnpm desktop:build`) | Pass |
| Desktop unit & service tests (`pnpm desktop:test`) | 28/28 pass (7 test files incl. full M1–M4 `DesktopService` integration) |
| Core + CLI E2E suite (`pnpm test`: `tests/mvp.test.ts` + `tests/v031.test.ts`) | 28/28 local pass (3 opt-in network/Cisco tests skipped) |
| Real user-scope Agent detection (`pnpm cli --scope user agents --json`) | Pass (`antigravity` detected at `~/.gemini/config/skills`) |
| Windows portable packaging & live Electron smoke (`pnpm desktop:pack` + `smoke.mjs --exe .../SkillHub.exe`) | Pass (`packaged: true`, 25/25 checks, 0 errors) |

## v0.3.0 Desktop Beta verification

Verified locally on Windows with Node.js 24.16.0, pnpm 11.25.0 and Electron 45.8.2.

| Check | Result |
| --- | --- |
| Workspace TypeScript composite check (`pnpm typecheck`) | Pass |
| Desktop build (`pnpm desktop:build`, Main + CJS Preload + Vite Renderer) | Pass |
| Desktop unit & service tests (`pnpm desktop:test`) | 27/27 pass (7 test files: preferences, service, SafeMarkdown, libraryModel, projectsModel, reviewModel, auditModel) |
| Core read-only GUI helpers + v0.1/v0.2 CLI regression (`pnpm test`) | 23/23 local pass (3 opt-in live network/Cisco tests skipped) |
| Real Electron dev E2E smoke (`pnpm desktop:smoke`) | Pass (25/25 checks, 0 console/page/load errors, sandbox & SafeMarkdown XSS/link/image guards verified) |
| Windows portable packaging (`pnpm desktop:pack`) | Pass (`apps/desktop/release/SkillHub-win32-x64/SkillHub.exe`, pruned runtime deps only) |
| Real Electron packaged E2E smoke (`--exe .../SkillHub.exe`) | Pass (`packaged: true`, 25/25 checks, 0 console/page/load errors) |
| `pnpm audit --json` (full workspace incl. Electron/React/Vite) | Zero reported advisories |

Pending external verification: macOS/Linux desktop packaging, GitHub-hosted three-OS CI runs, and optional online Discover catalog integration (planned for v0.3.1).

## v0.2.0 Alpha verification

Verified locally on Windows with Node.js 24.16.0, pnpm 11.25.0, Python 3.13.14 and Cisco Skill Scanner 2.3.3 installed in an isolated Python environment.

| Check | Result |
| --- | --- |
| Frozen dependency install and TypeScript/CLI build | Pass |
| Full v0.1 regression plus v0.2 E2E with real GitHub and Cisco gates | 19/19 pass (62.41 seconds) |
| Actual pinned GitHub install and real Vercel SDK v2 lock generation/import | Pass |
| Remote commit switch and offline rollback; local source updates and rollback | Pass |
| v0.1 state migration, history, exact approval token and stale-token rejection | Pass |
| Ownership protection, atomic multi-Skill updates, cache recovery and shared Codex/Gemini target | Pass |
| Real Cisco preinstall scan and installed-content audit, SARIF and failed-scanner gate | Pass |
| Independent npm installation of `@skillhub/cli@0.2.0`, add, diff, approved update, history, offline rollback, dual-engine audit, verify | Pass |
| `pnpm audit --json` (Node dependency graph) | Zero reported advisories |
| Python `pip check` in the optional scanner environment | No broken requirements |

The GitHub tests use real `vercel-labs/skills` commits `97dc068369c333513f644050f39315cb745d73d4` and `e38ab1b76b41809728763c3be2593e94d288b012`. The tests generated the upstream project lock using its actual SDK, verified its hash, imported with explicit adoption, preserved the upstream lock bytes, switched commits, and rolled back offline. Local risky content fixtures were text-only and executed no Skill instructions. The packaged CLI emitted a SARIF 2.1.0 report with complete requested engine coverage.

GitHub-hosted CI now includes standard Windows/macOS/Linux checks and an optional manually dispatched live GitHub/Cisco integration job. Hosted runs and native Agent runtime checks remain pending. Gemini was verified through the CLI's physical deployment and inventory fixtures. The separate Python scanner environment was dependency-consistency checked; the npm audit result pertains to the Node dependency graph.

## v0.1.0 Alpha verification

Local environment: Windows, Node.js 24.16.0, pnpm 11.25.0, npm 11.13.0 and Git 2.55.0.

| Check | Result |
| --- | --- |
| Frozen dependency installation with installation scripts disabled | Pass |
| TypeScript composite build and CLI bundle | Pass |
| CLI end-to-end fixtures with `SKILLHUB_TEST_NETWORK=1` | 11/11 pass |
| Public GitHub fixed-commit source, SDK staging, offline restore | Pass |
| Public GitHub default-branch commit resolution, dry run | Pass; zero project files created and no data store written |
| Packed `@skillhub/cli@0.1.0` installed in a separate npm directory | Pass |
| Installed `skillhub` executable, add/verify/list/remove/verify | Pass |
| `pnpm audit --json` after security dependency upgrades | Zero reported advisories |

The test suite covers two-Agent copy installation, dry-run purity, lock bytes, repeated add, portable local sources on a fresh project, pre-existing directory protection, explicit adoption, modified-file conflicts, frozen-source mismatch before any deployment, user scope, legacy inventory, heuristic risk thresholds before and after installation, unsafe links, simulated interrupted recovery, operation locking, and a real pinned GitHub source.

The GitHub fixture pins `vercel-labs/skills` at `97dc068369c333513f644050f39315cb745d73d4` and selects `find-skills`. The separate package smoke test uses the repository's harmless sample Skill. Actual user Agent directories are outside the test roots.

The dependency audit initially identified issues in the older YAML, Zod, Vitest and esbuild versions. These were upgraded to patched releases; the Vite transitive esbuild dependency uses the patched version via an override. The clean audit result is the registry's reported state at the time of verification.

The CI workflow is configured for Windows, macOS and Linux with Node.js 22 and 24, including installed-package smoke tests. The three-OS workflow awaits a GitHub-hosted run. Current verification establishes Windows behavior with Node.js 24, including the actual published SDK. Additional registered Agents require individual runtime compatibility tests. The local scanner is an initial heuristic layer, with broader security integrations and performance comparisons planned for v0.2+.
