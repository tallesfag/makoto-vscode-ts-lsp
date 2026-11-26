import * as vscode from "vscode";
import { ExpandedBlock, partitionBlockLines } from "./expansion-state.js";

interface PerimeterTypes {
  single: vscode.TextEditorDecorationType;
  top: vscode.TextEditorDecorationType;
  middle: vscode.TextEditorDecorationType;
  bottom: vscode.TextEditorDecorationType;
}

function createPerimeterTypes(
  colorId: string,
  width: string,
  omitLeft: boolean,
  rulerLane: vscode.OverviewRulerLane,
): PerimeterTypes {
  const color = new vscode.ThemeColor(colorId);
  const left = omitLeft ? "0" : width;
  const base = {
    isWholeLine: true,
    borderStyle: "solid",
    borderColor: color,
    overviewRulerColor: color,
    overviewRulerLane: rulerLane,
  };
  return {
    single: vscode.window.createTextEditorDecorationType({
      ...base,
      borderWidth: `${width} ${width} ${width} ${left}`,
    }),
    top: vscode.window.createTextEditorDecorationType({
      ...base,
      borderWidth: `${width} ${width} 0 ${left}`,
    }),
    middle: vscode.window.createTextEditorDecorationType({
      ...base,
      borderWidth: `0 ${width} 0 ${left}`,
    }),
    bottom: vscode.window.createTextEditorDecorationType({
      ...base,
      borderWidth: `0 ${width} ${width} ${left}`,
    }),
  };
}

function disposePerimeter(types: PerimeterTypes): void {
  types.single.dispose();
  types.top.dispose();
  types.middle.dispose();
  types.bottom.dispose();
}

function clearPerimeter(editor: vscode.TextEditor, types: PerimeterTypes): void {
  editor.setDecorations(types.single, []);
  editor.setDecorations(types.top, []);
  editor.setDecorations(types.middle, []);
  editor.setDecorations(types.bottom, []);
}

/**
 * Manages persistent outer-perimeter VS Code border decorations for Emme blocks:
 * - Priority 1 (Red): utest/contract failure or save error (outer box only, no inner lines).
 * - Blue (left border): block has an attached Emme contract.
 * - Yellow (outer box; top/right/bottom when Blue coexists): block has no attached utest.
 */
export class EmmeDecorations implements vscode.Disposable {
  private readonly bgType: vscode.TextEditorDecorationType;
  private readonly blueType: vscode.TextEditorDecorationType;
  private readonly red: PerimeterTypes;
  private readonly yellowFull: PerimeterTypes;
  private readonly yellowWithBlue: PerimeterTypes;

  constructor() {
    this.bgType = vscode.window.createTextEditorDecorationType({
      backgroundColor: new vscode.ThemeColor("emme.expansionBackground"),
      isWholeLine: true,
    });
    this.blueType = vscode.window.createTextEditorDecorationType({
      isWholeLine: true,
      borderStyle: "solid",
      borderWidth: "0 0 0 3px",
      borderColor: new vscode.ThemeColor("emme.borderBlue"),
      overviewRulerColor: new vscode.ThemeColor("emme.borderBlue"),
      overviewRulerLane: vscode.OverviewRulerLane.Left,
    });
    this.red = createPerimeterTypes("emme.borderRed", "2px", false, vscode.OverviewRulerLane.Right);
    this.yellowFull = createPerimeterTypes("emme.borderYellow", "1.5px", false, vscode.OverviewRulerLane.Center);
    this.yellowWithBlue = createPerimeterTypes("emme.borderYellow", "1.5px", true, vscode.OverviewRulerLane.Center);
  }

  apply(editor: vscode.TextEditor, blocks: ExpandedBlock[]): void {
    const maxLine = Math.max(0, editor.document.lineCount - 1);
    const lineRange = (line: number): vscode.Range =>
      new vscode.Range(line, 0, line, editor.document.lineAt(line).text.length);

    const bgRanges: vscode.Range[] = [];
    const blueRanges: vscode.Range[] = [];

    const redSingle: vscode.DecorationOptions[] = [];
    const redTop: vscode.DecorationOptions[] = [];
    const redMiddle: vscode.DecorationOptions[] = [];
    const redBottom: vscode.DecorationOptions[] = [];

    const yFullSingle: vscode.Range[] = [];
    const yFullTop: vscode.Range[] = [];
    const yFullMiddle: vscode.Range[] = [];
    const yFullBottom: vscode.Range[] = [];

    const yBlueSingle: vscode.Range[] = [];
    const yBlueTop: vscode.Range[] = [];
    const yBlueMiddle: vscode.Range[] = [];
    const yBlueBottom: vscode.Range[] = [];

    for (const block of blocks) {
      const start = Math.min(Math.max(0, block.startLine), maxLine);
      const end = Math.min(Math.max(start, block.endLine), maxLine);
      const fullRange = new vscode.Range(start, 0, end, editor.document.lineAt(end).text.length);
      bgRanges.push(fullRange);

      const part = partitionBlockLines(start, end);
      if (block.borders.red) {
        const message = block.errorMessage ? `  ✖ ${block.errorMessage}` : "  ✖ Verification failed";
        const afterOpts = {
          after: {
            contentText: message,
            color: new vscode.ThemeColor("emme.borderRed"),
            fontWeight: "bold",
          },
        };
        if (part.single !== undefined) {
          redSingle.push({ range: lineRange(part.single), renderOptions: afterOpts });
        } else {
          if (part.top !== undefined) redTop.push({ range: lineRange(part.top) });
          for (const mid of part.middle) redMiddle.push({ range: lineRange(mid) });
          if (part.bottom !== undefined) {
            redBottom.push({ range: lineRange(part.bottom), renderOptions: afterOpts });
          }
        }
      } else {
        if (block.borders.blue) blueRanges.push(fullRange);
        if (block.borders.yellow) {
          const target = block.borders.blue
            ? { s: yBlueSingle, t: yBlueTop, m: yBlueMiddle, b: yBlueBottom }
            : { s: yFullSingle, t: yFullTop, m: yFullMiddle, b: yFullBottom };
          if (part.single !== undefined) {
            target.s.push(lineRange(part.single));
          } else {
            if (part.top !== undefined) target.t.push(lineRange(part.top));
            for (const mid of part.middle) target.m.push(lineRange(mid));
            if (part.bottom !== undefined) target.b.push(lineRange(part.bottom));
          }
        }
      }
    }

    editor.setDecorations(this.bgType, bgRanges);
    editor.setDecorations(this.blueType, blueRanges);

    editor.setDecorations(this.red.single, redSingle);
    editor.setDecorations(this.red.top, redTop);
    editor.setDecorations(this.red.middle, redMiddle);
    editor.setDecorations(this.red.bottom, redBottom);

    editor.setDecorations(this.yellowFull.single, yFullSingle);
    editor.setDecorations(this.yellowFull.top, yFullTop);
    editor.setDecorations(this.yellowFull.middle, yFullMiddle);
    editor.setDecorations(this.yellowFull.bottom, yFullBottom);

    editor.setDecorations(this.yellowWithBlue.single, yBlueSingle);
    editor.setDecorations(this.yellowWithBlue.top, yBlueTop);
    editor.setDecorations(this.yellowWithBlue.middle, yBlueMiddle);
    editor.setDecorations(this.yellowWithBlue.bottom, yBlueBottom);
  }

  clear(editor: vscode.TextEditor): void {
    editor.setDecorations(this.bgType, []);
    editor.setDecorations(this.blueType, []);
    clearPerimeter(editor, this.red);
    clearPerimeter(editor, this.yellowFull);
    clearPerimeter(editor, this.yellowWithBlue);
  }

  dispose(): void {
    this.bgType.dispose();
    this.blueType.dispose();
    disposePerimeter(this.red);
    disposePerimeter(this.yellowFull);
    disposePerimeter(this.yellowWithBlue);
  }
}
