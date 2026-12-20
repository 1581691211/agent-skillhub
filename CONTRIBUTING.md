# Contributing

Use Node.js 22.20+ and pnpm 11.25. Run `pnpm install --frozen-lockfile`, then `pnpm test`. Keep business logic in Core and reusable local risk rules in Scanner. Run fixtures in a temporary project with an isolated `SKILLHUB_HOME` and `SKILLHUB_USER_HOME`.

For a pull request, describe the user-facing behavior, recovery/ownership implications, and the verification performed. New source or Agent adapters need representative path and error fixtures. Dependency updates require tests and a review of the package's license and public advisories.
