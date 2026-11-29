import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import { writeGalleryRows } from "../persistence/gallery-rows.ts";
import { closeRuntimeDatabase, runtimeDatabase } from "../persistence/runtime.ts";

test(
  "Gallery Upscale saves a standalone result and reconnects without submitting twice",
  { timeout: 20000 },
  async (t) => {
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "studio-standalone-upscale-"));
    const png = fs.readFileSync(new URL("../fixtures/images/workflow-only.png", import.meta.url));
    fs.mkdirSync(path.join(scratch, "media", "studio"), { recursive: true });
    fs.writeFileSync(path.join(scratch, "media", "studio", "source.png"), png);
    writeGalleryRows(runtimeDatabase(scratch), [
      {
        id: "source",
        url: "/comfy/view?filename=source.png&subfolder=studio&type=media",
        type: "image",
        status: "done",
        createdAt: new Date().toISOString(),
      },
    ]);
    closeRuntimeDatabase(scratch);
    const credential = randomUUID();
    let sent;
    let done = false;
    let submissions = 0;
    const route = "/studio/worker/upscale";
    const worker = http.createServer(async (req, res) => {
      const url = new URL(req.url, "http://localhost");
      const send = (value) => {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(value));
      };
      if (req.headers["x-studio-worker-token"] !== credential) {
        res.writeHead(403).end();
      } else if (url.pathname === route) {
        send({ weights: ["seedvr2_ema_3b_fp8_e4m3fn.safetensors"] });
      } else if (req.method === "PUT") {
        submissions++;
        for await (const _ of req) {
          // Drain the transfer before acknowledging it.
        }
        sent = url;
        res.writeHead(202).end();
      } else if (req.method === "DELETE") {
        res.writeHead(204).end();
      } else if (url.searchParams.get("result")) {
        res.setHeader("content-type", "image/png");
        res.end(png);
      } else {
        send({ status: done ? "done" : "running" });
      }
    });
    await new Promise((resolve) => worker.listen(0, "127.0.0.1", resolve));
    let studio;
    async function stop() {
      if (!studio || studio.exitCode !== null || studio.signalCode !== null) return;
      const exited = new Promise((resolve) => studio.once("exit", resolve));
      studio.kill("SIGTERM");
      await exited;
    }
    t.after(async () => {
      await stop();
      await new Promise((resolve) => worker.close(resolve));
      fs.rmSync(scratch, { recursive: true, force: true });
    });
    async function start() {
      studio = fork(new URL("../index.js", import.meta.url), {
        env: {
          ...process.env,
          HOST: "127.0.0.1",
          PORT: "0",
          STUDIO_DATA_DIR: scratch,
          STUDIO_WORKER_TOKEN: credential,
          STUDIO_WORKERS: JSON.stringify([
            {
              id: "standalone",
              url: "http://127.0.0.1:" + worker.address().port,
              backend: "seedvr2",
              capabilities: ["upscale"],
            },
          ]),
        },
        stdio: ["ignore", "ignore", "ignore", "ipc"],
      });
      const ready = await new Promise((resolve, reject) => {
        studio.once("message", resolve);
        studio.once("exit", (code) => reject(new Error("Studio exited " + code)));
      });
      return ready.url.replace("localhost", "127.0.0.1");
    }

    const base = await start();
    const status = await (await fetch(base + "/api/upscale/status?quality=fast")).json();
    assert.equal(status.ready, true);
    assert.equal(status.faceDetail.nodesInstalled, false);
    const result = await (
      await fetch(base + "/api/upscale", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ galleryItemId: "source", quality: "fast" }),
      })
    ).json();
    assert.equal(result.ok, true, JSON.stringify(result));
    for (let attempts = 0; !sent && attempts < 100; attempts++) await delay(25);
    assert.equal(sent?.pathname, route + "/" + result.jobId);
    assert.equal(sent.searchParams.get("model"), "seedvr2_ema_3b_fp8_e4m3fn.safetensors");

    await stop();
    done = true;
    const restarted = await start();
    let job;
    for (let attempts = 0; attempts < 100; attempts++) {
      const { jobs } = await (await fetch(restarted + "/api/queue")).json();
      job = jobs?.find((item) => item.id === result.jobId);
      if (job?.status === "completed") break;
      await delay(25);
    }
    assert.equal(job?.status, "completed", JSON.stringify(job));
    assert.equal(submissions, 1);
    assert.equal(job.items[0].url.includes("type=media"), true);
    assert.ok(
      fs.existsSync(path.join(scratch, "media", "studio", "upscale-" + result.jobId + ".png")),
    );
  },
);
