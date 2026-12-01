import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import express from "express";

import { createCatalogueStore } from "./catalogue.js";
import { createImportStore } from "./imports.js";
import {
  imageFromUpload,
  knownInstalled,
  libraryItems,
  matchImageResource,
  registerLibraryRoutes,
} from "./routes.js";

test("installed files join the catalogue, and catalogued files that are not installed still list", () => {
  const items = libraryItems({
    installed: { loras: ["style.safetensors"], vae: ["ae.safetensors"] },
    entries: {
      "loras/style.safetensors": {
        kind: "lora",
        title: "Style",
        version: "V2",
        origin: "import",
        source: { provider: "civitai", modelId: 9 },
        links: { civitaiCom: "https://civitai.com/models/9" },
        triggers: [],
        description: "x".repeat(900),
      },
      "loras/later.safetensors": { kind: "lora", title: "Later", origin: "seed" },
    },
    loraInfo: {
      "style.safetensors": {
        role: "effect",
        base: "Krea 2",
        families: ["krea2"],
        triggers: ["wtrclr"],
      },
    },
  });
  assert.deepEqual(
    items.map((item) => [item.key, item.installed]),
    [
      ["vae/ae.safetensors", true],
      ["loras/later.safetensors", false],
      ["loras/style.safetensors", true],
    ],
  );
  const style = items.find((item) => item.key === "loras/style.safetensors");
  assert.deepEqual(
    [
      style.title,
      style.role,
      style.baseModel,
      style.families,
      style.triggers,
      style.origin,
      style.source.provider,
    ],
    ["Style", "effect", "Krea 2", ["krea2"], ["wtrclr"], "import", "civitai"],
  );
  assert.equal(style.description.length, 600, "descriptions are cut short for the list");
});

test("an import from chat goes through the same pipeline, records chat as its origin and shows in the history; catalogue edits undo", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-library-chat-"));
  t.after(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const { model, versions } = JSON.parse(
    fs.readFileSync(new URL("../fixtures/civitai/model-versions.json", import.meta.url), "utf8"),
  );
  const json = async (pathname) =>
    pathname === "models/9"
      ? model
      : Object.values(versions).find((item) => item.id === Number(pathname.split("/")[1]));
  const catalogue = createCatalogueStore({ dataDir, log: {} });
  const app = express();
  app.use(express.json());
  // MCP's admin tools arrive with the administrator's MCP credential (multi-user-auth.js).
  app.use((req, _res, next) => {
    if (req.headers["x-test-chat"])
      req.studioAccount = { id: "admin-1", role: "administrator", credential: "mcp-admin" };
    next();
  });
  const forgotten = [];
  const started = [];
  let inventoryUnknown = false;
  const store = createImportStore({ dataDir, log: {} });
  registerLibraryRoutes(app, {
    presets: {},
    installed: async () => ({}),
    latestInstalled: async () => {
      if (inventoryUnknown) throw new Error("No installed-file inventory");
      return {
        files: { loras: ["parked-kept.safetensors", "uncatalogued.safetensors"] },
        current: false,
      };
    },
    loraInfo: async () => ({}),
    catalogue: () => catalogue,
    json,
    inspect: async () => ({ status: "missing" }),
    downloads: () => ({ active: null, queued: [], recent: [] }),
    startDownload: async (spec) => {
      started.push(spec);
      return { id: spec.id, status: "downloading" };
    },
    store,
    schedule: false,
    pictures: { file: () => "", save: async () => false, copy: async () => false },
    references: async ({ file }, { includePresets = true } = {}) =>
      file === "in-use.safetensors"
        ? ["the Fast profile"]
        : file === "saved-only.safetensors" && includePresets
          ? ["a saved preset"]
          : [],
    removeFile: async ({ file }) => {
      if (file === "failed.safetensors") throw new Error("Worker unavailable");
      if (file.startsWith("parked-")) return { removed: false, reachable: false };
      return { removed: true };
    },
    forget: (file) => forgotten.push(file),
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, route, body, chat = true) =>
    (
      await fetch(`${base}${route}`, {
        method,
        headers: { "content-type": "application/json", ...(chat ? { "x-test-chat": "1" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      })
    ).json();

  const { import: record } = await call("POST", "/api/library/imports", {
    url: "https://civitai.com/models/9?modelVersionId=20",
  });
  assert.deepEqual(
    [record.origin, record.by, record.state, record.grade.value],
    ["chat", "admin-1", "needs-files", "partial"],
  );
  assert.deepEqual(
    record.resources.map((resource) => [resource.want.file, resource.status]),
    [["watercolour-v2.safetensors", "missing"]],
  );
  assert.equal(
    catalogue.entry("loras/watercolour-v2.safetensors").origin,
    "chat",
    "its catalogue entry is from chat too",
  );
  const ui = await call(
    "POST",
    "/api/library/imports",
    { url: "https://civitai.com/models/9?modelVersionId=20" },
    false,
  );
  assert.equal(ui.import.origin, "ui");
  const key = "loras/watercolour-v2.safetensors";
  const listed = await call("GET", "/api/library/items");
  assert.equal(listed.items.find((item) => item.key === key).installable, true);
  const install = await call("POST", "/api/library/catalogue/install", { key });
  assert.equal(install.status, "downloading");
  assert.equal(started[0].file, "watercolour-v2.safetensors");
  assert.equal(started[0].sha256, catalogue.entry(key).sha256);
  const metadata = { hidden: true, tags: ["watercolour"], guidance: "Use a textured surface." };
  await call("PATCH", "/api/library/catalogue", { key, patch: metadata });
  const editedItem = (await call("GET", "/api/library/items")).items.find(
    (item) => item.key === key,
  );
  assert.deepEqual(
    { hidden: editedItem.hidden, tags: editedItem.tags, guidance: editedItem.guidance },
    metadata,
  );
  await call("PATCH", "/api/library/catalogue", { key, patch: { hidden: null } });
  const shown = (await call("GET", "/api/library/items")).items.find((item) => item.key === key);
  assert.equal(shown.hidden, undefined);
  assert.equal(
    (await call("POST", "/api/library/catalogue/install", { key: "loras/unknown.safetensors" })).ok,
    false,
  );
  const png = fs.readFileSync(new URL("../fixtures/images/a1111.png", import.meta.url));
  const picture = await call("POST", "/api/library/imports/image", {
    image: `data:image/png;base64,${png.toString("base64")}`,
    name: "fox.png",
  });
  assert.deepEqual(
    [picture.import.origin, picture.import.input.kind],
    ["chat", "image-file"],
    "an image from chat records chat too",
  );
  const history = (await call("GET", "/api/library/imports", undefined, false)).imports;
  assert.deepEqual(
    history.map((item) => item.origin).sort(),
    ["chat", "chat", "ui"],
    "all show in Library › Imports",
  );
  // Clear Stale removes failed records and the picture, whose files no provider gives; Remove takes one.
  store.put({ ...store.get(ui.import.id), state: "failed", error: "HTTP 451" });
  assert.deepEqual(
    [picture.import.audit, picture.import.stale, record.audit, record.stale],
    ["needs-files", true, "needs-files", false],
  );
  assert.deepEqual(await call("POST", "/api/library/imports/clear-stale"), {
    ok: true,
    cleared: 2,
  });
  assert.deepEqual(
    (await call("GET", "/api/library/imports")).imports.map((item) => item.id),
    [record.id],
  );
  assert.equal(createImportStore({ dataDir, log: {} }).get(ui.import.id), null);
  assert.equal((await call("DELETE", `/api/library/imports/${record.id}`)).ok, true);
  assert.equal((await call("GET", "/api/library/imports")).imports.length, 0);

  const edited = await call("PATCH", "/api/library/catalogue", {
    key: "loras/watercolour-v2.safetensors",
    patch: { title: "Watercolour FX", notes: "Soft edges." },
  });
  assert.equal(edited.ok, true, JSON.stringify(edited));
  assert.deepEqual([edited.entry.title, edited.entry.origin], ["Watercolour FX", "chat"]);
  assert.ok(Object.hasOwn(edited.previous, "title"), "the previous values come back");
  const refused = await call("PATCH", "/api/library/catalogue", {
    key: "loras/watercolour-v2.safetensors",
    patch: { bytes: 5 },
  });
  assert.equal(refused.ok, false, "an edit changes no provenance");
  const undone = await call("POST", "/api/library/catalogue/undo", {
    key: "loras/watercolour-v2.safetensors",
  });
  assert.notEqual(undone.entry.title, "Watercolour FX");

  // Removing takes the entry and its file; undo brings the entry back.
  const removed = await call("POST", "/api/library/catalogue/remove", {
    key: "loras/watercolour-v2.safetensors",
  });
  assert.deepEqual([removed.ok, removed.fileRemoved], [true, true], JSON.stringify(removed));
  assert.equal(catalogue.entry("loras/watercolour-v2.safetensors"), null);
  assert.deepEqual(
    forgotten,
    ["watercolour-v2.safetensors"],
    "successful removal clears account LoRA state",
  );
  await call("POST", "/api/library/catalogue/undo", { key: "loras/watercolour-v2.safetensors" });
  assert.ok(catalogue.entry("loras/watercolour-v2.safetensors"));
  catalogue.edit("loras/in-use.safetensors", { title: "In Use" });
  const kept = await call("POST", "/api/library/catalogue/remove", {
    key: "loras/in-use.safetensors",
  });
  assert.deepEqual([kept.ok, kept.users], [false, ["the Fast profile"]], "a used entry stays");
  catalogue.edit("loras/failed.safetensors", { title: "Failed Removal" });
  const failed = await call("POST", "/api/library/catalogue/remove", {
    key: "loras/failed.safetensors",
  });
  assert.equal(failed.ok, false);
  assert.deepEqual(
    forgotten,
    ["watercolour-v2.safetensors"],
    "refused and failed removals preserve account presets and stacks",
  );
  assert.ok(catalogue.entry("loras/failed.safetensors"));
  catalogue.edit("loras/saved-only.safetensors", { title: "Saved Only" });
  const savedOnly = await call("POST", "/api/library/catalogue/remove", {
    key: "loras/saved-only.safetensors",
  });
  assert.equal(savedOnly.ok, true, "saved presets may be cleaned up once file removal succeeds");
  assert.deepEqual(forgotten, ["watercolour-v2.safetensors", "saved-only.safetensors"]);

  // When ComfyUI cannot confirm removal, preserve account LoRA state.
  catalogue.edit("loras/parked-kept.safetensors", { title: "Parked Kept" });
  catalogue.edit("loras/parked-gone.safetensors", { title: "Parked Gone" });
  const parkedKept = await call("POST", "/api/library/catalogue/remove", {
    key: "loras/parked-kept.safetensors",
  });
  const parkedGone = await call("POST", "/api/library/catalogue/remove", {
    key: "loras/parked-gone.safetensors",
  });
  assert.deepEqual(
    [parkedKept.ok, parkedKept.fileRemoved, /isn't running/.test(parkedKept.note)],
    [true, false, true],
  );
  assert.deepEqual(
    [parkedGone.ok, parkedGone.fileRemoved, /could not be checked/.test(parkedGone.note)],
    [true, false, true],
  );
  assert.equal(catalogue.entry("loras/parked-kept.safetensors"), null);
  assert.equal(catalogue.entry("loras/parked-gone.safetensors"), null);
  assert.equal(forgotten.includes("parked-gone.safetensors"), false);
  inventoryUnknown = true;
  catalogue.edit("loras/parked-unchecked.safetensors", { title: "Parked Unchecked" });
  const unchecked = await call("POST", "/api/library/catalogue/remove", {
    key: "loras/parked-unchecked.safetensors",
  });
  assert.equal(unchecked.ok, true);
  assert.match(unchecked.note, /could not be checked/);
  assert.equal(forgotten.includes("parked-unchecked.safetensors"), false);

  inventoryUnknown = false;
  const uncataloguedKey = "loras/uncatalogued.safetensors";
  const uncatalogued = await call("POST", "/api/library/catalogue/remove", {
    key: uncataloguedKey,
  });
  assert.deepEqual(uncatalogued, { ok: true, key: uncataloguedKey, fileRemoved: true });
  assert.equal(catalogue.entry(uncataloguedKey), null);
  assert.ok(forgotten.includes("uncatalogued.safetensors"));
  const absent = await call("POST", "/api/library/catalogue/remove", {
    key: "loras/absent.safetensors",
  });
  assert.equal(absent.ok, false);
  assert.equal(forgotten.includes("absent.safetensors"), false);
});

test("dropped images arrive as data URLs, PNG, WebP or JPEG only", () => {
  assert.deepEqual(
    imageFromUpload(`data:image/png;base64,${Buffer.from("png bytes").toString("base64")}`),
    Buffer.from("png bytes"),
  );
  assert.throws(() => imageFromUpload("data:image/gif;base64,R0lGOD"), /PNG, WebP or JPEG/);
  assert.throws(() => imageFromUpload("https://example.com/a.png"), /PNG, WebP or JPEG/);
});

test("a recorded file matches its catalogue checksum first, then the exact name, Civitai, then the stem", async () => {
  const entries = {
    "loras/style-v2.safetensors": {
      title: "Style",
      version: "V2",
      sha256: `abcdef0123${"0".repeat(54)}`,
      links: { civitaiCom: "https://civitai.com/models/9" },
      source: { provider: "civitai", modelId: 9 },
    },
  };
  const installed = {
    loras: ["style-v2.safetensors", "grain.safetensors"],
    checkpoints: ["base.safetensors"],
  };
  const calls = [];
  const json = async (url) => {
    calls.push(url);
    throw new Error("offline");
  };
  const byHash = await matchImageResource(
    { role: "lora", folder: "loras", name: "renamed", hash: "abcdef0123" },
    { installed, entries, json },
  );
  assert.deepEqual(
    [byHash.name, byHash.want.file, byHash.matchedBy, byHash.want.source.url],
    ["Style", "style-v2.safetensors", "hash", "https://civitai.com/models/9"],
  );
  const byName = await matchImageResource(
    { role: "checkpoint", folder: "checkpoints", file: "base.safetensors" },
    { installed, entries, json },
  );
  assert.deepEqual(
    [byName.want.file, byName.matchedBy, byName.nameOnly],
    ["base.safetensors", "name", true],
  );
  const byStem = await matchImageResource(
    { role: "lora", folder: "loras", name: "Grain", hash: "9999999999" },
    { installed, entries, json },
  );
  assert.deepEqual(
    [byStem.want.file, byStem.matchedBy, calls],
    ["grain.safetensors", "name", ["model-versions/by-hash/9999999999"]],
    "Civitai is asked before a name-only match",
  );
  const none = await matchImageResource(
    { role: "vae", folder: "vae", name: "mystery-vae" },
    { installed, entries, json },
  );
  assert.deepEqual([none.unsourced, none.want.folder, none.want.file], [true, "vae", ""]);
});

test("a wanted file needs its own folder and filename in the last installed inventory", () => {
  const installed = { loras: ["renamed.safetensors", "other.safetensors"] };
  const entries = {
    "loras/renamed.safetensors": { sha256: "aa" },
    "loras/other.safetensors": { sha256: "bb" },
  };
  const status = (want) => knownInstalled(want, { installed, entries }).status;
  assert.equal(status({ folder: "loras", file: "original.safetensors", sha256: "aa" }), "missing");
  assert.equal(status({ folder: "loras", file: "renamed.safetensors", sha256: "aa" }), "installed");
  assert.equal(status({ folder: "loras", file: "other.safetensors", sha256: "cc" }), "conflict");
  assert.equal(status({ folder: "loras", file: "missing.safetensors", sha256: "cc" }), "missing");
  assert.equal(status({ folder: "loras", file: "other.safetensors", sha256: "" }), "installed");
});

test("uncatalogued model files take their family from the profiles naming them, else their name", () => {
  const items = libraryItems({
    installed: {
      diffusion_models: [
        "fibo2_dev.safetensors",
        "z_image_turbo.safetensors",
        "mystery.safetensors",
      ],
      checkpoints: ["dreamshaper_xl.safetensors"],
      vae: ["flux2-vae.safetensors", "spare-vae.safetensors"],
      loras: ["unknown.safetensors"],
    },
    entries: { "diffusion_models/z_image_turbo.safetensors": { families: ["custom"] } },
    profiles: [
      {
        family: "fibo2",
        text: '{"unet_name":"fibo2_dev.safetensors","vae_name":"flux2-vae.safetensors"}',
      },
      { family: "flux2_klein_9b", text: '{"vae_name":"flux2-vae.safetensors"}' },
    ],
  });
  const families = Object.fromEntries(items.map((item) => [item.key, item.families]));
  assert.deepEqual(families["diffusion_models/fibo2_dev.safetensors"], ["fibo2"]);
  assert.deepEqual(families["vae/flux2-vae.safetensors"], ["fibo2", "flux2_klein_9b"]);
  assert.deepEqual(
    families["diffusion_models/z_image_turbo.safetensors"],
    ["custom"],
    "the catalogue wins",
  );
  assert.deepEqual(families["checkpoints/dreamshaper_xl.safetensors"], ["sdxl"]);
  assert.equal(families["diffusion_models/mystery.safetensors"], undefined);
  assert.equal(
    families["vae/spare-vae.safetensors"],
    undefined,
    "a name never guesses a component",
  );
  assert.equal(families["loras/unknown.safetensors"], undefined, "LoRAs keep their own metadata");
});
