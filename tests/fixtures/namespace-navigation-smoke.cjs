const assert = require("node:assert/strict");
const { writeFileSync } = require("node:fs");
const { join } = require("node:path");
const vscode = require("vscode");

exports.run = async () => {
  const [workspace] = vscode.workspace.workspaceFolders ?? [];
  assert.ok(workspace, "open an Emme project with a search namespace");
  const extension = vscode.extensions.getExtension("makoto.makoto-ts-lsp");
  assert.ok(extension);
  await extension.activate();

  const root = vscode.Uri.file(join(workspace.uri.fsPath, "src", "main.mw"));
  const uri = vscode.Uri.from({
    scheme: "emme-ns",
    path: "/search",
    query: new URLSearchParams({ root: root.toString(), ns: "search" }).toString(),
  });
  const document = await vscode.workspace.openTextDocument(uri);
  await vscode.languages.setTextDocumentLanguage(document, "emme");
  await vscode.window.showTextDocument(document);
  const original = document.getText();
  assert.match(original, /\bfn\s+|\bfunção\s+/);
  const symbols = await vscode.commands.executeCommand("vscode.executeDocumentSymbolProvider", uri);
  assert.ok(Array.isArray(symbols), "the document symbol provider did not respond");
  const errors = vscode.languages.getDiagnostics(uri).filter((item) => item.severity === vscode.DiagnosticSeverity.Error);
  assert.deepEqual(errors.map((item) => item.message), []);
  assert.equal(document.getText(), original);
  assert.equal(Buffer.from(await vscode.workspace.fs.readFile(uri)).toString(), original);
  assert.equal(document.isDirty, false);
  if (process.env.EMME_NAMESPACE_SMOKE_RECEIPT) {
    writeFileSync(process.env.EMME_NAMESPACE_SMOKE_RECEIPT, "passed\n");
  }
};
