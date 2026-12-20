# v0.1.0 Alpha verification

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
