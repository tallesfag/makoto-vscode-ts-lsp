const assert = require("node:assert/strict");
const { writeFileSync } = require("node:fs");
const vscode = require("vscode");

exports.run = async () => {
  const [workspace] = vscode.workspace.workspaceFolders ?? [];
  assert.ok(workspace, "open an Emme project workspace");
  const extension = vscode.extensions.getExtension("makoto.makoto-ts-lsp");
  assert.ok(extension);
  await extension.activate();
  const commands = await vscode.commands.getCommands(true);
  for (const cmd of [
    "emme.ticket.inspect",
    "emme.ticket.verify",
    "emme.ticket.approveAndRerun",
  ]) {
    assert.ok(commands.includes(cmd), `missing VS Code ticket command: ${cmd}`);
  }
  if (process.env.EMME_TICKET_SMOKE_RECEIPT) {
    writeFileSync(process.env.EMME_TICKET_SMOKE_RECEIPT, "passed\n");
  }
};
