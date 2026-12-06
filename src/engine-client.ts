import { ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { EventEmitter } from "node:events";
import { encodeMessage, LspFrameParser, RpcValue } from "./protocol.js";

/** Resolves emme-engine-lsp binary path with env override and target/release <-> target/debug fallback. */
export function resolveEngineCommand(
  configured: string,
  envOverride?: string,
  exists: (path: string) => boolean = existsSync,
): string {
  if (configured === "emme-engine-lsp") {
    return envOverride || configured;
  }
  if (!exists(configured)) {
    for (const [from, to] of [
      ["/target/release/", "/target/debug/"],
      ["/target/debug/", "/target/release/"],
      ["\\target\\release\\", "\\target\\debug\\"],
      ["\\target\\debug\\", "\\target\\release\\"],
    ] as const) {
      if (configured.includes(from)) {
        const alt = configured.replace(from, to);
        if (exists(alt)) return alt;
      }
    }
  }
  return configured;
}

export type EngineNotification = { method: string; params?: RpcValue };

interface PendingRequest {
  resolve: (value: RpcValue) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class EmmeEngineClient extends EventEmitter {
  private process?: ChildProcessWithoutNullStreams;
  private parser = new LspFrameParser();
  private requestId = 0;
  private pending = new Map<number, PendingRequest>();

  constructor(
    private readonly command: string,
    private readonly args: string[] = [],
    private readonly timeoutMs: number = 15_000,
  ) {
    super();
  }

  async start(rootUri: string): Promise<void> {
    if (this.process) return;
    this.parser.reset();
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
      clientInfo: { name: "makoto-ts-lsp", version: "0.2.0" },
    });
    this.notify("initialized", {});
  }

  notify(method: string, params?: RpcValue): void {
    this.write({ jsonrpc: "2.0", method, ...(params === undefined ? {} : { params }) });
  }

  request(method: string, params?: RpcValue, timeoutMs = this.timeoutMs): Promise<RpcValue> {
    const id = ++this.requestId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) {
          reject(new Error(`Emme engine request '${method}' timed out after ${timeoutMs}ms`));
        }
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.write({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) });
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  stop(): void {
    if (!this.process) return;
    const proc = this.process;
    this.process = undefined;
    try {
      if (proc.stdin.writable) {
        proc.stdin.write(encodeMessage({ jsonrpc: "2.0", id: ++this.requestId, method: "shutdown" }));
        proc.stdin.write(encodeMessage({ jsonrpc: "2.0", method: "exit" }));
      }
    } catch {
      // Ignore write failures during teardown.
    }
    this.failPending(new Error("Emme engine client stopped"));
    proc.kill();
  }

  private write(message: RpcValue): void {
    if (!this.process?.stdin.writable) throw new Error("Emme engine is not running");
    this.process.stdin.write(encodeMessage(message));
  }

  private consume(chunk: Buffer): void {
    let messages: RpcValue[];
    try {
      messages = this.parser.push(new Uint8Array(chunk));
    } catch (error) {
      this.emit("protocolError", error instanceof Error ? error : new Error(String(error)));
      return;
    }
    for (const message of messages) {
      const response = message as Record<string, unknown>;
      if (typeof response.id === "number" && ("result" in response || "error" in response)) {
        const pending = this.pending.get(response.id);
        if (!pending) continue;
        clearTimeout(pending.timer);
        this.pending.delete(response.id);
        if (response.error) pending.reject(new Error(JSON.stringify(response.error)));
        else pending.resolve((response.result ?? null) as RpcValue);
      } else if (typeof response.method === "string") {
        this.emit("notification", {
          method: response.method,
          params: response.params as RpcValue | undefined,
        } satisfies EngineNotification);
      }
    }
  }

  private failPending(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }
}
