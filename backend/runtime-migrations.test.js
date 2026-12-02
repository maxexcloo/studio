import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { closeRuntimeDatabase, writeRuntimeDocument } from "./persistence/runtime.ts";
import { registerMigrationRoutes } from "./runtime-migrations.js";

test("the migrations route answers administrators with every step's plan, and logs each run", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-runtime-migrations-"));
  t.after(() => {
    closeRuntimeDatabase(dataDir);
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const routes = {};
  const lines = [];
  const refusal = { status: 403, payload: { ok: false, error: "Administrators only." } };
  registerMigrationRoutes(
    { post: (route, handler) => (routes[route] = handler) },
    {
      dataDir,
      adminRefusal: (account) => (account?.role === "administrator" ? null : refusal),
      log: { info: (line) => lines.push(line) },
    },
  );
  const post = async (body, role = "administrator") => {
    const res = { status: (code) => ((res.code = code), res), json: (value) => (res.body = value) };
    await routes["/api/maintenance/migrations"]({ studioAccount: { role }, body }, res);
    return { code: res.code, body: res.body };
  };

  assert.deepEqual(await post({ apply: true }, "user"), { code: 403, body: refusal.payload });
  const steps = (applied) => ({
    civitaiPresets: { applied: false, presets: [], failed: [] },
    cloudModelsPreference: { applied, accounts: 0 },
    loraRename: { applied, documents: [], presets: 0 },
    uncensoredNames: {
      applied,
      rows: {},
      styleFiles: 0,
      conflicts: [],
    },
    tasteSimplify: { applied, accounts: [], conflicts: [] },
    projectsSimplify: { applied, projects: [], proposals: [], conflicts: [] },
    whereWorkRunsServerWide: {
      applied,
      settings: {},
      accounts: [],
      dreams: [],
      retiredOverrides: [],
      conflicts: [],
    },
    peopleOnly: {
      applied,
      people: { kept: 0, dropped: 0, trimmed: 0 },
      documents: [],
      inboxes: [],
      projects: [],
      results: 0,
      faceCheckFolder: false,
      instructions: [],
    },
  });
  assert.deepEqual(await post({}), {
    code: 200,
    body: { ok: true, apply: false, steps: steps(false) },
  });
  assert.deepEqual(await post({ apply: true }), {
    code: 200,
    body: { ok: true, apply: true, steps: steps(true) },
  });
  assert.deepEqual(lines, [
    "[migrations] Dry run: cloudModelsPreference: 0 nothing to do; uncensoredNames: 0 nothing to do; tasteSimplify: 0 nothing to do; projectsSimplify: 0 nothing to do; whereWorkRunsServerWide: 0 nothing to do; loraRename: 0 nothing to do; peopleOnly: 0 nothing to do; civitaiPresets: 0 nothing to do",
    "[migrations] Apply: cloudModelsPreference: 0 nothing to do; uncensoredNames: 0 nothing to do; tasteSimplify: 0 nothing to do; projectsSimplify: 0 nothing to do; whereWorkRunsServerWide: 0 nothing to do; loraRename: 0 nothing to do; peopleOnly: 0 nothing to do; civitaiPresets: 0 nothing to do",
  ]);

  writeRuntimeDocument(dataDir, "presets", [{ id: "43", previewUrl: "https://example.test/43" }]);
  const online = await post({ apply: true });
  assert.equal(online.code, 200);
  assert.deepEqual(online.body.steps.civitaiPresets.presets, ["43"]);
  assert.match(online.body.steps.civitaiPresets.refused, /Needs Studio stopped/);
});
