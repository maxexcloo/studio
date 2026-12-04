import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { registerMigrationRoutes, runtimeMigrations } from "./runtime-migrations.ts";
import { closeRuntimeDatabase, runtimeDatabase } from "./runtime.ts";

const step = "gallery-output-indexes-v1";

test("the migrations route answers administrators with every step's plan, and logs each run", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-runtime-migrations-"));
  t.after(() => {
    closeRuntimeDatabase(dataDir);
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const routes: Record<string, (req: object, res: object) => unknown> = {};
  const lines: string[] = [];
  const refusal = { status: 403, payload: { error: "Administrators only." } };
  registerMigrationRoutes(
    {
      post: (route: string, handler: (req: object, res: object) => unknown) =>
        (routes[route] = handler),
    },
    {
      dataDir,
      adminRefusal: (account) =>
        account?.role === "administrator"
          ? null!
          : (refusal as { status: number; payload: { error: string; reason: string } }),
      log: {
        info: (line) => {
          lines.push(line);
          return line;
        },
        warn: (line) => line,
      },
    },
  );
  const post = async (body: Record<string, unknown>, role = "administrator") => {
    const res = {
      code: 200,
      body: undefined as unknown,
      status: (code: number) => ((res.code = code), res),
      json: (value: unknown) => (res.body = value),
    };
    await routes["/api/maintenance/migrations"]({ studioAccount: { role }, body }, res);
    return { code: res.code, body: res.body };
  };

  assert.deepEqual(await post({ apply: true }, "user"), { code: 403, body: refusal.payload });
  assert.deepEqual(await post({}), {
    code: 200,
    body: {
      ok: true,
      apply: false,
      steps: { [step]: { missing: 0, updates: 0, conflicts: [], applied: false } },
    },
  });
  assert.deepEqual(await post({ apply: true }), {
    code: 200,
    body: {
      ok: true,
      apply: true,
      steps: { [step]: { missing: 0, updates: 0, conflicts: [], applied: false } },
    },
  });
  assert.deepEqual(lines, [
    `[migrations] Dry run: ${step}: 0 nothing to do`,
    `[migrations] Apply: ${step}: 0 nothing to do`,
  ]);
  assert.deepEqual(fs.readdirSync(dataDir), []);
});

test("a collision with a canonical gallery slot leaves every row untouched", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-runtime-migrations-"));
  t.after(() => {
    closeRuntimeDatabase(dataDir);
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const db = runtimeDatabase(dataDir);
  const insert = db.prepare("INSERT INTO studio_gallery VALUES (?, ?)");
  insert.run("one", JSON.stringify({ id: "old-job-1", jobId: "old-job", ownerId: "alice" }));
  insert.run(
    "two",
    JSON.stringify({ id: "canonical", jobId: "old-job", ownerId: "alice", index: 1 }),
  );
  insert.run("three", JSON.stringify({ id: "other-job", jobId: "other-job" }));
  const rows = () => db.prepare("SELECT key, value FROM studio_gallery ORDER BY key").all();
  const original = rows();
  const plan = (await runtimeMigrations(dataDir))[step];
  assert.deepEqual(plan, {
    missing: 2,
    updates: 2,
    conflicts: [{ jobId: "old-job", index: 1, reason: "Multiple gallery rows for one output" }],
    applied: false,
  });
  assert.deepEqual((await runtimeMigrations(dataDir, { apply: true, online: true }))[step], plan);
  assert.deepEqual(rows(), original);
});
