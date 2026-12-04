import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import express from "express";

import type { RouteAccount } from "../domain/direct-route.ts";
import type { Graph } from "../domain/workflow-modes.ts";

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "studio-profile-editor-"));
process.env.STUDIO_DATA_DIR = temporary;
process.env.STUDIO_MULTI_USER = "1";
process.env.STUDIO_WORKERS = JSON.stringify([
  {
    id: "primary",
    url: "http://127.0.0.1:9",
    capabilities: ["image", "video", "upscale", "models"],
  },
]);
const editor = await import("./editor.ts");
const { userWorkflowsDir } = await import("../generation/custom-workflows.ts");
const { findDirectRoute } = await import("../domain/direct-route.ts");
test.after(() => fs.rmSync(temporary, { recursive: true, force: true }));

const profile = (overrides = {}) => ({
  studio: {
    id: "image-test",
    name: "Test Image",
    kind: "image",
    family: "flux",
    controls: { prompt: { node: "2", input: "text" }, steps: { node: "3", input: "steps" } },
    ...overrides,
  },
  graph: {
    1: { class_type: "UNETLoader", inputs: { unet_name: "model.safetensors" } },
    2: { class_type: "CLIPTextEncode", inputs: { text: "" } },
    3: { class_type: "KSampler", inputs: { steps: 8, model: ["1", 0], positive: ["2", 0] } },
  } as Graph,
});
const info = {
  UNETLoader: { input: { required: { unet_name: [["model.safetensors"]] } } },
  CLIPTextEncode: { input: { required: { text: ["STRING"] } } },
  KSampler: { input: { required: { steps: ["INT"] } } },
};

fs.mkdirSync(userWorkflowsDir, { recursive: true });
fs.writeFileSync(
  path.join(userWorkflowsDir, "image-test.json"),
  JSON.stringify(profile(), null, 2),
);

test("lists Studio's profile files and reads one with its hash", () => {
  const list = editor.listEditableProfiles();
  assert.deepEqual(
    list.map((item) => [item.id, item.name, item.kind]),
    [["image-test", "Test Image", "image"]],
  );
  const read = editor.readEditableProfile("image-test");
  assert.match(read.text, /Test Image/);
  assert.equal(read.hash.length, 64);
  assert.throws(() => editor.readEditableProfile("../accounts"), /not found/);
});

test("Lists the same guide as the model editor using the stored runtime ID", async (t) => {
  const { registerProfileRoutes } = await import("./routes.ts");
  const { guideStore, profileStore } = await import("./store.ts");
  const { promptStyleStore } = await import("../prompting/prompt-styles.ts");
  const guidesFile = path.join(temporary, "guides", "prompting.json");
  const profileFile = path.join(userWorkflowsDir, "file-id.json");
  fs.mkdirSync(path.dirname(guidesFile), { recursive: true });
  fs.writeFileSync(profileFile, JSON.stringify(profile({ id: "runtime-id" })));
  fs.writeFileSync(
    guidesFile,
    JSON.stringify({
      packs: { family: {}, explicit: {} },
      families: { flux: { image: "family" } },
      profiles: { "custom:runtime-id": { pack: "explicit" } },
    }),
  );
  t.after(() => {
    fs.unlinkSync(profileFile);
    fs.unlinkSync(guidesFile);
  });
  const app = express();
  editor.registerProfileEditorRoutes(app);
  registerProfileRoutes(app, {
    guides: guideStore,
    profiles: profileStore,
    promptStyles: promptStyleStore,
    exportOptions: () => {
      throw new Error("Expected a guide read.");
    },
  });
  const admin = { userId: "admin", role: "administrator" };
  const list = await findDirectRoute(app, "GET", "/api/profiles/editable")!.run(admin, {
    params: {},
    query: {},
  });
  assert.ok("payload" in list);
  const profiles = list.payload.profiles as { id: string; profileId: string; guideId?: string }[];
  const model = profiles.find(({ id }) => id === "file-id");
  assert.ok(model);
  const guide = await findDirectRoute(app, "GET", "/api/profiles/editable/:id/guide")!.run(admin, {
    params: { id: "file-id" },
    query: {},
  });
  assert.equal(model.profileId, "custom:runtime-id");
  assert.equal(model.guideId, "explicit");
  assert.ok("payload" in guide);
  assert.equal(model.guideId, guide.payload.packId);
  assert.equal(profiles.find(({ id }) => id === "image-test")!.guideId, "family");
});

test("checks parse errors, required fields, the id, and controls pointing at real nodes", () => {
  assert.match(editor.validateProfileText("image-test", "{ nope").errors[0], /Not valid JSON/);
  assert.match(
    editor
      .validateProfileText("image-test", JSON.stringify(profile({ name: "" })))
      .errors.join(" "),
    /name is required/,
  );
  assert.match(
    editor
      .validateProfileText("image-test", JSON.stringify(profile({ id: "other" })))
      .errors.join(" "),
    /must stay "image-test"/,
  );
  const badControl = editor.validateProfileText(
    "image-test",
    JSON.stringify(
      profile({
        controls: { prompt: { node: "2", input: "text" }, cfg: { node: "9", input: "cfg" } },
      }),
    ),
  );
  assert.match(badControl.errors.join(" "), /controls.cfg points at node 9/);
  const badInput = editor.validateProfileText(
    "image-test",
    JSON.stringify(profile({ controls: { prompt: { node: "2", input: "words" } } })),
  );
  assert.match(badInput.errors.join(" "), /input "words"/);
  const fine = editor.validateProfileText("image-test", JSON.stringify(profile()), { info });
  assert.deepEqual([fine.ok, fine.errors, fine.warnings], [true, [], []]);
});

test("the optional uncensored marker must be a boolean", () => {
  assert.match(
    editor
      .validateProfileText("image-test", JSON.stringify(profile({ uncensored: "yes" })))
      .errors.join(" "),
    /uncensored must be true or false/,
  );
  assert.deepEqual(
    editor.validateProfileText("image-test", JSON.stringify(profile({ uncensored: true })), {
      info,
    }).errors,
    [],
  );
});

test("unknown nodes and files are warnings, not errors", () => {
  const raw = profile();
  raw.graph["1"].inputs.unet_name = "absent.safetensors";
  raw.graph["4"] = { class_type: "RadianceSampler", inputs: {} };
  const checked = editor.validateProfileText("image-test", JSON.stringify(raw), { info });
  assert.equal(checked.ok, true);
  assert.match(checked.warnings.join(" "), /RadianceSampler/);
  assert.match(checked.warnings.join(" "), /absent.safetensors/);
  assert.match(
    editor.validateProfileText("image-test", JSON.stringify(profile())).warnings[0],
    /couldn't be asked/,
  );
});

test("saving backs up the old file, records the edit and refuses a stale base or a bad edit", () => {
  const { hash } = editor.readEditableProfile("image-test");
  assert.throws(
    () => editor.saveEditableProfile("image-test", "{", { baseHash: hash }),
    /Not valid JSON/,
  );
  assert.throws(
    () =>
      editor.saveEditableProfile("image-test", JSON.stringify(profile()), { baseHash: "stale" }),
    /changed since you opened it/,
  );
  const saved = editor.saveEditableProfile(
    "image-test",
    JSON.stringify(profile({ name: "Edited Image" }), null, 2),
    { baseHash: hash, by: "admin-id", info },
  );
  assert.match(saved.text, /Edited Image/);
  assert.notEqual(saved.hash, hash);
  assert.equal(saved.version.by, "admin-id");
});

test("an updated model file moves the profiles that named it, each as a new version", () => {
  const before = editor.readEditableProfile("image-test");
  assert.deepEqual(editor.repointProfiles("model.safetensors", "model-v2.safetensors"), [
    "Edited Image",
  ]);
  const after = editor.readEditableProfile("image-test");
  assert.match(after.text, /"unet_name": "model-v2.safetensors"/);
  assert.equal(after.version.version, before.version.version! + 1);
  assert.deepEqual(editor.repointProfiles("model.safetensors", "model-v2.safetensors"), []);
});

test("administrator creation validates, records a version and refreshes profiles without overwriting ids", async () => {
  const app = express();
  const changed: string[] = [];
  editor.registerProfileEditorRoutes(app, {
    objectInfo: async () => info,
    onSaved: (id) => changed.push(id),
    accountName: (account) => account!.userId,
  });
  const route = findDirectRoute(app, "POST", "/api/profiles/editable");
  const admin = { userId: "admin", role: "administrator" };
  const id = "image-created";
  const text = JSON.stringify(profile({ id }));
  const create = (body: unknown, account: RouteAccount = admin) =>
    route!.run(account, { params: {}, query: {}, body });
  for (const account of [
    null,
    { userId: "member", role: "user" },
    { ...admin, credential: "mcp-token" },
  ])
    assert.equal((await create({ id, text }, account)).status, 403);
  assert.equal((await create({ id: "image-invalid", text: "{" })).status, 400);
  assert.equal((await create({ id: "image-mismatch", text })).status, 400);
  assert.equal((await create({ id: "../invalid", text })).status, 400);
  assert.equal((await create({ id, text })).status, 200);
  const saved = editor.readEditableProfile(id);
  assert.equal(saved.text, `${text}\n`);
  assert.equal(saved.version.version, 1);
  assert.equal(saved.version.by, "admin");
  assert.equal(saved.version.origin, "studio");
  assert.equal(saved.version.aiDrafted, false);
  assert.deepEqual(changed, [id]);
  assert.equal((await create({ id, text })).status, 409);
  fs.unlinkSync(path.join(userWorkflowsDir, `${id}.json`));
  assert.equal((await create({ id, text })).status, 409);
  assert.equal(fs.existsSync(path.join(userWorkflowsDir, `${id}.json`)), false);
  assert.deepEqual(changed, [id]);
});

test("administrator chat creation retains the draft marker and attribution", async () => {
  const app = express();
  editor.registerProfileEditorRoutes(app, { accountName: (account) => account!.userId });
  const route = findDirectRoute(app, "POST", "/api/profiles/editable");
  const id = "image-chat-created";
  const result = await route!.run(
    { userId: "chat-admin", role: "administrator", credential: "mcp-admin" },
    { params: {}, query: {}, body: { id, text: JSON.stringify(profile({ id })), draft: true } },
  );
  assert.equal(result.status, 200);
  const saved = editor.readEditableProfile(id);
  assert.equal(saved.version.origin, "chat");
  assert.equal(saved.version.by, "chat-admin");
  assert.equal(saved.version.aiDrafted, true);
});
