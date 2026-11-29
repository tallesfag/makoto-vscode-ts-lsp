import { expect, test } from "bun:test";
import { mkdtemp, writeFile, readFile, rm, access } from "node:fs/promises";
import { spawn, spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { EmmeEngineClient, EngineNotification } from "../../src/engine-client.js";

const SOURCE_WITH_CONTRACT =
  "[attr_conf: label: 'NonNeg'.]\n" +
  "contract attr00000001 = [label='x'] $1: i64 << i64:\n" +
  "    require: $1 >= 0.\n" +
  "    ensure: result >= 0.\n" +
  "-\n" +
  "[contract=attr00000001]\n" +
  "[fn_conf: label: 'dobrar'. revision: 1. linked: 1.]\n" +
  "fn fn00000001 = [label='x'] $1: i64 << i64:\n" +
  "    $1 + $1\n" +
  "-\n" +
  "[owner=fn00000001]\n" +
  "utest t_dobrar:\n" +
  "    expect: fn00000001(4) == 8.\n" +
  "-\n" +
  "MAIN << i64:\n" +
  "    fn00000001(4)\n" +
  "-\n";

const ENGINE_CONF = "CONF:\n    schema = 1.\n    ai_enabled = true.\n    ai_write_mode = \"direct\".\n-\n";

function binPath(name: string, envOverride?: string): string {
  if (envOverride && process.env[envOverride]) return process.env[envOverride]!;
  const lsp = process.env.EMME_ENGINE_LSP;
  if (lsp) return resolve(lsp, "..", name);
  return resolve(import.meta.dir, "../../../makoto-emme-engine/target/debug", name);
}

async function waitForFile(path: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      await access(path);
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 20));
    }
  }
  throw new Error(`Timed out waiting for ${path}`);
}

test("AI edit via emme-api pushes live emme/nodeChanged + emme/verificationResult to EmmeEngineClient", async () => {
  const dir = await mkdtemp(join(tmpdir(), "emme-ts-push-"));
  const main = join(dir, "main.mw");
  const sock = join(dir, ".emme-engine", "api.sock");
  await writeFile(main, SOURCE_WITH_CONTRACT);
  await writeFile(join(dir, "engine.conf.mw"), ENGINE_CONF);

  const daemon = spawn(binPath("emme-engine-headless"), [dir, main], {
    stdio: ["ignore", "ignore", "ignore"],
  });
  const client = new EmmeEngineClient(binPath("emme-engine-lsp", "EMME_ENGINE_LSP"));
  const notifications: EngineNotification[] = [];
  client.on("notification", (note: EngineNotification) => notifications.push(note));

  try {
    await waitForFile(sock, 5000);
    await client.start(pathToFileURL(dir).toString());
    await new Promise((r) => setTimeout(r, 80));

    const api = binPath("emme-api");
    const patch = spawnSync(
      api,
      [
        "--sock", sock,
        "node", "patch",
        "--label=dobrar",
        "--base-rev=1",
        "--line-start=1",
        "--line-end=2",
        "--text=    x * 2",
      ],
      { encoding: "utf8" },
    );
    expect(patch.status).toBe(0);
    const parsed = JSON.parse(patch.stdout.trim()) as {
      verification: { passed: number; border_blue: boolean; border_yellow: boolean; border_red: boolean };
    };
    expect(parsed.verification.passed).toBe(1);
    expect(parsed.verification.border_blue).toBe(true);
    expect(parsed.verification.border_yellow).toBe(false);
    expect(parsed.verification.border_red).toBe(false);

    const deadline = Date.now() + 3000;
    while (
      Date.now() < deadline &&
      (!notifications.some((n) => n.method === "emme/nodeChanged") ||
        !notifications.some((n) => n.method === "emme/verificationResult"))
    ) {
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(notifications.some((n) => n.method === "emme/nodeChanged")).toBe(true);
    expect(notifications.some((n) => n.method === "emme/verificationResult")).toBe(true);

    const uri = pathToFileURL(main).toString();
    const ns = await client.request("emme/createNamespace", { uri, label: "utils" }) as { ns_id: string };
    const mapped = await client.request("emme/updateNamespaceBuffer", {
      uri,
      ns: ns.ns_id,
      text: "fn helper_sum = a: i64, b: i64 << i64:\n    a + b\n-\n",
    }) as { mapped: Array<{ id: string; path: string }> };
    expect(mapped.mapped.length).toBe(1);
    const createdDisk = await readFile(mapped.mapped[0].path, "utf8");
    expect(createdDisk).toContain("label: 'helper_sum'");
  } finally {
    client.stop();
    daemon.kill("SIGTERM");
    await rm(dir, { recursive: true, force: true });
  }
}, 20_000);

test("LSP opened before any daemon auto-spawns shared headless daemon and hot-reloads AI namespace + patch edits", async () => {
  const dir = await mkdtemp(join(tmpdir(), "e-hr-"));
  const main = join(dir, "main.mw");
  const sock = join(dir, ".emme-engine", "api.sock");
  await writeFile(main, SOURCE_WITH_CONTRACT);
  await writeFile(join(dir, "engine.conf.mw"), ENGINE_CONF);

  const client = new EmmeEngineClient(binPath("emme-engine-lsp", "EMME_ENGINE_LSP"));
  const notifications: EngineNotification[] = [];
  client.on("notification", (note: EngineNotification) => notifications.push(note));

  try {
    await client.start(pathToFileURL(dir).toString());
    await waitForFile(sock, 5000);

    const api = binPath("emme-api");
    const nsCreate = spawnSync(api, ["--sock", sock, "ns", "create", "--label", "arena"], {
      encoding: "utf8",
    });
    expect(nsCreate.status).toBe(0);

    const fnCreate = spawnSync(
      api,
      [
        "--sock", sock,
        "node", "create",
        "--ns", "arena",
        "--source", "fn golpe = dano: i64 << i64:\n    dano * 2i64\n-",
      ],
      { encoding: "utf8" },
    );
    expect(fnCreate.status).toBe(0);
    const fnJson = JSON.parse(fnCreate.stdout.trim()) as { label?: string; id?: string; ns_id?: string };
    expect(fnJson.label).toBe("golpe");
    expect(fnJson.id).toBeUndefined();
    expect(fnJson.ns_id).toBeUndefined();

    const readFn = spawnSync(api, ["--sock", sock, "node", "read", "--label", "golpe"], {
      encoding: "utf8",
    });
    expect(readFn.status).toBe(0);
    const readJson = JSON.parse(readFn.stdout.trim()) as { rev: number; node_id?: string };
    expect(readJson.node_id).toBeUndefined();

    const patchFn = spawnSync(
      api,
      [
        "--sock", sock,
        "node", "patch",
        "--label", "golpe",
        "--base-rev", String(readJson.rev),
        "--line-start", "1",
        "--line-end", "1",
        "--text", "    dano * 4i64",
      ],
      { encoding: "utf8" },
    );
    expect(patchFn.status).toBe(0);

    const deadline = Date.now() + 3000;
    while (
      Date.now() < deadline &&
      (!notifications.some((n) => n.method === "emme/treeChanged") ||
        !notifications.some((n) => n.method === "emme/nodeChanged"))
    ) {
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(notifications.some((n) => n.method === "emme/treeChanged")).toBe(true);
    expect(notifications.some((n) => n.method === "emme/nodeChanged")).toBe(true);

    const uri = pathToFileURL(main).toString();
    const buf = await client.request("emme/readNamespaceBuffer", { uri, ns: "arena" }) as {
      text?: string;
    };
    expect(buf.text ?? "").toContain("dano * 4i64");
  } finally {
    client.stop();
    await rm(dir, { recursive: true, force: true });
  }
}, 20_000);
