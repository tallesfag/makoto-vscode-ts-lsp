import { expect, test } from "bun:test";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { EmmeEngineClient } from "../../src/engine-client.js";

const CANONICAL = "[fn_conf: label: 'somar'. revision: 1. linked: 1.]\nfn fn00000001 = [label='a'] $1: f64, [label='b'] $2: f64 << f64:\n    [label='c'] let mut $3: f64 = $1 + $2.\n    $3\n-\nMAIN << f64:\n    fn00000001(1.0f64, 2.0f64)\n-\n";
const TEMPLATE = "CONF:\n    meta:\n        schema = 1.\n        locale = \"pt-BR\".\n    -\n    functions:\n        fn = \"função\".\n    -\n    variables:\n        let = \"seja\".\n        mut = \"mutável\".\n    -\n-\n";
const lspBinary = () => process.env.EMME_ENGINE_LSP || resolve(import.meta.dir, "../../../makoto-emme-engine/target/debug/emme-engine-lsp");

test("namespace CRUD: create ns + entities, tree labels, entity projection, dirty-only save", async () => {
  const directory = await mkdtemp(join(tmpdir(), "emme-nscrud-"));
  const main = join(directory, "main.mw");
  await writeFile(main, CANONICAL);
  await writeFile(join(directory, "engine.template.mw"), TEMPLATE);
  const uri = pathToFileURL(main).toString();
  const client = new EmmeEngineClient(lspBinary());
  try {
    await client.start(pathToFileURL(directory).toString());
    const tpl = await client.request("emme/readProjection", { uri: pathToFileURL(join(directory, "engine.template.mw")).toString() }) as { text: string };
    expect(tpl.text).toBe(TEMPLATE);
    const ns = await client.request("emme/createNamespace", { uri, label: "dados" }) as { ns_id: string; label: string; path: string };
    expect(ns.label).toBe("dados");
    expect(ns.ns_id.startsWith("ns")).toBe(true);
    const conf = await readFile(join(directory, ns.ns_id, "ns.conf.mw"), "utf8");
    expect(conf).toContain('label = "dados".');
    const created: Array<{ id: string; path: string }> = [];
    for (const [kind, label] of [["fn", "calcular"], ["struct", "Tabela"], ["enum", "Estado"], ["trait", "Medidor"]] as const) {
      const reply = await client.request("emme/createEntity", { uri, ns: ns.ns_id, label, kind }) as { id: string; path: string; kind: string };
      expect(reply.kind).toBe(kind);
      const disk = await readFile(reply.path, "utf8");
      expect(disk).toContain(`label: '${label}'`);
      expect(disk).not.toContain("MAIN");
      created.push(reply);
    }
    const tree = await client.request("emme/namespaces", { uri }) as Array<{ label: string; kind?: string; ns_id?: string; children?: Array<{ label: string; kind: string; path: string }> }>;
    expect(tree[0].label).toBe("main");
    const nsNode = tree.find((n) => n.ns_id === ns.ns_id);
    expect(nsNode?.label).toBe("dados");
    expect(nsNode?.children?.map((c) => c.label).sort()).toEqual(["Estado", "Medidor", "Tabela", "calcular"]);
    expect(tree.every((n) => !n.label.includes(".mw"))).toBe(true);
    const fnEntity = created[0];
    const loc = await client.request("emme/nodeLocation", { uri, label: "calcular" }) as { uri: string; path: string };
    expect(loc.path).toBe(fnEntity.path);
    expect(loc.uri.endsWith(".mw")).toBe(true);
    const entProj = await client.request("emme/readProjection", { uri: pathToFileURL(fnEntity.path).toString() }) as { text: string };
    expect(entProj.text).toContain("calcular");
    expect(entProj.text).not.toContain("somar");
    const mainBefore = await readFile(main, "utf8");
    const entBefore = await readFile(fnEntity.path, "utf8");
    const saved = await client.request("emme/saveExpansion", { uri, label: "somar", text: "a + b + 5.0f64", rev: 1 }) as { saved: boolean; text: string };
    expect(saved.saved).toBe(true);
    const mainAfter = await readFile(main, "utf8");
    expect(mainAfter).toContain("5.0f64");
    expect(await readFile(fnEntity.path, "utf8")).toBe(entBefore);
    expect(saved.text).toContain("5.0f64");
    expect(mainBefore).not.toContain("5.0f64");
  } finally {
    client.stop();
    await rm(directory, { recursive: true, force: true });
  }
}, 20000);
