# Security

The v0.1 alpha handles third-party Skill files as untrusted input. It supports local, heuristic checks and protects managed filesystem operations with explicit ownership checks and recoverable writes.

Report suspected vulnerabilities through a private GitHub Security Advisory once a public repository is available. Include the version, impact and reproduction steps using synthetic data, with credentials and personal paths omitted.

The current heuristic rules can miss harmful content or flag benign content. Agent-level permissions and source review remain important to the safe execution of Skills. External scanner integration is planned for v0.2.
