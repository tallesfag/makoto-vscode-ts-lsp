import { expect, test } from "bun:test";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { EmmeEngineClient } from "../../src/engine-client.js";
import { readProjection, writeProjection } from "../../src/projection-client.js";

const CANONICAL = "[fn_conf: label: 'somar'. revision: 1. linked: 1.]\nfn fn00000001 = [label='a'] $1: f64, [label='b'] $2: f64 << f64:\n    [label='c'] let mut $3: f64 = $1 + $2.\n    $3\n-\nMAIN << f64:\n    fn00000001(1.0f64, 2.0f64)\n-\n";
const TEMPLATE = "CONF:\n    meta:\n        schema = 1.\n        locale = \"pt-BR\".\n    -\n    functions:\n        fn = \"função\".\n    -\n    variables:\n        let = \"seja\".\n        mut = \"mutável\".\n    -\n-\n";

const lspBinary = () => process.env.EMME_ENGINE_LSP || resolve(import.meta.dir, "../../../makoto-emme-engine/target/debug/emme-engine-lsp");

test("engine v3 advertises apiVersion 3 and session endpoints", async () => {
  const directory = await mkdtemp(join(tmpdir(), "emme-api-"));
  const main = join(directory, "main.mw");
  await writeFile(main, CANONICAL);
  await writeFile(join(directory, "engine.template.mw"), TEMPLATE);
  const client = new EmmeEngineClient(lspBinary());
  try {
    await client.start(pathToFileURL(directory).toString());
    const info = await client.request("emme/serviceInfo", {}) as { apiVersion?: number; name?: string; version?: string; pushEvents?: boolean };
    expect(info).toMatchObject({ apiVersion: 3, name: "emme-engine-lsp", pushEvents: true });
    const stat = await client.request("emme/stat", { uri: pathToFileURL(main).toString() }) as { size: number; is_file: boolean };
    expect(stat).toEqual({ size: CANONICAL.length, is_file: true });
  } finally {
    client.stop();
    await rm(directory, { recursive: true, force: true });
  }
}, 15000);

test("real Rust v3 engine projects labels, navigates by position and saves canonical English", async () => {
  const directory = await mkdtemp(join(tmpdir(), "emme-projection-"));
  const path = join(directory, "main.mw");
  await writeFile(path, CANONICAL);
  await writeFile(join(directory, "engine.template.mw"), TEMPLATE);
  const uri = pathToFileURL(path).toString();
  const client = new EmmeEngineClient(lspBinary());
  try {
    await client.start(pathToFileURL(directory).toString());
    const text = new TextDecoder().decode(await readProjection(client, uri));
    expect(text).toContain("função somar");
    expect(text).not.toContain("fn00000001");
    const call = text.lastIndexOf("somar");
    const before = text.slice(0, call);
    const position = { line: (before.match(/\n/g) ?? []).length, character: call - (before.lastIndexOf("\n") + 1) };
    const definition = await client.request("textDocument/definition", { textDocument: { uri }, position }) as { uri: string; range: { start: { line: number; character: number } } };
    expect(definition.uri).toBe(pathToFileURL(path).toString());
    const declLine = (text.slice(0, text.indexOf("função somar")).match(/\n/g) ?? []).length;
    expect(definition.range.start.line).toBe(declLine);
    const hover = await client.request("textDocument/hover", { textDocument: { uri }, position }) as { contents?: string | null };
    expect(hover.contents).toContain("fn00000001");
    const invalid = await client.request("emme/updateProjection", { uri, text: text.replace("a + b", "a +"), version: 1 }) as { valid: boolean; diagnostics: unknown[] };
    expect(invalid.valid).toBe(false);
    expect(invalid.diagnostics.length).toBe(1);
    expect(await readFile(path, "utf8")).toBe(CANONICAL);
    const edited = text.replace("a + b", "a + b + 1.0f64");
    const valid = await client.request("emme/updateProjection", { uri, text: edited, version: 2 }) as { valid: boolean; diagnostics: unknown[] };
    expect(valid.valid).toBe(true);
    expect(valid.diagnostics).toEqual([]);
    expect(await readFile(path, "utf8")).toBe(CANONICAL);
    await writeProjection(client, uri, new TextEncoder().encode(edited), 3);
    const saved = await readFile(path, "utf8");
    expect(saved).toContain("fn fn00000001");
    expect(saved).toContain("$1 + $2 + 1.0f64");
    expect(saved).not.toContain("função");
    expect(saved).not.toContain("seja");
    await expect(client.request("emme/updateProjection", { uri, text: edited, version: 1 })).rejects.toThrow("stale");
  } finally {
    client.stop();
    await rm(directory, { recursive: true, force: true });
  }
}, 15000);

test("label rename through the projection round-trips through save", async () => {
  const directory = await mkdtemp(join(tmpdir(), "emme-rename-"));
  const main = join(directory, "main.mw");
  await writeFile(main, CANONICAL);
  await writeFile(join(directory, "engine.template.mw"), TEMPLATE);
  const uri = pathToFileURL(main).toString();
  const client = new EmmeEngineClient(lspBinary());
  try {
    await client.start(pathToFileURL(directory).toString());
    const text = new TextDecoder().decode(await readProjection(client, uri));
    expect(text).toContain("função somar");
    const renamed = text.replaceAll("somar", "adicionar");
    const update = await client.request("emme/updateProjection", { uri, text: renamed, version: 1 }) as { valid: boolean; diagnostics: Array<{ message: string }> };
    const saved = await client.request("emme/writeProjection", { uri, text: renamed, version: 2 }) as { valid: boolean };
    expect({ updateValid: update.valid, saveValid: saved.valid }).toEqual({ updateValid: true, saveValid: true });
    const canonical = await readFile(main, "utf8");
    expect(canonical).toContain("label: 'adicionar'");
    const declared = /fn (fn[0-9a-f]{8}) =/.exec(canonical)![1];
    expect(canonical).toContain(`${declared}(1.0f64, 2.0f64)`);
    expect(canonical).not.toContain("fn00000001");
  } finally {
    client.stop();
    await rm(directory, { recursive: true, force: true });
  }
}, 15000);

test("saving a freshly opened projection without edits keeps ids pinned and round-trips", async () => {
  const directory = await mkdtemp(join(tmpdir(), "emme-unedited-"));
  const main = join(directory, "main.mw");
  await writeFile(main, CANONICAL);
  await writeFile(join(directory, "engine.template.mw"), TEMPLATE);
  const uri = pathToFileURL(main).toString();
  const client = new EmmeEngineClient(lspBinary());
  try {
    await client.start(pathToFileURL(directory).toString());
    const text = new TextDecoder().decode(await readProjection(client, uri));
    const saved = await client.request("emme/writeProjection", { uri, text, version: 1 }) as { valid: boolean };
    expect(saved.valid).toBe(true);
    const canonical = await readFile(main, "utf8");
    expect(canonical).toContain("fn fn00000001");
    expect(canonical).toContain("label: 'somar'");
    expect(canonical).not.toContain("função");
  } finally {
    client.stop();
    await rm(directory, { recursive: true, force: true });
  }
}, 15000);

test("repeated edit-save cycles never produce a stale version rejection", async () => {
  const directory = await mkdtemp(join(tmpdir(), "emme-cycles-"));
  const main = join(directory, "main.mw");
  await writeFile(main, CANONICAL);
  await writeFile(join(directory, "engine.template.mw"), TEMPLATE);
  const uri = pathToFileURL(main).toString();
  const client = new EmmeEngineClient(lspBinary());
  try {
    await client.start(pathToFileURL(directory).toString());
    let text = new TextDecoder().decode(await readProjection(client, uri));
    for (let i = 1; i <= 5; i++) {
      text = text.replace("a + b", `a + b + ${i}.0f64`);
      await client.request("emme/updateProjection", { uri, text });
      const saved = await client.request("emme/writeProjection", { uri, text }) as { valid: boolean };
      expect(saved.valid).toBe(true);
    }
    const canonical = await readFile(main, "utf8");
    expect(canonical).toContain("$1 + $2 + 5.0f64");
  } finally {
    client.stop();
    await rm(directory, { recursive: true, force: true });
  }
}, 15000);

test("drafts stay queryable, invalid updates preserve the last valid graph and completion sees drafts", async () => {
  const directory = await mkdtemp(join(tmpdir(), "emme-draft-"));
  const main = join(directory, "main.mw");
  await writeFile(main, CANONICAL);
  await writeFile(join(directory, "engine.template.mw"), TEMPLATE);
  const uri = pathToFileURL(main).toString();
  const client = new EmmeEngineClient(lspBinary());
  try {
    await client.start(pathToFileURL(directory).toString());
    const original = new TextDecoder().decode(await readProjection(client, uri));
    const pending = "função pending =";
    const bad = await client.request("emme/updateProjection", { uri, text: pending, version: 1 }) as { valid: boolean; graph_revision: number };
    expect(bad.valid).toBe(false);
    expect(bad.graph_revision).toBeGreaterThan(0);
    expect(new TextDecoder().decode(await readProjection(client, uri))).toBe(pending);
    const recovered = await client.request("emme/updateProjection", { uri, text: original, version: 2 }) as { valid: boolean; diagnostics: unknown[] };
    expect(recovered.valid).toBe(true);
    expect(recovered.diagnostics).toEqual([]);
    const completion = await client.request("textDocument/completion", { textDocument: { uri } }) as {
      items: Array<{ label: string; detail: string; documentation?: { value?: string }; data?: { id?: string } }>;
    };
    const somar = completion.items.find((item) => item.label === "somar");
    expect(somar?.detail).toContain("somar");
    expect(somar?.data?.id).toMatch(/^fn[0-9a-f]{8}$/);
    expect(somar?.documentation?.value).toContain("Usage");
    const symbols = await client.request("textDocument/documentSymbol", { textDocument: { uri } }) as Array<{ name: string; id: string }>;
    expect(symbols.some((item) => item.name === "somar")).toBe(true);
    expect(await readFile(main, "utf8")).toBe(CANONICAL);
  } finally {
    client.stop();
    await rm(directory, { recursive: true, force: true });
  }
}, 15000);

test("Core stdlib IntelliSense (terminal::write, files::, Vec::, dot methods, signatureHelp) and shadow draft survival across restart", async () => {
  const directory = await mkdtemp(join(tmpdir(), "emme-intellisense-"));
  const main = join(directory, "main.mw");
  await writeFile(main, CANONICAL);
  const uri = pathToFileURL(main).toString();
  const client = new EmmeEngineClient(lspBinary());
  const broken = "MAIN << f64:\n    let somar(1.0f64\n-\n";
  try {
    await client.start(pathToFileURL(directory).toString());
    const term = await client.request("textDocument/completion", {
      textDocument: { uri },
      position: { line: 1, character: 14 },
      linePrefix: "    terminal::",
    }) as { items: Array<{ label: string; documentation?: { value?: string } }> };
    expect(term.items.some((i) => i.label === "write" && i.documentation?.value?.includes("terminal::write"))).toBe(true);
    expect(term.items.some((i) => i.label === "read")).toBe(true);

    const files = await client.request("textDocument/completion", {
      textDocument: { uri },
      position: { line: 1, character: 11 },
      linePrefix: "    files::",
    }) as { items: Array<{ label: string }> };
    expect(files.items.some((i) => i.label === "read")).toBe(true);

    const vecs = await client.request("textDocument/completion", {
      textDocument: { uri },
      position: { line: 1, character: 9 },
      linePrefix: "    Vec::",
    }) as { items: Array<{ label: string }> };
    expect(vecs.items.some((i) => i.label === "new")).toBe(true);

    const dots = await client.request("textDocument/completion", {
      textDocument: { uri },
      position: { line: 1, character: 10 },
      linePrefix: "    items.",
    }) as { items: Array<{ label: string }> };
    expect(dots.items.some((i) => i.label === "len")).toBe(true);
    expect(dots.items.some((i) => i.label === "ln")).toBe(true);

    const hover = await client.request("textDocument/hover", {
      textDocument: { uri },
      position: { line: 1, character: 16 },
      lineText: "    terminal::write(x).",
    }) as { contents?: string | null };
    expect(hover.contents).toContain("terminal::write");
    expect(hover.contents).toContain("Usage");

    const sig = await client.request("textDocument/signatureHelp", {
      textDocument: { uri },
      position: { line: 1, character: 10 },
      linePrefix: "    somar(",
    }) as { activeParameter: number; signatures: Array<{ label: string; parameters: Array<{ label: string }> }> };
    expect(sig.activeParameter).toBe(0);
    expect(sig.signatures[0].parameters.length).toBe(2);

    const saved = await writeProjection(client, uri, new TextEncoder().encode(broken), 1);
    expect(saved?.persisted_mode).toBe("shadow_draft");
    expect(await readFile(main, "utf8")).toBe(CANONICAL);
  } finally {
    client.stop();
  }

  const client2 = new EmmeEngineClient(lspBinary());
  try {
    await client2.start(pathToFileURL(directory).toString());
    const restored = new TextDecoder().decode(await readProjection(client2, uri));
    expect(restored).toBe(broken);
  } finally {
    client2.stop();
    await rm(directory, { recursive: true, force: true });
  }
}, 20000);
