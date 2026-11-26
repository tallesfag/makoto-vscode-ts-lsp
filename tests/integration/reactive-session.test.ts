import { expect, test } from "bun:test";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { EmmeEngineClient } from "../../src/engine-client.js";
import { readProjection, writeProjection } from "../../src/projection-client.js";
import { canApplyProjection, projectionEdit } from "../../src/document-sync.js";

const CANONICAL = "[fn_conf: label: 'somar'. revision: 1. linked: 1.]\nfn fn00000001 = [label='a'] $1: f64, [label='b'] $2: f64 << f64:\n    [label='c'] let mut $3: f64 = $1 + $2.\n    $3\n-\nMAIN << f64:\n    fn00000001(1.0f64, 2.0f64)\n-\n";
const TEMPLATE = "CONF:\n    meta:\n        schema = 1.\n        locale = \"pt-BR\".\n    -\n    functions:\n        fn = \"função\".\n    -\n    variables:\n        let = \"seja\".\n        mut = \"mutável\".\n    -\n-\n";

const lspBinary = () => process.env.EMME_ENGINE_LSP || resolve(import.meta.dir, "../../../makoto-emme-engine/target/debug/emme-engine-lsp");

type View = { text: string; version: number; dirty: boolean };

test("updates carry reactive projection patches for the other open documents", async () => {
  const directory = await mkdtemp(join(tmpdir(), "emme-reactive-"));
  const math = join(directory, "math.mw");
  const main = join(directory, "main.mw");
  await writeFile(main, CANONICAL);
  await writeFile(join(directory, "engine.template.mw"), TEMPLATE);
  const mathUri = pathToFileURL(math).toString();
  const mainUri = pathToFileURL(main).toString();
  const client = new EmmeEngineClient(lspBinary());
  const views = new Map<string, View>();
  const applyPatches = (projections: Array<{ path: string; text: string; expected_version: number }>): void => {
    for (const change of projections) {
      const uri = pathToFileURL(change.path).toString();
      const view = views.get(uri);
      if (!view || !canApplyProjection(change.expected_version, view.version, view.dirty)) continue;
      const edit = projectionEdit(view.text, change.text);
      if (!edit) continue;
      view.text = view.text.slice(0, edit.start) + edit.text + view.text.slice(edit.end);
      view.version++;
      view.dirty = true;
    }
  };
  try {
    await client.start(pathToFileURL(directory).toString());
    for (const uri of [mainUri, mathUri]) {
      const text = new TextDecoder().decode(await readProjection(client, uri));
      views.set(uri, { text, version: 1, dirty: false });
    }
    const owner = views.get(mainUri)!;
    expect(owner.text).toContain("função somar");
    owner.text = owner.text.replace("a + b", "a + b + 1.0f64");
    owner.version++;
    owner.dirty = true;
    const update = await client.request("emme/updateProjection", { uri: mainUri, text: owner.text, version: owner.version }) as {
      valid: boolean; graph_revision: number; projections: Array<{ path: string; text: string; expected_version: number }>;
    };
    expect(update.valid).toBe(true);
    const mathPatch = update.projections.find((patch) => patch.path === math);
    expect(mathPatch?.text).toContain("a + b + 1.0f64");
    applyPatches(update.projections);
    expect(views.get(mathUri)!.text).toContain("a + b + 1.0f64");
    const other = views.get(mathUri)!;
    other.dirty = false;
    const follow = await client.request("emme/updateProjection", { uri: mathUri, text: other.text, version: other.version }) as { valid: boolean };
    expect(follow.valid).toBe(true);
    const info = await client.request("emme/sessionInfo", { uri: mathUri }) as { graph_revision: number; source_revision: number };
    expect(info.graph_revision).toBeGreaterThan(0);
    expect(info.source_revision).toBeGreaterThan(0);
    const caller = views.get(mainUri)!;
    caller.text = caller.text.replace("MAIN << f64:", "MAIN << f64:").replace("somar(1.0f64, 2.0f64)", "somar(2.0f64, 3.0f64)");
    caller.version++;
    caller.dirty = true;
    const callUpdate = await client.request("emme/updateProjection", { uri: mainUri, text: caller.text, version: caller.version }) as { valid: boolean };
    expect(callUpdate.valid).toBe(true);
    await writeProjection(client, mainUri, new TextEncoder().encode(caller.text), caller.version);
    const saved = await readFile(main, "utf8");
    expect(saved).toContain("fn00000001(2.0f64, 3.0f64)");
    expect(saved).not.toContain("função");
  } finally {
    client.stop();
    await rm(directory, { recursive: true, force: true });
  }
}, 15000);
