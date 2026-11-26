let buffer = Buffer.alloc(0);
process.stdin.on("data", (chunk: Buffer) => {
  buffer = Buffer.concat([buffer, chunk]);
  while (true) {
    const headerEnd = buffer.indexOf("\r\n\r\n");
    if (headerEnd < 0) return;
    const header = buffer.subarray(0, headerEnd).toString("ascii");
    const length = Number(/^Content-Length:\s*(\d+)$/im.exec(header)?.[1] ?? 0);
    const bodyStart = headerEnd + 4;
    if (buffer.length < bodyStart + length) return;
    const message = JSON.parse(buffer.subarray(bodyStart, bodyStart + length).toString("utf8")) as { id?: number; method?: string };
    buffer = buffer.subarray(bodyStart + length);
    if (message.id !== undefined) send({ jsonrpc: "2.0", id: message.id, result: message.method === "emme/serviceInfo" ? { apiVersion: 3, name: "fake-engine", version: "0.0.0" } : { capabilities: {} } });
    if (message.method === "textDocument/didOpen") send({ jsonrpc: "2.0", method: "window/logMessage", params: { type: 3, message: "fixture received didOpen" } });
    if (message.method === "exit") process.exit(0);
  }
});

function send(value: unknown): void {
  const body = Buffer.from(JSON.stringify(value), "utf8");
  process.stdout.write(`Content-Length: ${body.length}\r\n\r\n`);
  process.stdout.write(body);
}
