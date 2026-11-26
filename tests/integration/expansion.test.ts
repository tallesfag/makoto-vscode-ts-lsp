import { expect, test } from "bun:test";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { EmmeEngineClient } from "../../src/engine-client.js";

const CANONICAL = "[fn_conf: label: 'somar'. revision: 1. linked: 1.]\nfn fn00000001 = [label='a'] $1: f64, [label='b'] $2: f64 << f64:\n    [label='c'] let mut $3: f64 = $1 + $2.\n    $3\n-\nMAIN << f64:\n    fn00000001(1.0f64, 2.0f64)\n-\n";
const TEMPLATE = "CONF:\n    meta:\n        schema = 1.\n        locale = \"pt-BR\".\n    -\n    functions:\n        fn = \"função\".\n    -\n    variables:\n        let = \"seja\".\n        mut = \"mutável\".\n    -\n-\n";
const lspBinary = () => process.env.EMME_ENGINE_LSP || resolve(import.meta.dir, "../../../makoto-emme-engine/target/debug/emme-engine-lsp");

test("emme/expandFunction returns HMW by label without IDs", async () => {
  const directory = await mkdtemp(join(tmpdir(), "emme-expand-"));
  const main = join(directory, "main.mw");
  await writeFile(main, CANONICAL);
  await writeFile(join(directory, "engine.template.mw"), TEMPLATE);
  const uri = pathToFileURL(main).toString();
  const client = new EmmeEngineClient(lspBinary());
  try {
    await client.start(pathToFileURL(directory).toString());
    const result = await client.request("emme/expandFunction", { uri, label: "somar" }) as { text: string; label: string; rev: number; lines: number; contracts: unknown[] };
    expect(result.label).toBe("somar");
    expect(result.text).toContain("função somar");
    expect(result.text).not.toContain("fn00000001");
    expect(result.rev).toBe(1);
    expect(result.lines).toBeGreaterThan(0);
    expect(result.contracts).toEqual([]);
    const sliced = await client.request("emme/expandFunction", { uri, label: "somar", line_start: 1, line_end: 2 }) as { text: string };
    expect(sliced.text.split("\n").length).toBeLessThanOrEqual(2);
  } finally {
    client.stop();
    await rm(directory, { recursive: true, force: true });
  }
}, 15000);

test("emme/saveExpansion encodes HMW body and persists to disk", async () => {
  const directory = await mkdtemp(join(tmpdir(), "emme-save-exp-"));
  const main = join(directory, "main.mw");
  await writeFile(main, CANONICAL);
  await writeFile(join(directory, "engine.template.mw"), TEMPLATE);
  const uri = pathToFileURL(main).toString();
  const client = new EmmeEngineClient(lspBinary());
  try {
    await client.start(pathToFileURL(directory).toString());
    const result = await client.request("emme/saveExpansion", { uri, label: "somar", text: "a + b + 99.0f64", rev: 1 }) as { saved: boolean };
    expect(result.saved).toBe(true);
    const disk = await readFile(main, "utf8");
    expect(disk).toContain("$1 + $2 + 99.0f64");
    expect(disk).toContain("fn fn00000001");
  } finally {
    client.stop();
    await rm(directory, { recursive: true, force: true });
  }
}, 15000);

test("emme/saveExpansion accepts the full-node payload the UI sends", async () => {
  const directory = await mkdtemp(join(tmpdir(), "emme-fullnode-"));
  const main = join(directory, "main.mw");
  await writeFile(main, CANONICAL);
  await writeFile(join(directory, "engine.template.mw"), TEMPLATE);
  const uri = pathToFileURL(main).toString();
  const client = new EmmeEngineClient(lspBinary());
  try {
    await client.start(pathToFileURL(directory).toString());
    const expanded = await client.request("emme/expandFunction", { uri, label: "somar" }) as { text: string; rev: number };
    const edited = expanded.text.replace("a + b", "a + b + 42.0f64");
    const result = await client.request("emme/saveExpansion", { uri, label: "somar", text: edited, rev: expanded.rev }) as { saved: boolean; text?: string };
    expect(result.saved).toBe(true);
    const disk = await readFile(main, "utf8");
    expect(disk).toContain("42.0f64");
    expect(disk).toContain("fn fn00000001");
    expect(result.text).toContain("42.0f64");
  } finally {
    client.stop();
    await rm(directory, { recursive: true, force: true });
  }
}, 15000);

test("expansion presentation text must never pollute engine state or disk", async () => {
  const directory = await mkdtemp(join(tmpdir(), "emme-pollute-"));
  const main = join(directory, "main.mw");
  await writeFile(main, CANONICAL);
  await writeFile(join(directory, "engine.template.mw"), TEMPLATE);
  const uri = pathToFileURL(main).toString();
  const client = new EmmeEngineClient(lspBinary());
  try {
    await client.start(pathToFileURL(directory).toString());
    const clean = (await client.request("emme/readProjection", { uri }) as { text: string }).text;
    const expanded = await client.request("emme/expandFunction", { uri, label: "somar" }) as { text: string; rev: number };
    const lines = clean.split("\n");
    const callIdx = lines.findIndex((l) => l.includes("somar(1.0f64"));
    expect(callIdx).toBeGreaterThan(0);
    const box = expanded.text.split("\n").map((l) => "    " + l).join("\n");
    const polluted = [...lines.slice(0, callIdx + 1), box, ...lines.slice(callIdx + 1)].join("\n");
    const update = await client.request("emme/updateProjection", { uri, text: polluted }) as { valid: boolean; diagnostics: Array<{ message: string }> };
    console.log("polluted update valid:", update.valid, update.diagnostics?.[0]?.message ?? "");
    const edited = expanded.text.replace("função somar =", "função somar2 =").replace("a + b", "a + b + 99.0f64");
    const saved = await client.request("emme/saveExpansion", { uri, label: "somar", text: edited, rev: expanded.rev }) as { saved: boolean; text?: string };
    expect(saved.saved).toBe(true);
    const disk = await readFile(main, "utf8");
    expect(disk).toContain("99.0f64");
    expect(disk).toContain("fn fn00000001");
    expect(disk).not.toContain("somar2");
    expect(disk).not.toContain("fn fn00000002");
    const final = (await client.request("emme/readProjection", { uri }) as { text: string }).text;
    expect(final).toContain("99.0f64");
    expect(final).not.toContain("somar2");
    expect(saved.text).toContain("99.0f64");
    expect(saved.text).not.toContain("somar2");
  } finally {
    client.stop();
    await rm(directory, { recursive: true, force: true });
  }
}, 15000);

test("emme/saveExpansion renames when the box header label changes", async () => {
  const directory = await mkdtemp(join(tmpdir(), "emme-boxrename-"));
  const main = join(directory, "main.mw");
  await writeFile(main, CANONICAL);
  await writeFile(join(directory, "engine.template.mw"), TEMPLATE);
  const uri = pathToFileURL(main).toString();
  const client = new EmmeEngineClient(lspBinary());
  try {
    await client.start(pathToFileURL(directory).toString());
    const expanded = await client.request("emme/expandFunction", { uri, label: "somar" }) as { text: string; rev: number };
    const saved = await client.request("emme/saveExpansion", { uri, label: "somar", text: "a + b + 7.0f64", rev: expanded.rev, new_label: "somar2" }) as { saved: boolean; text?: string };
    expect(saved.saved).toBe(true);
    const disk = await readFile(main, "utf8");
    expect(disk).toContain("label: 'somar2'");
    expect(disk).toContain("7.0f64");
    expect(disk).toContain("fn fn00000001");
    expect(saved.text).toContain("somar2(");
  } finally {
    client.stop();
    await rm(directory, { recursive: true, force: true });
  }
}, 15000);

test("emme/namespaces returns tree and emme/callers finds call sites", async () => {
  const directory = await mkdtemp(join(tmpdir(), "emme-ns-"));
  const main = join(directory, "main.mw");
  await writeFile(main, CANONICAL);
  await writeFile(join(directory, "engine.template.mw"), TEMPLATE);
  const uri = pathToFileURL(main).toString();
  const client = new EmmeEngineClient(lspBinary());
  try {
    await client.start(pathToFileURL(directory).toString());
    const ns = await client.request("emme/namespaces", { uri }) as Array<{ label: string; kind?: string; children?: Array<{ label: string; kind: string }> }>;
    expect(ns.length).toBeGreaterThan(0);
    expect(ns[0].label).toBe("main");
    expect(ns.every((n) => !n.label.includes(".mw"))).toBe(true);
    const group = ns.find((n) => n.children?.some((c) => c.label === "somar"));
    expect(group).toBeDefined();
    const callers = await client.request("emme/callers", { uri, label: "somar" }) as Array<{ line: number; character: number }>;
    expect(callers.length).toBeGreaterThan(0);
    expect(callers[0].line).toBeGreaterThan(0);
  } finally {
    client.stop();
    await rm(directory, { recursive: true, force: true });
  }
}, 15000);
