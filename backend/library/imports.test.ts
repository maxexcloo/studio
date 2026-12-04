import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";

import { temporaryFolder } from "../fixtures/temporary.ts";
import { closeRuntimeDatabase, runtimeDatabase } from "../persistence/runtime.ts";

process.env.STUDIO_DATA_DIR = temporaryFolder("studio-imports-runtime-");
const { createCatalogueStore } = await import("./catalogue.ts");
const { createImportEngine, createImportStore, importId, publicImport } =
  await import("./imports.ts");
const { detectLink } = await import("./sources.ts");

const quiet = { info: () => "", warn: () => "" };
type EngineOptions = Parameters<typeof createImportEngine>[0];
const tempDir = (t: TestContext) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-imports-"));
  t.after(() => {
    closeRuntimeDatabase(dir);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
};
/** The saved import rows: id → record. */
const savedImports = (dir: string) =>
  Object.fromEntries(
    runtimeDatabase(dir)
      .prepare("SELECT id, value FROM studio_library_imports")
      .all()
      .map((row) => [row.id, JSON.parse(String(row.value))]),
  );
const spec = (id: string, file: string) => ({
  id,
  file,
  folder: "loras",
  label: file,
  url: "https://civitai.com/api/download/models/1",
  sha256: "a".repeat(64),
  bytes: 10,
});
const lora = {
  title: "Watercolour Style",
  version: "V2",
  baseModel: "Krea 2",
  type: "LORA",
  uncensored: false,
  links: { civitaiCom: "https://civitai.com/models/9?modelVersionId=20" },
  resources: [
    {
      role: "lora",
      name: "Watercolour Style",
      version: "V2",
      want: {
        file: "water.safetensors",
        folder: "loras",
        sha256: "a".repeat(64),
        bytes: 10,
        source: { provider: "civitai", modelId: 9, versionId: 20 },
      },
      supported: true,
      spec: spec("civitai:20:31", "water.safetensors"),
      note: "",
    },
  ],
  entry: {
    title: "Watercolour Style",
    version: "V2",
    baseModel: "Krea 2",
    triggers: ["wtrclr"],
    strength: { default: 0.8 },
    description: "Soft washes.",
    links: {
      civitaiCom: "https://civitai.com/models/9?modelVersionId=20",
      civitaiRed: "https://civitai.red/models/9?modelVersionId=20",
    },
    uncensored: false,
    sha256: "a".repeat(64),
    source: { provider: "civitai", modelId: 9, versionId: 20, fileId: 31 },
  },
};
const paid = {
  ...lora,
  title: "Paid",
  resources: [
    {
      ...lora.resources[0],
      want: { ...lora.resources[0].want, file: "paid.safetensors" },
      supported: false,
      spec: null,
      unavailable: {
        reason: "paid",
        note: "Downloads cost 500 Buzz on Civitai.",
        freeAlternative: { versionId: 20, name: "V2" },
      },
    },
  ],
  entry: { ...lora.entry, title: "Paid" },
};

function harness(
  t: TestContext,
  {
    resolved = lora,
    log = quiet,
    inspect,
  }: {
    resolved?: typeof lora | typeof paid;
    log?: NonNullable<Parameters<typeof createImportStore>[0]>["log"];
    inspect?: EngineOptions["inspect"];
  } = {},
) {
  const dir = tempDir(t);
  const store = createImportStore({ dataDir: dir, log });
  const catalogue = createCatalogueStore({
    dataDir: dir,
    familiesFromMetadata: ({ base_model: base }) => (/krea/i.test(String(base)) ? ["krea2"] : []),
    log: quiet,
  });
  const installed = new Set();
  const state: Required<ReturnType<EngineOptions["downloads"]>> = {
    active: null,
    queued: [],
    recent: [],
  };
  const started: string[] = [];
  const engine = createImportEngine({
    store,
    catalogue,
    detect: detectLink,
    resolveCivitai: async () =>
      structuredClone(resolved) as unknown as Awaited<ReturnType<EngineOptions["resolveCivitai"]>>,
    resolveHf: async () => {
      throw new Error("This repository is gated or private.");
    },
    inspect:
      inspect ||
      (async (want) =>
        installed.has(want.file) ? { status: "installed" } : { status: "missing" }),
    downloads: () => state,
    startDownload: async (item) => {
      started.push(item.id);
      const queued = { id: item.id, file: item.file, receivedBytes: 0, totalBytes: item.bytes };
      state.queued.push(queued);
      return { id: item.id, status: "queued" };
    },
    importImage: async () => {
      throw new Error("unused");
    },
    resolvePreset: async () => null,
  });
  return { dir, store, catalogue, engine, installed, state, started };
}

test("a LoRA link becomes a durable record with a grade, a catalogue entry and Download Missing", async (t) => {
  const h = harness(t);
  const record = await h.engine.create("https://civitai.com/models/9?modelVersionId=20", {
    by: "admin-1",
  });
  assert.equal(record.state, "needs-files");
  assert.deepEqual(
    [record.input.kind, record.by, record.origin],
    ["civitai-model", "admin-1", "ui"],
  );
  assert.equal(record.grade.value, "partial");
  assert.deepEqual(record.grade.reasons, ["Watercolour Style isn't installed"]);
  assert.ok(savedImports(h.dir)[record.id], "a studio_library_imports row");
  assert.equal(
    "spec" in publicImport(record)!.resources[0],
    false,
    "download specs stay on the server",
  );

  // The catalogue entry: title, version, family, triggers, strength, description, both links, uncensored and hash.
  assert.deepEqual(record.results.catalogueKeys, ["loras/water.safetensors"]);
  const entry = h.catalogue.entry("loras/water.safetensors");
  assert.deepEqual(
    [
      entry.title,
      entry.version,
      entry.families,
      entry.triggers,
      entry.strength,
      entry.description,
      entry.uncensored,
      entry.sha256,
      entry.origin,
      entry.by,
    ],
    [
      "Watercolour Style",
      "V2",
      ["krea2"],
      ["wtrclr"],
      { default: 0.8 },
      "Soft washes.",
      false,
      "a".repeat(64),
      "import",
      "admin-1",
    ],
  );
  assert.deepEqual(entry.links, lora.entry.links);
  assert.deepEqual(entry.source, { provider: "civitai", modelId: 9, versionId: 20, fileId: 31 });

  const queued = await h.engine.downloadMissing(record.id);
  assert.equal(queued.queued, 1);
  assert.deepEqual(h.started, ["civitai:20:31"]);
  assert.equal(queued.record.state, "downloading");
  assert.equal(queued.record.resources[0].downloadId, "civitai:20:31");

  // The download lands: the next read sees the file and grades it again.
  h.state.queued = [];
  h.state.recent = [{ id: "civitai:20:31", status: "done" }];
  h.installed.add("water.safetensors");
  const [listed] = await h.engine.list();
  assert.deepEqual(
    [listed.state, listed.grade.value, listed.resources[0].status],
    ["ready", "exact", "installed"],
  );

  // Restart: the record is read back from its row.
  const again = createImportStore({ dataDir: h.dir, log: quiet });
  assert.equal(again.get(record.id)!.state, "ready");
  await assert.rejects(h.engine.downloadMissing(record.id), /Nothing is missing/);
});

test("a file matched by name and size is hashed once in the background, and stays verified", async (t) => {
  const hashed: string[] = [];
  const h = harness(t, {
    inspect: async (want, { verify } = { verify: false }) => {
      if (!h.installed.has(want.file)) return { status: "missing" };
      if (!verify) return { status: "installed", unverified: true };
      hashed.push(want.file);
      return { status: "installed" };
    },
  });
  h.installed.add("water.safetensors");
  const record = await h.engine.create("https://civitai.com/models/9?modelVersionId=20");
  assert.equal(record.grade.value, "close");
  // Opening answers from names and sizes at once; the hash follows.
  const opened = await h.engine.open(record.id);
  assert.equal(publicImport(opened)!.verifying, true);
  assert.equal(opened!.state, "ready");
  while (publicImport(h.store.get(record.id))!.verifying)
    await new Promise((resolve) => setImmediate(resolve));
  const [listed] = await h.engine.list();
  assert.deepEqual(
    [listed.grade.value, listed.resources[0].unverified, publicImport(listed)!.verifying],
    ["exact", undefined, undefined],
  );
  await h.engine.open(record.id);
  assert.deepEqual(hashed, ["water.safetensors"], "hashed once");
});

test("paid files are listed as unavailable with the reason and never queued", async (t) => {
  const h = harness(t, { resolved: paid });
  const record = await h.engine.create("https://civitai.com/models/9");
  assert.equal(record.resources[0].status, "unavailable");
  assert.equal(record.resources[0].unavailable!.reason, "paid");
  assert.deepEqual(
    (record.resources[0].unavailable as { freeAlternative?: object }).freeAlternative,
    { versionId: 20, name: "V2" },
  );
  assert.equal(record.grade.value, "partial");
  assert.deepEqual(record.grade.reasons, ["Watercolour Style is paid on Civitai"]);
  await assert.rejects(h.engine.downloadMissing(record.id), /can't be downloaded/);
  assert.deepEqual(h.started, []);
});

test("a failed resolve is recorded with its reason; an interrupted one fails on the next start", async (t) => {
  const warnings: string[] = [];
  const h = harness(t, {
    log: {
      warn: (line) => {
        warnings.push(line);
        return line;
      },
    },
  });
  const failed = await h.engine.create("https://huggingface.co/org/gated");
  assert.equal(failed.state, "failed");
  assert.match(failed.error!, /gated/);
  assert.deepEqual(warnings, [`Import ${failed.id} (hf-repo) failed: ${failed.error}`]);
  assert.equal(failed.grade.value, "partial");
  await assert.rejects(
    h.engine.create("https://example.com/x"),
    /civitai\.com, civitai\.red or huggingface\.co/,
  );

  const interrupted = {
    id: importId(),
    createdAt: new Date().toISOString(),
    by: "",
    origin: "ui",
    input: { kind: "civitai-model", url: "https://civitai.com/models/1" },
    state: "resolving",
    resources: [],
    offers: [],
    grade: { value: "partial", reasons: [], missingFields: [] },
    results: { catalogueKeys: [] },
  };
  runtimeDatabase(h.dir)
    .prepare("INSERT INTO studio_library_imports (id, value) VALUES (?, ?)")
    .run(interrupted.id, JSON.stringify(interrupted));
  const restarted = createImportStore({ dataDir: h.dir, log: quiet });
  assert.equal(restarted.get(interrupted.id)!.state, "failed");
  assert.match(restarted.get(interrupted.id)!.error!, /restarted/);
  assert.equal(savedImports(h.dir)[interrupted.id].state, "failed", "and the row says so");
});

test("only the newest records are kept", (t) => {
  const dir = tempDir(t);
  const store = createImportStore({ dataDir: dir, limit: 3, log: quiet });
  const ids = [];
  for (let index = 0; index < 5; index += 1) {
    const id = importId(Date.now() + index);
    ids.push(id);
    store.put({
      id,
      createdAt: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(),
      input: { kind: "civitai-model" },
      state: "ready",
      resources: [],
      by: "",
      origin: "ui",
      offers: [],
      grade: { value: "partial", reasons: [], missingFields: [] },
      results: { catalogueKeys: [] },
    });
  }
  assert.deepEqual(
    store.list().map((record) => record.id),
    ids.slice(2).reverse(),
  );
  assert.deepEqual(Object.keys(savedImports(dir)).sort(), ids.slice(2).sort());
  assert.equal(store.get("../escape"), null);
  assert.throws(
    () => store.put({ id: "bad", state: "ready" } as Parameters<typeof store.put>[0]),
    /valid id/,
  );
});

test("a guessed Hugging Face folder can be changed before the file downloads", async (t) => {
  const h = harness(t);
  const hfRecord: Parameters<typeof h.store.put>[0] = {
    id: importId(),
    createdAt: new Date().toISOString(),
    by: "",
    origin: "ui",
    input: { kind: "hf-file", url: "https://huggingface.co/o/r/blob/main/m.gguf" },
    state: "needs-files",
    resources: [
      {
        role: "diffusion_model",
        name: "m.gguf",
        want: { file: "m.gguf", folder: "diffusion_models", sha256: "b".repeat(64), bytes: 1 },
        supported: true,
        spec: { ...spec("hf:o/r:x:m.gguf", "m.gguf"), folder: "diffusion_models" },
        folderGuessed: true,
        status: "missing",
      },
    ],
    offers: [],
    grade: { value: "partial", reasons: [], missingFields: [] },
    results: { catalogueKeys: [] },
  };
  h.store.put(hfRecord);
  const moved = await h.engine.setFolder(hfRecord.id, 0, "text_encoders");
  assert.deepEqual(
    [
      moved.resources[0].want.folder,
      moved.resources[0].spec!.folder,
      moved.resources[0].role,
      moved.resources[0].folderGuessed,
    ],
    ["text_encoders", "text_encoders", "text_encoder", false],
  );
  await assert.rejects(h.engine.setFolder(hfRecord.id, 0, "nowhere"), /supported model folder/);
});
