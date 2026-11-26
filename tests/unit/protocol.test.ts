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
});
