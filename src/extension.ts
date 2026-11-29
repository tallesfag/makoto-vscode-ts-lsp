import * as vscode from "vscode";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { EmmeEngineClient } from "./engine-client.js";
import { readProjection, writeProjection } from "./projection-client.js";
import { DocumentRequests, canApplyProjection, projectionEdit, shouldHotReloadDocument } from "./document-sync.js";
import {
  handleExternalExpansionPush,
  hasActiveExpansion,
  isApplyingUri,
  registerExpansion,
  runWithApplyingGuard,
  saveAllExpansionsInUri,
  stripExpandedBlocksForUri,
} from "./expansion.js";
import { EmmeExplorer, registerExplorer } from "./explorer.js";
import {
  NAMESPACE_TAB_SCHEME,
  NODE_TAB_SCHEME,
  parseNamespaceTabQuery,
  parseNodeTabQuery,
  selectProjectAnchor,
} from "./explorer-model.js";
import type { VerificationMeta } from "./expansion-state.js";

const scheme = "emme";
let clientPromise: Promise<EmmeEngineClient> | undefined;
let client: EmmeEngineClient | undefined;
const requests = new DocumentRequests();
const synchronizedVersions = new Map<string, number>();

type Position = { line: number; character: number };
type Range = { start: Position; end: Position };
type ProjectionPatch = { uri: string; text: string; expectedVersion: number; force?: boolean };

const isProjectedScheme = (s: string): boolean => s === scheme || s === NODE_TAB_SCHEME;
const physical = (uri: vscode.Uri): vscode.Uri => {
  if (uri.scheme === NODE_TAB_SCHEME) {
    const p = parseNodeTabQuery(uri.query).path;
    if (p) return vscode.Uri.parse(p);
  }
  if (uri.scheme === NAMESPACE_TAB_SCHEME) {
    const r = parseNamespaceTabQuery(uri.query).root;
    if (r) return vscode.Uri.parse(r);
  }
  return uri.with({ scheme: "file" });
};
const projected = (uri: vscode.Uri): vscode.Uri => uri.with({ scheme });
const toSeverity = (severity?: number): vscode.DiagnosticSeverity =>
  severity === 2
    ? vscode.DiagnosticSeverity.Warning
    : severity === 3
      ? vscode.DiagnosticSeverity.Information
      : severity === 4
        ? vscode.DiagnosticSeverity.Hint
        : vscode.DiagnosticSeverity.Error;

async function resolveProjectAnchorUri(): Promise<string | undefined> {
  const active = vscode.window.activeTextEditor?.document.uri;
  let activeFileUri: string | undefined;
  if (active?.scheme === "file" || active?.scheme === scheme || active?.scheme === NODE_TAB_SCHEME) {
    activeFileUri = physical(active).toString();
  } else if (active?.scheme === NAMESPACE_TAB_SCHEME) {
    activeFileUri = parseNamespaceTabQuery(active.query).root;
  }

  const folders = vscode.workspace.workspaceFolders ?? [];
  const workspaceRoots: string[] = [];
  const existingEntries: string[] = [];
  for (const folder of folders) {
    const fsPath = folder.uri.fsPath;
    workspaceRoots.push(pathToFileURL(fsPath).toString());
    for (const candidate of [join(fsPath, "src", "main.mw"), join(fsPath, "main.mw")]) {
      if (existsSync(candidate)) {
        existingEntries.push(pathToFileURL(candidate).toString());
      }
    }
  }
  return selectProjectAnchor({ activeFileUri, workspaceRoots, existingEntries });
}

export function activate(context: vscode.ExtensionContext): void {
  const diagnostics = vscode.languages.createDiagnosticCollection("emme-engine");
  const pendingSync = new Map<string, ReturnType<typeof setTimeout>>();
  const pendingNsSync = new Map<string, ReturnType<typeof setTimeout>>();
  let explorer: EmmeExplorer | undefined;
  let fireVirtualFileChanged: ((uri: vscode.Uri, isNamespace: boolean) => void) | undefined;

  const receiveDiagnostics = (params: {
    uri: string;
    version?: number;
    diagnostics: Array<{ range: Range; message: string; severity?: number }>;
  }): void => {
    const uri = projected(vscode.Uri.parse(params.uri));
    const document = vscode.workspace.textDocuments.find((doc) => doc.uri.toString() === uri.toString());
    if (!document || (params.version !== undefined && params.version < document.version)) return;
    diagnostics.set(
      uri,
      params.diagnostics.map(
        (item) =>
          new vscode.Diagnostic(
            new vscode.Range(
              item.range.start.line,
              item.range.start.character,
              item.range.end.line,
              item.range.end.character,
            ),
            item.message,
            toSeverity(item.severity),
          ),
      ),
    );
  };

  const applyDocumentText = async (
    document: vscode.TextDocument,
    nextText: string,
    expectedVersion: number,
    force: boolean,
  ): Promise<void> => {
    const key = document.uri.toString();
    if (hasActiveExpansion(key)) return;
    if (!force && !canApplyProjection(expectedVersion, document.version, document.isDirty)) {
      return;
    }
    const edit = projectionEdit(document.getText(), nextText);
    if (!edit) return;
    const workspaceEdit = new vscode.WorkspaceEdit();
    workspaceEdit.replace(
      document.uri,
      new vscode.Range(document.positionAt(edit.start), document.positionAt(edit.end)),
      edit.text,
    );
    await runWithApplyingGuard(key, async () => {
      await vscode.workspace.applyEdit(workspaceEdit);
      synchronizedVersions.set(key, document.version);
    });
  };

  const applyProjection = async (change: ProjectionPatch): Promise<void> => {
    const uri = projected(vscode.Uri.parse(change.uri));
    const key = uri.toString();
    const document = vscode.workspace.textDocuments.find((doc) => doc.uri.toString() === key);
    if (!document) return;
    await applyDocumentText(document, change.text, change.expectedVersion, Boolean(change.force));
  };

  const refreshOpenTabsFromDaemon = async (
    nodeEvent: {
      node_id?: string;
      label?: string;
      uri?: string;
      revision?: number;
      hmw?: string;
      text?: string;
      verification?: VerificationMeta;
    },
  ): Promise<void> => {
    handleExternalExpansionPush(nodeEvent);
    if (nodeEvent.uri && nodeEvent.text) {
      await applyProjection({
        uri: nodeEvent.uri,
        text: nodeEvent.text,
        expectedVersion: 0,
        force: true,
      });
    }
    const service = client;
    if (!service) return;
    for (const doc of vscode.workspace.textDocuments) {
      const key = doc.uri.toString();
      if (!shouldHotReloadDocument(doc.uri.scheme, doc.isDirty, hasActiveExpansion(key))) {
        continue;
      }
      try {
        if (doc.uri.scheme === NAMESPACE_TAB_SCHEME) {
          const { root, ns } = parseNamespaceTabQuery(doc.uri.query);
          if (!root || !ns) continue;
          const reply = await service.request("emme/readNamespaceBuffer", { uri: root, ns }) as {
            text?: string;
          };
          await applyDocumentText(doc, reply.text ?? "", doc.version, true);
          fireVirtualFileChanged?.(doc.uri, true);
        } else if (isProjectedScheme(doc.uri.scheme)) {
          const bytes = await readProjection(service, physical(doc.uri).toString());
          const freshText = new TextDecoder("utf-8").decode(bytes);
          await applyDocumentText(doc, freshText, doc.version, true);
          fireVirtualFileChanged?.(doc.uri, false);
        }
      } catch {
        // Ignore transient read errors during external refresh.
      }
    }
  };

  async function engine(uri?: vscode.Uri): Promise<EmmeEngineClient> {
    if (!clientPromise) {
      clientPromise = (async () => {
        const config = vscode.workspace.getConfiguration("emme");
        const command = config.get<string>("enginePath", "emme-engine-lsp");
        const resolvedCmd =
          command === "emme-engine-lsp" ? process.env.EMME_ENGINE_LSP || command : command;
        client = new EmmeEngineClient(resolvedCmd, config.get<string[]>("engineArgs", []));
        const started = client;
        started.on("exit", () => {
          if (client === started) {
            client = undefined;
            clientPromise = undefined;
            synchronizedVersions.clear();
          }
        });
        started.on("stderr", (text: string) => console.error(text));
        started.on("protocolError", (err: Error) => console.error("Emme protocol error:", err.message));
        started.on("notification", (message: { method: string; params?: unknown }) => {
          if (message.method === "emme/projectionChanged") {
            void applyProjection(message.params as ProjectionPatch).catch((error) =>
              console.error("Emme projection update failed", error),
            );
          } else if (message.method === "emme/nodeChanged") {
            explorer?.refresh();
            void refreshOpenTabsFromDaemon(
              (message.params ?? {}) as Parameters<typeof refreshOpenTabsFromDaemon>[0],
            );
          } else if (message.method === "emme/verificationResult") {
            handleExternalExpansionPush(
              (message.params ?? {}) as Parameters<typeof handleExternalExpansionPush>[0],
            );
            explorer?.refresh();
          } else if (
            message.method === "emme/treeChanged" ||
            message.method === "emme/projectReloaded"
          ) {
            explorer?.refresh();
            void refreshOpenTabsFromDaemon({});
          } else if (message.method === "textDocument/publishDiagnostics") {
            receiveDiagnostics(message.params as Parameters<typeof receiveDiagnostics>[0]);
          }
        });

        const rootUri =
          (uri ? vscode.workspace.getWorkspaceFolder(physical(uri))?.uri.toString() : undefined) ??
          vscode.workspace.workspaceFolders?.[0]?.uri.toString() ??
          (await resolveProjectAnchorUri()) ??
          "file:///";

        await started.start(rootUri);
        const info = await started.request("emme/serviceInfo", {}) as { apiVersion?: number };
        if ((info.apiVersion ?? 0) < 3) {
          throw new Error(
            `Configured Emme engine does not support reactive push sessions (apiVersion >= 3): ${command}`,
          );
        }
        return started;
      })().catch((error) => {
        client?.stop();
        client = undefined;
        clientPromise = undefined;
        throw error;
      });
    }
    return clientPromise;
  }

  const draftStatusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 95);
  const updateDraftBadge = (
    uri: vscode.Uri,
    persistedMode?: string,
    rawDiags?: Array<{ range: Range; message: string; severity?: number }>,
  ): void => {
    if (rawDiags) {
      diagnostics.set(
        uri,
        rawDiags.map(
          (item) =>
            new vscode.Diagnostic(
              new vscode.Range(
                item.range.start.line,
                item.range.start.character,
                item.range.end.line,
                item.range.end.character,
              ),
              item.message,
              toSeverity(item.severity),
            ),
        ),
      );
    }
    if (persistedMode === "shadow_draft") {
      draftStatusBar.text = "$(warning) Emme: Salvo em rascunho seguro (corrija o erro para ativar no grafo)";
      draftStatusBar.backgroundColor = new vscode.ThemeColor("statusBarItem.warningBackground");
      draftStatusBar.show();
    } else if (persistedMode === "canonical") {
      diagnostics.delete(uri);
      draftStatusBar.hide();
    }
  };

  class ProjectionFileSystem implements vscode.FileSystemProvider {
    private readonly events = new vscode.EventEmitter<vscode.FileChangeEvent[]>();
    readonly onDidChangeFile = this.events.event;
    watch(): vscode.Disposable {
      return new vscode.Disposable(() => {});
    }
    async stat(uri: vscode.Uri): Promise<vscode.FileStat> {
      const service = await engine(uri);
      const reply = await service.request("emme/stat", {
        uri: physical(uri).toString(),
      }) as { size: number; is_file: boolean };
      return {
        type: reply.is_file ? vscode.FileType.File : vscode.FileType.Directory,
        ctime: 0,
        mtime: 0,
        size: reply.size,
      };
    }
    async readFile(uri: vscode.Uri): Promise<Uint8Array> {
      const service = await engine(uri);
      return readProjection(service, physical(uri).toString());
    }
    async writeFile(uri: vscode.Uri, content: Uint8Array): Promise<void> {
      const key = uri.toString();
      clearTimeout(pendingSync.get(key));
      pendingSync.delete(key);
      const doc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === key);
      await requests.run(key, async () => {
        const service = await engine(uri);
        if (hasActiveExpansion(key)) {
          await saveAllExpansionsInUri(service, uri, async (reply) => {
            await refreshOpenTabsFromDaemon(reply);
            explorer?.refresh();
          });
          const stripped = stripExpandedBlocksForUri(
            key,
            new TextDecoder("utf-8").decode(content),
          );
          const strippedBytes = new TextEncoder().encode(stripped);
          const reply = await writeProjection(
            service,
            physical(uri).toString(),
            strippedBytes,
            doc?.version,
          );
          if (doc) synchronizedVersions.set(key, doc.version);
          updateDraftBadge(uri, reply?.persisted_mode, reply?.diagnostics);
          return;
        }
        const reply = await writeProjection(service, physical(uri).toString(), content, doc?.version);
        if (doc) synchronizedVersions.set(key, doc.version);
        updateDraftBadge(uri, reply?.persisted_mode, reply?.diagnostics);
      });
    }
    readDirectory(): [string, vscode.FileType][] {
      return [];
    }
    createDirectory(): never {
      throw vscode.FileSystemError.NoPermissions("Use Criar Namespace in the Emme Explorer");
    }
    delete(): never {
      throw vscode.FileSystemError.NoPermissions("Manage Emme nodes through the Emme Engine");
    }
    rename(): never {
      throw vscode.FileSystemError.NoPermissions("Rename Emme nodes through the Emme Engine");
    }
    fireFileChanged(uri: vscode.Uri): void {
      this.events.fire([{ type: vscode.FileChangeType.Changed, uri }]);
    }
    dispose(): void {
      this.events.dispose();
    }
  }

  class NamespaceFileSystem implements vscode.FileSystemProvider {
    private readonly events = new vscode.EventEmitter<vscode.FileChangeEvent[]>();
    readonly onDidChangeFile = this.events.event;
    watch(): vscode.Disposable {
      return new vscode.Disposable(() => {});
    }
    async stat(uri: vscode.Uri): Promise<vscode.FileStat> {
      const bytes = await this.readFile(uri);
      return { type: vscode.FileType.File, ctime: 0, mtime: 0, size: bytes.byteLength };
    }
    async readFile(uri: vscode.Uri): Promise<Uint8Array> {
      const { root, ns } = parseNamespaceTabQuery(uri.query);
      if (!root || !ns) return new Uint8Array(0);
      const service = await engine(vscode.Uri.parse(root));
      const reply = await service.request("emme/readNamespaceBuffer", { uri: root, ns }) as {
        text?: string;
      };
      return new TextEncoder().encode(reply.text ?? "");
    }
    async writeFile(uri: vscode.Uri, content: Uint8Array): Promise<void> {
      const { root, ns } = parseNamespaceTabQuery(uri.query);
      if (!root || !ns) return;
      const key = uri.toString();
      clearTimeout(pendingNsSync.get(key));
      pendingNsSync.delete(key);
      const text = new TextDecoder("utf-8", { fatal: true }).decode(content);
      await requests.run(key, async () => {
        const service = await engine(vscode.Uri.parse(root));
        const reply = await service.request("emme/updateNamespaceBuffer", { uri: root, ns, text }) as {
          persisted_mode?: string;
          diagnostics?: Array<{ range: Range; message: string; severity?: number }>;
        };
        updateDraftBadge(uri, reply?.persisted_mode, reply?.diagnostics);
        explorer?.refresh();
      });
    }
    readDirectory(): [string, vscode.FileType][] {
      return [];
    }
    createDirectory(): never {
      throw vscode.FileSystemError.NoPermissions("Use Criar Namespace in the Emme Explorer");
    }
    delete(): never {
      throw vscode.FileSystemError.NoPermissions("Manage Emme nodes through the Emme Engine");
    }
    rename(): never {
      throw vscode.FileSystemError.NoPermissions("Rename Emme nodes through the Emme Engine");
    }
    fireFileChanged(uri: vscode.Uri): void {
      this.events.fire([{ type: vscode.FileChangeType.Changed, uri }]);
    }
    dispose(): void {
      this.events.dispose();
    }
  }

  const provider = new ProjectionFileSystem();
  const nsProvider = new NamespaceFileSystem();
  fireVirtualFileChanged = (uri: vscode.Uri, isNamespace: boolean): void => {
    if (isNamespace) nsProvider.fireFileChanged(uri);
    else provider.fireFileChanged(uri);
  };

  const synchronize = async (document: vscode.TextDocument): Promise<void> => {
    const key = document.uri.toString();
    if (isApplyingUri(key) || hasActiveExpansion(key)) return;
    clearTimeout(pendingSync.get(key));
    pendingSync.delete(key);
    await requests.run(key, async () => {
      if (document.isClosed) return;
      const version = document.version;
      if (synchronizedVersions.get(key) === version) return;
      const text = document.getText();
      const service = await engine(document.uri);
      const reply = await service.request("emme/updateProjection", {
        uri: physical(document.uri).toString(),
        text,
        version,
      }) as {
        diagnostics: Array<{ range: Range; message: string; severity?: number }>;
        projections: Array<{ path: string; text: string; expected_version: number }>;
      };
      synchronizedVersions.set(key, version);
      for (const change of reply.projections) {
        await applyProjection({
          uri: pathToFileURL(change.path).toString(),
          text: change.text,
          expectedVersion: change.expected_version,
        });
      }
      if (document.isClosed || document.version !== version) return;
      diagnostics.set(
        document.uri,
        reply.diagnostics.map(
          (item) =>
            new vscode.Diagnostic(
              new vscode.Range(
                item.range.start.line,
                item.range.start.character,
                item.range.end.line,
                item.range.end.character,
              ),
              item.message,
              toSeverity(item.severity),
            ),
        ),
      );
    });
  };

  const syncNamespaceBuffer = (document: vscode.TextDocument): void => {
    const key = document.uri.toString();
    if (isApplyingUri(key) || hasActiveExpansion(key)) return;
    const { root, ns } = parseNamespaceTabQuery(document.uri.query);
    if (!root || !ns) return;
    clearTimeout(pendingNsSync.get(key));
    pendingNsSync.set(
      key,
      setTimeout(async () => {
        pendingNsSync.delete(key);
        if (document.isClosed) return;
        const version = document.version;
        try {
          const service = await engine(vscode.Uri.parse(root));
          const res = await service.request("emme/checkNamespaceBuffer", {
            uri: root,
            ns,
            text: document.getText(),
          }) as {
            diagnostics?: Array<{ range: Range; message: string; severity?: number }>;
          };
          if (document.isClosed || document.version !== version) return;
          diagnostics.set(
            document.uri,
            (res.diagnostics ?? []).map(
              (item) =>
                new vscode.Diagnostic(
                  new vscode.Range(
                    item.range.start.line,
                    item.range.start.character,
                    item.range.end.line,
                    item.range.end.character,
                  ),
                  item.message,
                  toSeverity(item.severity),
                ),
            ),
          );
        } catch (error) {
          console.error("Emme namespace check failed", error);
        }
      }, 120),
    );
  };

  const validate = (document: vscode.TextDocument): void => {
    if (document.uri.scheme === NAMESPACE_TAB_SCHEME) {
      syncNamespaceBuffer(document);
      return;
    }
    if (!isProjectedScheme(document.uri.scheme)) return;
    const key = document.uri.toString();
    if (isApplyingUri(key) || hasActiveExpansion(key)) return;
    clearTimeout(pendingSync.get(key));
    pendingSync.set(
      key,
      setTimeout(async () => {
        pendingSync.delete(key);
        try {
          await synchronize(document);
        } catch (error) {
          console.error("Emme projected analysis failed", error);
        }
      }, 45),
    );
  };

  const switching = new Set<string>();
  const openProjection = async (document: vscode.TextDocument): Promise<void> => {
    if (document.uri.scheme !== "file" || !document.uri.path.endsWith(".mw") || document.isDirty) return;
    const key = document.uri.toString();
    if (switching.has(key)) return;
    switching.add(key);
    try {
      const editor = vscode.window.visibleTextEditors.find((item) => item.document.uri.toString() === key);
      if (!editor) return;
      const rawTabs = vscode.window.tabGroups.all
        .flatMap((group) => group.tabs)
        .filter((tab) => tab.input instanceof vscode.TabInputText && tab.input.uri.toString() === key && !tab.isDirty);
      const view = await vscode.workspace.openTextDocument(projected(document.uri));
      await vscode.languages.setTextDocumentLanguage(view, "emme");
      await vscode.window.showTextDocument(view, {
        viewColumn: editor.viewColumn,
        preview: false,
        preserveFocus: true,
      });
      for (const tab of rawTabs) await vscode.window.tabGroups.close(tab, true);
    } catch (error) {
      void vscode.window.showErrorMessage(`Emme projection: ${String(error)}`);
    } finally {
      switching.delete(key);
    }
  };

  const selector: vscode.DocumentSelector = [
    { scheme, language: "emme" },
    { scheme: NODE_TAB_SCHEME, language: "emme" },
    { scheme: NAMESPACE_TAB_SCHEME, language: "emme" },
  ];

  context.subscriptions.push(
    draftStatusBar,
    provider,
    nsProvider,
    diagnostics,
    vscode.workspace.registerFileSystemProvider(scheme, provider, { isCaseSensitive: true }),
    vscode.workspace.registerFileSystemProvider(NODE_TAB_SCHEME, provider, { isCaseSensitive: true }),
    vscode.workspace.registerFileSystemProvider(NAMESPACE_TAB_SCHEME, nsProvider, { isCaseSensitive: true }),
    vscode.workspace.onDidChangeTextDocument((event) => validate(event.document)),
    vscode.workspace.onDidOpenTextDocument(validate),
    vscode.workspace.onDidCloseTextDocument((document) => {
      const key = document.uri.toString();
      clearTimeout(pendingSync.get(key));
      pendingSync.delete(key);
      clearTimeout(pendingNsSync.get(key));
      pendingNsSync.delete(key);
      synchronizedVersions.delete(key);
      diagnostics.delete(document.uri);
    }),
    vscode.window.onDidChangeVisibleTextEditors((editors) => {
      for (const editor of editors) void openProjection(editor.document);
    }),
    vscode.commands.registerCommand("emme.openProjection", async (target?: vscode.Uri) => {
      if (target) {
        const openUri = target.scheme === NODE_TAB_SCHEME ? target : target.with({ scheme });
        const view = await vscode.workspace.openTextDocument(openUri);
        await vscode.languages.setTextDocumentLanguage(view, "emme");
        await vscode.window.showTextDocument(view, { preview: false });
        return;
      }
      const anchor = await resolveProjectAnchorUri();
      if (anchor) {
        const view = await vscode.workspace.openTextDocument(projected(vscode.Uri.parse(anchor)));
        await vscode.languages.setTextDocumentLanguage(view, "emme");
        await vscode.window.showTextDocument(view, { preview: false });
        return;
      }
      const doc = vscode.window.activeTextEditor?.document;
      if (doc) await openProjection(doc);
    }),
    vscode.commands.registerCommand("emme.restartLanguageServer", async () => {
      client?.stop();
      client = undefined;
      clientPromise = undefined;
      synchronizedVersions.clear();
      explorer?.refresh();
      for (const doc of vscode.workspace.textDocuments) {
        if (doc.uri.scheme === scheme) {
          const service = await engine(doc.uri);
          await readProjection(service, physical(doc.uri).toString());
          validate(doc);
        }
      }
    }),
    vscode.languages.registerDefinitionProvider(selector, {
      provideDefinition: async (document, position) => {
        const wordRange = document.getWordRangeAtPosition(position);
        if (!wordRange) return undefined;
        await synchronize(document);
        const service = await engine(document.uri);
        const result = await service.request("textDocument/definition", {
          textDocument: { uri: physical(document.uri).toString() },
          position: { line: position.line, character: position.character },
        }) as { uri: string; range: Range } | null;
        if (!result) return undefined;
        const target = await vscode.workspace.openTextDocument(projected(vscode.Uri.parse(result.uri)));
        await vscode.languages.setTextDocumentLanguage(target, "emme");
        return new vscode.Location(
          target.uri,
          new vscode.Range(
            result.range.start.line,
            result.range.start.character,
            result.range.end.line,
            result.range.end.character,
          ),
        );
      },
    }),
    vscode.languages.registerHoverProvider(selector, {
      provideHover: async (document, position) => {
        const range = document.getWordRangeAtPosition(position, /[A-Za-z0-9_:]+/);
        const lineText = document.lineAt(position.line).text;
        const service = await engine(document.uri);
        const result = await service.request("textDocument/hover", {
          textDocument: { uri: physical(document.uri).toString() },
          position: { line: position.line, character: position.character },
          lineText,
        }) as { contents?: string | null };
        if (!result?.contents) return undefined;
        const md = new vscode.MarkdownString(result.contents);
        md.isTrusted = false;
        return new vscode.Hover(md, range);
      },
    }),
    vscode.languages.registerCompletionItemProvider(
      selector,
      {
        provideCompletionItems: async (document, position) => {
          const linePrefix = document.lineAt(position.line).text.slice(0, position.character);
          const service = await engine(document.uri);
          const reply = await service.request("textDocument/completion", {
            textDocument: { uri: physical(document.uri).toString() },
            position: { line: position.line, character: position.character },
            linePrefix,
          }) as {
            items: Array<{
              label: string;
              kind?: number;
              detail?: string;
              documentation?: string | { kind?: string; value: string };
              insertText?: string;
              insertTextFormat?: number;
              filterText?: string;
              sortText?: string;
            }>;
          };
          const toKind = (k?: number): vscode.CompletionItemKind => {
            switch (k) {
              case 2: return vscode.CompletionItemKind.Method;
              case 3: return vscode.CompletionItemKind.Function;
              case 9: return vscode.CompletionItemKind.Module;
              case 13: return vscode.CompletionItemKind.Enum;
              case 20: return vscode.CompletionItemKind.EnumMember;
              case 22: return vscode.CompletionItemKind.Struct;
              default: return vscode.CompletionItemKind.Function;
            }
          };
          return reply.items.map((item) => {
            const completion = new vscode.CompletionItem(item.label, toKind(item.kind));
            if (item.detail) completion.detail = item.detail;
            if (item.documentation) {
              const docVal = typeof item.documentation === "string" ? item.documentation : item.documentation.value;
              completion.documentation = new vscode.MarkdownString(docVal);
            }
            if (item.insertText) {
              completion.insertText =
                item.insertTextFormat === 2
                  ? new vscode.SnippetString(item.insertText)
                  : item.insertText;
            }
            if (item.filterText) completion.filterText = item.filterText;
            if (item.sortText) completion.sortText = item.sortText;
            return completion;
          });
        },
      },
      ":",
      ".",
    ),
    vscode.languages.registerSignatureHelpProvider(
      selector,
      {
        provideSignatureHelp: async (document, position) => {
          const linePrefix = document.lineAt(position.line).text.slice(0, position.character);
          const service = await engine(document.uri);
          const reply = await service.request("textDocument/signatureHelp", {
            textDocument: { uri: physical(document.uri).toString() },
            position: { line: position.line, character: position.character },
            linePrefix,
          }) as {
            signatures?: Array<{
              label: string;
              documentation?: string | { value: string };
              parameters?: Array<{ label: string; documentation?: string }>;
            }>;
            activeSignature?: number;
            activeParameter?: number;
          } | null;
          if (!reply?.signatures?.length) return undefined;
          const help = new vscode.SignatureHelp();
          help.activeSignature = reply.activeSignature ?? 0;
          help.activeParameter = reply.activeParameter ?? 0;
          help.signatures = reply.signatures.map((sig) => {
            const docVal =
              typeof sig.documentation === "string"
                ? sig.documentation
                : sig.documentation?.value;
            const info = new vscode.SignatureInformation(
              sig.label,
              docVal ? new vscode.MarkdownString(docVal) : undefined,
            );
            info.parameters = (sig.parameters ?? []).map(
              (p) => new vscode.ParameterInformation(p.label, p.documentation || undefined),
            );
            return info;
          });
          return help;
        },
      },
      "(",
      ",",
    ),
    vscode.languages.registerDocumentSymbolProvider(selector, {
      provideDocumentSymbols: async (document) => {
        await synchronize(document);
        const service = await engine(document.uri);
        const reply = await service.request("textDocument/documentSymbol", {
          textDocument: { uri: physical(document.uri).toString() },
        }) as Array<{ name: string; id?: string; range: Range }>;
        return reply.map((item) => {
          const r = new vscode.Range(
            item.range.start.line,
            item.range.start.character,
            item.range.end.line,
            item.range.end.character,
          );
          return new vscode.DocumentSymbol(item.name, item.id ?? "", vscode.SymbolKind.Function, r, r);
        });
      },
    }),
    {
      dispose: () => {
        for (const timer of pendingSync.values()) clearTimeout(timer);
        for (const timer of pendingNsSync.values()) clearTimeout(timer);
        pendingSync.clear();
        pendingNsSync.clear();
        client?.stop();
        client = undefined;
        clientPromise = undefined;
      },
    },
  );

  const getEngine = () => engine(vscode.window.activeTextEditor?.document.uri);
  registerExpansion(
    context,
    getEngine,
    async (reply) => {
      await refreshOpenTabsFromDaemon(reply);
      explorer?.refresh();
    },
    (doc) => validate(doc),
  );
  explorer = registerExplorer(context, getEngine, resolveProjectAnchorUri);

  const ensureEmmeDocumentReady = async (doc: vscode.TextDocument): Promise<void> => {
    const isEmmeDoc =
      isProjectedScheme(doc.uri.scheme) ||
      doc.uri.scheme === NAMESPACE_TAB_SCHEME ||
      doc.uri.path.endsWith(".mw");
    if (!isEmmeDoc) return;
    if (doc.languageId !== "emme") {
      try {
        await vscode.languages.setTextDocumentLanguage(doc, "emme");
      } catch {
        // Ignore if document closed concurrently.
      }
    }
    void openProjection(doc);
    validate(doc);
  };

  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      if (editor) void ensureEmmeDocumentReady(editor.document);
    }),
    vscode.workspace.onDidOpenTextDocument((doc) => {
      void ensureEmmeDocumentReady(doc);
    }),
  );

  for (const doc of vscode.workspace.textDocuments) {
    void ensureEmmeDocumentReady(doc);
  }
  for (const editor of vscode.window.visibleTextEditors) {
    void ensureEmmeDocumentReady(editor.document);
  }
  void resolveProjectAnchorUri().then((anchor) => {
    if (anchor) {
      void engine().catch(() => {});
      void vscode.commands.executeCommand("workbench.view.extension.emmeSidebar");
    }
  });
}
