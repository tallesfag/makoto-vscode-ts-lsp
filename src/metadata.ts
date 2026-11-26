export interface EmmeMetadataLine {
  start: number;
  end: number;
}

/** Finds technical engine records without attempting to parse Emme source. */
export function findEmmeMetadataLines(text: string): EmmeMetadataLine[] {
  const lines = text.split(/\r?\n/);
  const result: EmmeMetadataLine[] = [];
  let offset = 0;
  for (const line of lines) {
    if (/^\s*\[(?:fn_id|owner|linked|fn_conf|test|secure|sandbox|no-panic)\b/.test(line)) {
      result.push({ start: offset, end: offset + line.length });
    }
    offset += line.length + 1;
  }
  return result;
}
