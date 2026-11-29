import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { radianceInfo } from "./providers/radiance.ts";
import { registerWorkflowRoutes } from "./workflow-routes.js";

function previewRoute(context) {
  const routes = new Map();
  registerWorkflowRoutes(
    { get() {}, post: (path, handler) => routes.set(path, handler), delete() {} },
    context,
  );
  return async (workflow) => {
    let result;
    await routes.get("/api/workflows/import/preview")(
      {
        body: { workflow },
        studioAccount: { role: "administrator" },
        studioClient: { thisComputer: true },
      },
      { json: (payload) => (result = payload) },
    );
    return result.preview;
  };
}

test("Studio profile import checks the served Radiance model without ComfyUI", async () => {
  const profile = JSON.parse(
    fs.readFileSync(
      new URL("../config/profiles/radiance-qwen-image.json", import.meta.url),
      "utf8",
    ),
  );
  const preview = previewRoute({
    loadComfyContext: async () => assert.fail("No ComfyUI worker serves this profile"),
    profileObjectInfo: async (kind) => {
      assert.equal(kind, "image");
      return radianceInfo([{ id: profile.graph["1"].inputs.model }]);
    },
  });
  assert.deepEqual((await preview(profile)).validation, { ok: true, issues: [], warnings: [] });

  const unavailable = structuredClone(profile);
  unavailable.graph["1"].inputs.model = "missing-model";
  assert.deepEqual((await preview(unavailable)).validation.warnings, [
    "Radiance doesn't serve missing-model.",
  ]);
});

test("visual ComfyUI imports still use the worker's ordered widget inputs", async () => {
  const preview = previewRoute({
    loadComfyContext: async () => ({
      info: { CLIPTextEncode: { input: { required: { text: ["STRING"] } } } },
    }),
    profileObjectInfo: async () => assert.fail("Visual imports need ComfyUI input names"),
  });
  const result = await preview({
    links: [],
    nodes: [{ id: 1, type: "CLIPTextEncode", widgets_values: ["a lighthouse"] }],
  });
  assert.equal(result.graph["1"].inputs.text, "a lighthouse");
});
