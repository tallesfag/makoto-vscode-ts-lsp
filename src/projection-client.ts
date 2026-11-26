import type { RpcValue } from "./protocol.js";

export interface ProjectionTransport {
  request(method: string, params?: RpcValue): Promise<RpcValue>;
}

export async function readProjection(transport: ProjectionTransport, uri: string): Promise<Uint8Array> {
  const reply = await transport.request("emme/readProjection", { uri });
  if (!reply || typeof reply !== "object" || !("text" in reply) || typeof reply.text !== "string") {
    throw new Error("Emme engine returned an invalid document projection");
  }
  return new TextEncoder().encode(reply.text);
}

export async function writeProjection(transport: ProjectionTransport, uri: string, content: Uint8Array, version?: number): Promise<void> {
  await transport.request("emme/writeProjection", { uri, text: new TextDecoder("utf-8", { fatal: true }).decode(content), ...(version === undefined ? {} : { version }) });
}
