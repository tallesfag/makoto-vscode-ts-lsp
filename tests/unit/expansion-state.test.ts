import { describe, expect, test } from "bun:test";
import {
  computeBorderFlags,
  ExpansionStore,
  partitionBlockLines,
  stripExpandedLinesFromText,
  stripExpansionIndent,
  UNSAVED_BLOCK_MESSAGE,
} from "../../src/expansion-state.js";

describe("ExpansionStore and border priority", () => {
  test("computes layered Red, Blue, and Yellow borders accurately", () => {
    expect(computeBorderFlags({ has_contract: true, has_utest: true }, false)).toEqual({
      red: false,
      blue: true,
      yellow: false,
    });
    expect(computeBorderFlags({ has_contract: true, has_utest: false }, false)).toEqual({
      red: false,
      blue: true,
      yellow: true,
    });
    expect(computeBorderFlags({ has_contract: false, has_utest: false, test_warning_none: true }, false)).toEqual({
      red: false,
      blue: false,
      yellow: false,
    });
    expect(computeBorderFlags({ has_contract: true, has_utest: true, failed: 1 }, false)).toEqual({
      red: true,
      blue: false,
      yellow: false,
    });
    expect(computeBorderFlags({ has_contract: true, has_utest: true }, true)).toEqual({
      red: true,
      blue: false,
      yellow: false,
    });
  });

  test("tracks multiple simultaneous blocks and dynamic line insertions/deletions", () => {
    const store = new ExpansionStore();
    const uri = "emme:///proj/src/main.mw";
    const first = store.openBlock({ uri, label: "alpha", startLine: 5, lineCount: 3, rev: 1 });
    const second = store.openBlock({ uri, label: "beta", startLine: 15, lineCount: 4, rev: 2 });
    expect(first.startLine).toBe(5);
    expect(first.endLine).toBe(7);
    expect(second.startLine).toBe(15);
    expect(second.endLine).toBe(18);

    store.applyDocumentChanges(uri, [{ startLine: 2, endLine: 2, newLineCount: 3 }]);
    expect(first.startLine).toBe(7);
    expect(first.endLine).toBe(9);
    expect(second.startLine).toBe(17);
    expect(second.endLine).toBe(20);
    expect(first.dirty).toBe(false);

    store.applyDocumentChanges(uri, [{ startLine: 8, endLine: 8, newLineCount: 2 }]);
    expect(first.dirty).toBe(true);
    expect(first.endLine).toBe(10);
    expect(second.startLine).toBe(18);
    expect(second.endLine).toBe(21);
    expect(second.dirty).toBe(false);
  });

  test("Ctrl+W blocks closing dirty block with red error, Ctrl+S saves keeping open, Ctrl+W closes clean", () => {
    const store = new ExpansionStore();
    const uri = "emme:///proj/src/main.mw";
    const block = store.openBlock({
      uri,
      label: "somar",
      nodeId: "fn00000001",
      startLine: 10,
      lineCount: 3,
      rev: 1,
      verification: { has_contract: true, has_utest: false },
    });
    expect(block.borders).toEqual({ red: false, blue: true, yellow: true });

    store.applyDocumentChanges(uri, [{ startLine: 11, endLine: 11, newLineCount: 1 }]);
    expect(block.dirty).toBe(true);

    const blocked = store.tryCloseAtLine(uri, 11);
    expect(blocked.action).toBe("blocked_unsaved");
    if (blocked.action === "blocked_unsaved") {
      expect(blocked.message).toBe(UNSAVED_BLOCK_MESSAGE);
      expect(blocked.block.borders.red).toBe(true);
    }
    expect(store.getBlocks(uri).length).toBe(1);

    const saved = store.markSaved(uri, block.id, {
      rev: 2,
      verification: { has_contract: true, has_utest: true, passed: 1, failed: 0 },
    });
    expect(saved?.dirty).toBe(false);
    expect(saved?.borders).toEqual({ red: false, blue: true, yellow: false });
    expect(store.getBlocks(uri).length).toBe(1);

    const closed = store.tryCloseAtLine(uri, 11);
    expect(closed.action).toBe("close");
    expect(store.getBlocks(uri).length).toBe(0);
  });

  test("Esc discards dirty block and external push updates open blocks", () => {
    const store = new ExpansionStore();
    const uri = "emme:///proj/src/main.mw";
    const block = store.openBlock({
      uri,
      label: "dobrar",
      nodeId: "fn00000002",
      startLine: 4,
      lineCount: 3,
      rev: 1,
    });
    const touched = store.applyExternalUpdate({
      nodeId: "fn00000002",
      rev: 5,
      verification: { has_contract: false, has_utest: true, failed: 1, message: "expect failed" },
    });
    expect(touched.length).toBe(1);
    expect(block.rev).toBe(5);
    expect(block.borders.red).toBe(true);
    expect(block.errorMessage).toBe("expect failed");

    store.applyDocumentChanges(uri, [{ startLine: 5, endLine: 5, newLineCount: 1 }]);
    const discarded = store.discardAtLine(uri, 5);
    expect(discarded?.id).toBe(block.id);
    expect(store.hasAnyActive()).toBe(false);
  });

  test("stripExpansionIndent removes only fixed UI indent without regex parsing", () => {
    expect(stripExpansionIndent(["    fn somar = a: i64 << i64:", "        a + 1", "    -"])).toBe(
      "fn somar = a: i64 << i64:\n    a + 1\n-",
    );
  });

  test("partitionBlockLines splits outer-perimeter roles without interior horizontal borders", () => {
    expect(partitionBlockLines(4, 4)).toEqual({ single: 4, middle: [] });
    expect(partitionBlockLines(4, 5)).toEqual({ top: 4, middle: [], bottom: 5 });
    expect(partitionBlockLines(4, 7)).toEqual({ top: 4, middle: [5, 6], bottom: 7 });
  });

  test("stripExpandedLinesFromText guarantees expanded boxes never leak into host file", () => {
    const raw = [
      "MAIN << i64:",
      "    calc::soma(10, 20)",
      "    fn soma = a: i64, b: i64 << i64:",
      "        a + b + 30",
      "    -",
      "    0",
      "-",
    ].join("\n");
    const stripped = stripExpandedLinesFromText(raw, [{ startLine: 2, endLine: 4 }]);
    expect(stripped).toBe(["MAIN << i64:", "    calc::soma(10, 20)", "    0", "-"].join("\n"));
    expect(stripped).not.toContain("+ 30");
  });

  test("findBlockByTarget prevents duplicate expansion of the same function while allowing distinct functions", () => {
    const store = new ExpansionStore();
    const uri = "emme:///workspace/src/main.mw";
    const soma = store.openBlock({
      uri,
      label: "soma",
      nodeId: "fn00000001",
      startLine: 2,
      lineCount: 3,
      rev: 1,
    });
    expect(store.findBlockByTarget(uri, "fn00000001", "soma")?.id).toBe(soma.id);
    expect(store.findBlockByTarget(uri, undefined, "soma")?.id).toBe(soma.id);
    expect(store.findBlockByTarget(uri, "fn00000002", "subtracao")).toBeUndefined();
  });
});
