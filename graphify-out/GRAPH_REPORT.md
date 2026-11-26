# Graph Report - makoto-vscode-ts-lsp  (2026-11-26)

## Corpus Check
- 42 files · ~12,141 words
- Verdict: corpus is large enough that graph structure adds value.
- Unclassified: 10 file(s) not represented in the graph (top: .mw 6, (none) 3, .lock 1)

## Summary
- 315 nodes · 442 edges · 26 communities (14 shown, 12 thin omitted)
- Extraction: 96% EXTRACTED · 4% INFERRED · 0% AMBIGUOUS · INFERRED: 17 edges (avg confidence: 0.85)
- Token cost: 0 input · 0 output

## Graph Freshness
- Built from commit: `f83dbf1e`
- Run `git rev-parse HEAD` and compare to check if the graph is stale.
- Run `graphify update .` after code changes (no API cost).

## Community Hubs (Navigation)
- Tasks
- extension.ts
- reactive-session.test.ts
- lib.rs
- package.json
- steps
- repository
- contributes
- cli.rs
- EmmeEngineClient
- expansion.ts
- compilerOptions
- ci.sh
- install_vscode.sh
- fake-engine.ts
- AGENTS.md
- make_tar_dist.sh
- package_vsix.sh
- empty.sh
- fail.sh
- mutate.sh
- pass.sh
- slow.sh
- test-harness

## God Nodes (most connected - your core abstractions)
1. `EmmeEngineClient` - 18 edges
2. `activate()` - 12 edges
3. `ProjectionFileSystem` - 11 edges
4. `repository` - 10 edges
5. `compilerOptions` - 10 edges
6. `contributes` - 9 edges
7. `registerExpansion()` - 9 edges
8. `readProjection()` - 8 edges
9. `steps` - 7 edges
10. `engine()` - 7 edges

## Surprising Connections (you probably didn't know these)
- `activate()` --calls--> `canApplyProjection()`  [EXTRACTED]
  src/extension.ts → src/document-sync.ts
- `activate()` --calls--> `projectionEdit()`  [EXTRACTED]
  src/extension.ts → src/document-sync.ts
- `engine()` --calls--> `EmmeEngineClient`  [EXTRACTED]
  src/extension.ts → src/engine-client.ts
- `activate()` --calls--> `registerExpansion()`  [EXTRACTED]
  src/extension.ts → src/expansion.ts
- `activate()` --calls--> `readProjection()`  [EXTRACTED]
  src/extension.ts → src/projection-client.ts

## Import Cycles
- None detected.

## Communities (26 total, 12 thin omitted)

### Community 0 - "Tasks"
Cohesion: 0.07
Nodes (25): Bridge architecture, Emme interactions, ID-backed names, save status and external files — 2026-10-26, Packaging and testing, Security and recovery, Standard language service, Accepted decisions, F-PROJECTION-RESOURCE-20261026 (+17 more)

### Community 1 - "extension.ts"
Cohesion: 0.11
Nodes (13): EmmeExplorer, NsNode, registerExplorer(), activate(), engine(), physical(), Position, projected() (+5 more)

### Community 2 - "reactive-session.test.ts"
Cohesion: 0.14
Nodes (9): canApplyProjection(), DocumentRequests, projectionEdit(), EmmeMetadataLine, findEmmeMetadataLines(), ProjectionTransport, readProjection(), writeProjection() (+1 more)

### Community 3 - "lib.rs"
Cohesion: 0.11
Nodes (16): atomic_write(), bun_summaries_are_supported(), collect_sources(), deadlines_are_bounded(), json_strings_escape_controls(), multiple_summaries_accumulate(), names_are_bounded(), Outcome (+8 more)

### Community 4 - "package.json"
Cohesion: 0.09
Nodes (26): activationEvents, categories, description, devDependencies, bun-types@^1.2.0, @types/node@^22.10.0, @types/vscode@^1.90.0, typescript@^5.7.0 (+18 more)

### Community 5 - "steps"
Cohesion: 0.08
Nodes (23): runs-on, steps, timeout-minutes, jobs, checks, name, on, pull_request (+15 more)

### Community 6 - "repository"
Cohesion: 0.08
Nodes (23): patterns, patterns, patterns, patterns, patterns, name, patterns, patterns (+15 more)

### Community 7 - "contributes"
Cohesion: 0.09
Nodes (23): properties, title, contributes, colors, commands, configuration, grammars, keybindings (+15 more)

### Community 8 - "cli.rs"
Cohesion: 0.15
Nodes (12): copy_stage_script(), deadline_is_enforced(), empty_suites_cannot_pass(), executable_errors_are_not_success(), failure_exit_code_and_history_survive_a_later_success(), invalid_names_cannot_escape_log_directory(), NEXT, source_edits_invalidate_the_receipt() (+4 more)

### Community 9 - "EmmeEngineClient"
Cohesion: 0.19
Nodes (6): EmmeEngineClient, EngineNotification, encodeMessage(), findBytes(), LspFrameParser, RpcValue

### Community 10 - "expansion.ts"
Cohesion: 0.26
Nodes (12): applyDecoration(), cancelExpansion(), clearDecoration(), codeLensEmitter, enterEditMode(), expandAtCursor(), ExpansionState, getCodeLenses() (+4 more)

### Community 11 - "compilerOptions"
Cohesion: 0.17
Nodes (11): compilerOptions, esModuleInterop, forceConsistentCasingInFileNames, module, moduleResolution, outDir, skipLibCheck, strict (+3 more)

### Community 12 - "ci.sh"
Cohesion: 0.40
Nodes (5): BUN_INSTALL_CACHE_DIR, CARGO_BUILD_JOBS, require_product(), ci.sh script, TMPDIR

### Community 13 - "install_vscode.sh"
Cohesion: 0.83
Nodes (3): detect(), install_vscode.sh script, usage()

## Knowledge Gaps
- **4 isolated node(s):** `CARGO_BUILD_JOBS`, `TMPDIR`, `BUN_INSTALL_CACHE_DIR`, `test-harness`
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 153 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **12 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `EmmeEngineClient` connect `EmmeEngineClient` to `extension.ts`, `expansion.ts`, `reactive-session.test.ts`?**
  _High betweenness centrality (0.020) - this node is a cross-community bridge._
- **What connects `CARGO_BUILD_JOBS`, `TMPDIR`, `BUN_INSTALL_CACHE_DIR` to the rest of the system?**
  _4 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `Tasks` be split into smaller, more focused modules?**
  _Cohesion score 0.06666666666666667 - nodes in this community are weakly interconnected._
- **Why does `contributes` connect `contributes` to `package.json`?**
  _High betweenness centrality (0.015) - this node is a cross-community bridge._
- **Should `extension.ts` be split into smaller, more focused modules?**
  _Cohesion score 0.10804597701149425 - nodes in this community are weakly interconnected._
- **Should `reactive-session.test.ts` be split into smaller, more focused modules?**
  _Cohesion score 0.1402116402116402 - nodes in this community are weakly interconnected._
- **Should `lib.rs` be split into smaller, more focused modules?**
  _Cohesion score 0.11396011396011396 - nodes in this community are weakly interconnected._