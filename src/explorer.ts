import * as vscode from "vscode";
import type { EmmeEngineClient } from "./engine-client.js";

interface NsNode { label: string; kind?: string; rev?: number; children?: NsNode[] }

export class EmmeExplorer implements vscode.TreeDataProvider<NsNode> {
  private _onDidChange = new vscode.EventEmitter<NsNode | undefined>();
  readonly onDidChangeTreeData = this._onDidChange.event;
  private tree: NsNode[] = [];

  constructor(private getEngine: () => Promise<EmmeEngineClient>, private getUri: () => string | undefined) {}

  refresh(): void { this._onDidChange.fire(undefined); }

  getTreeItem(node: NsNode): vscode.TreeItem {
    const item = new vscode.TreeItem(
      node.label,
      node.children ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None,
    );
    if (node.kind === "fn") {
      item.iconPath = new vscode.ThemeIcon("symbol-function");
      item.command = { command: "emme.openProjection", title: "Open" };
      item.description = `rev ${node.rev ?? 0}`;
    } else {
      item.iconPath = new vscode.ThemeIcon("symbol-namespace");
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
    } catch { this.tree = []; }
    return this.tree;
  }
}

export function registerExplorer(context: vscode.ExtensionContext, getEngine: () => Promise<EmmeEngineClient>, getUri: () => string | undefined): void {
  const explorer = new EmmeExplorer(getEngine, getUri);
  context.subscriptions.push(
    vscode.window.createTreeView("emmeNamespaces", { treeDataProvider: explorer }),
    vscode.commands.registerCommand("emme.explorer.refresh", () => explorer.refresh()),
  );
}
