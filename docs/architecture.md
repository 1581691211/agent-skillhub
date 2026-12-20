# Architecture

```mermaid
flowchart TD
  CLI[Commander CLI] --> Core[SkillHub Core]
  Core --> SDK[skills SDK]
  SDK --> Stage[Isolated source staging]
  Core --> Local[Local Skill reader]
  Stage --> Tree[Portable tree validation and digest]
  Local --> Tree
  Tree --> Scanner[Static heuristic scanner]
  Tree --> Store[Content-addressed cache]
  Core --> Plan[Deployment plan and ownership]
  Core --> Metadata[Manifest, lock and local state]
  Plan --> Tx[Write-ahead transaction]
  Store --> Tx
  Tx --> Targets[Agent directories]
  Tx --> Metadata
```

The CLI maps input to core operations and stable JSON results. The core resolves known Agent directories from the published SDK registry, stages GitHub candidates in an isolated temporary project, and uses its own validated tree snapshot for cache and deployment. A local Skill source is a single validated folder. Scanner findings carry rule IDs and paths with no matching secret text.

## Persisted state

- `skillhub.json` stores the default agents and the requested source and agents for each dependency.
- `skillhub.lock.json` pins the same dependency set to an exact Git commit where applicable and an algorithm-tagged content digest.
- `.skillhub/state.json` stores ownership records per Skill and physical Agent target. User-scope state lives under the data directory.
- `.skillhub/transaction.json` stores before and after metadata, expected original/new digests and planned target changes before writing them.
- Objects are kept in `<dataHome>/objects/sha256/<digest>` and verified before deployment and cache reuse.

The schema is versioned. Manifest and lockfile dependency sets must match. An identical existing target without ownership can be adopted explicitly. Drifted or unrelated directories produce conflicts. The v1 hash uses sorted UTF-8 relative file paths, NUL-delimited lengths and exact bytes, with portable path separators. Relative filenames, sizes and bytes are covered; permissions, timestamps and empty directories are outside this fingerprint.

## Transaction protocol

An operation takes a workspace filesystem lock, attempts pending recovery, reads metadata, resolves and verifies desired content and builds a complete deployment plan. After verifying the current targets, it writes the journal. Each target is staged under its Agent parent, with the previous target moved to a temporary backup before replacement. Metadata is replaced atomically per file. A committed marker is recorded before cleaning backups. The next mutating command or `recover` can roll back a prepared operation or clean a committed one. Recovery compares digests to protect external changes.

Project root and user root are explicit. The alpha supports standard Codex and Claude Code paths with read-only legacy Codex inventory. The shared directory may be consumed by other agents. More complex path adapters will follow compatibility testing.

## Public dependencies

`skills` supplies the remote resolver and temporary copy installer. `yaml` parses frontmatter, Zod validates data, Commander parses CLI arguments, and proper-lockfile protects workspace operations. The npm CLI bundle contains the internal Core and Scanner; those runtime npm dependencies are installed normally in the consuming environment.
