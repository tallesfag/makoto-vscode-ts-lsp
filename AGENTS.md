# VS Code bridge instructions

- Speak Portuguese with the owner; repository prose, comments and diagnostics are English.
- Follow /home/tallesfag/.codex/RTK.md. Use shared emme-developer and makoto-plan through .agents/skills.
- TypeScript is permitted only for this VS Code bridge. Use Bun, never npm/npx.
- Do not implement a Emme parser, type checker, compiler or runtime here. Standard LSP and the separately authorized engine API are distinct boundaries.
- Keep filesystem projections, source maps, document revisions and engine authorization coherent. The UI is not trusted to validate or activate candidates.
- Multiple editable/read-only boxes are required; one native Peek widget is not a substitute.
- Preserve Ctrl+V paste, dirty drafts, independent saves and live-preview user preferences.
- Do not introduce Python product build scripts or make VS Code a runtime dependency.
- Current scope is scaffold and contracts. Do not claim a runnable extension or install dependencies until implementation is requested.
- Every Rust or TypeScript implementation/change requires unit and integration tests. Reuse `bash scripts/ci.sh` and saved test suites; extend regressions, do not regenerate disposable tests each turn.
- Read docs/TESTING.md for stage commands and receipts. Do not load historical demos or full old logs by default; missing product tests are not a pass.
- Keep repository links local; preserve unrelated files and require measured evidence for performance or target-support claims.
