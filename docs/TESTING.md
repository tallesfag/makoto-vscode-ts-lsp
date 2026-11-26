# Persistent testing and CI

Owner policy (2026-10-25): every Rust or TypeScript implementation/change must include meaningful unit AND integration tests. Save tests in the project, rerun the existing commands, and add regression cases only for changed behavior. Do not regenerate disposable test programs on each agent turn.

## One local entry point

Run from this project:

- bash scripts/ci.sh tooling: format/syntax checks and unit/integration tests of the standalone developer executor.
- bash scripts/ci.sh unit: product unit tests.
- bash scripts/ci.sh integration: product integration tests.
- bash scripts/ci.sh check: product formatting/lint or TypeScript type checking.
- bash scripts/ci.sh build: product build.
- bash scripts/ci.sh all: all stages; stops on the first failure.

The executor is a separate, dependency-free Rust crate in tools/test-harness, with its own authored unit tests and CLI integration tests. Each project owns its local copy; no sibling checkout or central agent package is needed to run it. It is developer tooling, never part of a product runtime.

The Linux host entry point needs Bash, Cargo/rustfmt, GNU timeout and sha256sum. TypeScript product stages additionally need Bun and installed locked dependencies. No script installs local dependencies automatically. Python is not invoked by these test or build paths. Windows/Makoto execution of this host harness has not been validated; do not imply native target support from Linux results.

## Evidence and failures

Every executed stage keeps an immutable tests/logs/<run>-<stage>/ directory with output.log and result.json. latest-run.json, latest-<stage>.json and latest-failure.json are pointers/copies for navigation. Success never erases failure history. Generated logs and targets are ignored by version control; source tests and lockfiles are not.

Receipts include the command, exit code, elapsed time, source SHA-256 inventory, and passing-test count. The inventory covers authored code/config/docs, excluding generated output, dependencies, linked agent trees and archived UI assets; it is scoped change detection, not an artifact authorization or full build-provenance proof. Source changes during a run invalidate a successful result.

The executor uses argument arrays, not shell evaluation of user strings, and does not dump environment variables. Logs may contain command output: never put credentials in test arguments or fixtures. Default wall timeout is 300 seconds with a 5-second kill grace; CI_TIMEOUT_SECONDS accepts 1..3600. A forced interruption can leave an incomplete run directory, which is not a passing receipt; rerun the saved stage. Prior completed receipts remain intact.

Unit/integration/tooling stages require a positive test summary. Zero tests, ignored-only suites, a missing executable, a failed command or a timeout cannot silently pass. A summary count prevents empty-suite success; it does not establish assertion quality or per-function coverage. Review tests against the changed contract and include failure/negative cases.

## Product stages

The TypeScript product manifest and saved unit/integration suites are now
present. Product stages run Bun's authored tests, `tsc --noEmit` and the Bun
extension build. The Rust language service remains an independently tested
consumer in `emme_engine`; TypeScript CI does not replace that engine test with
a fake Emme parser.

Default CI runs the tooling stage plus all product stages. Hosted CI has not
been executed merely because its YAML parses locally.

Historical UI samples are manual-only and not part of the default test stage, source inventory or agent reading path. Their files are preserved. Use small summaries and relevant receipts on resumption, opening a full failure log only when needed.

## Test placement

TypeScript product unit tests live in tests/unit/**/*.test.ts or *.spec.ts. Product integration tests live separately in tests/integration with the same extensions. Both run with Bun's saved test runner. package.json must expose typecheck and build scripts; commit the product lockfile and install dependencies explicitly (CI uses bun install --frozen-lockfile).

Use controlled Rust-service fixtures/adapters for protocol integration; test source mappings, stale revisions, malformed messages and disconnects. UI/protocol tests do not substitute for sandbox or Rust-engine validation. No independent Emme parser is introduced to make bridge tests pass.

## Current suites (2026-11-26)

- **Unit (`tests/unit/*.test.ts`)**: `protocol.test.ts` (UTF-8 framing, coalesced frames, oversize/missing header fail-closed), `document-sync.test.ts`, `metadata.test.ts`, `projection-client.test.ts`, `expansion-state.test.ts` (multi-block dynamic line tracking, `Ctrl+W`/`Ctrl+S`/`Esc`, layered Red/Blue/Yellow borders, external push), `explorer-model.test.ts` (`main` without `.mw`, hidden configs, `emme-ns:` virtual tabs, anchor resolution).
- **Integration (`tests/integration/*.test.ts`)**: `engine-client.test.ts`, `projection.test.ts`, `reactive-session.test.ts`, `expansion.test.ts`, `namespace-crud.test.ts`, `ai-push-propagation.test.ts` (real `emme-engine-headless` + `emme-api` AI mutation -> live `emme/nodeChanged` & `emme/verificationResult` push to `EmmeEngineClient` + `emme/updateNamespaceBuffer` live function mapping).
- Note: `bash scripts/ci.sh check` requires `tsc` (`node_modules` installed explicitly via `bun install`); `tooling`, `unit`, `integration`, and `build` run cleanly with Bun alone.
