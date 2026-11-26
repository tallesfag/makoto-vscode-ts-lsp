export type RpcValue = Record<string, unknown> | unknown[] | string | number | boolean | null;

export function encodeMessage(value: RpcValue): Uint8Array {
  const body = new TextEncoder().encode(JSON.stringify(value));
  const header = new TextEncoder().encode(`Content-Length: ${body.byteLength}\r\n\r\n`);
  const result = new Uint8Array(header.byteLength + body.byteLength);
  result.set(header, 0);
  result.set(body, header.byteLength);
  return result;
}

export class LspFrameParser {
  private buffer = new Uint8Array(0);

  push(chunk: Uint8Array): RpcValue[] {
    const merged = new Uint8Array(this.buffer.length + chunk.length);
    merged.set(this.buffer);
    merged.set(chunk, this.buffer.length);
    this.buffer = merged;
    const frames: RpcValue[] = [];
    const decoder = new TextDecoder();
    while (true) {
      const headerEnd = findBytes(this.buffer, new Uint8Array([13, 10, 13, 10]));
      if (headerEnd < 0) break;
      const header = decoder.decode(this.buffer.subarray(0, headerEnd));
      const length = /^Content-Length:\s*(\d+)$/im.exec(header)?.[1];
      if (!length) throw new Error("LSP message has no Content-Length");
      const bodyStart = headerEnd + 4;
      const bodyEnd = bodyStart + Number(length);
      if (this.buffer.length < bodyEnd) break;
      frames.push(JSON.parse(decoder.decode(this.buffer.subarray(bodyStart, bodyEnd))) as RpcValue);
      this.buffer = this.buffer.slice(bodyEnd);
    }
    return frames;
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
