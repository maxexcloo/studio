import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { temporaryFolder } from "../fixtures/temporary.ts";

process.env.STUDIO_DATA_DIR = temporaryFolder("studio-data-");
const {
  flushWorkflowPreferences,
  loadWorkflowPreferences,
  markWorkflowUsed,
  saveWorkflowPreferences,
  validateWorkflow,
} = await import("./workflow-catalogue.ts");
const { userWorkflowsDir } = await import("../generation/custom-workflows.ts");

const save = { class_type: "SaveImage", inputs: { filename_prefix: "studio" } };

test("a reference mapped in a mode's graph is found there", () => {
  const workflow = {
    kind: "image",
    graph: { 1: { class_type: "KSampler", inputs: { seed: 1 } }, 9: save },
    imageModes: {
      reference: {
        graph: { 3: { class_type: "LoadImage", inputs: { image: "", strength: 1 } }, 9: save },
      },
    },
    mediaInputs: [
      {
        id: "image",
        min: 1,
        max: 1,
        control: { node: "3", input: "image" },
        strength: { node: "3", input: "strength" },
      },
    ],
  };
  const { issues, warnings } = validateWorkflow(
    workflow as unknown as Parameters<typeof validateWorkflow>[0],
  );
  assert.deepEqual(issues, []);
  assert.deepEqual(warnings, []);
});

test("Grok and Radiance profiles take references by role and need no ComfyUI", () => {
  const end = { id: "end", role: "end", min: 0, max: 1, control: { node: "4", input: "image" } };
  for (const class_type of ["GrokMedia", "RadianceVideoGenerate"])
    assert.deepEqual(
      validateWorkflow({
        kind: "video",
        graph: { 1: { class_type, inputs: { prompt: "" } } },
        mediaInputs: [end] as NonNullable<Parameters<typeof validateWorkflow>[0]["mediaInputs"]>,
      }),
      {
        ok: true,
        unverified: false,
        issues: [],
        warnings: [],
        missingNodes: [],
        missingParts: [],
      },
    );
});

test("last use keeps only profiles that still exist", () => {
  fs.mkdirSync(userWorkflowsDir, { recursive: true });
  fs.writeFileSync(
    path.join(userWorkflowsDir, "kept.json"),
    JSON.stringify({ studio: { id: "kept", name: "Kept", kind: "image" }, graph: { 9: save } }),
  );
  saveWorkflowPreferences(
    {
      lastUsed: { "custom:kept": "2026-11-01", "custom:gone": "2026-10-01" },
    },
    { immediate: true },
  );
  markWorkflowUsed("custom:removed");
  flushWorkflowPreferences();
  assert.deepEqual(loadWorkflowPreferences(), { lastUsed: { "custom:kept": "2026-11-01" } });
});
