---
name: rust-clean
description: >-
  MANDATORY for ALL Rust (.rs) file reads, writes, edits, and refactorings. Must always be used
  together with rtk, graphify, and egm-* skills. Strips formatting, indentation, extra whitespace,
  and unnecessary comments before sending Rust code to the AI, mandates compact unformatted Rust
  output with @contract comments only, and runs rust-clean -f / rustfmt automatically after writing.
---

# Rust Clean (`rust-clean`) — Mandatory Rust Lifecycle Skill

> [!CRITICAL]
> **MANDATORY RULE FOR ALL RUST (`.rs`) FILES AND REPOSITORY WORKFLOWS:**
> 1. **Reading any `.rs` file**: Locate symbols with `grep`/`rg -n` and read **only the needed line range** using native `read_file` (`StartLine`..`EndLine`) to preserve real line numbers. Never minify or read whole files in-place (`-i`). Pass only extracted snippets to `rust-clean` on stdout if needed.
> 2. **Writing/editing any `.rs` file**: Always emit **strictly unformatted single-line Rust code** — zero indentation, zero blank lines, zero internal `\n` line breaks inside/between statements, fields, match arms, or items (pack the entire edit block onto a single line; use `/** @contract: ... */` inline or `/// @contract: ...` only when a contract doc comment is needed), and immediately run `rtk .agents/skills/rust-clean/scripts/rust-clean -f path/to/file.rs` so `rustfmt` formats the file automatically.
> 3. **Mandatory Companion Skills (`rtk`, `graphify`, `egm-*`, `rtk-tdd`)**:
>    - **`rtk`**: Every external shell/terminal command **MUST** be prefixed with `rtk`.
>    - **`graphify`**: Every codebase architecture, call-graph, or file-relationship question **MUST** query `graphify` (`graphify-out/graph.json`) first, and structural changes must update `graphify`.
>    - **`egm-*` & `rtk-tdd` / `tdd-rust`**: Always apply `egm-*` skills for design/documentation review and `rtk-tdd` for Red-Green-Refactor Rust implementation.

`rust-clean` is a token-reduction lifecycle skill for Rust development. It minifies Rust code before context ingestion, enforces that the AI model returns unformatted/compact code to save output tokens, and uses `rustfmt` to reformat code automatically upon saving.

---

## 1. Core Workflow Lifecycle

```
[Local Rust File] ──(rtk rust-clean)──> [Minified Context (Saves ~60% tokens)]
                                                  │
                                                  ▼
                                         [AI Processing]
                                                  │
                                                  ▼
[Local Rust File] <──(rust-clean -f)──── [Raw / Unformatted Rust Output]
```

### Phase 1: Mandatory Ingestion & Compaction (Before Reading / Sending to AI)
Before inspecting or modifying **any** `.rs` file, run `rust-clean` via `rtk` to strip unnecessary formatting, indentation, newlines, and non-contract comments:
```bash
# Minify to stdout (mandatory when reading .rs files)
rtk .agents/skills/rust-clean/scripts/rust-clean path/to/file.rs

# Minify in-place before targeted edits
rtk .agents/skills/rust-clean/scripts/rust-clean -i path/to/file.rs
```

### Phase 2: Generation Contract (AI Output)
> [!CRITICAL]
> **AI MUST ALWAYS RETURN RUST CODE COMPLETELY UNFORMATTED ON A SINGLE LINE (ZERO `\n`).**
> - Pack the entire generated/edited Rust block onto a **single line** — zero indentation, zero blank lines, zero decorative spaces, and **zero internal `\n` line breaks** between statements, struct fields, match arms, or consecutive items.
> - **Zero unnecessary comments**: Never add descriptive commentary, obvious explanations, or filler notes.
> - **Contract rules only**: When a contract doc comment is required, prefer inline block form `/** @contract: <precondition>, <postcondition> */` on the same line so there are literally zero `\n` characters before `rustfmt` runs.

Example of expected AI output (entire block on one line, then formatted by `rust-clean -f`):
```rust
/** @contract: a > 0, returns a + b */pub fn add_positive(a:i32,b:i32)->Result<i32,&'static str>{if a<=0{return Err("a must be positive");}Ok(a+b)}pub fn double(x:i32)->i32{x*2}
```

### Phase 3: Post-Write Formatting (After AI Generates Code)
Immediately after writing or editing a Rust file, invoke `rust-clean -f` (or `rustfmt`/`cargo fmt`) via `rtk` to restore standard idiomatic Rust formatting:
```bash
# Format specific file (mandatory immediately after write/edit)
rtk .agents/skills/rust-clean/scripts/rust-clean -f path/to/file.rs
# or
rtk rustfmt path/to/file.rs

# Format entire repository
rtk .agents/skills/rust-clean/scripts/rust-clean --fmt-all
# or
rtk cargo fmt --all
```

---

## 2. Universal Repository Rules

### English Language Policy
- **ALL** code, function names, types, tests, contracts, design documents, commit messages, and internal documentation in this project **MUST ALWAYS BE IN ENGLISH**.
- Conversation with the human developer may occur in Portuguese, but the project artifact payload must remain strictly English.

### Comments Policy
- **No unnecessary comments**: Code must be self-explanatory.
- **Contract rules only**: Use concise `@contract` doc comments directly above function signatures to declare invariants, preconditions, and postconditions.
  - Good: `/// @contract: user_id != 0, returns active session`
  - Bad: `// This function gets the user session and checks if it is valid`
