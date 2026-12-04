import assert from "node:assert/strict";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";

import express from "express";

import type { PromptInstruction } from "../../shared/library.ts";
import { promptVariables } from "../../shared/prompt-variables.ts";
import type { RouteAccount } from "../domain/direct-route.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-profile-routes-"));
process.env.STUDIO_DATA_DIR = dir;
process.env.STUDIO_WORKERS = JSON.stringify([
  {
    id: "primary",
    url: "http://127.0.0.1:9",
    capabilities: ["image", "video", "upscale", "models"],
  },
]);
const { userWorkflowsDir } = await import("../generation/custom-workflows.ts");
const { profileStore, guideStore, createProfileStore } = await import("./store.ts");
const editor = await import("./editor.ts");
const { registerProfileRoutes } = await import("./routes.ts");
const { createPromptInstructionStore, promptInstruction } =
  await import("../prompting/prompt-instructions.ts");
const { promptStyleStore } = await import("../prompting/prompt-styles.ts");
const { buildExport } = await import("./export.ts");
const { mcpAdminRouteAllowed } = await import("../account/multi-user-auth.ts");
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

const profile = (name: string, extra = {}) =>
  `${JSON.stringify(
    {
      studio: {
        id: "krea-test",
        name,
        kind: "image",
        family: "krea2",
        controls: { prompt: { node: "2", input: "text" } },
        ...extra,
      },
      graph: {
        1: { class_type: "UNETLoader", inputs: { unet_name: "model.safetensors" } },
        2: { class_type: "CLIPTextEncode", inputs: { text: "" } },
      },
    },
    null,
    2,
  )}\n`;

/** The stored (uncompressed) entries of a zip, by name. */
function unzip(buffer: Buffer) {
  const files: Record<string, string> = {};
  let at = 0;
  while (buffer.readUInt32LE(at) === 0x04034b50) {
    const size = buffer.readUInt32LE(at + 18);
    const nameLength = buffer.readUInt16LE(at + 26);
    const extra = buffer.readUInt16LE(at + 28);
    const name = buffer.subarray(at + 30, at + 30 + nameLength).toString("utf8");
    const start = at + 30 + nameLength + extra;
    files[name] = buffer.subarray(start, start + size).toString("utf8");
    at = start + size;
  }
  return files;
}

type Guide = ReturnType<ReturnType<typeof guideStore>["pack"]>;
type Version = ReturnType<ReturnType<typeof profileStore>["versions"]>[number] & {
  text: string;
  pack: Guide["pack"];
  bindings: ReturnType<ReturnType<typeof guideStore>["bindings"]>["bindings"];
};
type ApiBody = {
  at: string;
  bindings: Version["bindings"];
  count: number;
  error: string;
  examples: Record<string, string>;
  hash: string;
  instructions: PromptInstruction[];
  isDefault: boolean;
  meta: NonNullable<Guide["meta"]>;
  own: unknown;
  pack: Guide["pack"];
  packId: string;
  packs: { packId: string; name: string; version: number }[];
  source: string;
  text: string;
  version: Version;
  versions: Version[];
};

async function serve(t: TestContext) {
  const app = express();
  app.use(express.json());
  const changed: string[] = [];
  registerProfileRoutes(app, {
    profiles: () => profileStore(),
    guides: () => guideStore(),
    promptStyles: promptStyleStore,
    onSaved: (id) => changed.push(id),
    accountName: () => "admin-1",
    exportOptions: () => ({
      dataDir: dir,
      workflowsDir: userWorkflowsDir,
      manifestFile: "",
      studioVersion: "0.0.0-test",
    }),
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async <R extends string>(
    method: string,
    route: R,
    body?: unknown,
  ): Promise<{
    status: number;
    body: R extends "/api/profiles/export" ? Buffer : ApiBody;
    headers: Headers;
  }> => {
    const response = await fetch(`${base}${route}`, {
      method,
      headers: body ? { "content-type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    return {
      status: response.status,
      body: response.headers.get("content-type")?.includes("zip")
        ? Buffer.from(await response.arrayBuffer())
        : await response.json(),
      headers: response.headers,
    };
  };
  return { call, changed };
}

test("a saved instruction keeps the placeholders of the code, not of an older site default", () => {
  const dataDir = fs.mkdtempSync(path.join(dir, "snapshot-"));
  const root = path.join(dataDir, "history", "prompt-instructions");
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(
    path.join(root, "defaults.json"),
    JSON.stringify({
      at: "2026-01-01T00:00:00.000Z",
      instructions: { "gallery-title": { text: "{{titleRule}} {{old}}", version: 0 } },
    }),
  );
  const store = createPromptInstructionStore({ dataDir });
  const instruction = store.get("gallery-title");
  assert.equal(instruction.text, "{{titleRule}} {{old}}");
  assert.deepEqual(promptVariables(instruction.initial), [
    "australianEnglish",
    "plainWords",
    "titleRule",
  ]);
  const text = "Reply with only {{titleRule}} in {{australianEnglish}}. {{plainWords}}";
  const saved = store.save("gallery-title", text, { baseHash: instruction.hash });
  const reset = store.save("gallery-title", instruction.initial, { baseHash: saved.hash });
  assert.equal(saved.text, text);
  assert.equal(reset.text, instruction.initial);
  assert.equal(reset.isDefault, true);
});

test("Library prompt edits reach the writer immediately and preserve history and context", async (t) => {
  const { call } = await serve(t);
  const path = "/api/profiles/prompt-instructions";
  const listing = await call("GET", path);
  assert.equal(listing.status, 200);
  assert.ok(listing.body.instructions.some(({ id }) => id === "summarise-taste"));
  const title = listing.body.instructions.find(({ id }) => id === "gallery-title")!;
  assert.equal(title.version, null);
  assert.equal(title.editedAt, undefined);
  // The preview has an example for every variable an instruction can hold.
  for (const { initial } of listing.body.instructions)
    for (const name of promptVariables(initial)) assert.ok(name in listing.body.examples, name);
  // Library names where Studio uses each one.
  for (const { id, usedBy } of listing.body.instructions) assert.ok(usedBy, id);

  const edit = `${path}/${title.id}`;
  assert.equal(
    (await call("PUT", edit, { text: "A title without the required field.", baseHash: title.hash }))
      .status,
    400,
  );
  const text =
    "Name the visible subject and action. Reply with only {{titleRule}} in {{australianEnglish}}. {{plainWords}}";
  const saved = await call("PUT", edit, { text, baseHash: title.hash });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.version, 1);
  assert.equal(
    promptInstruction(title.id, {
      australianEnglish: "Australian English",
      plainWords: "Plain words.",
      titleRule: "one title, including the literal {{titleRule}}",
    }),
    "Name the visible subject and action. Reply with only one title, including the literal {{titleRule}} in Australian English. Plain words.",
  );
  assert.equal(
    (await call("PUT", edit, { text: title.initial, baseHash: title.hash })).status,
    409,
  );
  const reset = await call("PUT", edit, { text: title.initial, baseHash: saved.body.hash });
  assert.equal(reset.body.version, 2);
  const { body } = await call("GET", `${edit}/history`);
  assert.deepEqual(
    body.versions.map((version) => version.text),
    [title.initial, text],
  );
  const current = (await call("GET", path)).body.instructions.find(({ id }) => id === title.id)!;
  assert.equal(current.editedAt, body.versions[0].at);
  assert.equal(current.isDefault, true);
  const siteEdit = await call("PUT", edit, { text, baseHash: current.hash });
  assert.equal(siteEdit.body.isDefault, false);
  const adopted = await call("POST", `${path}/defaults`);
  assert.equal(adopted.status, 200);
  assert.equal(adopted.body.count, listing.body.instructions.length);
  const adoptedRules = (await call("GET", path)).body.instructions;
  assert.ok(
    adoptedRules.every(({ editedAt, isDefault }) => editedAt === adopted.body.at && isDefault),
  );
  const baseline = adoptedRules.find(({ id }) => id === title.id)!;
  assert.equal(baseline.initial, text);
  assert.equal(baseline.version, siteEdit.body.version);
  assert.notEqual(baseline.hash, siteEdit.body.hash);
  assert.deepEqual((await call("POST", `${path}/defaults`)).body, adopted.body);

  const override = await call("PUT", edit, { text: title.initial, baseHash: baseline.hash });
  assert.equal(override.body.isDefault, false);
  const resetToSite = await call("PUT", edit, {
    text: baseline.initial,
    baseHash: override.body.hash,
  });
  assert.equal(resetToSite.body.isDefault, true);
  const history = (await call("GET", `${edit}/history`)).body.versions;
  assert.deepEqual(
    history.map(({ text }) => text),
    [text, title.initial, text, title.initial, text],
  );
});

test("versions list, show, revert as a new version and approve an AI draft", async (t) => {
  const { call, changed } = await serve(t);
  fs.mkdirSync(userWorkflowsDir, { recursive: true });
  fs.writeFileSync(path.join(userWorkflowsDir, "krea-test.json"), profile("Seed"));
  profileStore().record("krea-test", profile("Seed"), { origin: "seed" });
  const first = editor.readEditableProfile("krea-test");
  const drafted = editor.saveEditableProfile("krea-test", profile("Drafted"), {
    baseHash: first.hash,
    by: "assistant",
    origin: "ai",
    aiDrafted: true,
  });
  assert.equal(editor.listEditableProfiles()[0].aiDrafted, true);

  const list = await call("GET", "/api/profiles/editable/krea-test/versions");
  assert.deepEqual(
    list.body.versions.map((item) => [item.version, item.origin, item.aiDrafted]),
    [
      [2, "ai", true],
      [1, "seed", false],
    ],
  );
  assert.equal(list.body.versions[0].text, undefined, "the list carries no text");
  assert.equal(list.body.meta.aiDrafted, true);
  assert.equal(editor.listEditableProfiles()[0].editedAt, list.body.versions[0].at);
  const one = await call("GET", "/api/profiles/editable/krea-test/versions/1");
  assert.match(one.body.version.text, /"Seed"/);
  assert.equal((await call("GET", "/api/profiles/editable/krea-test/versions/9")).status, 404);
  assert.equal((await call("GET", "/api/profiles/editable/missing/versions")).status, 404);

  const approve = "/api/profiles/editable/krea-test/approve";
  assert.equal((await call("POST", approve, { baseHash: first.hash })).status, 409);
  assert.equal(editor.listEditableProfiles()[0].aiDrafted, true);
  const approved = await call("POST", approve, { baseHash: drafted.hash });
  assert.deepEqual(
    [approved.body.meta.aiDrafted, approved.body.meta.approvedBy],
    [false, "admin-1"],
  );
  assert.equal(editor.listEditableProfiles()[0].aiDrafted, false);

  // A stale base is refused; the current one reverts to version 1 as version 3.
  assert.equal(
    (
      await call("POST", "/api/profiles/editable/krea-test/revert", {
        version: 1,
        baseHash: first.hash,
      })
    ).status,
    409,
  );
  const reverted = await call("POST", "/api/profiles/editable/krea-test/revert", {
    version: 1,
    baseHash: drafted.hash,
  });
  assert.equal(reverted.status, 200);
  assert.match(reverted.body.text, /"Seed"/);
  assert.deepEqual(
    [reverted.body.version.version, reverted.body.version.origin, reverted.body.version.by],
    [3, "studio", "admin-1"],
  );
  assert.deepEqual(
    profileStore()
      .versions("krea-test")
      .map((item) => item.version),
    [3, 2, 1],
    "history only grows",
  );
  assert.equal(
    (await call("POST", "/api/profiles/editable/krea-test/revert", { version: 0 })).status,
    400,
  );
  assert.deepEqual(
    changed,
    ["krea-test", "krea-test"],
    "approve and revert tell Studio who sees what changed",
  );
});

test("a profile's guide view, guide edits, guide versions, revert and approve", async (t) => {
  const { call } = await serve(t);
  const guides = guideStore();
  guides.save("krea2", { name: "Krea 2", summary: "Seed guide." }, { by: "seed", origin: "seed" });
  guides.save("krea2-video", { summary: "Unnamed." }, { by: "seed", origin: "seed" });
  guides.save("loose", { summary: "Unnamed." }, { by: "seed", origin: "seed" });
  const store = guides.read();
  fs.writeFileSync(
    guides.file,
    JSON.stringify({ ...store, families: { krea2: { image: "krea2", video: "krea2-video" } } }),
  );
  // A guide is named by its pack, else the family it guides, else its id.
  assert.deepEqual(
    (await call("GET", "/api/profiles/guides")).body.packs.map(({ packId, name }) => [
      packId,
      name,
    ]),
    [
      ["krea2", "Krea 2"],
      ["krea2-video", "Krea 2"],
      ["loose", "loose"],
    ],
  );
  const view = await call("GET", "/api/profiles/editable/krea-test/guide");
  assert.deepEqual(
    [view.body.packId, view.body.source, view.body.pack.summary],
    ["krea2", "family", "Seed guide."],
  );
  assert.equal(
    (await call("PUT", "/api/profiles/guides/krea2", { pack: { summary: "x" }, baseHash: "stale" }))
      .status,
    409,
  );
  const saved = await call("PUT", "/api/profiles/guides/krea2", {
    pack: JSON.stringify({ name: "Krea 2", summary: "Edited." }),
    baseHash: view.body.hash,
  });
  assert.deepEqual(
    [saved.body.pack.summary, saved.body.meta.version, saved.body.meta.by],
    ["Edited.", 2, "admin-1"],
  );
  assert.equal((await call("PUT", "/api/profiles/guides/krea2", { pack: "{ nope" })).status, 400);
  guides.save(
    "krea2",
    { name: "Krea 2", summary: "AI." },
    { by: "assistant", origin: "ai", aiDrafted: true },
  );
  const versions = await call("GET", "/api/profiles/guides/krea2/versions");
  assert.deepEqual(
    versions.body.versions.map((item) => [item.version, item.origin]),
    [
      [3, "ai"],
      [2, "studio"],
      [1, "seed"],
    ],
  );
  assert.equal(
    (await call("GET", "/api/profiles/guides/krea2/versions/1")).body.version.pack.summary,
    "Seed guide.",
  );
  const approve = "/api/profiles/guides/krea2/approve";
  assert.equal((await call("POST", approve, { baseHash: saved.body.hash })).status, 409);
  assert.equal((await call("GET", "/api/profiles/guides/krea2")).body.meta.aiDrafted, true);
  assert.equal(
    (await call("POST", approve, { baseHash: versions.body.hash })).body.meta.aiDrafted,
    false,
  );
  const reverted = await call("POST", "/api/profiles/guides/krea2/revert", {
    version: 2,
    baseHash: versions.body.hash,
  });
  assert.deepEqual([reverted.body.pack.summary, reverted.body.meta.version], ["Edited.", 4]);
  // A profile's own prompting fields are shown with the pack they go over.
  const text = profile("Owned", { prompting: { summary: "Own guidance." } }).replace(
    '"krea-test"',
    '"owned"',
  );
  fs.writeFileSync(path.join(userWorkflowsDir, "owned.json"), text);
  const owned = await call("GET", "/api/profiles/editable/owned/guide");
  assert.deepEqual(
    [owned.body.packId, owned.body.source, owned.body.own],
    ["krea2", "family", { summary: "Own guidance." }],
  );
  fs.rmSync(path.join(userWorkflowsDir, "owned.json"));
});

test("the export bundle says what changed and lists unreviewed drafts", async (t) => {
  const { call } = await serve(t);
  // An AI draft that is not yet approved.
  editor.createEditableProfile(
    "drafted-one",
    profile("Drafted One").replace('"krea-test"', '"drafted-one"'),
    { by: "assistant" },
  );
  const response = await call("GET", "/api/profiles/export");
  assert.equal(response.status, 200);
  assert.match(
    response.headers.get("content-disposition")!,
    /attachment; filename="studio-profiles-.*\.zip"/,
  );
  const files = unzip(response.body);
  assert.deepEqual(Object.keys(files).sort(), [
    "EXPORT.json",
    "profiles/drafted-one.json",
    "profiles/krea-test.json",
    "prompting.json",
  ]);
  assert.equal(
    files["profiles/krea-test.json"],
    fs.readFileSync(path.join(userWorkflowsDir, "krea-test.json"), "utf8"),
    "profiles go out exactly as on disk",
  );
  const prompting = JSON.parse(files["prompting.json"]);
  assert.equal(prompting.meta, undefined, "the seed format has no meta");
  assert.equal(prompting.packs.krea2.summary, "Edited.");
  const report = JSON.parse(files["EXPORT.json"]) as {
    format: number;
    layout: string;
    studioVersion: string;
    unreviewed: object;
    changed: { profiles: string[] };
    profiles: { id: string }[];
  };
  assert.deepEqual([report.format, report.layout, report.studioVersion], [2, "ai", "0.0.0-test"]);
  assert.deepEqual(report.unreviewed, { profiles: ["drafted-one"], guides: [] });
  assert.deepEqual(report.changed.profiles.sort(), ["drafted-one", "krea-test"]);
  assert.deepEqual(
    report.profiles.find((item) => item.id === "drafted-one"),
    {
      id: "drafted-one",
      name: "Drafted One",
      version: 1,
      origin: "ai",
      aiDrafted: true,
      by: "assistant",
      changedSinceSeed: true,
      changedSinceExport: true,
    },
  );
  assert.equal(
    fs.readdirSync(path.join(dir, "exports")).filter((name) => name.endsWith(".zip")).length,
    1,
    "kept in the data folder",
  );
  // The next export says nothing changed since.
  const again = JSON.parse(unzip((await call("GET", "/api/profiles/export")).body)["EXPORT.json"]);
  assert.deepEqual(again.changed, { profiles: [], guides: [] });
});

test("one profile or guide downloads as its own JSON file", async (t) => {
  const { call } = await serve(t);
  const profileFile = await call("GET", "/api/profiles/editable/krea-test/download");
  assert.equal(profileFile.status, 200);
  assert.equal(
    profileFile.headers.get("content-disposition"),
    "attachment; filename=krea-test.json",
  );
  assert.deepEqual(
    profileFile.body,
    JSON.parse(fs.readFileSync(path.join(userWorkflowsDir, "krea-test.json"), "utf8")),
  );
  const guideFile = await call("GET", "/api/profiles/guides/krea2/download");
  assert.equal(guideFile.headers.get("content-disposition"), "attachment; filename=krea2.json");
  assert.deepEqual(guideFile.body, guideStore().pack("krea2").pack);
  assert.equal((await call("GET", "/api/profiles/editable/missing/download")).status, 404);
});

test("the manifest joins the bundle when there is one", (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "studio-export-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  fs.mkdirSync(path.join(scratch, "workflows"));
  const manifest = path.join(scratch, "models.json");
  fs.writeFileSync(manifest, '[{"path":"loras/a.safetensors","sha256":"x"}]\n');
  const built = buildExport({
    workflowsDir: path.join(scratch, "workflows"),
    profiles: createProfileStore({ dataDir: scratch }),
    guides: { read: () => null },
    manifestFile: manifest,
  });
  const names = Object.fromEntries(built.files.map((file) => [file.name, file.body]));
  assert.equal(names["models.json"], fs.readFileSync(manifest, "utf8"));
  assert.equal(names["prompting.json"], undefined);
});

test("chat edits through the same routes record chat as the origin, and a chat draft stays AI-Drafted", async (t) => {
  const app = express();
  app.use(express.json());
  // MCP's admin tools reach these routes with the administrator's MCP credential (multi-user-auth.ts).
  app.use((req, _res, next) => {
    if (req.headers["x-test-chat"])
      (req as typeof req & { studioAccount?: RouteAccount }).studioAccount = {
        userId: "admin-1",
        role: "administrator",
        credential: "mcp-admin",
      };
    next();
  });
  editor.registerProfileEditorRoutes(app, { accountName: () => "admin-1" });
  registerProfileRoutes(app, {
    profiles: () => profileStore(),
    guides: () => guideStore(),
    promptStyles: promptStyleStore,
    exportOptions: () => {
      throw new Error("Expected profile and guide edits.");
    },
    accountName: () => "admin-1",
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (method: string, route: string, body?: unknown, chat = true) => {
    const response = await fetch(`${base}${route}`, {
      method,
      headers: { "content-type": "application/json", ...(chat ? { "x-test-chat": "1" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, body: (await response.json()) as ApiBody };
  };

  const listed = await call("GET", "/api/profiles/guides");
  assert.ok(listed.body.packs.some((pack) => pack.packId === "krea2" && pack.version >= 1));
  const pack = await call("GET", "/api/profiles/guides/krea2");
  assert.equal(pack.body.packId, "krea2");
  assert.equal((await call("GET", "/api/profiles/guides/missing")).status, 404);
  const drafted = await call("PUT", "/api/profiles/guides/krea2", {
    pack: { ...pack.body.pack, summary: "From chat." },
    baseHash: pack.body.hash,
    draft: true,
  });
  assert.deepEqual([drafted.body.meta.origin, drafted.body.meta.aiDrafted], ["chat", true]);
  // The UI's draft flag means nothing: only chat drafts are AI-Drafted.
  const ui = await call(
    "PUT",
    "/api/profiles/guides/krea2",
    {
      pack: { ...pack.body.pack, summary: "From Studio." },
      baseHash: drafted.body.hash,
      draft: true,
    },
    false,
  );
  assert.deepEqual([ui.body.meta.origin, ui.body.meta.aiDrafted], ["studio", false]);
  const reverted = await call("POST", "/api/profiles/guides/krea2/revert", {
    version: drafted.body.meta.version,
    baseHash: ui.body.hash,
  });
  assert.equal(reverted.body.meta.origin, "chat");
  const inUse = await call("POST", "/api/profiles/guides/krea2/remove", {
    baseHash: reverted.body.hash,
  });
  assert.equal(inUse.status, 409);
  assert.match(inUse.body.error, /still used by/);

  // Bindings: a chat draft removes one, an administrator approves, a stale edit is refused.
  const bindings = await call("GET", "/api/profiles/guide-bindings");
  const removed = await call("PUT", "/api/profiles/guide-bindings", {
    bindings: { ...bindings.body.bindings, profiles: { "custom:krea-test": { pack: "krea2" } } },
    baseHash: bindings.body.hash,
    draft: true,
  });
  assert.deepEqual(removed.body.bindings.profiles, { "custom:krea-test": { pack: "krea2" } });
  assert.deepEqual([removed.body.meta.origin, removed.body.meta.aiDrafted], ["chat", true]);
  assert.equal(
    (
      await call("PUT", "/api/profiles/guide-bindings", {
        ...bindings.body,
        baseHash: bindings.body.hash,
      })
    ).status,
    409,
  );
  const history = await call("GET", "/api/profiles/guide-bindings/versions");
  assert.equal(history.body.versions[0].version, removed.body.meta.version);
  assert.ok((await call("GET", "/api/profiles/guide-bindings/versions/1")).body.version.bindings);
  const approveBindings = "/api/profiles/guide-bindings/approve";
  assert.equal(
    (await call("POST", approveBindings, { baseHash: bindings.body.hash }, false)).status,
    409,
  );
  assert.equal((await call("GET", "/api/profiles/guide-bindings")).body.meta.aiDrafted, true);
  assert.equal((await call("POST", approveBindings, {}, false)).body.meta.aiDrafted, false);
  for (const [method, route] of [
    ["GET", "/api/profiles/guide-bindings"],
    ["GET", "/api/profiles/guide-bindings/versions/2"],
    ["PUT", "/api/profiles/guide-bindings"],
    ["POST", "/api/profiles/guide-bindings/revert"],
  ])
    assert.ok(mcpAdminRouteAllowed(method, route), route);

  const current = editor.readEditableProfile("krea-test");
  assert.equal(
    (
      await call("PUT", "/api/profiles/editable/krea-test", {
        text: profile("Chat"),
        baseHash: "f".repeat(64),
      })
    ).status,
    409,
    "a stale base is refused",
  );
  const edited = await call("PUT", "/api/profiles/editable/krea-test", {
    text: profile("Chat"),
    baseHash: current.hash,
    draft: true,
  });
  assert.deepEqual([edited.body.version.origin, edited.body.version.aiDrafted], ["chat", true]);
  const back = await call("POST", "/api/profiles/editable/krea-test/revert", {
    version: 1,
    baseHash: edited.body.hash,
  });
  assert.deepEqual([back.body.version.origin, back.body.version.aiDrafted], ["chat", false]);
});
