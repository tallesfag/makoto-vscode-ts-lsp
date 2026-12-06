const assert = require("node:assert/strict");
const { writeFileSync } = require("node:fs");
const { join } = require("node:path");
const vscode = require("vscode");

exports.run = async () => {
  const [workspace] = vscode.workspace.workspaceFolders ?? [];
  assert.ok(workspace, "open an Emme project workspace");
  const extension = vscode.extensions.getExtension("makoto.makoto-ts-lsp");
  assert.ok(extension);
  await extension.activate();

  const mainPath = join(workspace.uri.fsPath, "src", "main.mw");
  const uri = vscode.Uri.file(mainPath).with({ scheme: "emme" });
  const doc = await vscode.workspace.openTextDocument(uri);
  await vscode.languages.setTextDocumentLanguage(doc, "emme");
  await vscode.window.showTextDocument(doc);
  assert.match(doc.getText(), /\bMAIN\b/);
  const errors = vscode.languages.getDiagnostics(uri).filter((d) => d.severity === vscode.DiagnosticSeverity.Error);
  assert.deepEqual(errors.map((d) => d.message), []);
  if (process.env.EMME_INFERENCE_SMOKE_RECEIPT) {
    writeFileSync(process.env.EMME_INFERENCE_SMOKE_RECEIPT, "passed\n");
  }
};
