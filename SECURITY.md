# Security

The v0.2 alpha handles third-party Skill files as untrusted input. It supports local heuristic and optional Cisco security checks, exact content review tokens, version history and recoverable writes with explicit ownership checks.

Report suspected vulnerabilities through a private GitHub Security Advisory once a public repository is available. Include the version, impact and reproduction steps using synthetic data, with credentials and personal paths omitted.

Security detectors can miss harmful content or flag benign content. Agent-level permissions and source review remain important to safe execution. Explicitly requested incomplete scanner coverage is treated as a failed audit. Cisco is pinned to version 2.3.3 and runs local analyzers against validated temporary content.
