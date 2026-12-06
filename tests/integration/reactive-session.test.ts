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

test("two namespace rename previews update the same open caller and leave canonical source intact", async () => {
  const directory = await mkdtemp(join(tmpdir(), "emme-namespace-propagation-"));
  const path = join(directory, "main.mw");
  await writeFile(path, "MAIN << i64:\n    0i64\n-\n");
  const uri = pathToFileURL(path).toString();
  const client = new EmmeEngineClient(lspBinary());
  try {
    await client.start(pathToFileURL(directory).toString());
    const { ns_id: ns } = await client.request("emme/createNamespace", { uri, label: "math" }) as { ns_id: string };
    const declaration = "fn add_one = x: i64 << i64:\n    x + 1i64\n-\n";
    const saved = await client.request("emme/updateNamespaceBuffer", { uri, ns, version: 1, text: declaration }) as { persisted_mode: string; mapped: Array<{ path: string }> };
    expect(saved.persisted_mode).toBe("canonical");
    const caller = "MAIN << i64:\n    math::add_one(41i64)\n-\n";
    const callerSave = await client.request("emme/writeProjection", { uri, version: 1, text: caller }) as { persisted_mode: string };
    expect(callerSave.persisted_mode).toBe("canonical");
    await readProjection(client, uri);
    const opened = await client.request("emme/updateProjection", { uri, version: 2, text: caller }) as { valid: boolean };
    expect(opened.valid).toBe(true);
    const { base } = await client.request("emme/readNamespaceBuffer", { uri, ns }) as { base: string };
    const canonicalMain = await readFile(path, "utf8");
    const canonicalFunction = await readFile(saved.mapped[0].path, "utf8");
    for (const [version, label] of [[2, "increment"], [3, "successor"]] as const) {
      const update = await client.request("emme/editNamespaceBuffer", { uri, ns, base, version, text: declaration.replace("add_one", label) }) as {
        valid: boolean; projections: Array<{ path: string; expected_version: number; text: string }>;
      };
      expect(update.valid).toBe(true);
      const change = update.projections.find((patch) => patch.path === path);
      expect(change?.expected_version).toBe(version);
      expect(change?.text).toContain(`math::${label}(41i64)`);
      await client.request("emme/ackProjection", { uri, previousVersion: version, version: version + 1, text: change!.text });
    }
    expect(await readFile(path, "utf8")).toBe(canonicalMain);
    expect(await readFile(saved.mapped[0].path, "utf8")).toBe(canonicalFunction);
  } finally {
    client.stop();
    await rm(directory, { recursive: true, force: true });
  }
}, 15000);

test("the Lang validates inferred and widened bindings and an explicit override stays in a shadow draft", async () => {
  const directory = await mkdtemp(join(tmpdir(), "emme-binding-"));
  const path = join(directory, "main.mw");
  await writeFile(path, "MAIN << i64:\n    0i64\n-\n");
  const uri = pathToFileURL(path).toString();
  const client = new EmmeEngineClient(lspBinary());
  try {
    await client.start(pathToFileURL(directory).toString());
    const seed = "MAIN << i64:\n    let seed = 10.\n    if seed == 10:\n        42i64\n    - _:\n        0i64\n    -\n-\n";
    const first = await client.request("emme/updateProjection", { uri, version: 1, text: seed, assist: true }) as { edit?: { text: string } };
    expect(first.edit?.text).toBe(": i32");
    const explicit = seed.replace("seed = 10.", "seed: i32 = 2147483648.").replace("seed == 10:", "seed == 2147483648:");
    const next = await client.request("emme/updateProjection", { uri, version: 2, text: explicit, assist: true }) as { edit?: { text: string }; diagnostics: Array<{ stage: string }> };
    expect(next.edit?.text).toBe("i64");
    expect(next.diagnostics[0]?.stage).toBe("sema");
    const preserved = await client.request("emme/updateProjection", { uri, version: 3, text: explicit, assist: false, resetGenerated: true }) as { edit?: unknown; valid: boolean };
    expect(preserved.valid).toBe(false);
    expect(preserved.edit).toBeUndefined();
    const saved = await client.request("emme/writeProjection", { uri, version: 3, text: explicit }) as { persisted_mode: string };
    expect(saved.persisted_mode).toBe("shadow_draft");
    expect(await readFile(path, "utf8")).toBe("MAIN << i64:\n    0i64\n-\n");
  } finally {
    client.stop();
    await rm(directory, { recursive: true, force: true });
  }
}, 15000);

test("namespace diagnostics and their clearance carry the virtual URI and editor version", async () => {
  const directory = await mkdtemp(join(tmpdir(), "emme-namespace-diagnostics-"));
  const main = join(directory, "main.mw");
  await writeFile(main, CANONICAL);
  const uri = pathToFileURL(main).toString();
  const client = new EmmeEngineClient(lspBinary());
  const events: Array<{ uri: string; version: number; diagnostics: unknown[] }> = [];
  client.on("notification", (event) => {
    if (event.method === "textDocument/publishDiagnostics") events.push(event.params);
  });
  try {
    await client.start(pathToFileURL(directory).toString());
    const { ns_id: ns } = await client.request("emme/createNamespace", { uri, label: "diagnostics" }) as { ns_id: string };
    const { base } = await client.request("emme/readNamespaceBuffer", { uri, ns }) as { base: string };
    const documentUri = "emme-ns:/diagnostics";
    const text = "fn helper = x: i64 << i64:\n    x +\n-\n";
    const invalid = await client.request("emme/editNamespaceBuffer", { uri, ns, base, documentUri, text, version: 2 }) as { valid: boolean };
    expect(invalid.valid).toBe(false);
    const valid = await client.request("emme/editNamespaceBuffer", { uri, ns, base, documentUri, text: text.replace("x +", "x + 1i64"), version: 3 }) as { valid: boolean };
    expect(valid.valid).toBe(true);
    await expect(client.request("emme/editNamespaceBuffer", { uri, ns, base, documentUri, text, version: 2 })).rejects.toThrow("E_STALE_DOCUMENT");
    expect(events.map((event) => [event.uri, event.version, event.diagnostics.length])).toEqual([
      [documentUri, 2, 1],
      [documentUri, 3, 0],
    ]);
  } finally {
    client.stop();
    await rm(directory, { recursive: true, force: true });
  }
}, 15000);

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

test("EmmeTicket lifecycle enforces rejected edit, verified edit, owner approval, and single real rerun over live LSP", async () => {
  const directory = await mkdtemp(join(tmpdir(), "emme-ticket-live-"));
  const main = join(directory, "main.mw");
  const canonical = `[attr_conf: label: 'Inc'.]
contract attr00000011 = [label='x'] $1: i64 << i64:
    ensure: result == $1 + 1.
-
[contract=attr00000011]
[no-panic=true]
[fn_conf: label: 'inc'. revision: 1. linked: 1.]
secure editable fn fn00000011 = [label='x'] $1: i64 << i64:
    $1 + 5
-
[owner=fn00000011]
utest ok:
    expect: fn00000011(41) == 42.
-
MAIN << i64:
    fn00000011(41)
-
`;
  await writeFile(main, canonical);
  const uri = pathToFileURL(main).toString();
  const client = new EmmeEngineClient(lspBinary());
  try {
    await client.start(pathToFileURL(directory).toString());
    await readProjection(client, uri);
    const created = await client.request("emme/ticketCreate", {
      uri,
      node_id: "fn00000011",
      fault_summary: "contract ensure failed",
    }) as { ticket_id: number; state: string };
    expect(created.state).toBe("recorded");

    const badDraft = await client.request("emme/ticketDraft", {
      uri,
      ticket_id: created.ticket_id,
      body: "$1 + 99",
    }) as { state: string };
    expect(badDraft.state).toBe("draft");

    const badVerify = await client.request("emme/ticketVerify", {
      uri,
      ticket_id: created.ticket_id,
    }) as { verified: boolean; state: string };
    expect(badVerify.verified).toBe(false);
    expect(badVerify.state).toBe("draft");

    await client.request("emme/ticketDraft", {
      uri,
      ticket_id: created.ticket_id,
      body: "$1 + 1",
    });
    const okVerify = await client.request("emme/ticketVerify", {
      uri,
      ticket_id: created.ticket_id,
    }) as { verified: boolean; state: string; verified_hash: string };
    expect(okVerify.verified).toBe(true);
    expect(okVerify.state).toBe("verified");
    expect(okVerify.verified_hash).not.toBe("none");

    const approved = await client.request("emme/ticketApprove", {
      uri,
      ticket_id: created.ticket_id,
      expected_hash: okVerify.verified_hash,
    }) as { state: string; owner_approved: boolean };
    expect(approved.state).toBe("awaiting_owner");
    expect(approved.owner_approved).toBe(true);

    const rerun = await client.request("emme/ticketRerun", {
      uri,
      ticket_id: created.ticket_id,
    }) as { reinvoked: boolean; state: string; outcome: string; exit_value: number };
    expect(rerun.reinvoked).toBe(true);
    expect(rerun.state).toBe("succeeded");
    expect(rerun.outcome).toBe("succeeded");
    expect(rerun.exit_value).toBe(42);

    const logs = await client.request("emme/ticketLogs", {
      uri,
      ticket_id: created.ticket_id,
      cursor: 0,
      limit: 3,
    }) as { entries: Array<{ cursor: number; phase: string }>; has_more: boolean; next_cursor: number };
    expect(logs.entries.length).toBe(3);
    expect(logs.has_more).toBe(true);
    const page2 = await client.request("emme/ticketLogs", {
      uri,
      ticket_id: created.ticket_id,
      cursor: logs.next_cursor,
      limit: 10,
    }) as { entries: Array<{ cursor: number; phase: string }>; has_more: boolean };
    expect(page2.entries.length).toBeGreaterThanOrEqual(2);
    expect(page2.has_more).toBe(false);
  } finally {
    client.stop();
    await rm(directory, { recursive: true, force: true });
  }
}, 20000);
