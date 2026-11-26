import * as vscode from "vscode";
import type { EmmeEngineClient } from "./engine-client.js";

export interface NsNode { label: string; kind?: string; rev?: number; ns_id?: string; path?: string; children?: NsNode[] }

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
const ENTITY_ICONS: Record<string, string> = { fn: "symbol-function", struct: "symbol-struct", enum: "symbol-enum", trait: "symbol-interface", contract: "symbol-event" };

export class EmmeExplorer implements vscode.TreeDataProvider<NsNode> {
  private _onDidChange = new vscode.EventEmitter<NsNode | undefined>();
  readonly onDidChangeTreeData = this._onDidChange.event;
  private tree: NsNode[] = [];

  constructor(private getEngine: () => Promise<EmmeEngineClient>, private getUri: () => string | undefined) {}

  refresh(): void { this._onDidChange.fire(undefined); }

  getTreeItem(node: NsNode): vscode.TreeItem {
    const item = new vscode.TreeItem(
      node.label,
      node.kind === "namespace" || node.kind === "main" ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None,
    );
    if (node.kind === "error") {
      item.iconPath = new vscode.ThemeIcon("warning");
      item.contextValue = "emmeError";
    } else if (node.kind === "main") {
      item.iconPath = new vscode.ThemeIcon("home");
      item.contextValue = "emmeMain";
      item.command = { command: "emme.openProjection", title: "Open" };
    } else if (node.kind === "namespace") {
      item.iconPath = new vscode.ThemeIcon("symbol-namespace");
      item.contextValue = "emmeNamespace";
    } else {
      item.iconPath = new vscode.ThemeIcon(ENTITY_ICONS[node.kind ?? "fn"] ?? "symbol-file");
      item.contextValue = "emmeEntity";
      item.description = `rev ${node.rev ?? 0}`;
      if (node.path) {
        item.command = { command: "emme.openProjection", title: "Open", arguments: [vscode.Uri.file(node.path).with({ scheme: "emme" })] };
      }
    }
    return item;
  }

  async getChildren(element?: NsNode): Promise<NsNode[]> {
    if (element) return element.children ?? [];
    const uri = this.getUri();
    if (!uri) return [];
    try {
      const engine = await this.getEngine();
      this.tree = await engine.request("emme/namespaces", { uri }) as NsNode[];
    } catch { this.tree = [{ label: "Emme engine offline — run Emme: Restart Language Server", kind: "error" }]; }
    return this.tree;
  }
}

export function registerExplorer(context: vscode.ExtensionContext, getEngine: () => Promise<EmmeEngineClient>, getUri: () => string | undefined): void {
  const explorer = new EmmeExplorer(getEngine, getUri);
  const requireUri = (): string | undefined => {
    const uri = getUri();
    if (!uri) void vscode.window.showWarningMessage("Emme: open an Emme document first");
    return uri;
  };
  const askLabel = (prompt: string): Thenable<string | undefined> =>
    vscode.window.showInputBox({ prompt, validateInput: (v) => (IDENT.test(v) ? undefined : "Letters, digits, underscore; cannot start with a digit") });
  const createNamespace = async (): Promise<void> => {
    const uri = requireUri(); if (!uri) return;
    const label = await askLabel("Namespace label"); if (!label) return;
    try {
      const engine = await getEngine();
      await engine.request("emme/createNamespace", { uri, label });
      explorer.refresh();
    } catch (e) { void vscode.window.showErrorMessage(`Emme: ${String(e)}`); }
  };
  const createEntity = (kind: string) => async (node?: NsNode): Promise<void> => {
    const uri = requireUri(); if (!uri) return;
    const ns = node?.ns_id ?? node?.label;
    if (!ns) { void vscode.window.showWarningMessage("Emme: right-click a namespace to create entities"); return; }
    const label = await askLabel(`${kind} label`); if (!label) return;
    try {
      const engine = await getEngine();
      const reply = await engine.request("emme/createEntity", { uri, ns, label, kind }) as { path?: string };
      explorer.refresh();
      if (reply.path) await vscode.commands.executeCommand("emme.openProjection", vscode.Uri.file(reply.path).with({ scheme: "emme" }));
    } catch (e) { void vscode.window.showErrorMessage(`Emme: ${String(e)}`); }
  };
  context.subscriptions.push(
    vscode.window.createTreeView("emmeNamespaces", { treeDataProvider: explorer }),
    vscode.commands.registerCommand("emme.explorer.refresh", () => explorer.refresh()),
    vscode.commands.registerCommand("emme.createNamespace", createNamespace),
    vscode.commands.registerCommand("emme.createFunction", createEntity("fn")),
    vscode.commands.registerCommand("emme.createStruct", createEntity("struct")),
    vscode.commands.registerCommand("emme.createEnum", createEntity("enum")),
    vscode.commands.registerCommand("emme.createTrait", createEntity("trait")),
  );
}
