import { ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { encodeMessage, LspFrameParser, RpcValue } from "./protocol.js";

export type EngineNotification = { method: string; params?: RpcValue };

export class EmmeEngineClient extends EventEmitter {
  private process?: ChildProcessWithoutNullStreams;
  private parser = new LspFrameParser();
  private requestId = 0;
  private pending = new Map<number, { resolve: (value: RpcValue) => void; reject: (error: Error) => void }>();

  constructor(private readonly command: string, private readonly args: string[] = []) { super(); }

  async start(rootUri: string): Promise<void> {
    if (this.process) return;
    this.process = spawn(this.command, this.args, { stdio: ["pipe", "pipe", "pipe"] });
    this.process.stdout.on("data", (chunk: Buffer) => this.consume(chunk));
    this.process.stderr.on("data", (chunk: Buffer) => this.emit("stderr", chunk.toString("utf8")));
    this.process.on("error", (error) => this.failPending(error));
    this.process.on("exit", (code, signal) => {
      this.emit("exit", { code, signal });
      this.failPending(new Error(`emme-engine-lsp exited (${code ?? signal ?? "unknown"})`));
      this.process = undefined;
    });
    await this.request("initialize", {
      processId: process.pid,
      rootUri,
      capabilities: { workspace: {}, textDocument: { synchronization: { dynamicRegistration: false } } },
      clientInfo: { name: "makoto-ts-lsp", version: "0.1.0" }
    });
    this.notify("initialized", {});
  }

  notify(method: string, params?: RpcValue): void {
    this.write({ jsonrpc: "2.0", method, ...(params === undefined ? {} : { params }) });
  }

  request(method: string, params?: RpcValue): Promise<RpcValue> {
    const id = ++this.requestId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.write({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) });
    });
  }

  stop(): void {
    if (!this.process) return;
    this.notify("shutdown");
    this.notify("exit");
    this.process.kill();
    this.process = undefined;
  }

  private write(message: RpcValue): void {
    if (!this.process?.stdin.writable) throw new Error("Emme engine is not running");
    this.process.stdin.write(encodeMessage(message));
  }

  private consume(chunk: Buffer): void {
    for (const message of this.parser.push(new Uint8Array(chunk))) {
      const response = message as Record<string, unknown>;
      if (typeof response.id === "number" && ("result" in response || "error" in response)) {
        const pending = this.pending.get(response.id);
        if (!pending) continue;
        this.pending.delete(response.id);
        if (response.error) pending.reject(new Error(JSON.stringify(response.error)));
        else pending.resolve((response.result ?? null) as RpcValue);
      } else if (typeof response.method === "string") {
        this.emit("notification", { method: response.method, params: response.params as RpcValue | undefined } satisfies EngineNotification);
      }
    }
  }

  private failPending(error: Error): void {
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
  }
}
