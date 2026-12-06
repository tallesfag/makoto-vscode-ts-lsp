/** Only transport ordering and version checks; Emme state stays in Rust. */
export class DocumentRequests {
  private readonly tails = new Map<string, Promise<unknown>>();
  run<T>(uri: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(uri) ?? Promise.resolve();
    const result = previous.catch(() => {}).then(operation);
    this.tails.set(uri, result);
    void result.finally(() => { if (this.tails.get(uri) === result) this.tails.delete(uri); }).catch(() => {});
    return result;
  }
}

export function canApplyProjection(expected: number, actual: number, dirty: boolean): boolean {
  return expected === actual || (expected === 0 && actual === 1 && !dirty);
}

/** Clean open Emme tabs (file, node, or namespace) without active inline expansion can hot-reload live. */
export function shouldHotReloadDocument(
  scheme: string,
  isDirty: boolean,
  hasExpansion: boolean,
): boolean {
  if (isDirty || hasExpansion) return false;
  return scheme === "emme" || scheme === "emme-node" || scheme === "emme-ns";
}

export type GeneratedRange = { start: number; end: number; message: string };
export type DocumentChange = { rangeOffset: number; rangeLength: number; text: string };

export function updateGeneratedRanges(
  ranges: GeneratedRange[],
  changes: readonly DocumentChange[],
): GeneratedRange[] {
  const descending = [...changes].sort((a, b) => b.rangeOffset - a.rangeOffset);
  return descending.reduce((current, change) => {
    const changeEnd = change.rangeOffset + change.rangeLength;
    const delta = change.text.length - change.rangeLength;
    return current.flatMap((range) => {
      if (changeEnd <= range.start) return [{ ...range, start: range.start + delta, end: range.end + delta }];
      if (change.rangeOffset >= range.end) return [range];
      return [];
    });
  }, ranges);
}

export function applyGeneratedRange(
  ranges: GeneratedRange[],
  start: number,
  replaceLength: number,
  newText: string,
  message: string,
): GeneratedRange[] {
  const shifted = updateGeneratedRanges(ranges, [{ rangeOffset: start, rangeLength: replaceLength, text: newText }]);
  return [...shifted, { start, end: start + newText.length, message }];
}

/** A minimal text replacement preserves the surrounding text and cursor. */
export function projectionEdit(current: string, next: string): { start: number; end: number; text: string } | undefined {
  if (current === next) return undefined;
  let prefix = 0;
  while (prefix < current.length && prefix < next.length && current[prefix] === next[prefix]) prefix++;
  if (prefix > 0 && /[\uD800-\uDBFF]/.test(current[prefix - 1]!)) prefix--;
  let suffix = 0;
  while (suffix < current.length - prefix && suffix < next.length - prefix && current[current.length - suffix - 1] === next[next.length - suffix - 1]) suffix++;
  if (suffix > 0 && /[\uDC00-\uDFFF]/.test(current[current.length - suffix]!)) suffix--;
  return { start: prefix, end: current.length - suffix, text: next.slice(prefix, next.length - suffix) };
}
