import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { gatedPath } from "./request-guard.ts";

test("every casing of the API and ComfyUI prefixes is gated", () => {
  for (const value of ["/api/ping", "/API/ping", "/Api/x", "/comfy/view", "/COMFY/view", "/cOmFy"])
    assert.equal(gatedPath(value), true, value);
  for (const value of ["/", "/assets/app.js", "/apix", "/media"])
    assert.equal(gatedPath(value), value === "/apix");
});

const freePort = () =>
  new Promise<number>((resolve) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      assert.ok(address && typeof address !== "string");
      const { port } = address;
      server.close(() => resolve(port));
    });
  });

test(
  "capitalised API paths reach no handler, with or without accounts, and answers carry the default security headers",
  { timeout: 60_000 },
  async (t) => {
    for (const multiUser of ["1", ""]) {
      const data = fs.mkdtempSync(path.join(os.tmpdir(), "studio-path-case-"));
      const port = await freePort();
      const child = spawn(process.execPath, ["backend/index.ts"], {
        env: {
          ...process.env,
          NODE_TEST_CONTEXT: "",
          STUDIO_WORKERS: JSON.stringify([
            {
              id: "primary",
              url: "http://127.0.0.1:1",
              capabilities: ["image", "video", "upscale", "models"],
            },
          ]),
          STUDIO_DATA_DIR: data,
          STUDIO_ENV_FILE: path.join(data, ".env"),
          STUDIO_IMAGE_SEARCH: "0",
          HOST: "127.0.0.1",
          PORT: String(port),
          STUDIO_MULTI_USER: multiUser,
        },
        stdio: "ignore",
      });
      // The server may still be writing its data folder as it stops: wait for it to exit, then remove the folder (retrying).
      t.after(async () => {
        const exited =
          child.exitCode !== null
            ? Promise.resolve()
            : new Promise<number>((resolve) => child.once("exit", resolve));
        child.kill();
        await exited;
        fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      });
      const base = `http://127.0.0.1:${port}`;
      for (let attempt = 0; attempt < 100; attempt += 1) {
        try {
          if ((await fetch(`${base}/api/ping`)).ok) break;
        } catch {
          /* starting */
        }
        await new Promise<number>((resolve) => setTimeout(resolve, 100));
      }
      const { headers } = await fetch(`${base}/api/ping`);
      assert.deepEqual(
        ["content-security-policy", "referrer-policy", "x-content-type-options"].map((name) =>
          headers.get(name),
        ),
        ["frame-ancestors 'self'", "strict-origin-when-cross-origin", "nosniff"],
      );
      for (const route of ["/Api/workflows", "/API/health"]) {
        const response = await fetch(`${base}${route}`, { headers: { host: "evil.example" } });
        const text = await response.text();
        assert.equal(
          /comfyUrl|"workers"|"workflows"/.test(text),
          false,
          `${multiUser ? "multi" : "single"}-user ${route} leaked: ${text.slice(0, 120)}`,
        );
      }
      const cancel = await fetch(`${base}/API/queue/cancel-all`, {
        method: "POST",
        headers: { "content-type": "text/plain", "sec-fetch-site": "cross-site" },
        body: "{}",
      });
      assert.notEqual(
        cancel.status,
        200,
        `${multiUser ? "multi" : "single"}-user cross-site POST was accepted`,
      );
      child.kill();
    }
  },
);
