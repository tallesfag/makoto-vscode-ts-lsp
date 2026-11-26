import { expect, test } from "bun:test";
import { readProjection, writeProjection } from "../../src/projection-client.js";

test("malformed projection fails visibly instead of displaying raw IDs", async () => {
  await expect(readProjection({ request: async () => ({}) }, "file:///main.mw")).rejects.toThrow("invalid document projection");
});

test("invalid UTF-8 never reaches a canonical file save", async () => {
  let sent = false;
  await expect(writeProjection({ request: async () => { sent = true; return null; } },
    "file:///main.mw", new Uint8Array([0xff]))).rejects.toThrow();
  expect(sent).toBe(false);
});
