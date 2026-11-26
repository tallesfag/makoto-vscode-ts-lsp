import { describe, expect, test } from "bun:test";
import { encodeMessage, LspFrameParser } from "../../src/protocol.js";

describe("LSP framing", () => {
  test("encodes and parses UTF-8 messages split across chunks", () => {
    const parser = new LspFrameParser();
    const encoded = encodeMessage({ jsonrpc: "2.0", id: 1, result: "π" });
    const first = parser.push(encoded.slice(0, 7));
    expect(first).toEqual([]);
    expect(parser.push(encoded.slice(7))).toEqual([{ jsonrpc: "2.0", id: 1, result: "π" }]);
  });

  test("parses multiple coalesced frames in a single chunk", () => {
    const parser = new LspFrameParser();
    const a = encodeMessage({ jsonrpc: "2.0", id: 1, result: "a" });
    const b = encodeMessage({ jsonrpc: "2.0", method: "emme/treeChanged", params: { graph_revision: 2 } });
    const combined = new Uint8Array(a.length + b.length);
    combined.set(a, 0);
    combined.set(b, a.length);
    expect(parser.push(combined)).toEqual([
      { jsonrpc: "2.0", id: 1, result: "a" },
      { jsonrpc: "2.0", method: "emme/treeChanged", params: { graph_revision: 2 } },
    ]);
  });

  test("fails closed on missing or oversize Content-Length", () => {
    const parser = new LspFrameParser();
    const missing = new TextEncoder().encode("X-Bad: 1\r\n\r\n{}");
    expect(() => parser.push(missing)).toThrow("Content-Length");

    const huge = new TextEncoder().encode("Content-Length: 999999999\r\n\r\n{}");
    expect(() => parser.push(huge)).toThrow("out of bounds");

    const valid = encodeMessage({ jsonrpc: "2.0", id: 9, result: true });
    expect(parser.push(valid)).toEqual([{ jsonrpc: "2.0", id: 9, result: true }]);
  });
});
