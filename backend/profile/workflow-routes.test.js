import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { temporaryFolder } from "../fixtures/temporary.ts";
import { radianceInfo } from "../providers/radiance.ts";
const temporary = temporaryFolder("studio-profile-import-");
process.env.STUDIO_DATA_DIR = temporary;
const { getCustomWorkflow } = await import("../generation/custom-workflows.ts");
const { registerWorkflowRoutes } = await import("./workflow-routes.ts");

function importRoutes(context) {
  const routes = new Map();
  registerWorkflowRoutes(
    { get() {}, post: (path, handler) => routes.set(path, handler), delete() {} },
    context,
  );
  return async (path, workflow) => {
    let result;
    await routes.get(path)(
      {
        body: { workflow },
        studioAccount: { role: "administrator" },
        studioClient: { thisComputer: true },
      },
      { json: (payload) => (result = payload) },
    );
    return result;
  };
}

test("the workflow list includes a Radiance catalogue profile in the existing response", async () => {
  let list;
  registerWorkflowRoutes(
    {
      get: (_path, handler) => {
        list = handler;
      },
      post() {},
      delete() {},
    },
    {
      catalogueModels: async () => ({
        profiles: [
          {
            id: "custom:radiance",
            label: "Radiance Model",
            kind: "image",
            ready: true,
            workerIds: ["radiance"],
          },
        ],
        workers: [{ id: "radiance", available: true }],
      }),
      loadComfyContext: async () => assert.fail("The list has no active ComfyUI worker"),
      profileObjectInfo: async () => assert.fail("The list does not need an import context"),
    },
  );
  let result;
  await list(
    {},
    {
      json: (value) => {
        result = value;
      },
    },
  );
  assert.ok(result.preferences.lastUsed);
  const profile = result.workflows.find((item) => item.profileId === "custom:radiance");
  assert.equal(profile.name, "Radiance Model");
  assert.deepEqual(profile.validation, {
    ok: true,
    unverified: false,
    issues: [],
    warnings: [],
    missingNodes: [],
    missingPacks: [],
    missingFiles: [],
    outdatedComfy: false,
  });
});

test("Studio profile import checks the served Radiance model without ComfyUI", async () => {
  const profile = JSON.parse(
    fs.readFileSync(
      new URL("../../config/profiles/radiance-qwen-image.json", import.meta.url),
      "utf8",
    ),
  );
  const request = importRoutes({
    catalogueModels: async () => assert.fail("No ComfyUI worker serves this profile"),
    profileObjectInfo: async (kind) => {
      assert.equal(kind, "image");
      return radianceInfo([{ id: profile.graph["1"].inputs.model }]);
    },
  });
  const preview = async (workflow) =>
    (await request("/api/workflows/import/preview", workflow)).preview;
  assert.deepEqual((await preview(profile)).validation, { ok: true, issues: [], warnings: [] });

  const unavailable = structuredClone(profile);
  unavailable.graph["1"].inputs.model = "missing-model";
  assert.deepEqual((await preview(unavailable)).validation.warnings, [
    "Radiance doesn't serve missing-model.",
  ]);
});

test("Studio profiles with inline ComfyUI nodes can still be imported", async () => {
  const profile = {
    studio: {
      id: "comfy-model",
      name: "Comfy Model",
      kind: "image",
      controls: { prompt: { node: "1", input: "text" } },
    },
    1: { class_type: "CLIPTextEncode", inputs: { text: "" } },
  };
  const request = importRoutes({
    catalogueModels: async () => assert.fail("Use the profile context"),
    profileObjectInfo: async () => ({ CLIPTextEncode: {} }),
  });
  const { preview } = await request("/api/workflows/import/preview", profile);
  assert.deepEqual(preview.validation, { ok: true, issues: [], warnings: [] });

  const { workflow } = await request("/api/workflows/import", profile);
  assert.equal(workflow.profileId, "custom:comfy-model");
  assert.deepEqual(getCustomWorkflow(workflow.profileId).graph, { 1: profile[1] });
});

test("raw API and visual workflow files cannot be previewed or saved as profiles", async () => {
  const graph = { 1: { class_type: "CLIPTextEncode", inputs: { text: "" } } };
  const request = importRoutes({
    catalogueModels: async () => assert.fail("Raw imports require no worker"),
    profileObjectInfo: async () => assert.fail("Raw imports require no worker"),
  });
  for (const workflow of [graph, { prompt: graph }, { nodes: [], links: [] }]) {
    for (const route of ["/api/workflows/import/preview", "/api/workflows/import"])
      await assert.rejects(request(route, workflow), /Choose a Studio model profile JSON file/);
  }
});
