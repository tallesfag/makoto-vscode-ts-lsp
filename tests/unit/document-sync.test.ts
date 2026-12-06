import { expect, test } from "bun:test";
import { updateGeneratedRanges } from "../../src/document-sync.js";

test("generated ranges follow edits before them and disappear on manual replacement", () => {
  const ranges = [{ start: 5, end: 10, message: "Inferred integer width" }];
  const shifted = updateGeneratedRanges(ranges, [{ rangeOffset: 0, rangeLength: 0, text: "é😀" }]);
  expect(shifted).toEqual([{ start: 8, end: 13, message: "Inferred integer width" }]);
  expect(updateGeneratedRanges(shifted, [{ rangeOffset: 9, rangeLength: 3, text: "i64" }])).toEqual([]);
});
import {
  DocumentRequests,
  applyGeneratedRange,
  canApplyProjection,
  projectionEdit,
  shouldHotReloadDocument,
} from "../../src/document-sync.js";

test("stale engine projections cannot overwrite newer typing", () => {
  expect(canApplyProjection(3, 4, true)).toBe(false);
  expect(canApplyProjection(3, 3, true)).toBe(true);
  expect(canApplyProjection(0, 1, false)).toBe(true);
  expect(canApplyProjection(0, 1, true)).toBe(false);
});

test("projection edits keep suffixes intact and never split surrogate pairs", () => {
  const before = "MAIN:\n    old(4)\n-\n";
  const after = before.replace("old", "long_name");
  const edit = projectionEdit(before, after)!;
  expect(edit).toEqual({ start: before.indexOf("old"), end: before.indexOf("old") + 3, text: "long_name" });
  const a = "a🦀tail"; const b = "a😀tail";
  const unicode = projectionEdit(a, b)!;
  expect(a.slice(0, unicode.start) + unicode.text + a.slice(unicode.end)).toBe(b);
  expect(projectionEdit(a, a)).toBeUndefined();
});

test("save follows pending edits and a failed request does not block subsequent saves", async () => {
  const queue = new DocumentRequests();
  const order: string[] = [];
  let release!: () => void;
  const barrier = new Promise<void>((resolve) => { release = resolve; });
  const editing = queue.run("math", async () => { order.push("edit"); await barrier; });
  const saving = queue.run("math", async () => { order.push("save"); });
  await Promise.resolve(); await Promise.resolve();
  expect(order).toEqual(["edit"]);
  release(); await Promise.all([editing, saving]);
  expect(order).toEqual(["edit", "save"]);
  await expect(queue.run("math", async () => { throw new Error("invalid draft"); })).rejects.toThrow("invalid draft");
  await queue.run("math", async () => { order.push("corrected save"); });
  expect(order.at(-1)).toBe("corrected save");
});

test("hot-reload refreshes clean emme/emme-node/emme-ns tabs while protecting dirty drafts and expansions", () => {
  expect(shouldHotReloadDocument("emme", false, false)).toBe(true);
  expect(shouldHotReloadDocument("emme-node", false, false)).toBe(true);
  expect(shouldHotReloadDocument("emme-ns", false, false)).toBe(true);
  expect(shouldHotReloadDocument("file", false, false)).toBe(false);
  expect(shouldHotReloadDocument("emme", true, false)).toBe(false);
  expect(shouldHotReloadDocument("emme-ns", true, false)).toBe(false);
  expect(shouldHotReloadDocument("emme-node", false, true)).toBe(false);
});

test("widening replaces overlapping generated range cleanly without duplicates", () => {
  const initial = applyGeneratedRange([], 10, 0, ": i32", "Inferred i32");
  expect(initial).toEqual([{ start: 10, end: 15, message: "Inferred i32" }]);
  const widened = applyGeneratedRange(initial, 12, 3, "i64", "Validated i64");
  expect(widened).toEqual([{ start: 12, end: 15, message: "Validated i64" }]);
});
