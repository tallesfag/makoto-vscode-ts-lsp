export type RpcValue = Record<string, unknown> | unknown[] | string | number | boolean | null;

const MAX_FRAME_BYTES = 16 * 1024 * 1024;
const HEADER_DELIM = new Uint8Array([13, 10, 13, 10]);
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function encodeMessage(value: RpcValue): Uint8Array {
  const body = encoder.encode(JSON.stringify(value));
  const header = encoder.encode(`Content-Length: ${body.byteLength}\r\n\r\n`);
  const result = new Uint8Array(header.byteLength + body.byteLength);
  result.set(header, 0);
  result.set(body, header.byteLength);
  return result;
}

/**
 * Streaming JSON-RPC Content-Length parser with bounded memory,
 * O(N) amortized cursor advancement, and fail-closed frame limits.
 */
export class LspFrameParser {
  private buffer = new Uint8Array(0);
  private offset = 0;

  push(chunk: Uint8Array): RpcValue[] {
    if (chunk.length > 0) {
      const remaining = this.buffer.length - this.offset;
      const merged = new Uint8Array(remaining + chunk.length);
      if (remaining > 0) merged.set(this.buffer.subarray(this.offset), 0);
      merged.set(chunk, remaining);
      this.buffer = merged;
      this.offset = 0;
    }

    const frames: RpcValue[] = [];
    while (this.offset < this.buffer.length) {
      const view = this.buffer.subarray(this.offset);
      const headerEnd = findBytes(view, HEADER_DELIM);
      if (headerEnd < 0) {
        if (view.length > 8192) {
          this.reset();
          throw new Error("LSP header exceeds 8 KiB without terminator");
        }
        break;
      }

      const header = decoder.decode(view.subarray(0, headerEnd));
      const match = /(?:^|\r\n)Content-Length:\s*(\d+)(?:\r\n|$)/i.exec(header);
      if (!match?.[1]) {
        this.reset();
        throw new Error("LSP message has no Content-Length");
      }
      const length = Number(match[1]);
      if (!Number.isSafeInteger(length) || length < 0 || length > MAX_FRAME_BYTES) {
        this.reset();
        throw new Error(`LSP Content-Length out of bounds: ${match[1]}`);
      }

      const bodyStart = headerEnd + 4;
      const bodyEnd = bodyStart + length;
      if (view.length < bodyEnd) break;

      const rawBody = decoder.decode(view.subarray(bodyStart, bodyEnd));
      this.offset += bodyEnd;
      frames.push(JSON.parse(rawBody) as RpcValue);
    }

    if (this.offset > 0 && (this.offset === this.buffer.length || this.offset >= 4096)) {
      this.buffer = this.buffer.slice(this.offset);
      this.offset = 0;
    }
    return frames;
  }

  reset(): void {
    this.buffer = new Uint8Array(0);
    this.offset = 0;
  }
}

function findBytes(source: Uint8Array, needle: Uint8Array): number {
  outer: for (let index = 0; index <= source.length - needle.length; index++) {
    for (let offset = 0; offset < needle.length; offset++) {
      if (source[index + offset] !== needle[offset]) continue outer;
    }
    return index;
  }
  return -1;
}
