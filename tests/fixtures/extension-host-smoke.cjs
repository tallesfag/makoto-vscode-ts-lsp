const assert = require("node:assert/strict");
const { existsSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const vscode = require("vscode");

async function waitFor(condition, message) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail(message);
}

exports.run = async () => {
  const [workspace] = vscode.workspace.workspaceFolders ?? [];
  assert.ok(workspace, "open the disposable Emme workspace");
  const extension = vscode.extensions.getExtension("makoto.makoto-ts-lsp");
  assert.ok(extension);
  await extension.activate();
  const uri = vscode.Uri.file(join(workspace.uri.fsPath, "src", "main.mw")).with({ scheme: "emme" });
  const document = await vscode.workspace.openTextDocument(uri);
  await vscode.languages.setTextDocumentLanguage(document, "emme");
  const editor = await vscode.window.showTextDocument(document);
  const replace = (text) => editor.edit((edit) => {
    edit.replace(new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)), text);
  });
  await replace("MAIN << i64:\n    let broken =\n-\n");
  await waitFor(() => vscode.languages.getDiagnostics(uri).length > 0, "typing an error did not update Problems");
  await replace("MAIN << i64:\n    42\n-\n");
  await waitFor(() => vscode.languages.getDiagnostics(uri).length === 0, "fixing the source did not clear Problems");
  await replace("MAIN << i64:\n    let seed = 10.\n    if seed == 10:\n        42i64\n    - _:\n        0i64\n    -\n-\n");
  await waitFor(() => /let seed: i32 = 10/.test(document.getText()), "the Engine did not materialize a proven i32");
  await replace("MAIN << i64:\n    42\n-\n\nfn helper = x: i32:");
  assert.ok(await editor.edit((edit) => edit.insert(document.positionAt(document.getText().length), "\n")));
  await waitFor(() => /fn helper = x: i32:\n[ \t]+\n-/.test(document.getText()), "Enter did not scaffold the function");
  await replace("MAIN << i64:\n    42\n-\n");
  assert.ok(await document.save());
  assert.ok((await vscode.commands.getCommands()).includes("emme.buildSavedSnapshot"));
  await vscode.commands.executeCommand("emme.buildSavedSnapshot");
  assert.ok(existsSync(join(workspace.uri.fsPath, "target", "emme", "editor_smoke")));
  if (process.env.EMME_EDITOR_SMOKE_RECEIPT) writeFileSync(process.env.EMME_EDITOR_SMOKE_RECEIPT, "passed\n");
  console.log("Emme Extension Host smoke passed");
};
