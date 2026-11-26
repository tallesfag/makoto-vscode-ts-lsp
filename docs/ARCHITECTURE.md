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
