import * as vscode from "vscode";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { EmmeEngineClient, resolveEngineCommand } from "./engine-client.js";
import { createTicket, draftTicket, verifyTicket, approveTicket, rerunTicket, readTicket, formatTicketSummary } from "./ticket.js";
import { readProjection, writeProjection } from "./projection-client.js";
import { DocumentRequests, applyGeneratedRange, canApplyProjection, projectionEdit, shouldHotReloadDocument, updateGeneratedRanges } from "./document-sync.js";
import type { GeneratedRange } from "./document-sync.js";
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
  PROJECTION_SCHEME as scheme,
  isProjectedScheme,
  parseNamespaceTabQuery,
  parseNodeTabQuery,
  selectProjectAnchor,
} from "./explorer-model.js";
import type { VerificationMeta } from "./expansion-state.js";

let clientPromise: Promise<EmmeEngineClient> | undefined;
let client: EmmeEngineClient | undefined;
const requests = new DocumentRequests();
const synchronizedVersions = new Map<string, number>();

type Position = { line: number; character: number };
type Range = { start: Position; end: Position };
type ProjectionPatch = { uri: string; text: string; expectedVersion: number; force?: boolean };
type EngineDiagnostic = { range: Range; message: string; severity?: number; stage?: string };
type EngineEdit = { range: Range; text: string; message: string };
type ProjectionUpdate = { diagnostics?: EngineDiagnostic[]; projections?: Array<{ path: string; text: string; expected_version: number; diagnostics?: EngineDiagnostic[] }>; persisted_mode?: string; base?: string; edit?: EngineEdit };
type KeystrokeAction = { text?: string; cursor?: Position; message?: string; confirmation?: boolean; restore?: { id: string; label: string; preview: string; text: string } };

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
  const namespaceBases = new Map<string, string>();
  const namespaceRestores = new Map<string, string>();
  const generatedRanges = new Map<string, GeneratedRange[]>();
  const manualOverrides = new Set<string>();
  const shadowDocuments = new Set<string>();
  const generatedStyle = vscode.window.createTextEditorDecorationType({
    backgroundColor: "rgba(181, 135, 240, 0.22)",
    rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed,
  });
  let explorer: EmmeExplorer | undefined;
  let fireVirtualFileChanged: ((uri: vscode.Uri, isNamespace: boolean) => void) | undefined;

  const receiveDiagnostics = (params: {
    uri: string;
    version?: number;
    diagnostics: EngineDiagnostic[];
  }): void => {
    if (typeof params?.uri !== "string" || !Array.isArray(params.diagnostics)) return;
    const target = vscode.Uri.parse(params.uri);
    const documents = vscode.workspace.textDocuments.filter((doc) =>
      doc.uri.toString() === target.toString() ||
      (target.scheme === "file" && isProjectedScheme(doc.uri.scheme) && physical(doc.uri).toString() === target.toString()));
    for (const document of documents) {
    if (params.version !== undefined && params.version !== document.version) continue;
    diagnostics.set(
      document.uri,
      params.diagnostics.map((item) => {
          const diagnostic = new vscode.Diagnostic(
            new vscode.Range(
              item.range.start.line,
              item.range.start.character,
              item.range.end.line,
              item.range.end.character,
            ),
            item.message,
            toSeverity(item.severity),
          );
          diagnostic.source = item.stage ? `Emme (${item.stage})` : "Emme";
          return diagnostic;
      }),
    );
    }
  };

  const applyDocumentText = async (
    document: vscode.TextDocument,
    nextText: string,
    expectedVersion: number,
    force: boolean,
  ): Promise<void> => {
    const key = document.uri.toString();
    if (hasActiveExpansion(key)) return;
    if (force ? document.isDirty || expectedVersion !== document.version : !canApplyProjection(expectedVersion, document.version, document.isDirty)) {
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
      if (await vscode.workspace.applyEdit(workspaceEdit)) {
        synchronizedVersions.set(key, document.version);
        if (!force) {
          await client?.request("emme/ackProjection", {
            uri: physical(document.uri).toString(),
            previousVersion: expectedVersion,
            version: document.version,
            text: nextText,
          }).catch((error) => console.error("Emme projection acknowledgement failed", error));
        }
      }
    });
  };

  const applyProjection = async (change: ProjectionPatch): Promise<void> => {
    const target = vscode.Uri.parse(change.uri);
    for (const document of vscode.workspace.textDocuments) {
      const isTarget = document.uri.toString() === target.toString() ||
        (target.scheme === "file" && isProjectedScheme(document.uri.scheme) && physical(document.uri).toString() === target.toString());
      if (!isTarget) continue;
      const version = change.force ? document.version : change.expectedVersion;
      await applyDocumentText(document, change.text, version, Boolean(change.force));
    }
  };
  const applyDependentProjections = async (changes: ProjectionUpdate["projections"]): Promise<void> => {
    for (const change of changes ?? []) {
      const uri = pathToFileURL(change.path).toString();
      const participating = vscode.workspace.textDocuments.filter((doc) => isProjectedScheme(doc.uri.scheme) && physical(doc.uri).toString() === uri && canApplyProjection(change.expected_version, doc.version, doc.isDirty));
      await applyProjection({ uri, text: change.text, expectedVersion: change.expected_version });
      if (change.diagnostics) for (const document of participating) {
        if (document.getText() === change.text) receiveDiagnostics({ uri: document.uri.toString(), version: document.version, diagnostics: change.diagnostics });
      }
    }
  };

  const renderGeneratedRanges = (uri: vscode.Uri): void => {
    for (const editor of vscode.window.visibleTextEditors) {
      if (editor.document.uri.toString() === uri.toString()) {
        editor.setDecorations(generatedStyle, (generatedRanges.get(uri.toString()) ?? []).map((range) => {
          const hover = new vscode.MarkdownString(range.message);
          hover.appendText(" Use Undo to revert the generated edit.");
          return { range: new vscode.Range(editor.document.positionAt(range.start), editor.document.positionAt(range.end)), hoverMessage: hover };
        }));
      }
    }
  };

  const applyEngineEdit = async (document: vscode.TextDocument, version: number, edit: EngineEdit, cursor?: Position): Promise<boolean> => {
    if (document.isClosed || document.version !== version || hasActiveExpansion(document.uri.toString())) return false;
    const key = document.uri.toString();
    const range = new vscode.Range(edit.range.start.line, edit.range.start.character, edit.range.end.line, edit.range.end.character);
    const start = document.offsetAt(range.start);
    const replaceLength = document.offsetAt(range.end) - start;
    const patch = new vscode.WorkspaceEdit();
    patch.replace(document.uri, range, edit.text);
    let applied = false;
    await runWithApplyingGuard(key, async () => { applied = await vscode.workspace.applyEdit(patch); });
    if (!applied) return false;
    generatedRanges.set(key, applyGeneratedRange(generatedRanges.get(key) ?? [], start, replaceLength, edit.text, edit.message));
    renderGeneratedRanges(document.uri);
    if (cursor) {
      const editor = vscode.window.activeTextEditor;
      if (editor?.document === document) {
        const position = new vscode.Position(cursor.line, cursor.character);
        editor.selection = new vscode.Selection(position, position);
      }
    }
    return true;
  };

  const handleEditorKeystroke = async (event: vscode.TextDocumentChangeEvent): Promise<void> => {
    const { document } = event;
    const key = document.uri.toString();
    if (!isProjectedScheme(document.uri.scheme) && document.uri.scheme !== NAMESPACE_TAB_SCHEME) return;
    if (event.reason || event.contentChanges.length !== 1 || isApplyingUri(key) || hasActiveExpansion(key)) return;
    const change = event.contentChanges[0];
    const trigger = change.text === "=" ? "equals" : /^\r?\n[\t ]*$/.test(change.text) ? "enter" : undefined;
    if (!trigger || change.rangeLength !== 0) return;
    const version = document.version;
    const line = change.range.start.line;
    const uri = physical(document.uri).toString();
    const { ns } = parseNamespaceTabQuery(document.uri.query);
    const editor = vscode.window.activeTextEditor;
    const indent = editor?.options.insertSpaces === false ? "\t" : " ".repeat(Number(editor?.options.tabSize) || 4);
    const service = await engine(document.uri);
    const action = await service.request("emme/editorKeystroke", { uri, ns, text: document.getText(), line, trigger, indent }) as KeystrokeAction | null;
    if (!action || document.version !== version || document.isClosed) return;
    if (action.restore) {
      const { id, label, preview, text } = action.restore;
      const choice = await vscode.window.showQuickPick([
        { label: `Restore ${label}`, detail: preview, restore: true },
        { label: "Create new function", restore: false },
      ]);
      if (!choice?.restore) return;
      const header = document.lineAt(line);
      if (await applyEngineEdit(document, version, { range: header.range, text, message: `Restored ${label}` })) {
        namespaceRestores.set(key, id);
        validate(document);
      }
      return;
    }
    if (action.text === undefined) return;
    if (action.confirmation && !await vscode.window.showInformationMessage(action.message ?? "Apply Emme edit", "Apply")) return;
    const diff = projectionEdit(document.getText(), action.text);
    if (!diff || document.version !== version) return;
    if (await applyEngineEdit(document, version, {
      range: { start: document.positionAt(diff.start), end: document.positionAt(diff.end) },
      text: diff.text,
      message: action.message ?? "Emme edit",
    }, action.cursor)) validate(document);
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
        if (doc.uri.scheme === NAMESPACE_TAB_SCHEME && doc.isDirty && !hasActiveExpansion(key)) validate(doc);
        continue;
      }
      try {
        const version = doc.version;
        if (doc.uri.scheme === NAMESPACE_TAB_SCHEME) {
          const { root, ns } = parseNamespaceTabQuery(doc.uri.query);
          if (!root || !ns) continue;
          const reply = await service.request("emme/readNamespaceBuffer", { uri: root, ns }) as {
            text?: string; base?: string; diagnostics?: EngineDiagnostic[];
          };
          if (doc.version !== version || doc.isDirty || doc.isClosed) continue;
          if (reply.base) namespaceBases.set(key, reply.base);
          await applyDocumentText(doc, reply.text ?? "", version, true);
          fireVirtualFileChanged?.(doc.uri, true);
          if (reply.diagnostics) receiveDiagnostics({ uri: key, version: doc.version, diagnostics: reply.diagnostics });
        } else if (isProjectedScheme(doc.uri.scheme)) {
          const bytes = await readProjection(service, physical(doc.uri).toString());
          const freshText = new TextDecoder("utf-8").decode(bytes);
          await applyDocumentText(doc, freshText, version, true);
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
        const resolvedCmd = resolveEngineCommand(command, process.env.EMME_ENGINE_LSP);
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
          } else if (message.method === "textDocument/publishDiagnostics" || message.method === "emme/diagnosticsUpdated") {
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
      shadowDocuments.add(uri.toString());
      draftStatusBar.text = "$(warning) Emme: Salvo em rascunho seguro (corrija o erro para ativar no grafo)";
      draftStatusBar.backgroundColor = new vscode.ThemeColor("statusBarItem.warningBackground");
      draftStatusBar.show();
    } else if (persistedMode === "canonical") {
      shadowDocuments.delete(uri.toString());
      generatedRanges.delete(uri.toString());
      renderGeneratedRanges(uri);
      if (!rawDiags?.length) diagnostics.delete(uri);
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
        text?: string; base?: string; persisted_mode?: string;
      };
      if (reply.base && !vscode.workspace.textDocuments.some((doc) => doc.uri.toString() === uri.toString() && doc.isDirty)) {
        namespaceBases.set(uri.toString(), reply.base);
      }
      if (reply.persisted_mode === "shadow_draft") shadowDocuments.add(uri.toString());
      return new TextEncoder().encode(reply.text ?? "");
    }
    async writeFile(uri: vscode.Uri, content: Uint8Array): Promise<void> {
      const { root, ns } = parseNamespaceTabQuery(uri.query);
      if (!root || !ns) return;
      const key = uri.toString();
      clearTimeout(pendingNsSync.get(key));
      pendingNsSync.delete(key);
      const text = new TextDecoder("utf-8", { fatal: true }).decode(content);
      const document = vscode.workspace.textDocuments.find((doc) => doc.uri.toString() === key);
      const version = document?.version;
      await requests.run(key, async () => {
        const service = await engine(vscode.Uri.parse(root));
        const reply = await service.request("emme/updateNamespaceBuffer", { uri: root, ns, text, documentUri: key, version, base: namespaceBases.get(key), restore: namespaceRestores.get(key) }) as ProjectionUpdate;
        if (reply.base) namespaceBases.set(key, reply.base);
        if (reply.persisted_mode === "canonical") namespaceRestores.delete(key);
        if (!document || document.version === version) updateDraftBadge(uri, reply.persisted_mode, reply.diagnostics);
        await applyDependentProjections(reply.projections);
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
    if (!isProjectedScheme(document.uri.scheme)) return;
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
        assist: document.isDirty && !manualOverrides.has(key),
        resetGenerated: manualOverrides.has(key),
      }) as ProjectionUpdate;
      synchronizedVersions.set(key, version);
      await applyDependentProjections(reply.projections);
      if (document.isClosed || document.version !== version) return;
      manualOverrides.delete(key);
      receiveDiagnostics({ uri: key, version, diagnostics: reply.diagnostics ?? [] });
      if (reply.edit && await applyEngineEdit(document, version, reply.edit)) validate(document);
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
      setTimeout(() => void requests.run(key, async () => {
        pendingNsSync.delete(key);
        if (document.isClosed) return;
        const version = document.version;
        try {
          const service = await engine(vscode.Uri.parse(root));
          const res = await service.request("emme/editNamespaceBuffer", {
            uri: root,
            ns,
            text: document.getText(),
            documentUri: key,
            version,
            base: namespaceBases.get(key),
            restore: namespaceRestores.get(key),
            assist: document.isDirty && !manualOverrides.has(key),
            resetGenerated: manualOverrides.has(key),
          }) as ProjectionUpdate;
          if (document.isClosed || document.version !== version) return;
          manualOverrides.delete(key);
          receiveDiagnostics({ uri: key, version, diagnostics: res.diagnostics ?? [] });
          await applyDependentProjections(res.projections);
          if (res.edit && await applyEngineEdit(document, version, res.edit)) validate(document);
        } catch (error) {
          if (document.isClosed || document.version !== version) return;
          receiveDiagnostics({ uri: key, version, diagnostics: [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, message: String(error) }] });
        }
      }), 120),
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
    generatedStyle,
    vscode.workspace.registerFileSystemProvider(scheme, provider, { isCaseSensitive: true }),
    vscode.workspace.registerFileSystemProvider(NODE_TAB_SCHEME, provider, { isCaseSensitive: true }),
    vscode.workspace.registerFileSystemProvider(NAMESPACE_TAB_SCHEME, nsProvider, { isCaseSensitive: true }),
    vscode.workspace.onDidChangeTextDocument((event) => {
      const key = event.document.uri.toString();
      if (event.reason === vscode.TextDocumentChangeReason.Undo || event.reason === vscode.TextDocumentChangeReason.Redo) {
        if (generatedRanges.has(key)) manualOverrides.add(key);
        generatedRanges.delete(key);
        namespaceRestores.delete(key);
      } else if (generatedRanges.has(key)) {
        const previous = generatedRanges.get(key) ?? [];
        const next = updateGeneratedRanges(previous, event.contentChanges);
        if (next.length < previous.length && !isApplyingUri(key)) manualOverrides.add(key);
        generatedRanges.set(key, next);
      }
      renderGeneratedRanges(event.document.uri);
      validate(event.document);
      void handleEditorKeystroke(event).catch((error) => console.error("Emme editor action failed", error));
    }),
    vscode.workspace.onDidOpenTextDocument(validate),
    vscode.workspace.onDidCloseTextDocument((document) => {
      const key = document.uri.toString();
      if (client && (isProjectedScheme(document.uri.scheme) || document.uri.scheme === NAMESPACE_TAB_SCHEME)) {
        const uri = physical(document.uri).toString();
        const { ns } = parseNamespaceTabQuery(document.uri.query);
        const otherView = vscode.workspace.textDocuments.some((doc) => doc !== document &&
          isProjectedScheme(doc.uri.scheme) && physical(doc.uri).toString() === uri);
        if (ns || !otherView) client.notify("emme/closeProjection", { uri, ns });
      }
      clearTimeout(pendingSync.get(key));
      pendingSync.delete(key);
      clearTimeout(pendingNsSync.get(key));
      pendingNsSync.delete(key);
      synchronizedVersions.delete(key);
      namespaceBases.delete(key);
      namespaceRestores.delete(key);
      generatedRanges.delete(key);
      manualOverrides.delete(key);
      shadowDocuments.delete(key);
      diagnostics.delete(document.uri);
    }),
    vscode.window.onDidChangeVisibleTextEditors((editors) => {
      for (const editor of editors) {
        renderGeneratedRanges(editor.document.uri);
        void openProjection(editor.document);
      }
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
    vscode.commands.registerCommand("emme.buildSavedSnapshot", async () => {
      const uri = await resolveProjectAnchorUri();
      if (!uri) return;
      const hasDrafts = vscode.workspace.textDocuments.some((doc) =>
        (doc.isDirty || shadowDocuments.has(doc.uri.toString())) &&
        (isProjectedScheme(doc.uri.scheme) || doc.uri.scheme === NAMESPACE_TAB_SCHEME));
      try {
        const report = await vscode.window.withProgress({
          location: vscode.ProgressLocation.Notification,
          title: hasDrafts ? "Emme: Building the saved revision (draft edits excluded)" : "Emme: Building saved snapshot",
        }, async () => {
          const service = await engine(vscode.Uri.parse(uri));
          const saved = await service.request("emme/savedBuildRevision", { uri }) as { graph_revision: number; manifest_sha256: string };
          return await service.request("emme/buildSavedSnapshot", { uri, ...saved }, 180_000) as { artifact: string; graph_revision: number };
        });
        void vscode.window.showInformationMessage(`Emme: Built revision ${report.graph_revision} at ${report.artifact}`);
      } catch (error) {
        void vscode.window.showErrorMessage(`Emme build: ${String(error)}`);
      }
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
    vscode.commands.registerCommand("emme.ticket.inspect", async (ticketId?: number) => {
      const uri = await resolveProjectAnchorUri();
      if (!uri) return;
      const rawId = ticketId ?? Number(await vscode.window.showInputBox({ prompt: "EmmeTicket ID", value: "1" }));
      if (!Number.isFinite(rawId) || rawId <= 0) return;
      const service = await engine(vscode.Uri.parse(uri));
      const summary = await readTicket(service, uri, rawId);
      void vscode.window.showInformationMessage(formatTicketSummary(summary));
    }),
    vscode.commands.registerCommand("emme.ticket.verify", async (args?: { ticketId?: number; fnId?: string; body?: string }) => {
      const uri = await resolveProjectAnchorUri();
      if (!uri) return;
      const service = await engine(vscode.Uri.parse(uri));
      let tid = args?.ticketId;
      if (!tid && args?.fnId) {
        const created = await createTicket(service, uri, { node_id: args.fnId, fault_summary: "editor recovery ticket" });
        tid = created.ticket_id;
      }
      if (!tid) return;
      if (args?.body !== undefined) await draftTicket(service, uri, tid, args.body);
      const res = await verifyTicket(service, uri, tid);
      void vscode.window.showInformationMessage(formatTicketSummary(res));
      return res;
    }),
    vscode.commands.registerCommand("emme.ticket.approveAndRerun", async (ticketId?: number) => {
      const uri = await resolveProjectAnchorUri();
      if (!uri) return;
      const rawId = ticketId ?? Number(await vscode.window.showInputBox({ prompt: "Approve & Rerun EmmeTicket ID", value: "1" }));
      if (!Number.isFinite(rawId) || rawId <= 0) return;
      const service = await engine(vscode.Uri.parse(uri));
      const verified = await readTicket(service, uri, rawId);
      await approveTicket(service, uri, rawId, {
        expected_hash: verified.verified_hash !== "none" ? verified.verified_hash : undefined,
        acknowledge_external_effects: verified.has_blocking_external_effects,
      });
      const result = await rerunTicket(service, uri, rawId);
      explorer?.refresh();
      void vscode.window.showInformationMessage(formatTicketSummary(result));
      return result;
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
        const uri = physical(document.uri).toString();
        const version = document.version;
        const { ns } = parseNamespaceTabQuery(document.uri.query);
        const [result, optimization] = await Promise.all([service.request("textDocument/hover", {
          textDocument: { uri },
          position: { line: position.line, character: position.character },
          lineText,
        }) as Promise<{ contents?: string | null }>, service.request("emme/optimizationAt", {
          uri, ns, text: document.getText(), position,
        }).catch(() => null) as Promise<{ width32: boolean; constant_fold: boolean; inline: string[] } | null>]);
        if (document.isClosed || document.version !== version || (!result?.contents && !optimization)) return undefined;
        const md = new vscode.MarkdownString(result?.contents ?? "");
        if (optimization) {
          md.appendMarkdown("\n\n**Optimization preview · speed**\n\n");
          md.appendText(`32-bit narrowing: ${optimization.width32 ? "proven" : "not proven"}\nConstant folding: ${optimization.constant_fold ? "eligible" : "not indicated"}`);
          if (optimization.inline.length) md.appendText(`\nInline: ${optimization.inline.join(", ")}`);
        }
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
