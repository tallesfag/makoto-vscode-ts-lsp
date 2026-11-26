import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { EmmeEngineClient } from "../../src/engine-client.js";

describe("Emme engine bridge contract", () => {
  test("uses standard initialize and document notifications", async () => {
    const fixture = resolve(import.meta.dir, "../fixtures/fake-engine.ts");
    const client = new EmmeEngineClient("bun", [fixture]);
    const notifications: Array<{ method: string; params?: unknown }> = [];
    client.on("notification", (message) => notifications.push(message));
    await client.start("file:///tmp/emme-project");
    client.notify("textDocument/didOpen", { textDocument: {
      uri: "file:///tmp/emme-project/main.mw", languageId: "emme", version: 1, text: "MAIN:\n1\n-"
    }});
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(notifications).toContainEqual(expect.objectContaining({ method: "window/logMessage" }));
    client.stop();
  });
});
