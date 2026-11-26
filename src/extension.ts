import * as vscode from "vscode";
import { pathToFileURL } from "node:url";
import { EmmeEngineClient } from "./engine-client.js";
import { readProjection, writeProjection } from "./projection-client.js";
import { DocumentRequests, canApplyProjection, projectionEdit } from "./document-sync.js";
import { registerExpansion, getActive, isApplyingProjection } from "./expansion.js";
import { registerExplorer } from "./explorer.js";

const scheme = "emme";
let clientPromise: Promise<EmmeEngineClient> | undefined;
let client: EmmeEngineClient | undefined;
const requests = new DocumentRequests();
const synchronizedVersions = new Map<string, number>();
let applyProjection: ((change: { uri: string; text: string; expectedVersion: number }) => Promise<void>) | undefined;
let receiveDiagnostics: ((params: { uri: string; version?: number; diagnostics: Array<{ range: Range; message: string }> }) => void) | undefined;
type Position = { line: number; character: number };
type Range = { start: Position; end: Position };
const physical = (uri: vscode.Uri): vscode.Uri => uri.with({ scheme: "file" });
const projected = (uri: vscode.Uri): vscode.Uri => uri.with({ scheme });
const toSeverity = (severity?: number): vscode.DiagnosticSeverity =>
  severity === 2 ? vscode.DiagnosticSeverity.Warning : severity === 3 ? vscode.DiagnosticSeverity.Information : severity === 4 ? vscode.DiagnosticSeverity.Hint : vscode.DiagnosticSeverity.Error;

async function engine(uri: vscode.Uri): Promise<EmmeEngineClient> {
  if (!clientPromise) {
    clientPromise = (async () => {
      const config = vscode.workspace.getConfiguration("emme");
      const command = config.get<string>("enginePath", "emme-engine-lsp");
      client = new EmmeEngineClient(command === "emme-engine-lsp" ? process.env.EMME_ENGINE_LSP || command : command,
        config.get<string[]>("engineArgs", []));
      const started = client;
      started.on("exit", () => { if (client === started) { client = undefined; clientPromise = undefined; synchronizedVersions.clear(); } });
      client.on("stderr", (text: string) => console.error(text));
      client.on("notification", (message: { method: string; params?: unknown }) => {
        if (message.method === "emme/projectionChanged" && applyProjection) {
          void applyProjection(message.params as { uri: string; text: string; expectedVersion: number }).catch((error) => console.error("Emme projection update failed", error));
        }
        if (message.method === "textDocument/publishDiagnostics" && receiveDiagnostics) receiveDiagnostics(message.params as Parameters<NonNullable<typeof receiveDiagnostics>>[0]);
      });
      await client.start(vscode.workspace.getWorkspaceFolder(physical(uri))?.uri.toString() ?? physical(uri).toString());
      const info = await client.request("emme/serviceInfo", {}) as { apiVersion?: number };
      if (info.apiVersion !== 3) throw new Error(`The configured Emme engine does not support reactive sessions (expected apiVersion 3): ${command}. Restart it with the rebuilt emme-engine-lsp.`);
      return client;
    })().catch((error) => { client?.stop(); client = undefined; clientPromise = undefined; throw error; });
  }
  return clientPromise;
}

class ProjectionFileSystem implements vscode.FileSystemProvider {
  private events = new vscode.EventEmitter<vscode.FileChangeEvent[]>();
  readonly onDidChangeFile = this.events.event;
  watch(): vscode.Disposable { return new vscode.Disposable(() => {}); }
  async stat(uri: vscode.Uri): Promise<vscode.FileStat> {
    const service = await engine(uri);
    const reply = await service.request("emme/stat", { uri: physical(uri).toString() }) as { size: number; is_file: boolean };
    return { type: reply.is_file ? vscode.FileType.File : vscode.FileType.Directory, ctime: 0, mtime: 0, size: reply.size };
  }
  async readFile(uri: vscode.Uri): Promise<Uint8Array> {
    const service = await engine(uri);
    return readProjection(service, physical(uri).toString());
  }
  async writeFile(uri: vscode.Uri, content: Uint8Array): Promise<void> {
    if (getActive()?.uri === uri.toString()) throw vscode.FileSystemError.NoPermissions("Finish the expansion (Ctrl+S or Cancel) before saving the document");
    await requests.run(uri.toString(), async () => {
      const service = await engine(uri);
      await writeProjection(service, physical(uri).toString(), content);
    });
  }
  readDirectory(): [string, vscode.FileType][] { return []; }
  createDirectory(): never { throw vscode.FileSystemError.NoPermissions("Create files in the physical project directory"); }
  delete(): never { throw vscode.FileSystemError.NoPermissions("Delete files in the physical project directory"); }
  rename(): never { throw vscode.FileSystemError.NoPermissions("Rename files through the engine"); }
  dispose(): void { this.events.dispose(); }
}

export function activate(context: vscode.ExtensionContext): void {
  const provider = new ProjectionFileSystem();
  const diagnostics = vscode.languages.createDiagnosticCollection("emme-engine");
  const pending = new Map<string, ReturnType<typeof setTimeout>>();
  receiveDiagnostics = (params): void => {
    const uri = projected(vscode.Uri.parse(params.uri));
    const document = vscode.workspace.textDocuments.find((doc) => doc.uri.toString() === uri.toString());
    if (!document || (params.version !== undefined && params.version < document.version)) return;
    diagnostics.set(uri, params.diagnostics.map((item) => new vscode.Diagnostic(
      new vscode.Range(item.range.start.line, item.range.start.character, item.range.end.line, item.range.end.character), item.message, vscode.DiagnosticSeverity.Error)));
  };
  applyProjection = async (change): Promise<void> => {
    const uri = projected(vscode.Uri.parse(change.uri));
    const document = vscode.workspace.textDocuments.find((doc) => doc.uri.toString() === uri.toString());
    if (!document || !canApplyProjection(change.expectedVersion, document.version, document.isDirty)) return;
    const edit = projectionEdit(document.getText(), change.text);
    if (!edit) return;
    const workspaceEdit = new vscode.WorkspaceEdit();
    workspaceEdit.replace(uri, new vscode.Range(document.positionAt(edit.start), document.positionAt(edit.end)), edit.text);
    await vscode.workspace.applyEdit(workspaceEdit);
  };
  const synchronize = async (document: vscode.TextDocument): Promise<void> => {
    const key = document.uri.toString();
    if (isApplyingProjection() || getActive()?.uri === key) return;
    clearTimeout(pending.get(key)); pending.delete(key);
    await requests.run(key, async () => {
      if (document.isClosed) return;
      const version = document.version;
      if (synchronizedVersions.get(key) === version) return;
      const text = document.getText();
      const service = await engine(document.uri);
      const reply = await service.request("emme/updateProjection", {
        uri: physical(document.uri).toString(), text
      }) as { diagnostics: Array<{ range: Range; message: string; severity?: number }>; projections: Array<{ path: string; text: string; expected_version: number }> };
      synchronizedVersions.set(key, version);
      for (const change of reply.projections) {
        await applyProjection?.({ uri: pathToFileURL(change.path).toString(), text: change.text, expectedVersion: change.expected_version });
      }
      if (document.isClosed || document.version !== version) return;
      diagnostics.set(document.uri, reply.diagnostics.map((item) => new vscode.Diagnostic(
        new vscode.Range(item.range.start.line, item.range.start.character, item.range.end.line, item.range.end.character),
        item.message, toSeverity(item.severity))));
    });
  };
  const validate = (document: vscode.TextDocument): void => {
    if (document.uri.scheme !== scheme) return;
    const key = document.uri.toString();
    if (isApplyingProjection() || getActive()?.uri === key) return;
    clearTimeout(pending.get(key));
    pending.set(key, setTimeout(async () => {
      pending.delete(key);
      try {
        await synchronize(document);
      } catch (error) { console.error("Emme projected analysis failed", error); }
    }, 35));
  };
  context.subscriptions.push(provider, diagnostics,
    vscode.workspace.onDidChangeTextDocument((event) => validate(event.document)),
    vscode.workspace.onDidOpenTextDocument(validate),
    vscode.workspace.onDidCloseTextDocument((document) => {
      const key = document.uri.toString(); clearTimeout(pending.get(key)); pending.delete(key);
      synchronizedVersions.delete(key);
      diagnostics.delete(document.uri);
    }),
    { dispose: () => { for (const timer of pending.values()) clearTimeout(timer); pending.clear(); applyProjection = undefined; receiveDiagnostics = undefined; } },
    vscode.workspace.registerFileSystemProvider(scheme, provider, { isCaseSensitive: true }));
  const switching = new Set<string>();
  const openProjection = async (document: vscode.TextDocument): Promise<void> => {
    if (document.uri.scheme !== "file" || !document.uri.path.endsWith(".mw") || document.isDirty) return;
    const key = document.uri.toString();
    if (switching.has(key)) return;
    switching.add(key);
    try {
      const editor = vscode.window.visibleTextEditors.find((item) => item.document.uri.toString() === key);
      if (!editor) return;
      const rawTabs = vscode.window.tabGroups.all.flatMap((group) => group.tabs).filter((tab) =>
        tab.input instanceof vscode.TabInputText && tab.input.uri.toString() === key && !tab.isDirty);
      const view = await vscode.workspace.openTextDocument(projected(document.uri));
      await vscode.languages.setTextDocumentLanguage(view, "emme");
      await vscode.window.showTextDocument(view, { viewColumn: editor.viewColumn, preview: false, preserveFocus: true });
      for (const tab of rawTabs) await vscode.window.tabGroups.close(tab, true);
    } catch (error) {
      void vscode.window.showErrorMessage(`Emme projection: ${String(error)}`);
    } finally { switching.delete(key); }
  };
  const selector: vscode.DocumentSelector = [{ scheme, language: "emme" }];
  context.subscriptions.push(
    vscode.window.onDidChangeVisibleTextEditors((editors) => { for (const editor of editors) void openProjection(editor.document); }),
    vscode.commands.registerCommand("emme.openProjection", async (target?: vscode.Uri) => {
      if (target) {
        const view = await vscode.workspace.openTextDocument(target.with({ scheme }));
        await vscode.languages.setTextDocumentLanguage(view, "emme");
        await vscode.window.showTextDocument(view, { preview: false });
        return;
      }
      const doc = vscode.window.activeTextEditor?.document;
      if (doc) await openProjection(doc);
    }),
    vscode.commands.registerCommand("emme.restartLanguageServer", async () => {
      client?.stop(); client = undefined; clientPromise = undefined;
      synchronizedVersions.clear();
      for (const doc of vscode.workspace.textDocuments) if (doc.uri.scheme === scheme) {
        const service = await engine(doc.uri);
        await readProjection(service, physical(doc.uri).toString());
        validate(doc);
      }
    }),
    vscode.languages.registerDefinitionProvider(selector, {
      provideDefinition: async (document, position) => {
        // The readable name resolves against the canonical graph. The server
        // receives the projected cursor text, never a rewritten disk file.
        const wordRange = document.getWordRangeAtPosition(position);
        if (!wordRange) return undefined;
        await synchronize(document);
        const service = await engine(document.uri);
        const result = await service.request("textDocument/definition", {
          textDocument: { uri: physical(document.uri).toString() }, position: { line: position.line, character: position.character }
        }) as { uri: string; range: Range } | null;
        if (!result) return undefined;
        const target = await vscode.workspace.openTextDocument(projected(vscode.Uri.parse(result.uri)));
        await vscode.languages.setTextDocumentLanguage(target, "emme");
        return new vscode.Location(target.uri, new vscode.Range(result.range.start.line, result.range.start.character,
          result.range.end.line, result.range.end.character));
      }
    }),
    vscode.languages.registerHoverProvider(selector, {
      provideHover: async (document, position) => {
        const range = document.getWordRangeAtPosition(position);
        if (!range) return undefined;
        const version = document.version;
        await synchronize(document);
        const service = await engine(document.uri);
        const result = await service.request("textDocument/hover", {
          textDocument: { uri: physical(document.uri).toString() }, position: { line: position.line, character: position.character }
        }) as { contents?: string | null };
        return result?.contents ? new vscode.Hover(new vscode.MarkdownString(result.contents), document.version === version ? range : undefined) : undefined;
      }
    }),
    vscode.languages.registerCompletionItemProvider(selector, {
      provideCompletionItems: async (document) => {
        await synchronize(document);
        const service = await engine(document.uri);
        const reply = await service.request("textDocument/completion", { textDocument: { uri: physical(document.uri).toString() } }) as { items: Array<{ label: string; detail: string }> };
        return reply.items.map((item) => { const completion = new vscode.CompletionItem(item.label, vscode.CompletionItemKind.Function); completion.detail = item.detail; return completion; });
      }
    }),
    vscode.languages.registerDocumentSymbolProvider(selector, {
      provideDocumentSymbols: async (document) => {
        await synchronize(document);
        const service = await engine(document.uri);
        const reply = await service.request("textDocument/documentSymbol", { textDocument: { uri: physical(document.uri).toString() } }) as Array<{ name: string; id?: string; range: Range }>;
        return reply.map((item) => { const r = new vscode.Range(item.range.start.line, item.range.start.character, item.range.end.line, item.range.end.character); return new vscode.DocumentSymbol(item.name, item.id ?? "", vscode.SymbolKind.Function, r, r); });
      }
    }),
    { dispose: () => { client?.stop(); client = undefined; clientPromise = undefined; } }
  );
  const getEngine = () => engine(vscode.window.activeTextEditor?.document.uri ?? vscode.Uri.parse("file:///"));
  const getUri = () => vscode.window.activeTextEditor?.document.uri.with({ scheme: "file" }).toString();
  registerExpansion(context, getEngine);
  registerExplorer(context, getEngine, getUri);
  for (const editor of vscode.window.visibleTextEditors) { void openProjection(editor.document); validate(editor.document); }
}
