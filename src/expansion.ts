import * as vscode from "vscode";
import type { EmmeEngineClient } from "./engine-client.js";
import { EmmeDecorations } from "./decorations.js";
import {
  NAMESPACE_TAB_SCHEME,
  NODE_TAB_SCHEME,
  parseNamespaceTabQuery,
  parseNodeTabQuery,
} from "./explorer-model.js";
import {
  ExpandedBlock,
  ExpansionStore,
  stripExpandedLinesFromText,
  stripExpansionIndent,
  VerificationMeta,
} from "./expansion-state.js";

function resolvePhysicalUri(uri: vscode.Uri): string {
  if (uri.scheme === NODE_TAB_SCHEME) {
    return parseNodeTabQuery(uri.query).path ?? uri.with({ scheme: "file" }).toString();
  }
  if (uri.scheme === NAMESPACE_TAB_SCHEME) {
    return parseNamespaceTabQuery(uri.query).root ?? uri.with({ scheme: "file" }).toString();
  }
  return uri.with({ scheme: "file" }).toString();
}

const BOX_INDENT = "    ";
const store = new ExpansionStore();
const applyingUris = new Set<string>();
const codeLensEmitter = new vscode.EventEmitter<void>();
let decorations: EmmeDecorations | undefined;
let statusBar: vscode.StatusBarItem | undefined;

export const onDidChangeCodeLenses = codeLensEmitter.event;

export function isApplyingUri(uri: string): boolean {
  return applyingUris.has(uri);
}

export async function runWithApplyingGuard<T>(uri: string, fn: () => Promise<T>): Promise<T> {
  applyingUris.add(uri);
  try {
    return await fn();
  } finally {
    applyingUris.delete(uri);
  }
}

export function hasActiveExpansion(uri?: string): boolean {
  return uri ? store.hasActiveInUri(uri) : store.hasAnyActive();
}

export function getBlocksForUri(uri: string): ExpandedBlock[] {
  return store.getBlocks(uri);
}

export function stripExpandedBlocksForUri(uri: string, rawText: string): string {
  return stripExpandedLinesFromText(rawText, store.getBlocks(uri));
}

function syncContextAndVisuals(uri?: string): void {
  const activeEditor = vscode.window.activeTextEditor;
  const targetUri = uri ?? activeEditor?.document.uri.toString();
  const hasActive = targetUri ? store.hasActiveInUri(targetUri) : store.hasAnyActive();
  void vscode.commands.executeCommand("setContext", "emmeExpansionActive", hasActive);
  if (decorations) {
    for (const editor of vscode.window.visibleTextEditors) {
      const blocks = store.getBlocks(editor.document.uri.toString());
      decorations.apply(editor, blocks);
    }
  }
  codeLensEmitter.fire();
}

function showRedStatus(message: string): void {
  if (!statusBar) return;
  statusBar.text = `$(error) Emme: ${message}`;
  statusBar.backgroundColor = new vscode.ThemeColor("statusBarItem.errorBackground");
  statusBar.color = new vscode.ThemeColor("statusBarItem.errorForeground");
  statusBar.show();
}

function clearRedStatus(): void {
  if (!statusBar) return;
  statusBar.hide();
}

export function getCodeLenses(document: vscode.TextDocument): vscode.CodeLens[] {
  const blocks = store.getBlocks(document.uri.toString());
  if (blocks.length === 0) return [];
  const lenses: vscode.CodeLens[] = [];
  for (const block of blocks) {
    const line = Math.min(block.startLine, Math.max(0, document.lineCount - 1));
    const range = new vscode.Range(line, 0, line, 0);
    const saveTitle = block.dirty ? "$(save) Save* (Ctrl+S)" : "$(save) Save (Ctrl+S)";
    lenses.push(
      new vscode.CodeLens(range, {
        title: saveTitle,
        command: "emme.expansion.save",
        arguments: [block.id],
      }),
      new vscode.CodeLens(range, {
        title: "$(close) Close / Discard (Esc)",
        command: "emme.expansion.discard",
        arguments: [block.id],
      }),
    );
  }
  return lenses;
}

async function deleteBlockLines(document: vscode.TextDocument, block: ExpandedBlock): Promise<void> {
  const endLine = Math.min(block.endLine + 1, document.lineCount);
  const startLine = Math.min(block.startLine, endLine);
  const edit = new vscode.WorkspaceEdit();
  edit.delete(document.uri, new vscode.Range(startLine, 0, endLine, 0));
  await runWithApplyingGuard(document.uri.toString(), async () => {
    await vscode.workspace.applyEdit(edit);
  });
}

/** Ctrl+W behavior: opens an inline editable block directly below the call site (Esc closes). */
export async function expandAtCursor(engine: EmmeEngineClient): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor || editor.document.languageId !== "emme") return;
  await openExpansionAtCursor(engine, editor);
}

/**
 * Legacy expandOrClose command kept for command palette compatibility.
 */
export async function expandOrClose(engine: EmmeEngineClient): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor || editor.document.languageId !== "emme") return;

  const uri = editor.document.uri.toString();
  const position = editor.selection.active;
  const existing = store.findBlockAtLine(uri, position.line);

  if (existing) {
    const decision = store.tryCloseAtLine(uri, position.line);
    if (decision.action === "blocked_unsaved") {
      syncContextAndVisuals(uri);
      showRedStatus(decision.message);
      void vscode.window.showErrorMessage(`Emme: ${decision.message}`);
      return;
    }
    if (decision.action === "close") {
      await deleteBlockLines(editor.document, decision.block);
      clearRedStatus();
      syncContextAndVisuals(uri);
      return;
    }
  }

  await openExpansionAtCursor(engine, editor);
}

async function openExpansionAtCursor(
  engine: EmmeEngineClient,
  editor: vscode.TextEditor,
): Promise<void> {
  const position = editor.selection.active;
  const qualRange = editor.document.getWordRangeAtPosition(position, /[A-Za-z0-9_:]+/);
  const wordRange = qualRange ?? editor.document.getWordRangeAtPosition(position);
  if (!wordRange) return;

  const rawToken = editor.document.getText(wordRange);
  const label = (rawToken.split("::").pop() ?? rawToken).trim();
  if (!label) return;
  const docUri = editor.document.uri.toString();
  const focusExisting = (block: ExpandedBlock): void => {
    const line = Math.min(block.startLine, Math.max(0, editor.document.lineCount - 1));
    const targetPos = new vscode.Position(line, 0);
    editor.selection = new vscode.Selection(targetPos, targetPos);
    editor.revealRange(new vscode.Range(targetPos, targetPos), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
  };
  const alreadyByLabel = store.findBlockByTarget(docUri, undefined, label);
  if (alreadyByLabel) {
    focusExisting(alreadyByLabel);
    return;
  }
  const physicalUri = resolvePhysicalUri(editor.document.uri);
  let result: {
    text?: string;
    rev?: number;
    node_id?: string;
    has_contract?: boolean;
    has_utest?: boolean;
    test_warning_none?: boolean;
    border_red?: boolean;
    border_blue?: boolean;
    border_yellow?: boolean;
    verification?: VerificationMeta;
  };
  try {
    result = await engine.request("emme/expandFunction", { uri: physicalUri, label }) as typeof result;
  } catch {
    return;
  }
  if (!result.text) return;
  const alreadyById = store.findBlockByTarget(docUri, result.node_id, label);
  if (alreadyById) {
    focusExisting(alreadyById);
    return;
  }

  const cleanText = result.text.replace(/\r?\n$/, "");
  const lines = cleanText.split("\n");
  const insertLine = position.line + 1;
  const indented = lines.map((line) => BOX_INDENT + line).join("\n") + "\n";
  const edit = new vscode.WorkspaceEdit();
  edit.insert(editor.document.uri, new vscode.Position(insertLine, 0), indented);

  const uri = editor.document.uri.toString();
  await runWithApplyingGuard(uri, async () => {
    await vscode.workspace.applyEdit(edit);
  });

  const verification: VerificationMeta = result.verification ?? {
    has_contract: result.has_contract,
    has_utest: result.has_utest,
    test_warning_none: result.test_warning_none,
    border_red: result.border_red,
    border_blue: result.border_blue,
    border_yellow: result.border_yellow,
  };
  store.openBlock({
    uri,
    label,
    nodeId: result.node_id,
    startLine: insertLine,
    lineCount: lines.length,
    rev: result.rev ?? 0,
    verification,
  });

  clearRedStatus();
  syncContextAndVisuals(uri);
}

/**
 * Ctrl+S inside an expanded block:
 * - Sends the raw unindented block text directly to Rust (`emme/saveExpansion`, zero Emme regex in TS).
 * - Rust saves ONLY the changed node, runs JIT utests + contracts, and pushes events to all editors.
 * - Keeps the expanded block OPEN and clean with updated Red/Blue/Yellow borders.
 */
export async function saveExpansion(
  engine: EmmeEngineClient,
  blockId?: string,
  onSaved?: (reply: { node_id?: string; label?: string; text?: string; verification?: VerificationMeta }) => Promise<void>,
): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor) return;

  const uri = editor.document.uri.toString();
  const block = blockId
    ? store.getBlocks(uri).find((b) => b.id === blockId)
    : store.findBlockAtLine(uri, editor.selection.active.line) ?? store.getBlocks(uri)[0];
  if (!block) return;

  const rawLines: string[] = [];
  for (let i = block.startLine; i <= block.endLine && i < editor.document.lineCount; i++) {
    rawLines.push(editor.document.lineAt(i).text);
  }
  const text = stripExpansionIndent(rawLines, BOX_INDENT);
  const physicalUri = resolvePhysicalUri(editor.document.uri);

  let reply: {
    saved: boolean;
    persisted_mode?: string;
    error?: string;
    text?: string;
    node_id?: string;
    label?: string;
    revision?: number;
    verification?: VerificationMeta;
  };
  try {
    reply = await engine.request("emme/saveExpansion", {
      uri: physicalUri,
      node_id: block.nodeId,
      label: block.label,
      text,
      rev: block.rev,
    }) as typeof reply;
  } catch (error) {
    const message = String(error);
    store.markSaveError(uri, block.id, message);
    syncContextAndVisuals(uri);
    showRedStatus(message);
    void vscode.window.showErrorMessage(`Emme save failed: ${message}`);
    return;
  }

  if (reply.persisted_mode === "shadow_draft" || !reply.saved) {
    const message = reply.error ?? "Salvo em rascunho seguro (corrija o erro para ativar no grafo)";
    store.markSaveError(uri, block.id, message);
    syncContextAndVisuals(uri);
    showRedStatus(`Salvo em rascunho seguro: ${message}`);
    return;
  }

  const updated = store.markSaved(uri, block.id, {
    label: reply.label ?? block.label,
    nodeId: reply.node_id ?? block.nodeId,
    rev: reply.revision ?? block.rev + 1,
    verification: reply.verification,
  });

  if (updated?.borders.red) {
    const errText = updated.errorMessage ?? "utest or contract verification failed";
    showRedStatus(errText);
    void vscode.window.showErrorMessage(`Emme verification failed (${updated.label}): ${errText}`);
  } else {
    clearRedStatus();
  }

  syncContextAndVisuals(uri);
  if (onSaved) await onSaved(reply);
}

/** Saves all active expanded blocks in `uri` (used when Ctrl+S triggers FileSystemProvider.writeFile). */
export async function saveAllExpansionsInUri(
  engine: EmmeEngineClient,
  uri: vscode.Uri,
  onSaved?: (reply: { node_id?: string; label?: string; text?: string; verification?: VerificationMeta }) => Promise<void>,
): Promise<void> {
  const key = uri.toString();
  const doc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === key);
  if (!doc) return;
  const blocks = [...store.getBlocks(key)];
  for (const block of blocks) {
    const rawLines: string[] = [];
    for (let i = block.startLine; i <= block.endLine && i < doc.lineCount; i++) {
      rawLines.push(doc.lineAt(i).text);
    }
    const text = stripExpansionIndent(rawLines, BOX_INDENT);
    const physicalUri = resolvePhysicalUri(uri);
    try {
      const reply = await engine.request("emme/saveExpansion", {
        uri: physicalUri,
        node_id: block.nodeId,
        label: block.label,
        text,
        rev: block.rev,
      }) as {
        saved: boolean;
        persisted_mode?: string;
        error?: string;
        text?: string;
        node_id?: string;
        label?: string;
        revision?: number;
        verification?: VerificationMeta;
      };
      if (reply.persisted_mode === "shadow_draft" || !reply.saved) {
        const msg = reply.error ?? "Salvo em rascunho seguro (corrija o erro para ativar no grafo)";
        store.markSaveError(key, block.id, msg);
        showRedStatus(`Salvo em rascunho seguro: ${msg}`);
        continue;
      }
      const updated = store.markSaved(key, block.id, {
        label: reply.label ?? block.label,
        nodeId: reply.node_id ?? block.nodeId,
        rev: reply.revision ?? block.rev + 1,
        verification: reply.verification,
      });
      if (updated?.borders.red) {
        showRedStatus(updated.errorMessage ?? "utest or contract verification failed");
      } else {
        clearRedStatus();
      }
      if (onSaved) await onSaved(reply);
    } catch (err) {
      const msg = String(err);
      store.markSaveError(key, block.id, msg);
      showRedStatus(msg);
    }
  }
  syncContextAndVisuals(key);
}

/** Esc inside an expanded block: discards unsaved changes and collapses the block cleanly. */
export async function discardExpansion(
  blockId?: string,
  onDiscarded?: (doc: vscode.TextDocument) => void,
): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor) return;
  const uri = editor.document.uri.toString();
  const block = blockId
    ? store.getBlocks(uri).find((b) => b.id === blockId)
    : store.findBlockAtLine(uri, editor.selection.active.line) ?? store.getBlocks(uri)[0];
  if (!block) return;

  const removed = store.discardAtLine(uri, block.startLine);
  if (removed) {
    await deleteBlockLines(editor.document, removed);
  }
  clearRedStatus();
  syncContextAndVisuals(uri);
  if (onDiscarded) onDiscarded(editor.document);
}

/** Handles push notifications from the always-on daemon (`emme/nodeChanged` / `emme/verificationResult`). */
export function handleExternalExpansionPush(event: {
  node_id?: string;
  label?: string;
  revision?: number;
  hmw?: string;
  verification?: VerificationMeta;
}): void {
  const touched = store.applyExternalUpdate({
    nodeId: event.node_id,
    label: event.label,
    rev: event.revision,
    verification: event.verification,
  });
  if (touched.length === 0) return;

  if (event.hmw) {
    for (const block of touched) {
      if (block.dirty) continue;
      const doc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === block.uri);
      if (!doc) continue;
      const newLines = event.hmw.replace(/\r?\n$/, "").split("\n");
      const indented = newLines.map((line) => BOX_INDENT + line).join("\n");
      const start = Math.min(block.startLine, Math.max(0, doc.lineCount - 1));
      const end = Math.min(block.endLine, Math.max(start, doc.lineCount - 1));
      const endCol = doc.lineAt(end).text.length;
      const delta = newLines.length - (end - start + 1);
      const edit = new vscode.WorkspaceEdit();
      edit.replace(doc.uri, new vscode.Range(start, 0, end, endCol), indented);
      void runWithApplyingGuard(block.uri, async () => {
        await vscode.workspace.applyEdit(edit);
        block.endLine = block.startLine + Math.max(newLines.length, 1) - 1;
        for (const other of store.getBlocks(block.uri)) {
          if (other.id !== block.id && other.startLine > start) {
            other.startLine += delta;
            other.endLine += delta;
          }
        }
        syncContextAndVisuals(block.uri);
      });
    }
  } else {
    syncContextAndVisuals();
  }
}

export function registerExpansion(
  context: vscode.ExtensionContext,
  getEngine: () => Promise<EmmeEngineClient>,
  onSaved?: (reply: { node_id?: string; label?: string; text?: string; verification?: VerificationMeta }) => Promise<void>,
  onDiscarded?: (doc: vscode.TextDocument) => void,
): void {
  decorations = new EmmeDecorations();
  statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);

  context.subscriptions.push(
    decorations,
    statusBar,
    vscode.commands.registerCommand("emme.expandOrClose", async () => expandOrClose(await getEngine())),
    vscode.commands.registerCommand("emme.expandAtCursor", async () => expandAtCursor(await getEngine())),
    vscode.commands.registerCommand("emme.expansion.save", async (blockId?: string) =>
      saveExpansion(await getEngine(), blockId, onSaved),
    ),
    vscode.commands.registerCommand("emme.expansion.discard", async (blockId?: string) =>
      discardExpansion(blockId, onDiscarded),
    ),
    vscode.commands.registerCommand("emme.expansion.cancel", async (blockId?: string) =>
      discardExpansion(blockId, onDiscarded),
    ),
    vscode.workspace.onDidChangeTextDocument((event) => {
      const uri = event.document.uri.toString();
      if (isApplyingUri(uri) || !store.hasActiveInUri(uri) || event.contentChanges.length === 0) return;
      const changes = event.contentChanges.map((change) => ({
        startLine: change.range.start.line,
        endLine: change.range.end.line,
        newLineCount: change.text.split("\n").length,
      }));
      store.applyDocumentChanges(uri, changes);
      syncContextAndVisuals(uri);
    }),
    vscode.workspace.onDidCloseTextDocument((document) => {
      store.clearUri(document.uri.toString());
      syncContextAndVisuals();
    }),
    vscode.window.onDidChangeVisibleTextEditors(() => {
      syncContextAndVisuals();
    }),
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      syncContextAndVisuals(editor?.document.uri.toString());
    }),
    vscode.languages.registerCodeLensProvider(
      [
        { scheme: "emme", language: "emme" },
        { scheme: NODE_TAB_SCHEME, language: "emme" },
        { scheme: NAMESPACE_TAB_SCHEME, language: "emme" },
      ],
      {
        onDidChangeCodeLenses: codeLensEmitter.event,
        provideCodeLenses: (document) => getCodeLenses(document),
      },
    ),
    {
      dispose: () => {
        store.clearAll();
        applyingUris.clear();
        codeLensEmitter.dispose();
        decorations = undefined;
        statusBar = undefined;
      },
    },
  );
}
