# Accepted decisions

2026-10-25: create makoto-ts-lsp for the TypeScript VS Code bridge. The product name does not move the actual LSP server or analysis into TypeScript; they remain Rust.

Confirmed: Bun tooling; no duplicate parser; standard LSP plus a distinct Emme engine API; simultaneous function expansions; metadata-bearing physical MW with projected views; engine-owned revision and activation checks.

The initial package, Bun scripts, VS Code metadata and Rust stdio service are now implemented. The bridge starts `emme-engine-lsp` and renders its standard LSP diagnostics; it does not infer grammar or implement a second analyzer. The Toy Language has not been supplied; no grammar is inferred from the interaction prototype.

2026-10-25 owner policy: every Rust/TypeScript implementation requires unit and integration tests, retained in this project and rerun through scripts/ci.sh. The local Rust executor has its own unit and CLI integration suites; missing/empty product suites are not passes. Test histories remain in ignored tests/logs, outside agent context by default. Hosted CI has not run locally.

## F-PROJECTION-RESOURCE-20261026

Owner confirms client-rendered labels over stable engine identities, ordered edit streams and incremental dirty-save status. Function declaration rename need not rewrite canonical callers. Managed file-list rename/remap is a separate authorized operation from editing text; paths/effect labels refresh from ResourceId, while arbitrary strings retain their meaning. Runtime graph/source validation, inference, broker authorization and persistence remain Rust engine/language responsibilities. This is planning, not an implemented UI feature.

## F-DAEMON-PUSH-EXPANSION-20261126

Confirmed and implemented in v0.2.0:
- `Ctrl+W` opens/closes inline expansion blocks (blocking close with red border/message when dirty); `Ctrl+S` saves only the edited node, runs JIT `utest` + contracts, propagates immediately across tabs/Explorer, and keeps the block open; `Esc` discards unsaved inline edits.
- Layered borders: Red (highest priority: verification failure or unsaved close attempt), Blue (left border for attached contract), Yellow (accent border for missing `utest` unless `[test-warning='none']`), with Blue+Yellow coexistence.
- Emme Explorer sits at the top of the `explorer` sidebar, showing only `main` (without `.mw`) and created Namespaces + mapped entities, with a **Criar Namespace** button and virtual editable `emme-ns:` namespace tabs.
- Zero Emme syntax regex in TypeScript (`src/expansion-state.ts` strips only the fixed 4-space UI box indent); pure state/model logic is isolated into `src/expansion-state.ts` and `src/explorer-model.ts` for Bun unit tests.
