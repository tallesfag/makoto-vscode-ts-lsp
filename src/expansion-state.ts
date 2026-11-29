/** Pure, VS Code-independent state machine for inline Emme expansion blocks and visual border state. */

export interface VerificationMeta {
  passed?: number;
  failed?: number;
  has_contract?: boolean;
  has_utest?: boolean;
  test_warning_none?: boolean;
  border_red?: boolean;
  border_blue?: boolean;
  border_yellow?: boolean;
  message?: string;
}

export interface BorderFlags {
  red: boolean;
  blue: boolean;
  yellow: boolean;
}

export interface ExpandedBlock {
  id: string;
  uri: string;
  label: string;
  nodeId?: string;
  startLine: number;
  endLine: number;
  rev: number;
  dirty: boolean;
  unsavedWarning: boolean;
  verification: VerificationMeta;
  borders: BorderFlags;
  errorMessage?: string;
}

export interface LineChange {
  startLine: number;
  endLine: number;
  newLineCount: number;
}

export type CloseBlockResult =
  | { action: "none" }
  | { action: "close"; block: ExpandedBlock }
  | { action: "blocked_unsaved"; block: ExpandedBlock; message: string };

export const UNSAVED_BLOCK_MESSAGE =
  "Unsaved block — press Ctrl+S to save or Esc to discard";

/** Computes layered border flags strictly from Rust verification metadata + local unsaved warning. */
export function computeBorderFlags(
  verification: VerificationMeta | undefined,
  unsavedWarning: boolean,
): BorderFlags {
  const red = Boolean(unsavedWarning || verification?.border_red || (verification?.failed ?? 0) > 0);
  if (red) {
    return { red: true, blue: false, yellow: false };
  }
  const hasContract = Boolean(verification?.border_blue ?? verification?.has_contract);
  const hasUtest = Boolean(verification?.has_utest);
  const suppressYellow = Boolean(verification?.test_warning_none);
  const yellow = verification?.border_yellow !== undefined
    ? Boolean(verification.border_yellow)
    : (!hasUtest && !suppressYellow);
  return { red: false, blue: hasContract, yellow };
}

/** Strips only the fixed 4-space UI expansion indent; never parses or regexes Emme syntax. */
export function stripExpansionIndent(lines: string[], indent: string = "    "): string {
  return lines
    .map((line) => (line.startsWith(indent) ? line.slice(indent.length) : line))
    .join("\n");
}

/** Removes all line spans belonging to active inline expansion blocks so box contents never leak into the host file. */
export function stripExpandedLinesFromText(
  rawText: string,
  blocks: ReadonlyArray<Pick<ExpandedBlock, "startLine" | "endLine">>,
): string {
  if (blocks.length === 0) return rawText;
  const lines = rawText.split("\n");
  const kept = lines.filter(
    (_, idx) => !blocks.some((b) => idx >= b.startLine && idx <= b.endLine),
  );
  return kept.join("\n");
}

/** Multi-document, multi-block expansion registry with dynamic line-delta tracking. */
export class ExpansionStore {
  private readonly byUri = new Map<string, ExpandedBlock[]>();
  private nextId = 1;

  openBlock(input: {
    uri: string;
    label: string;
    nodeId?: string;
    startLine: number;
    lineCount: number;
    rev: number;
    verification?: VerificationMeta;
  }): ExpandedBlock {
    const blocks = this.byUri.get(input.uri) ?? [];
    const delta = input.lineCount;
    for (const existing of blocks) {
      if (existing.startLine >= input.startLine) {
        existing.startLine += delta;
        existing.endLine += delta;
      }
    }
    const verification = input.verification ?? {};
    const borders = computeBorderFlags(verification, false);
    const block: ExpandedBlock = {
      id: `exp-${this.nextId++}`,
      uri: input.uri,
      label: input.label,
      nodeId: input.nodeId,
      startLine: input.startLine,
      endLine: input.startLine + Math.max(input.lineCount, 1) - 1,
      rev: input.rev,
      dirty: false,
      unsavedWarning: false,
      verification,
      borders,
      errorMessage: borders.red ? verification.message : undefined,
    };
    blocks.push(block);
    blocks.sort((a, b) => a.startLine - b.startLine);
    this.byUri.set(input.uri, blocks);
    return block;
  }

  getBlocks(uri: string): ExpandedBlock[] {
    return this.byUri.get(uri) ?? [];
  }

  hasAnyActive(): boolean {
    for (const list of this.byUri.values()) {
      if (list.length > 0) return true;
    }
    return false;
  }

  hasActiveInUri(uri: string): boolean {
    return (this.byUri.get(uri)?.length ?? 0) > 0;
  }

  /** Finds an already-open expansion block for the same nodeId or label in this document. */
  findBlockByTarget(uri: string, nodeId?: string, label?: string): ExpandedBlock | undefined {
    const blocks = this.byUri.get(uri);
    if (!blocks) return undefined;
    return blocks.find(
      (b) =>
        (Boolean(nodeId) && b.nodeId === nodeId) ||
        (Boolean(label) && b.label === label),
    );
  }

  findBlockAtLine(uri: string, line: number): ExpandedBlock | undefined {
    const blocks = this.byUri.get(uri);
    if (!blocks) return undefined;
    return blocks.find((b) => line >= b.startLine && line <= b.endLine);
  }

  findByLabel(uri: string, label: string): ExpandedBlock | undefined {
    return this.byUri.get(uri)?.find((b) => b.label === label);
  }

  /**
   * Adjusts startLine/endLine for every expanded block in `uri` when text edits occur.
   * Marks blocks dirty when an edit overlaps their span.
   */
  applyDocumentChanges(uri: string, changes: LineChange[]): ExpandedBlock[] {
    const blocks = this.byUri.get(uri);
    if (!blocks || blocks.length === 0) return [];
    for (const change of changes) {
      const oldSpanLines = change.endLine - change.startLine + 1;
      const lineDelta = change.newLineCount - oldSpanLines;
      for (const block of blocks) {
        if (change.endLine < block.startLine) {
          block.startLine += lineDelta;
          block.endLine += lineDelta;
        } else if (change.startLine > block.endLine) {
          continue;
        } else {
          block.endLine = Math.max(block.startLine, block.endLine + lineDelta);
          block.dirty = true;
          if (block.unsavedWarning) {
            block.unsavedWarning = false;
            block.borders = computeBorderFlags(block.verification, false);
            block.errorMessage = block.borders.red ? block.verification.message : undefined;
          }
        }
      }
    }
    return blocks;
  }

  /** Ctrl+W inside an expanded block: closes cleanly if saved, or blocks with red error if dirty. */
  tryCloseAtLine(uri: string, line: number): CloseBlockResult {
    const block = this.findBlockAtLine(uri, line);
    if (!block) return { action: "none" };
    if (block.dirty) {
      block.unsavedWarning = true;
      block.borders = computeBorderFlags(block.verification, true);
      block.errorMessage = UNSAVED_BLOCK_MESSAGE;
      return { action: "blocked_unsaved", block, message: UNSAVED_BLOCK_MESSAGE };
    }
    this.removeBlockInternal(uri, block);
    return { action: "close", block };
  }

  /** Esc inside an expanded block: unconditionally removes it so caller can delete its lines. */
  discardAtLine(uri: string, line: number): ExpandedBlock | undefined {
    const block = this.findBlockAtLine(uri, line);
    if (!block) return undefined;
    this.removeBlockInternal(uri, block);
    return block;
  }

  /** Marks a block clean after Ctrl+S save and refreshes borders from Rust verification output. */
  markSaved(
    uri: string,
    blockId: string,
    update: { label?: string; nodeId?: string; rev?: number; verification?: VerificationMeta },
  ): ExpandedBlock | undefined {
    const block = this.byUri.get(uri)?.find((b) => b.id === blockId);
    if (!block) return undefined;
    if (update.label) block.label = update.label;
    if (update.nodeId) block.nodeId = update.nodeId;
    if (update.rev !== undefined) block.rev = update.rev;
    block.dirty = false;
    block.unsavedWarning = false;
    if (update.verification) block.verification = update.verification;
    block.borders = computeBorderFlags(block.verification, false);
    block.errorMessage = block.borders.red
      ? (block.verification.message || "Verification failed (utest or contract)")
      : undefined;
    return block;
  }

  /** Marks a block red when save itself fails (syntax/sema/conflict error). */
  markSaveError(uri: string, blockId: string, message: string): ExpandedBlock | undefined {
    const block = this.byUri.get(uri)?.find((b) => b.id === blockId);
    if (!block) return undefined;
    block.borders = { red: true, blue: false, yellow: false };
    block.errorMessage = message;
    return block;
  }

  /** Updates open expanded blocks across all documents when an external push event arrives (AI/CLI/other editor). */
  applyExternalUpdate(event: {
    nodeId?: string;
    label?: string;
    rev?: number;
    verification?: VerificationMeta;
  }): ExpandedBlock[] {
    const touched: ExpandedBlock[] = [];
    for (const blocks of this.byUri.values()) {
      for (const block of blocks) {
        const match =
          (event.nodeId && block.nodeId === event.nodeId) ||
          (event.label && block.label === event.label);
        if (!match) continue;
        if (event.rev !== undefined) block.rev = event.rev;
        if (event.verification) {
          block.verification = event.verification;
          block.borders = computeBorderFlags(block.verification, block.unsavedWarning);
          block.errorMessage = block.borders.red
            ? (block.unsavedWarning ? UNSAVED_BLOCK_MESSAGE : block.verification.message)
            : undefined;
        }
        touched.push(block);
      }
    }
    return touched;
  }

  clearUri(uri: string): void {
    this.byUri.delete(uri);
  }

  clearAll(): void {
    this.byUri.clear();
  }

  private removeBlockInternal(uri: string, target: ExpandedBlock): void {
    const blocks = this.byUri.get(uri);
    if (!blocks) return;
    const removedLines = target.endLine - target.startLine + 1;
    const remaining = blocks.filter((b) => b.id !== target.id);
    for (const other of remaining) {
      if (other.startLine > target.endLine) {
        other.startLine -= removedLines;
        other.endLine -= removedLines;
      }
    }
    if (remaining.length === 0) this.byUri.delete(uri);
    else this.byUri.set(uri, remaining);
  }
}

export interface BlockBorderPartition {
  single?: number;
  top?: number;
  middle: number[];
  bottom?: number;
}

/** Partitions a block's inclusive [startLine, endLine] span into outer-perimeter border roles. */
export function partitionBlockLines(startLine: number, endLine: number): BlockBorderPartition {
  if (endLine <= startLine) {
    return { single: startLine, middle: [] };
  }
  const middle: number[] = [];
  for (let line = startLine + 1; line < endLine; line++) {
    middle.push(line);
  }
  return { top: startLine, middle, bottom: endLine };
}
