import * as vscode from "vscode";
import { pathToFileURL } from "node:url";
import type { EmmeEngineClient } from "./engine-client.js";

export interface ExpansionState {
  uri: string;
  label: string;
  startLine: number;
  endLine: number;
  rev: number;
  readMode: boolean;
}

let active: ExpansionState | undefined;
let decorationType: vscode.TextEditorDecorationType | undefined;
let codeLensEmitter = new vscode.EventEmitter<void>();

export const onDidChangeCodeLenses = codeLensEmitter.event;

export function getActive(): ExpansionState | undefined { return active; }

export function getCodeLenses(document: vscode.TextDocument): vscode.CodeLens[] {
  if (!active || document.uri.toString() !== active.uri) return [];
  const range = new vscode.Range(active.startLine, 0, active.startLine, 0);
  const lenses: vscode.CodeLens[] = [];
  if (!active.readMode) {
    lenses.push(new vscode.CodeLens(range, { title: "$(save) Save", command: "emme.expansion.save" }));
  }
  lenses.push(new vscode.CodeLens(range, { title: "$(close) Cancel", command: "emme.expansion.cancel" }));
  if (active.readMode) {
    lenses.push(new vscode.CodeLens(range, { title: "$(edit) Edit", command: "emme.expansion.edit" }));
  }
  return lenses;
}

function applyDecoration(editor: vscode.TextEditor): void {
  if (!active) return;
  if (!decorationType) {
    decorationType = vscode.window.createTextEditorDecorationType({
      backgroundColor: new vscode.ThemeColor("emme.expansionBackground"),
      isWholeLine: true,
    });
  }
  const range = new vscode.Range(active.startLine, 0, active.endLine, 0);
  editor.setDecorations(decorationType, [range]);
}

function clearDecoration(): void {
  if (decorationType) {
    for (const editor of vscode.window.visibleTextEditors) editor.setDecorations(decorationType, []);
    decorationType.dispose();
    decorationType = undefined;
  }
}

async function removeExpansion(): Promise<void> {
  if (!active) return;
  const document = vscode.workspace.textDocuments.find((d) => d.uri.toString() === active!.uri);
  if (document) {
    const edit = new vscode.WorkspaceEdit();
    const endLine = Math.min(active.endLine + 1, document.lineCount);
    edit.delete(document.uri, new vscode.Range(active.startLine, 0, endLine, 0));
    await vscode.workspace.applyEdit(edit);
  }
  clearDecoration();
  active = undefined;
  await vscode.commands.executeCommand("setContext", "emmeExpansionActive", false);
  await vscode.commands.executeCommand("setContext", "emmeExpansionReadMode", false);
  codeLensEmitter.fire();
}

export async function expandAtCursor(engine: EmmeEngineClient): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor || editor.document.languageId !== "emme") return;
  if (active) await removeExpansion();
  const position = editor.selection.active;
  const wordRange = editor.document.getWordRangeAtPosition(position);
  if (!wordRange) return;
  const label = editor.document.getText(wordRange);
  const physicalUri = editor.document.uri.with({ scheme: "file" }).toString();
  let result: { text?: string; rev?: number; lines?: number };
  try {
    result = await engine.request("emme/expandFunction", { uri: physicalUri, label }) as typeof result;
  } catch { return; }
  if (!result.text) return;
  const insertLine = position.line + 1;
  const lines = result.text.split("\n");
  const indent = "    ";
  const indented = lines.map((l) => indent + l).join("\n") + "\n";
  const edit = new vscode.WorkspaceEdit();
  edit.insert(editor.document.uri, new vscode.Position(insertLine, 0), indented);
  await vscode.workspace.applyEdit(edit);
  active = {
    uri: editor.document.uri.toString(),
    label,
    startLine: insertLine,
    endLine: insertLine + lines.length - 1,
    rev: result.rev ?? 0,
    readMode: true,
  };
  await vscode.commands.executeCommand("setContext", "emmeExpansionActive", true);
  await vscode.commands.executeCommand("setContext", "emmeExpansionReadMode", true);
  applyDecoration(editor);
  codeLensEmitter.fire();
}

export async function enterEditMode(): Promise<void> {
  if (!active) return;
  active.readMode = false;
  await vscode.commands.executeCommand("setContext", "emmeExpansionReadMode", false);
  codeLensEmitter.fire();
}

export async function saveExpansion(engine: EmmeEngineClient): Promise<void> {
  if (!active || active.readMode) return;
  const document = vscode.workspace.textDocuments.find((d) => d.uri.toString() === active!.uri);
  if (!document) return;
  const lines: string[] = [];
  for (let i = active.startLine; i <= active.endLine && i < document.lineCount; i++) {
    lines.push(document.lineAt(i).text.replace(/^    /, ""));
  }
  const text = lines.join("\n");
  const physicalUri = document.uri.with({ scheme: "file" }).toString();
  try {
    await engine.request("emme/saveExpansion", { uri: physicalUri, label: active.label, text, rev: active.rev });
    vscode.window.showInformationMessage(`Emme: saved ${active.label}`);
  } catch (e) {
    vscode.window.showErrorMessage(`Emme save failed: ${String(e)}`);
    return;
  }
  await removeExpansion();
}

export async function cancelExpansion(): Promise<void> {
  await removeExpansion();
}

export function registerExpansion(context: vscode.ExtensionContext, getEngine: () => Promise<EmmeEngineClient>): void {
  context.subscriptions.push(
    vscode.commands.registerCommand("emme.expandAtCursor", async () => expandAtCursor(await getEngine())),
    vscode.commands.registerCommand("emme.expansion.edit", enterEditMode),
    vscode.commands.registerCommand("emme.expansion.save", async () => saveExpansion(await getEngine())),
    vscode.commands.registerCommand("emme.expansion.cancel", cancelExpansion),
    vscode.languages.registerCodeLensProvider({ scheme: "emme", language: "emme" }, {
      onDidChangeCodeLenses: codeLensEmitter.event,
      provideCodeLenses: (document) => getCodeLenses(document),
    }),
    { dispose: () => { clearDecoration(); active = undefined; codeLensEmitter.dispose(); } },
  );
}
