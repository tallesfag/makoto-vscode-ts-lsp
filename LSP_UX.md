# VS Code UX for Emme

The extension transports edits and displays Engine responses. The Rust
language server adapts the Engine to LSP. The Lang frontend defines Emme syntax,
types and optimization decisions.

## Checklist

- [ ] Open an editable namespace and type a function. Check versioned drafts,
  live diagnostics, dependent projections and the Explorer after saving.
- [ ] Verify Unicode ranges and error clearing for file, node and namespace tabs.
  Exercise concurrent local typing and Engine notifications from another client.
- [ ] Use Enter after a function header and check indentation, closing marker and
  cursor placement. Use `=` to check the restore preview for the matching
  namespace. Verify the keep-new-function choice and standard paste behavior.
- [ ] Check Engine-generated edits in light purple with an explanation. Undo the
  edit, then repeat and save it. Verify that diagnostics stay visible after saving
  an invalid buffer as a shadow draft.
- [ ] Check the optimization hover and verify that its profile and decisions
  match the Engine response.
- [ ] Check `Emme: Build Saved Snapshot` in the command palette and the Emme
  Explorer toolbar. Exercise a saved revision, unsaved edits and a stale
  snapshot. The command reports the artifact or displays the Engine error.
- [ ] Recheck Ctrl+W, independent Ctrl+S and Esc in inline expansions.

The extension sends document URI and version with namespace edits and uses the
Engine's saved baseline when committing the buffer. It applies returned edits
only while their document version is current. Standard LSP diagnostics drive
the Problems collection. Build and editor actions use the Engine's custom
JSON-RPC methods and run through the same Rust service.

See [bridge architecture](docs/ARCHITECTURE.md) and
[test stages](docs/TESTING.md).

## Verified behavior

- [x] Integration tests exercise diagnostics and their clearance with a
  versioned namespace URI.
- [x] The real Extension Host smoke test checks typing an error, fixing it,
  scaffolding a function with Enter and building a saved snapshot.
