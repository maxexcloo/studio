import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { registerMigrationRoutes } from "./runtime-migrations.ts";
import { closeRuntimeDatabase } from "./runtime.ts";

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
      steps: {},
    },
  });
  assert.deepEqual(await post({ apply: true }), {
    code: 200,
    body: {
      ok: true,
      apply: true,
      steps: {},
    },
  });
  assert.deepEqual(lines, [
    "[migrations] Dry run: no steps pending",
    "[migrations] Apply: no steps pending",
  ]);
  assert.deepEqual(fs.readdirSync(dataDir), []);
});
