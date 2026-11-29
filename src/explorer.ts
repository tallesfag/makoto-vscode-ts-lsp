import * as vscode from "vscode";
import type { EmmeEngineClient } from "./engine-client.js";
import {
  buildNamespaceTabUriString,
  buildNodeTabUriString,
  formatEntityDescription,
  IDENT_PATTERN,
  normalizeExplorerTree,
  NsNode,
} from "./explorer-model.js";

const ENTITY_ICONS: Record<string, string> = {
  fn: "symbol-function",
  struct: "symbol-struct",
  enum: "symbol-enum",
  trait: "symbol-interface",
  contract: "symbol-event",
};

export class EmmeExplorer implements vscode.TreeDataProvider<NsNode> {
  private readonly _onDidChange = new vscode.EventEmitter<NsNode | undefined>();
  readonly onDidChangeTreeData = this._onDidChange.event;
  private tree: NsNode[] = [];

  constructor(
    private readonly getEngine: () => Promise<EmmeEngineClient>,
    private readonly getAnchorUri: () => Promise<string | undefined>,
  ) {}

  refresh(): void {
    this._onDidChange.fire(undefined);
  }

  getTreeItem(node: NsNode): vscode.TreeItem {
    const hasChildren = (node.children?.length ?? 0) > 0;
    const collapsible =
      node.kind === "namespace" || (node.kind === "main" && hasChildren)
        ? vscode.TreeItemCollapsibleState.Expanded
        : vscode.TreeItemCollapsibleState.None;

    const item = new vscode.TreeItem(node.label, collapsible);
    if (node.kind === "error") {
      item.iconPath = new vscode.ThemeIcon("warning");
      item.contextValue = "emmeError";
    } else if (node.kind === "main") {
      item.iconPath = new vscode.ThemeIcon("home");
      item.contextValue = "emmeMain";
      const targetUri = node.path
        ? vscode.Uri.parse(buildNodeTabUriString("main", vscode.Uri.file(node.path).toString(), "main"))
        : undefined;
      item.command = {
        command: "emme.openProjection",
        title: "Open main",
        arguments: targetUri ? [targetUri] : [],
      };
    } else if (node.kind === "namespace") {
      item.iconPath = new vscode.ThemeIcon("symbol-namespace");
      item.contextValue = "emmeNamespace";
      item.command = {
        command: "emme.openNamespaceTab",
        title: "Open Namespace",
        arguments: [node],
      };
    } else {
      item.iconPath = new vscode.ThemeIcon(ENTITY_ICONS[node.kind ?? "fn"] ?? "symbol-file");
      item.contextValue = "emmeEntity";
      item.description = formatEntityDescription(node);
      if (node.signature || node.id) {
        const md = new vscode.MarkdownString();
        if (node.signature) md.appendCodeblock(node.signature, "emme");
        const meta: string[] = [];
        if (node.id) meta.push(`ID: \`${node.id}\``);
        if (node.rev !== undefined) meta.push(`rev: \`r${node.rev}\``);
        if (node.has_contract) meta.push("contract");
        if (node.has_utest) meta.push("utest");
        if (meta.length > 0) md.appendMarkdown(meta.join(" · "));
        item.tooltip = md;
      }
      if (node.path) {
        const nodeUri = vscode.Uri.parse(
          buildNodeTabUriString(node.label, vscode.Uri.file(node.path).toString(), node.id),
        );
        item.command = {
          command: "emme.openProjection",
          title: "Open",
          arguments: [nodeUri],
        };
      }
    }
    return item;
  }

  async getChildren(element?: NsNode): Promise<NsNode[]> {
    if (element) return element.children ?? [];
    const uri = await this.getAnchorUri();
    if (!uri) return [];
    try {
      const engine = await this.getEngine();
      const raw = await engine.request("emme/namespaces", { uri }) as NsNode[];
      this.tree = normalizeExplorerTree(raw);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      this.tree = [{ label: `Emme engine error: ${detail}`, kind: "error" }];
    }
    return this.tree;
  }
}

export class WorkspaceFilesProvider implements vscode.TreeDataProvider<vscode.Uri> {
  private readonly _onDidChange = new vscode.EventEmitter<vscode.Uri | undefined>();
  readonly onDidChangeTreeData = this._onDidChange.event;

  refresh(): void {
    this._onDidChange.fire(undefined);
  }

  async getTreeItem(uri: vscode.Uri): Promise<vscode.TreeItem> {
    let isDir = false;
    try {
      const stat = await vscode.workspace.fs.stat(uri);
      isDir = (stat.type & vscode.FileType.Directory) !== 0;
    } catch {
      isDir = false;
    }
    const item = new vscode.TreeItem(
      uri,
      isDir ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None,
    );
    if (!isDir) {
      item.command = uri.path.endsWith(".mw")
        ? { command: "emme.openProjection", title: "Open Emme File", arguments: [uri] }
        : { command: "vscode.open", title: "Open File", arguments: [uri] };
    }
    return item;
  }

  async getChildren(element?: vscode.Uri): Promise<vscode.Uri[]> {
    const dir = element ?? vscode.workspace.workspaceFolders?.[0]?.uri;
    if (!dir) return [];
    try {
      const entries = await vscode.workspace.fs.readDirectory(dir);
      return entries
        .filter(([name]) => name !== ".git")
        .sort(([a, at], [b, bt]) => {
          const aDir = (at & vscode.FileType.Directory) !== 0 ? 0 : 1;
          const bDir = (bt & vscode.FileType.Directory) !== 0 ? 0 : 1;
          return aDir !== bDir ? aDir - bDir : a.localeCompare(b);
        })
        .map(([name]) => vscode.Uri.joinPath(dir, name));
    } catch {
      return [];
    }
  }
}

export function registerExplorer(
  context: vscode.ExtensionContext,
  getEngine: () => Promise<EmmeEngineClient>,
  getAnchorUri: () => Promise<string | undefined>,
): EmmeExplorer {
  const explorer = new EmmeExplorer(getEngine, getAnchorUri);
  const filesProvider = new WorkspaceFilesProvider();

  const requireUri = async (): Promise<string | undefined> => {
    const uri = await getAnchorUri();
    if (!uri) void vscode.window.showWarningMessage("Emme: open an Emme workspace folder first");
    return uri;
  };

  const askLabel = (prompt: string): Thenable<string | undefined> =>
    vscode.window.showInputBox({
      prompt,
      validateInput: (v) =>
        IDENT_PATTERN.test(v) ? undefined : "Letters, digits, underscore; cannot start with a digit",
    });

  const openNamespaceTab = async (node?: NsNode): Promise<void> => {
    if (!node?.ns_id) return;
    const anchor = await requireUri();
    if (!anchor) return;
    const tabUri = vscode.Uri.parse(buildNamespaceTabUriString(anchor, node.ns_id, node.label));
    const doc = await vscode.workspace.openTextDocument(tabUri);
    await vscode.languages.setTextDocumentLanguage(doc, "emme");
    await vscode.window.showTextDocument(doc, { preview: false });
  };

  const createNamespace = async (): Promise<void> => {
    const uri = await requireUri();
    if (!uri) return;
    const label = await askLabel("Namespace name");
    if (!label) return;
    try {
      const engine = await getEngine();
      const created = await engine.request("emme/createNamespace", { uri, label }) as {
        ns_id?: string;
        label?: string;
      };
      explorer.refresh();
      if (created.ns_id) {
        await openNamespaceTab({
          label: created.label ?? label,
          kind: "namespace",
          ns_id: created.ns_id,
        });
      }
    } catch (error) {
      void vscode.window.showErrorMessage(`Emme: ${String(error)}`);
    }
  };

  const createEntity = (kind: string) => async (node?: NsNode): Promise<void> => {
    const uri = await requireUri();
    if (!uri) return;
    const ns = node?.ns_id ?? node?.label;
    if (!ns) {
      void vscode.window.showWarningMessage("Emme: select a namespace to create entities");
      return;
    }
    const label = await askLabel(`${kind} name`);
    if (!label) return;
    try {
      const engine = await getEngine();
      const reply = await engine.request("emme/createEntity", { uri, ns, label, kind }) as {
        path?: string;
      };
      explorer.refresh();
      if (reply.path) {
        const nodeUri = vscode.Uri.parse(
          buildNodeTabUriString(label, vscode.Uri.file(reply.path).toString()),
        );
        await vscode.commands.executeCommand("emme.openProjection", nodeUri);
      }
    } catch (error) {
      void vscode.window.showErrorMessage(`Emme: ${String(error)}`);
    }
  };

  const watcher = vscode.workspace.createFileSystemWatcher("**/*");
  watcher.onDidCreate(() => filesProvider.refresh());
  watcher.onDidDelete(() => filesProvider.refresh());
  watcher.onDidChange(() => filesProvider.refresh());

  context.subscriptions.push(
    watcher,
    vscode.window.createTreeView("emmeNamespaces", { treeDataProvider: explorer }),
    vscode.window.createTreeView("emmeSidebarNamespaces", { treeDataProvider: explorer }),
    vscode.window.createTreeView("emmeSidebarFiles", { treeDataProvider: filesProvider }),
    vscode.commands.registerCommand("emme.explorer.refresh", () => {
      explorer.refresh();
      filesProvider.refresh();
    }),
    vscode.commands.registerCommand("emme.openNamespaceTab", openNamespaceTab),
    vscode.commands.registerCommand("emme.createNamespace", createNamespace),
    vscode.commands.registerCommand("emme.createFunction", createEntity("fn")),
    vscode.commands.registerCommand("emme.createStruct", createEntity("struct")),
    vscode.commands.registerCommand("emme.createEnum", createEntity("enum")),
    vscode.commands.registerCommand("emme.createTrait", createEntity("trait")),
  );
  return explorer;
}
