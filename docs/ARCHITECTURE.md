# Bridge architecture

Status: initial bridge and Rust stdio service implemented; advanced projection
and editor interactions remain separate work.

## Standard language service

TypeScript supplies the VS Code client and launches/connects to the Rust Emme language service. Completion, diagnostics, definitions, references and rename use standard LSP. The bridge does not parse Emme semantics independently.

The Rust server is owned by the Emme engine, consuming the language implementation. `emme-engine-lsp` uses the engine API and a bounded stdio JSON-RPC transport. Platform packaging selects the Linux or Windows engine binary separately from selecting a VS Code client build.

## Emme interactions

A custom document projection/UI supports multiple simultaneously expanded functions, including multiple editors and read-only views. Standard native Peek alone does not satisfy this requirement.

The physical MW file contains source and metadata. The integrated view hides tags without losing physical/visible mappings. Function identity is independent of display name and file path.

Engine transactions own staged edits, compilation and activation. Every mutation carries expected revisions; stale saves report a conflict. Saving one function must not close or overwrite another box. External changes are reconciled, never silently discarded.

The extension exposes edit, inspect, test, save and new-function interactions. Ctrl+V stays paste. User preferences can hide mouse actions while retaining commands, with a live preview of the resulting interface.

## Security and recovery

An extension or LSP message cannot grant live replacement authority. A secure correction uses an authorized session scoped to a function, revision and pinned contract; the trusted engine validates it independently.

AI changes to user-owned code require runtime confirmation. Other LSP servers and editor plugins do not obtain Emme recovery permissions automatically. The restricted recovery helper is not this full VS Code extension.

## Packaging and testing

Use Bun for TypeScript tooling. Keep client packaging independent of the runtime. The first bridge tests cover UTF-8 framing, startup and document notifications. Further CI must test source projection, Unicode/protocol positions, independent views, undo/save, stale revisions, server disconnect and malformed/oversized messages as those features are added.

Linux is first; Windows follows. The Makoto native editor is a different Rust product and does not require this bridge or VS Code.

## ID-backed names, save status and external files — 2026-10-26

Owner-approved responsibility split: the engine owns FunctionId/ResourceId, relationships and revisioned persistence; this client draws label-resolved code through the Rust language service/LSP and custom Emme projection API. Standard LSP is communication, not a renderer or a guarantee of ID-based canonical storage. A declaration rename changes the engine label record; refreshing visible references must not save/rewrite every caller. Call-site retargeting is a separate edit intent, not a global rename.

Streams carry view/document/expected source/projection revisions and ordered deltas; convert negotiated position units without flattening whole documents. Render drafts separately from approved semantic revisions. Names and resource labels are replaceable projections, not raw shared-memory pointers. Save UI distinguishes accepted-in-memory, queued, persisting, durable and failed; a bounded dirty-save barrier may complete while newer drafts remain pending.

A managed file-list rename/remap emits an explicit authorized engine intent. Internal project paths are project-root-relative; outside absolute paths are machine-local overrides. Direct path-text changes do not physically rename a file; ordinary String values and unrelated literals are not globally rewritten. files:: registered operations create resource-operand/effect bindings through validated dataflow; no TypeScript/client effect inference.

If a native editor file operation already occurred outside the Emme broker, report/reconcile the observation; do not execute it a second time or claim a globally atomic transaction. Raw external moves can show ResourceMappingLost and a manual Remap action. Candidate search is bounded, never a silent filename-similarity replacement. Waiting for a pending pre-I/O repair must not freeze the whole UI or retry an uncertain write. Headless behavior and enforcement remain owned by the engine/runtime.

Inferred immediate/planned effects are displayed facts, not editable permission grants. Plan construction is not performed I/O. The client cannot manufacture approval, capability, durable-save receipt or a successful remap by drawing it.

## Always-on daemon, live push reactivity, and inline expansion — 2026-11-26

- **Shared always-on Engine daemon (`emme-engine-headless`) + thin LSP bridge (`emme-engine-lsp`)**: `emme-engine-lsp` subscribes to the workspace's 0600 Unix socket (`.emme-engine/api.sock`) and forwards editor-agnostic CBOR `EngineEvent` push frames as JSON-RPC notifications (`emme/nodeChanged`, `emme/treeChanged`, `emme/verificationResult`, `textDocument/publishDiagnostics`). Any edit made by an AI agent (`emme-api`) or another editor propagates automatically to open VS Code tabs, active expanded blocks, and the Emme Explorer without polling.
- **Emme Explorer & Virtual Namespace Tabs**: The `Emme` tree view is placed at the top of VS Code's `explorer` container (natively separated from standard workspace files/folders). It displays only `main` (without `.mw`) and created Namespaces + their mapped entities, plus a **Criar Namespace** title button. Clicking a Namespace opens an editable `emme-ns:` virtual tab backed by `emme/readNamespaceBuffer` and `emme/updateNamespaceBuffer`; typing a function header maps it immediately into `<ns>/<id>.mw` and refreshes the Explorer via `emme/treeChanged`.
- **Multi-block `Ctrl+W` / `Ctrl+S` / `Esc` workflow**:
  - `Ctrl+W` (strictly scoped to `editorTextFocus && editorLangId == emme`): opens an inline editable block below the call site when outside a block; closes the block cleanly when inside a saved (`dirty == false`) block; **blocks closing** with a red border and red error message when inside an unsaved (`dirty == true`) block — never falling through to `closeActiveEditor`.
  - `Ctrl+S` inside an expanded block: sends raw unindented block lines directly to Rust (`emme/saveExpansion`, zero Emme syntax regex in TypeScript). Rust saves only the changed node, runs JIT `utest` + contracts for that owner, and broadcasts events. The expanded block remains open and clean with updated borders.
  - `Esc` inside an expanded block: discards unsaved inline edits and closes the block.
  - `src/expansion-state.ts` tracks `Map<string, ExpandedBlock[]>` per URI with dynamic `startLine`/`endLine` adjustment on every document edit.
- **Layered Visual Borders (`src/decorations.ts`)**:
  - **Red (Priority 1)**: failed `utest`/contract verification on save, or blocked `Ctrl+W` close attempt on a dirty block.
  - **Blue (left border)**: block has an attached contract (`has_contract == true`).
  - **Yellow (top/right/bottom border)**: block has no attached `utest` and no `[test-warning='none']`. Blue and Yellow coexist visually when a block has a contract and no `utest`.
