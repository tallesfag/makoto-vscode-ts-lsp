import { describe, expect, test } from "bun:test";
import {
  buildNamespaceTabUriString,
  buildNodeTabUriString,
  cleanDisplayLabel,
  formatEntityDescription,
  normalizeExplorerTree,
  parseNamespaceTabQuery,
  parseNodeTabQuery,
  selectProjectAnchor,
} from "../../src/explorer-model.js";

describe("Emme Explorer pure model", () => {
  test("displays only main (without .mw) and created namespaces hiding conf files", () => {
    const tree = normalizeExplorerTree([
      {
        label: "main.mw",
        kind: "main",
        path: "/proj/src/main.mw",
        children: [
          { label: "somar", kind: "fn", rev: 2, has_contract: true, has_utest: false },
          { label: "Emme.conf.mw", kind: "file" },
          { label: "engine.template.mw", kind: "file" },
        ],
      },
      {
        label: "dados",
        kind: "namespace",
        ns_id: "ns0000000000000001",
        children: [
          { label: "calcular.mw", kind: "fn", rev: 1, has_utest: true },
          { label: "ns.conf.mw", kind: "file" },
        ],
      },
      { label: "README.md", kind: "file" },
    ]);

    expect(tree.map((n) => n.label)).toEqual(["main", "dados"]);
    expect(tree[0].children?.map((c) => c.label)).toEqual(["somar"]);
    expect(tree[1].children?.map((c) => c.label)).toEqual(["calcular"]);
    expect(cleanDisplayLabel("main.mw")).toBe("main");
  });

  test("builds and parses virtual namespace tab URIs cleanly without .mw", () => {
    const uri = buildNamespaceTabUriString("file:///proj/src/main.mw", "ns0000000000000001", "math");
    expect(uri.startsWith("emme-ns:/math?")).toBe(true);
    expect(uri.split("?")[0]).not.toContain(".mw");
    const parsed = parseNamespaceTabQuery(uri.split("?")[1] ?? "");
    expect(parsed).toEqual({ root: "file:///proj/src/main.mw", ns: "ns0000000000000001" });
  });

  test("builds and parses label-only node tab URIs without exposing canonical IDs or .mw", () => {
    const uri = buildNodeTabUriString("somar_20", "file:///proj/src/ns85353d74cc817070/fn10337a5c.mw", "fn10337a5c");
    const base = uri.split("?")[0] ?? "";
    expect(base).toBe("emme-node:/somar_20");
    expect(base).not.toContain("fn10337a5c");
    expect(base).not.toContain(".mw");
    expect(parseNodeTabQuery(uri.split("?")[1] ?? "")).toEqual({
      path: "file:///proj/src/ns85353d74cc817070/fn10337a5c.mw",
      id: "fn10337a5c",
    });
  });

  test("formats entity badges and resolves workspace anchors deterministically", () => {
    expect(
      formatEntityDescription({
        label: "f",
        kind: "fn",
        rev: 3,
        has_contract: true,
        has_utest: false,
      }),
    ).toBe("contract · no utest · r3");
    expect(
      formatEntityDescription({
        label: "f",
        kind: "fn",
        rev: 4,
        border_red: true,
        has_utest: true,
      }),
    ).toBe("FAIL · r4");
    expect(
      selectProjectAnchor({
        activeFileUri: "file:///other/file.txt",
        workspaceRoots: ["file:///proj"],
        existingEntries: ["file:///proj/src/main.mw"],
      }),
    ).toBe("file:///proj/src/main.mw");
  });
});
