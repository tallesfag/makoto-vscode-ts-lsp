import { expect, test } from "bun:test";
import { resolveEngineCommand } from "../../src/engine-client.js";

test("resolveEngineCommand applies env override for default command", () => {
  expect(resolveEngineCommand("emme-engine-lsp", "/opt/emme-engine-lsp")).toBe("/opt/emme-engine-lsp");
  expect(resolveEngineCommand("emme-engine-lsp", undefined)).toBe("emme-engine-lsp");
});

test("resolveEngineCommand keeps existing explicit path", () => {
  const existing = "/repo/target/release/emme-engine-lsp";
  expect(resolveEngineCommand(existing, undefined, (p) => p === existing)).toBe(existing);
});

test("resolveEngineCommand falls back between target/release and target/debug when missing", () => {
  const rel = "/repo/target/release/emme-engine-lsp";
  const dbg = "/repo/target/debug/emme-engine-lsp";
  expect(resolveEngineCommand(rel, undefined, (p) => p === dbg)).toBe(dbg);
  expect(resolveEngineCommand(dbg, undefined, (p) => p === rel)).toBe(rel);
  expect(resolveEngineCommand(rel, undefined, () => false)).toBe(rel);
});
