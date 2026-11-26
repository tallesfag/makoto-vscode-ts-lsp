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
let removing = false;
let applying = false;
let decorationType: vscode.TextEditorDecorationType | undefined;
let codeLensEmitter = new vscode.EventEmitter<void>();

export const onDidChangeCodeLenses = codeLensEmitter.event;

export function isApplyingProjection(): boolean {
  return applying;
}

export function getActive(): ExpansionState | undefined {
  return active;
}

export function getCodeLenses(document: vscode.TextDocument): vscode.CodeLens[] {
  if (!active || document.uri.toString() !== active.uri) 
    return [];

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
  if (!active || removing) return;
  removing = true;
  const document = vscode.workspace.textDocuments.find((d) => d.uri.toString() === active!.uri);
  if (document) {
    const edit = new vscode.WorkspaceEdit();
    const endLine = Math.min(active.endLine + 1, document.lineCount);
    edit.delete(document.uri, new vscode.Range(active.startLine, 0, endLine, 0));
    await vscode.workspace.applyEdit(edit);
  }
  clearDecoration();
  active = undefined;
  removing = false;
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
  if (!active) return;
  const uri = active.uri;
  const document = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri);
  if (!document) return;
  const rawLines: string[] = [];
  for (let i = active.startLine; i <= active.endLine && i < document.lineCount; i++) {
    rawLines.push(document.lineAt(i).text.replace(/^    /, ""));
  }
  let bodyLines = rawLines;
  let newLabel: string | undefined;
  const headerMatch = (rawLines[0] ?? "").match(/^\s*\S+\s+([A-Za-z_]\w*)\s*[=(]/);
  if (headerMatch && rawLines[rawLines.length - 1]?.trim() === "-") {
    if (headerMatch[1] !== active.label) newLabel = headerMatch[1];
    bodyLines = rawLines.slice(1, -1);
  }
  const text = bodyLines.join("\n");
  const physicalUri = document.uri.with({ scheme: "file" }).toString();
  let reply: { saved: boolean; text?: string };
  try {
    reply = await engine.request("emme/saveExpansion", { uri: physicalUri, label: active.label, text, rev: active.rev, ...(newLabel ? { new_label: newLabel } : {}) }) as typeof reply;
    vscode.window.showInformationMessage(`Emme: saved ${active.label}`);
  } catch (e) {
    vscode.window.showErrorMessage(`Emme save failed: ${String(e)}`);
    return;
  }
  await removeExpansion();
  const refreshed = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri);
  if (refreshed && reply.text && refreshed.getText() !== reply.text) {
    const edit = new vscode.WorkspaceEdit();
    edit.replace(refreshed.uri, new vscode.Range(0, 0, refreshed.lineCount, 0), reply.text);
    applying = true;
    try { await vscode.workspace.applyEdit(edit); } finally { applying = false; }
  }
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
    vscode.workspace.onDidChangeTextDocument((event) => {
      if (!active || removing || event.document.uri.toString() !== active.uri) return;
      if (event.document.lineCount <= active.endLine) void cancelExpansion();
    }),
    vscode.languages.registerCodeLensProvider({ scheme: "emme", language: "emme" }, {
      onDidChangeCodeLenses: codeLensEmitter.event,
      provideCodeLenses: (document) => getCodeLenses(document),
    }),
    { dispose: () => { clearDecoration(); active = undefined; codeLensEmitter.dispose(); } },
  );
}
