import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";

import type { CivitaiVersion } from "../civitai/import.ts";
import { temporaryFolder } from "../fixtures/temporary.ts";
import { closeRuntimeDatabase, readRuntimeDocument } from "../persistence/runtime.ts";
import type { CivitaiModel } from "./sources.ts";

process.env.STUDIO_DATA_DIR = temporaryFolder("studio-updates-runtime-");
const { withCatalogueSources } = await import("../model/catalogue-downloads.ts");
const { modelFiles } = await import("../upscale/weights.ts");
const { civitaiAvailability } = await import("./availability.ts");
const { createCatalogueStore } = await import("./catalogue.ts");
const { civitaiUpdate, createUpdateChecker, hfUpdate, publicUpdate } = await import("./updates.ts");

type CheckerOptions = Parameters<typeof createUpdateChecker>[0];
type CopyCheck =
  Awaited<ReturnType<NonNullable<CheckerOptions["verifyCopies"]>>> extends Map<string, infer Copy>
    ? Copy
    : never;

const { model } = JSON.parse(
  fs.readFileSync(new URL("../fixtures/civitai/model-offers.json", import.meta.url), "utf8"),
) as { model: CivitaiModel & { modelVersions: CivitaiVersion[] } };
const familiesOf = (base: string) =>
  /flux/i.test(base) ? ["flux1"] : /sdxl/i.test(base) ? ["sdxl"] : [];
const now = Date.parse("2026-10-21T00:00:00Z");
const quiet = { info: () => "", warn: () => "" };
const sha = (digit: string) => digit.repeat(64);

test("a newer free version of the same family is an update; a paid newest one suggests the free one", () => {
  const fromV1 = civitaiUpdate(
    {
      file: "nightfall.safetensors",
      baseModel: "Flux.1 D",
      source: { provider: "civitai", modelId: 70, versionId: 701 },
    },
    model,
    { familiesOf, now },
  );
  assert.equal(fromV1.state, "available");
  assert.deepEqual(
    [fromV1.latest!.name, fromV1.latest!.unavailable!.reason, fromV1.latest!.spec],
    ["v4 Early", "paid", undefined],
    "paid files are never downloaded",
  );
  assert.deepEqual(
    [
      fromV1.freeAlternative!.name,
      fromV1.freeAlternative!.file,
      fromV1.freeAlternative!.spec!.sha256,
    ],
    ["v3", "nightfall-v3-fp8.safetensors", sha("3")],
    "the SDXL v2 is another family",
  );
  assert.equal(fromV1.note, "v4 Early is paid; v3 is free.");
  const fromV3 = civitaiUpdate(
    {
      file: "nightfall.safetensors",
      baseModel: "Flux.1 D",
      source: { provider: "civitai", modelId: 70, versionId: 703 },
    },
    model,
    { familiesOf, now },
  );
  assert.deepEqual([fromV3.state, fromV3.freeAlternative], ["available", undefined]);
  const free = { ...model, modelVersions: model.modelVersions.slice(1) };
  assert.deepEqual(
    civitaiUpdate(
      { file: "nightfall.safetensors", baseModel: "Flux.1 D", source: { versionId: 703 } },
      free,
      { familiesOf, now },
    ),
    { state: "current", note: "" },
  );
  assert.equal(
    civitaiUpdate({ file: "nightfall.safetensors", source: { versionId: 999 } }, model, {
      familiesOf,
      now,
    }).state,
    "error",
  );
  assert.equal("spec" in publicUpdate(fromV1)!.freeAlternative!, false, "specs stay on the server");
  assert.equal(
    (publicUpdate(fromV1)!.freeAlternative as { downloadable: boolean }).downloadable,
    true,
  );
});

test("other precisions of a release are variants; a newer release offers the installed precision", () => {
  const file = (id: number, fp: string, digit: string) => ({
    id,
    name: `FixtureModel_${id}_${fp}.safetensors`,
    type: "Diffusion Model",
    primary: true,
    sizeKB: 1,
    metadata: { format: "SafeTensor", fp },
    hashes: { SHA256: sha(digit) },
  });
  const version = (
    id: number,
    name: string,
    publishedAt: string,
    files: ReturnType<typeof file>[],
    extra = {},
  ) => ({
    id,
    name,
    baseModel: "Krea 2",
    publishedAt,
    availability: "Public",
    status: "Published",
    files,
    ...extra,
  });
  const v6Int8 = version(64, "V6 INT8", "2026-10-31T00:00:00Z", [file(640, "int8", "6")]);
  // Published later, and in early access: Civitai reports it only as earlyAccessDeadline and paidAccess.
  const v6Bf16 = version(65, "V6 BF16", "2026-11-12T00:00:00Z", [file(650, "bf16", "7")], {
    earlyAccessDeadline: "2026-11-15T00:00:00Z",
    paidAccess: { permanent: false, endsAt: "2026-11-15T00:00:00Z" },
  });
  const v7Fp8 = version(71, "V7 FP8", "2026-11-20T00:00:00Z", [file(710, "fp8", "8")]);
  const v7Int8 = version(72, "V7 INT8", "2026-11-18T00:00:00Z", [file(720, "int8", "9")]);
  const entry = {
    file: v6Int8.files[0].name,
    sha256: sha("6"),
    source: { provider: "civitai", modelId: 9, versionId: 64 },
  };
  const check = (...modelVersions: CivitaiVersion[]) =>
    civitaiUpdate(
      entry,
      { id: 9, name: "FixtureModel", type: "Checkpoint", modelVersions },
      {
        now: Date.parse("2026-11-13T00:00:00Z"),
      },
    );
  assert.deepEqual(check(v6Bf16, v6Int8), { state: "current", note: "" });
  const access = civitaiAvailability(v6Bf16, v6Bf16.files[0], { now });
  assert.ok(!access.available);
  assert.equal(access.reason, "early-access");
  const matched = check(v7Fp8, v7Int8, v6Bf16, v6Int8);
  assert.deepEqual(
    [matched.state, matched.latest!.name, matched.latest!.file, matched.note],
    ["available", "V7 INT8", "FixtureModel_720_int8.safetensors", "V7 INT8 is newer than V6 INT8."],
  );
  const other = check(v7Fp8, v6Bf16, v6Int8);
  assert.deepEqual(
    [other.state, other.latest!.unavailable!.reason, other.note],
    ["available", "precision", "V7 FP8 is newer than V6 INT8 but comes only in FP8."],
  );
  assert.equal(
    (publicUpdate(other)!.latest as { downloadable: boolean }).downloadable,
    false,
    "never swaps precision itself",
  );
});

test("a Hugging Face file with a new checksum on main is an update under its own name", () => {
  const entry = {
    file: "style.safetensors",
    sha256: sha("a"),
    source: { provider: "hf", repo: "org/flux", path: "loras/style.safetensors" },
  };
  const metadata = (digit: string): NonNullable<Parameters<typeof hfUpdate>[1]> => ({
    sha: "b".repeat(40),
    siblings: [{ rfilename: "loras/style.safetensors", lfs: { sha256: sha(digit), size: 5 } }],
  });
  assert.deepEqual(hfUpdate(entry, metadata("a")), { state: "current", note: "" });
  const update = hfUpdate(entry, metadata("c"));
  assert.equal(update.state, "available");
  assert.deepEqual(
    [update.latest!.file, update.latest!.spec!.sha256, update.latest!.spec!.url],
    [
      "style-bbbbbbb.safetensors",
      sha("c"),
      `https://huggingface.co/org/flux/resolve/${"b".repeat(40)}/loras/style.safetensors`,
    ],
  );
  assert.equal(hfUpdate(entry, { sha: "b".repeat(40), siblings: [] }).state, "error");
  const variant = metadata("a");
  variant.siblings!.push({ rfilename: "loras/style-fp8.safetensors", lfs: { sha256: sha("d") } });
  assert.equal(hfUpdate(entry, variant).state, "current", "another precision in the repo");
});

test("an installed catalogue download is checked at its pinned commit and updates under its own name", () => {
  const key = "text_encoders/pony-v7-pile-t5xl.fp16.safetensors";
  const entry = withCatalogueSources({ [key]: { file: "pony-v7-pile-t5xl.fp16.safetensors" } })[
    key
  ];
  assert.equal(entry.source!.repo, "purplesmartai/pony-v7-base");
  assert.match(entry.source!.revision as string, /^[a-f0-9]{40}$/);
  const moved = {
    sha: "d".repeat(40),
    siblings: [{ rfilename: entry.source!.path as string, lfs: { sha256: sha("e"), size: 9 } }],
  };
  assert.equal(hfUpdate(entry, moved).latest!.file, "pony-v7-pile-t5xl.fp16-ddddddd.safetensors");
  // A file of the same name from another source keeps its own entry.
  const other = { file: "pony-v7-pile-t5xl.fp16.safetensors", sha256: sha("f") };
  assert.equal(withCatalogueSources({ [key]: other })[key], other);
});

test("the SeedVR2 weights and the face detector are checked at their Hugging Face sources", () => {
  const mixed = "SEEDVR2/seedvr2_ema_7b_fp8_e4m3fn_mixed_block35_fp16.safetensors";
  const detector = "ultralytics_bbox/face_yolov8m.pt";
  const entries = withCatalogueSources({});
  assert.deepEqual(entries[mixed].source, {
    provider: "hf",
    repo: "AInVFX/SeedVR2_comfyUI",
    path: "seedvr2_ema_7b_fp8_e4m3fn_mixed_block35_fp16.safetensors",
  });
  assert.equal(
    entries[mixed].sha256,
    modelFiles[path.posix.basename(mixed) as keyof typeof modelFiles].sha256,
  );
  assert.deepEqual(
    [entries[detector].source!.repo, entries[detector].source!.path],
    ["Bingsu/adetailer", "face_yolov8m.pt"],
  );
});

function harness(
  t: TestContext,
  {
    references = async () => [],
    repoint,
    sourceModel = model,
    verifyCopies,
    folder = "checkpoints",
  }: Pick<CheckerOptions, "references" | "repoint" | "verifyCopies"> & {
    sourceModel?: CivitaiModel;
    folder?: string;
  } = {},
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-updates-"));
  t.after(() => {
    closeRuntimeDatabase(dir);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const catalogue = createCatalogueStore({
    dataDir: dir,
    familiesFromMetadata: ({ base_model: base }) => familiesOf(String(base)),
    log: quiet,
  });
  catalogue.edit(
    `${folder}/nightfall-v1-fp8.safetensors`,
    {
      title: "Nightfall Diffusion",
      version: "v1",
      baseModel: "Flux.1 D",
      uncensored: false,
      sha256: sha("1"),
      source: { provider: "civitai", modelId: 70, versionId: 701 },
    },
    { by: "admin", origin: "import", provenance: true },
  );
  const installed = new Set([`${folder}/nightfall-v1-fp8.safetensors`]);
  const files = new Map([["nightfall-v1-fp8.safetensors", sha("1")]]);
  const state: Required<ReturnType<NonNullable<CheckerOptions["downloads"]>>> = {
    active: null,
    queued: [],
    recent: [],
  };
  const started: Parameters<CheckerOptions["startDownload"]>[0][] = [];
  const removed: Parameters<CheckerOptions["removeFile"]>[0][] = [];
  const requests: string[] = [];
  const options: CheckerOptions = {
    dataDir: dir,
    catalogue,
    hfMetadata: async () => {
      throw new Error("Expected Civitai metadata.");
    },
    installed: async () => installed,
    verifyCopies:
      verifyCopies ||
      (async (keys) =>
        new Map(
          [...keys].map((key) => [
            key,
            { status: "verified", sha256: files.get(key.slice(key.indexOf("/") + 1)) },
          ]),
        )),
    familiesOf,
    repoint,
    references,
    now: () => now,
    log: quiet,
    json: async (url) => {
      requests.push(url);
      return structuredClone(sourceModel);
    },
    startDownload: async (spec) => {
      started.push(spec);
      state.queued.push({ id: spec.id, status: "queued" });
      return { id: spec.id };
    },
    downloads: () => state,
    inspect: async (want) =>
      files.get(want.file) === want.sha256 ? { status: "installed" } : { status: "missing" },
    removeFile: async (want) => {
      removed.push(want);
      files.delete(want.file);
      installed.delete(`${want.folder}/${want.file}`);
      return undefined;
    },
  };
  const checker = createUpdateChecker(options);
  return { dir, options, catalogue, checker, installed, files, state, started, removed, requests };
}

test("Check Updates marks Update Available, and nothing downloads on its own", async (t) => {
  const h = harness(t);
  const summary = await h.checker.check();
  assert.deepEqual(h.requests, ["models/70"]);
  assert.equal(summary.available, 1);
  assert.equal(summary.byEntry["checkpoints/nightfall-v1-fp8.safetensors"]!.state, "available");
  assert.equal(h.started.length, 0, "never downloads automatically");
  assert.ok(readRuntimeDocument(h.dir, "library-updates"));
  await assert.rejects(
    h.checker.apply("checkpoints/nightfall-v1-fp8.safetensors"),
    /Downloads cost 800 Buzz/,
    "the paid newest version is refused",
  );
  // A restart reads the state back.
  const again = createUpdateChecker({
    ...h.options,
  });
  assert.equal((await again.summary()).available, 1);
  // A check that can't reach the provider no longer reports the update.
  const refused = createUpdateChecker({
    ...h.options,
    json: async () => {
      throw new Error("Civitai requires a token or access to this resource.");
    },
  });
  const failed = await refused.check();
  assert.equal(failed.available, 0);
  assert.equal(
    failed.byEntry["checkpoints/nightfall-v1-fp8.safetensors"]!.note,
    "The check failed: Civitai requires a token or access to this resource.",
  );
});

test("an update that verifies moves the catalogue and removes the old file when nothing uses it", async (t) => {
  const h = harness(t);
  h.catalogue.edit("checkpoints/nightfall-v1-fp8.safetensors", { modelType: "finetune" });
  await h.checker.check();
  const applied = await h.checker.apply("checkpoints/nightfall-v1-fp8.safetensors", {
    alternative: true,
    by: "admin-1",
  });
  assert.deepEqual(
    [applied.state, applied.to.file, h.started[0].folder],
    ["downloading", "nightfall-v3-fp8.safetensors", "checkpoints"],
  );
  // Still downloading: nothing moves.
  await h.checker.settle();
  assert.equal(h.removed.length, 0);
  // It lands and verifies.
  h.state.queued = [];
  h.state.recent = [{ id: applied.downloadId, status: "done" }];
  h.files.set("nightfall-v3-fp8.safetensors", sha("3"));
  h.installed.add("checkpoints/nightfall-v3-fp8.safetensors");
  const summary = await h.checker.settle();
  const done = summary.applied["checkpoints/nightfall-v1-fp8.safetensors"];
  assert.deepEqual(
    [done.state, done.note, done.newKey],
    [
      "removed",
      "Updated to v3. The old file was removed.",
      "checkpoints/nightfall-v3-fp8.safetensors",
    ],
  );
  assert.deepEqual(h.removed, [
    { folder: "checkpoints", file: "nightfall-v1-fp8.safetensors", sha256: sha("1") },
  ]);
  const entry = h.catalogue.entry("checkpoints/nightfall-v3-fp8.safetensors");
  assert.deepEqual(
    [entry.title, entry.version, entry.sha256, entry.source],
    ["Nightfall Diffusion", "v3", sha("3"), { provider: "civitai", modelId: 70, versionId: 703 }],
  );
  assert.equal(entry.links!.civitaiCom, "https://civitai.com/models/70?modelVersionId=703");
  assert.equal(entry.modelType, "finetune");
  assert.equal(
    h.catalogue.entry("checkpoints/nightfall-v1-fp8.safetensors").note,
    "Replaced by nightfall-v3-fp8.safetensors.",
  );
  assert.equal(summary.available, 0);

  const oldKey = "checkpoints/nightfall-v1-fp8.safetensors";
  h.installed.add(oldKey);
  h.files.set("nightfall-v1-fp8.safetensors", sha("1"));
  const restored = (await h.checker.check()).applied[oldKey];
  assert.deepEqual(
    [restored.state, restored.note],
    ["kept", "Updated to v3. The earlier file is installed."],
  );
  const saved = readRuntimeDocument(h.dir, "library-updates") as {
    applied: Record<string, { state: string }>;
  };
  assert.equal(saved.applied[oldKey].state, "removed");
});

test("a verified LoRA update keeps its catalogue classification and visibility", async (t) => {
  const h = harness(t, { folder: "loras", sourceModel: { ...model, type: "LORA" } });
  const original = "loras/nightfall-v1-fp8.safetensors";
  const successor = "loras/nightfall-v3-fp8.safetensors";
  const classification = {
    type: "slider",
    families: ["flux1", "flux2_dev"],
    guidance: "Use a low strength.",
    hidden: true,
  };
  h.catalogue.edit(original, classification);
  await h.checker.check();
  const applied = await h.checker.apply(original, { alternative: true });
  h.state.queued = [];
  h.state.recent = [{ id: applied.downloadId, status: "done" }];
  h.files.set(applied.to.file, applied.to.sha256);
  h.installed.add(successor);
  const result = await h.checker.settle();
  assert.equal(result.applied[original].newKey, successor);
  const entry = h.catalogue.entry(successor);
  for (const [key, value] of Object.entries(classification))
    assert.deepEqual(entry[key as keyof typeof entry], value);
});

test("only a verified replacement is excluded from offers and downloads", async (t) => {
  let copy: CopyCheck = { status: "unavailable" };
  const h = harness(t, {
    sourceModel: { ...model, modelVersions: model.modelVersions.slice(1) },
    verifyCopies: async (keys) => new Map([...keys].map((key) => [key, copy])),
  });
  const oldKey = "checkpoints/nightfall-v1-fp8.safetensors";
  const newKey = "checkpoints/nightfall-v3-renamed.safetensors";
  assert.equal((await h.checker.check()).available, 1);
  h.installed.add(newKey);
  const provenance = { by: "admin", origin: "import", provenance: true };
  h.catalogue.edit(newKey, { sha256: sha("f") }, provenance);
  assert.equal((await h.checker.summary()).available, 1);

  h.catalogue.edit(newKey, { sha256: sha("3") }, provenance);
  copy = { status: "checking" };
  assert.equal((await h.checker.summary()).byEntry[oldKey]!.checkingCopy, true);
  assert.deepEqual(await h.checker.applyAll(), { started: 0, failed: [] });
  await assert.rejects(h.checker.apply(oldKey), /checking the installed copy/);

  copy = { status: "unavailable" };
  const unverified = await h.checker.summary();
  assert.equal(unverified.available, 1);
  assert.match(unverified.byEntry[oldKey]!.note, /couldn't be verified/);

  // The installed filename and recorded provenance agree, but the physical checksum differs.
  copy = { status: "verified", sha256: sha("f") };
  const conflict = await h.checker.summary();
  assert.equal(conflict.available, 1);
  assert.match(conflict.byEntry[oldKey]!.note, /doesn't match the provider's checksum/);
  assert.equal((conflict.byEntry[oldKey]!.latest as { downloadable: boolean }).downloadable, true);

  copy = { status: "verified", sha256: sha("3") };
  const installed = await h.checker.summary();
  assert.equal(installed.available, 0);
  assert.equal(installed.byEntry[oldKey]!.state, "current");
  assert.deepEqual(await h.checker.applyAll(), { started: 0, failed: [] });
  await assert.rejects(h.checker.apply(oldKey), /No update is available/);
  assert.deepEqual(h.started, []);

  h.installed.delete(newKey);
  assert.equal((await h.checker.summary()).available, 1);
});

test("an update with the same provider filename stages the new file beside the old one", async (t) => {
  const sourceModel = structuredClone(model);
  sourceModel.modelVersions.find((version) => version.id === 703)!.files![0].name =
    "nightfall-v1-fp8.safetensors";
  const h = harness(t, { sourceModel });
  await h.checker.check();
  const applied = await h.checker.apply("checkpoints/nightfall-v1-fp8.safetensors", {
    alternative: true,
  });
  assert.equal(applied.to.file, "nightfall-v1-fp8-33333333.safetensors");
  assert.equal(h.started[0].file, applied.to.file);
  assert.equal(h.files.get(applied.from.file), sha("1"));
});

test("the old file stays while something still references it, and says what", async (t) => {
  const h = harness(t, {
    references: async ({ file }) =>
      file === "nightfall-v1-fp8.safetensors" ? ["the Nightfall profile"] : [],
  });
  await h.checker.check();
  const applied = await h.checker.apply("checkpoints/nightfall-v1-fp8.safetensors", {
    alternative: true,
  });
  h.state.queued = [];
  h.files.set("nightfall-v3-fp8.safetensors", sha("3"));
  h.installed.add("checkpoints/nightfall-v3-fp8.safetensors");
  const done = (await h.checker.settle()).applied["checkpoints/nightfall-v1-fp8.safetensors"];
  assert.deepEqual(
    [done.state, done.note],
    ["kept", "The old file stays: the Nightfall profile still uses it."],
  );
  assert.equal(h.removed.length, 0);
  assert.ok(h.files.has("nightfall-v1-fp8.safetensors"));
  assert.equal(applied.to.file, "nightfall-v3-fp8.safetensors");
  const offer = (await h.checker.check()).byEntry["checkpoints/nightfall-v1-fp8.safetensors"];
  assert.equal(offer!.latest!.name, "v4 Early");
  assert.equal(offer!.freeAlternative, undefined);
  assert.deepEqual(await h.checker.applyAll(), { started: 0, failed: [] });
});

test("the profiles naming the old file move to the new one, so it can be removed", async (t) => {
  const named = new Set(["nightfall-v1-fp8.safetensors"]);
  const moves: [string, string][] = [];
  const h = harness(t, {
    repoint: async (from, to) => {
      moves.push([from.file, to.file]);
      named.delete(from.file);
      return ["Nightfall"];
    },
    references: async ({ file }) => (named.has(file) ? ["the Nightfall profile"] : []),
  });
  await h.checker.check();
  await h.checker.apply("checkpoints/nightfall-v1-fp8.safetensors", { alternative: true });
  h.state.queued = [];
  h.files.set("nightfall-v3-fp8.safetensors", sha("3"));
  const done = (await h.checker.settle()).applied["checkpoints/nightfall-v1-fp8.safetensors"];
  assert.deepEqual(moves, [["nightfall-v1-fp8.safetensors", "nightfall-v3-fp8.safetensors"]]);
  assert.deepEqual(
    [done.state, done.note],
    ["removed", "Updated to v3. Moved the Nightfall profile to it. The old file was removed."],
  );
});

test("the catalogue can list files while an update is finalising", async (t) => {
  const repointing = Promise.withResolvers<void>();
  const finishRepointing = Promise.withResolvers<void>();
  const h = harness(t, {
    repoint: async () => {
      repointing.resolve();
      await finishRepointing.promise;
      return [];
    },
  });
  const key = "checkpoints/nightfall-v1-fp8.safetensors";
  await h.checker.check();
  const applied = await h.checker.apply(key, { alternative: true });
  h.state.queued = [];
  h.state.recent = [{ id: applied.downloadId, status: "done" }];
  h.files.set(applied.to.file, applied.to.sha256);
  h.installed.add(`checkpoints/${applied.to.file}`);

  const listing = h.checker.settle(h.installed, { waitForDownloads: false });
  try {
    await repointing.promise;
    const response = await Promise.race([
      listing,
      new Promise<void>((resolve) => setImmediate(resolve)),
    ]);
    assert.equal(response?.applied[key]?.state, "downloading");
    assert.equal(h.removed.length, 0);
  } finally {
    finishRepointing.resolve();
    await listing;
  }
  assert.equal((await h.checker.settle(h.installed)).applied[key].state, "removed");
  assert.equal(h.removed.length, 1);
});

test("a failed download or a checksum mismatch never touches the old file", async (t) => {
  const h = harness(t);
  await h.checker.check();
  const applied = await h.checker.apply("checkpoints/nightfall-v1-fp8.safetensors", {
    alternative: true,
  });
  h.state.queued = [];
  h.state.recent = [{ id: applied.downloadId, status: "failed", error: "Network lost." }];
  const failed = (await h.checker.settle()).applied["checkpoints/nightfall-v1-fp8.safetensors"];
  assert.deepEqual([failed.state, failed.note], ["failed", "Network lost."]);
  assert.equal(h.removed.length, 0);
  assert.equal(
    (await h.checker.summary()).byEntry["checkpoints/nightfall-v1-fp8.safetensors"]!.state,
    "available",
    "the update can be tried again",
  );
});

test("Update All downloads each free update once, the free version where the newest is paid", async (t) => {
  const h = harness(t);
  await h.checker.check();
  assert.deepEqual(await h.checker.applyAll({ by: "admin" }), { started: 1, failed: [] });
  assert.deepEqual(
    h.started.map((spec) => spec.file),
    ["nightfall-v3-fp8.safetensors"],
  );
  assert.deepEqual(await h.checker.applyAll(), { started: 0, failed: [] }, "already under way");
});
