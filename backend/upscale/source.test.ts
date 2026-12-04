import assert from "node:assert/strict";
import { type ChildProcess, fork } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type { Duplex } from "node:stream";
import test from "node:test";
import { fileURLToPath } from "node:url";

import sharp from "sharp";

import type { QueueJob } from "../../frontend/src/types.ts";
import type { MediaItem } from "../../shared/media.ts";
import type { Models } from "../../shared/profiles.ts";
import { fixtureObjectInfo, startFakeComfy } from "../fixtures/fake-comfy.ts";
import { writeGalleryRows } from "../fixtures/gallery-rows.ts";
import { writeTestWorkflows } from "../fixtures/test-workflows.ts";
import { closeRuntimeDatabase, runtimeDatabase } from "../persistence/runtime.ts";
import { modelFiles } from "./weights.ts";

// Real native routes and staging, with PNG bytes behind a stand-in ComfyUI.
test(
  "upscale probes owned sources and resumes the accepted prompt after restart",
  { timeout: 30000 },
  async () => {
    const here = fileURLToPath(new URL("..", import.meta.url));
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "studio-upscale-source-"));
    const dataDir = path.join(temporary, "data");
    const modelDir = path.join(temporary, "models");
    fs.mkdirSync(dataDir);
    fs.mkdirSync(modelDir);
    writeTestWorkflows(dataDir);
    const { upscalePlan } = await import("./graph.ts");
    for (const name of [
      "seedvr2_ema_3b_fp8_e4m3fn.safetensors",
      "ema_vae_fp16.safetensors",
    ] as const) {
      const fd = fs.openSync(path.join(modelDir, name), "w");
      fs.ftruncateSync(fd, modelFiles[name].bytes);
      fs.closeSync(fd);
    }
    const info: ReturnType<typeof fixtureObjectInfo> & Record<string, unknown> =
      fixtureObjectInfo();
    info.CheckpointLoaderSimple.input.required.ckpt_name[0] = ["sd_xl_base_1.0.safetensors"];
    const combo = (values: string[]) => ["COMBO", { options: values }];
    info.SeedVR2LoadDiTModel = {
      input: {
        required: {
          model: combo(["seedvr2_ema_3b_fp8_e4m3fn.safetensors"]),
          device: combo(["cuda:0"]),
        },
        optional: { offload_device: combo(["cpu"]) },
      },
    };
    info.SeedVR2LoadVAEModel = {
      input: {
        required: { model: combo(["ema_vae_fp16.safetensors"]), device: combo(["cuda:0"]) },
        optional: { offload_device: combo(["cpu"]) },
      },
    };
    info.SeedVR2VideoUpscaler = {
      input: { required: {}, optional: { offload_device: combo(["cpu"]) } },
    };
    const fake = await startFakeComfy({ objectInfo: info });
    const images = new Map<string, Buffer>();
    for (const [name, width, height] of [
      ["square.png", 640, 640],
      ["landscape.png", 960, 640],
      ["active.png", 1440, 960],
      ["active-original.png", 960, 640],
    ] as const) {
      images.set(
        name,
        await sharp({ create: { width, height, channels: 3, background: "#345678" } })
          .png()
          .toBuffer(),
      );
    }
    const items = [
      {
        id: "square",
        filename: "square.png",
        url: "/comfy/view?filename=square.png&type=output&worker=primary",
      },
      {
        id: "landscape",
        filename: "landscape.png",
        url: "/comfy/view?filename=landscape.png&type=output&worker=primary",
      },
      {
        id: "active",
        filename: "active-original.png",
        url: "/comfy/view?filename=active-original.png&type=output&worker=primary",
        upscaleActive: true,
        upscale: {
          status: "done",
          url: "/comfy/view?filename=active.png&type=output&worker=primary",
        },
      },
    ].map((item) => ({
      ...item,
      type: "image",
      status: "done",
      width: 0,
      height: 0,
      createdAt: new Date().toISOString(),
      model: "test-model",
      prompt: "",
    }));
    writeGalleryRows(runtimeDatabase(dataDir), items);
    closeRuntimeDatabase(dataDir);
    const uploads = [];
    const viewRequests: (string | null)[] = [];
    let outputAvailable = false;
    const tunnels = new Set<Duplex>();
    const proxy = http.createServer(async (req, res) => {
      const url = new URL(req.url!, "http://localhost");
      if (url.pathname === "/view") {
        viewRequests.push(url.searchParams.get("filename"));
        if (url.searchParams.get("filename") === "upscaled.png" && !outputAvailable) {
          res.writeHead(503);
          res.end();
          return;
        }
        const buffer = images.get(
          url.searchParams.get("filename") === "upscaled.png"
            ? "square.png"
            : url.searchParams.get("filename")!,
        );
        if (!buffer) {
          res.writeHead(404);
          res.end();
          return;
        }
        res.writeHead(200, { "content-type": "image/png" });
        res.end(buffer);
        return;
      }
      if (url.pathname === "/upload/image") {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        uploads.push(Buffer.concat(chunks));
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ name: "staged.png" }));
        return;
      }
      const upstream = http.request(
        fake.url + req.url,
        { method: req.method, headers: req.headers },
        (response) => {
          res.writeHead(response.statusCode!, response.headers);
          response.pipe(res);
        },
      );
      upstream.on("error", () => {
        res.writeHead(502);
        res.end();
      });
      req.pipe(upstream);
    });
    proxy.on("upgrade", (req, socket, head) => {
      const remote = new URL(fake.url);
      const upstream = net.connect(Number(remote.port), remote.hostname);
      tunnels.add(socket);
      tunnels.add(upstream);
      upstream.on("connect", () => {
        upstream.write(
          req.method +
            " " +
            req.url +
            " HTTP/1.1\r\n" +
            Object.entries(req.headers)
              .map(([key, value]) => key + ": " + value)
              .join("\r\n") +
            "\r\n\r\n",
        );
        if (head.length) upstream.write(head);
        socket.pipe(upstream).pipe(socket);
      });
      upstream.on("error", () => socket.destroy());
      socket.on("error", () => upstream.destroy());
    });
    await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
    const comfyUrl = "http://127.0.0.1:" + (proxy.address() as AddressInfo).port;
    let server: ChildProcess;
    async function start() {
      server = fork(path.join(here, "index.ts"), [], {
        cwd: path.join(here, ".."),
        env: {
          ...process.env,
          PORT: "0",
          HOST: "127.0.0.1",
          STUDIO_WORKERS: JSON.stringify([
            { id: "primary", url: comfyUrl, capabilities: ["image", "video", "upscale", "models"] },
            { id: "seedvr2", url: comfyUrl, backend: "seedvr2", capabilities: ["upscale"] },
          ]),
          STUDIO_DATA_DIR: dataDir,
          STUDIO_WORKER_TOKEN: "fixture-upscale-worker",
        },
        stdio: ["ignore", "ignore", "pipe", "ipc"],
      });
      let errors = "";
      server.stderr!.on("data", (chunk) => {
        errors += chunk;
      });
      const message = await new Promise<{ url: string }>((resolve, reject) => {
        server.once("message", (message) => resolve(message as { url: string }));
        server.once("exit", (code) => reject(new Error("Server exited " + code + ": " + errors)));
      });
      return message.url.replace("localhost", "127.0.0.1");
    }
    async function stop() {
      if (!server || server.exitCode !== null) return;
      const exited = new Promise((resolve) => server.once("exit", resolve));
      server.kill("SIGTERM");
      await exited;
    }
    type UpscaleJob = QueueJob & {
      input: QueueJob["input"] & {
        upscaleBody: { target: number };
        upscalePlan: ReturnType<typeof upscalePlan>;
      };
    };
    async function waitFor(base: string, predicate: (job: UpscaleJob) => unknown) {
      const deadline = Date.now() + 15000;
      while (Date.now() < deadline) {
        const { jobs } = (await (await fetch(base + "/api/queue")).json()) as {
          jobs: UpscaleJob[];
        };
        const match = jobs.find(predicate);
        if (match) return match;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error("Recorded upscale did not reach the expected state.");
    }
    try {
      let base = await start();
      const status = await (await fetch(base + "/api/upscale/status?quality=fast")).json();
      assert.equal(status.ready, true, "Unavailable standalone leaves incumbent upscale usable");
      assert.deepEqual(status.qualities, ["fast", "balanced", "high"]);
      assert.deepEqual(status.targets, [2048, 4096]);
      const chooseVersion = (galleryItemId: string, active: boolean) =>
        fetch(base + "/api/upscale/toggle", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ galleryItemId, active }),
        });
      assert.equal((await chooseVersion("square", true)).status, 400);
      for (const active of [false, true]) {
        const response = await chooseVersion("active", active);
        assert.equal(response.status, 200);
        assert.equal((await response.json()).upscaleActive, active);
      }
      const invalid = await fetch(base + "/api/upscale", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ galleryItemId: "square", quality: "fast", target: 8192 }),
      });
      assert.equal(invalid.status, 400);
      const accepted: string[] = [];
      for (const [id, width, height, target] of [
        ["square", 640, 640, 4096],
        ["landscape", 960, 640, 2048],
        ["active", 960, 640],
      ] as const) {
        const response = await fetch(base + "/api/upscale", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ galleryItemId: id, quality: "fast", target }),
        });
        const result = await response.json();
        assert.equal(response.status, 200, JSON.stringify(result));
        accepted.push(result.jobId);
        assert.deepEqual(result.plan, upscalePlan({ width, height, quality: "fast", target }));
        assert.equal(result.plan.sourceWidth, width);
        assert.equal(result.plan.sourceHeight, height);
        assert.ok(result.plan.resolution > 16);
      }
      assert.equal(uploads.length, 3);
      assert.ok(
        viewRequests.includes("active.png"),
        "Native reference staging keeps using the active upscale, at the original framing dimensions.",
      );
      // Planning probes bytes without changing the original gallery dimensions.
      const galleryResponse = await fetch(base + "/api/gallery");
      const gallery = (await galleryResponse.json()) as { items: MediaItem[] };
      const original = gallery.items;
      const originals = original.filter((item) => items.some((source) => source.id === item.id));
      assert.equal(originals.length, 3);
      for (const item of originals) {
        assert.equal(item.width, 0);
        assert.equal(item.height, 0);
      }
      const first = await waitFor(base, (job) => job.id === accepted[0] && job.providerJobId);
      assert.equal(first.operation, "upscale");
      assert.equal(first.input.upscaleBody.target, 4096);
      assert.equal(first.input.upscalePlan.estimatedWidth, 4096);
      assert.equal(fake.prompts[0].prompt!["5"].inputs.resolution, 4096);
      assert.equal(fake.prompts.length, 1, "conflicting accepted work remains serial");
      await stop();
      base = await start();
      const restored = await waitFor(base, (job) => job.id === first.id && job.providerJobId);
      assert.equal(restored.input.upscaleBody.target, 4096);
      assert.equal(restored.input.upscalePlan.estimatedHeight, 4096);
      fake.finish(first.providerJobId!, {
        outputs: { 9: { images: [{ filename: "upscaled.png", subfolder: "", type: "output" }] } },
      });
      const saving = await waitFor(base, (job) => job.id === first.id && job.reason);
      assert.equal(saving.status, "running");
      assert.equal(
        fake.prompts.length,
        1,
        "failed output copying retains the conflicting worker admission",
      );
      outputAvailable = true;
      const completed = await waitFor(
        base,
        (job) => job.id === first.id && job.status === "completed",
      );
      assert.equal(completed.items.length, 1);
      assert.equal(new URL(completed.items[0].url, base).searchParams.get("type"), "media");
      assert.equal(
        fake.prompts.filter((prompt) => prompt.client_id === first.id).length,
        1,
        "restart follows the recorded prompt without submitting again",
      );
      const reopened = (await (await fetch(base + "/api/gallery")).json()) as {
        items: MediaItem[];
      };
      const square = reopened.items.find((item) => item.id === "square");
      assert.ok(square?.upscale);
      assert.equal(square.upscaleActive, true);
      assert.equal(square.upscale.url, completed.items[0].url);
      const saved = await fetch(base + square.upscale.url);
      assert.equal(saved.status, 200);
      assert.equal((await sharp(Buffer.from(await saved.arrayBuffer())).metadata()).width, 640);
      const cancellation = await fetch(base + `/api/queue/${accepted[2]}/cancel`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      assert.equal(cancellation.status, 200);
      await waitFor(base, (job) => job.id === accepted[2] && job.status === "cancelled");
      // The running upscale stops on the worker; its original stays, marked cancelled.
      const running = await waitFor(base, (job) => job.id === accepted[1] && job.providerJobId);
      const stopping = await fetch(base + `/api/queue/${accepted[1]}/cancel`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      assert.equal(stopping.status, 200);
      fake.finish(running.providerJobId!, { outputs: {} });
      await waitFor(base, (job) => job.id === accepted[1] && job.status === "cancelled");
      const { items: after } = (await (await fetch(base + "/api/gallery")).json()) as {
        items: MediaItem[];
      };
      const landscape = after.find((item) => item.id === "landscape");
      assert.ok(landscape?.upscale);
      assert.equal(landscape.status, "done");
      assert.equal(landscape.url, "/comfy/view?filename=landscape.png&type=output&worker=primary");
      assert.equal(landscape.upscale.status, "cancelled");
      assert.equal(landscape.upscale.url, undefined);
      assert.equal((landscape.upscale as { error?: string }).error, "");
      // A cancelled new upscale keeps the item's earlier one.
      const active = after.find((item) => item.id === "active");
      assert.ok(active?.upscale);
      assert.equal(active.status, "done");
      assert.equal(active.upscale.status, "cancelled");
      assert.equal(
        active.upscale.url,
        "/comfy/view?filename=active.png&type=output&worker=primary",
      );
      const { profiles } = (await (await fetch(base + "/api/models")).json()) as Models;
      const profile = profiles.find((candidate) => candidate.id === "custom:test-image");
      assert.ok(profile);
      const smart = await fetch(base + "/api/generate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ...profile.defaults,
          kind: profile.kind,
          profileId: profile.id,
          model: profile.model,
          workflow: profile.workflow,
          prompt: "A lighthouse in fog",
          seed: "42",
          autoUpscale: { quality: "fast" },
        }),
      });
      const smartResult = await smart.json();
      assert.equal(smart.status, 200, JSON.stringify(smartResult));
      const smartRun = await waitFor(
        base,
        (job) => job.id === smartResult.jobId && job.providerJobId,
      );
      const smartGraph = fake.prompts.find((prompt) => prompt.client_id === smartRun.id)!.prompt!;
      assert.ok(
        Object.values(smartGraph).some((node) => node.class_type === "SeedVR2VideoUpscaler"),
      );
    } finally {
      await stop();
      for (const socket of tunnels) socket.destroy();
      proxy.closeAllConnections();
      await new Promise((resolve) => proxy.close(resolve));
      await fake.close();
      fs.rmSync(temporary, { recursive: true, force: true });
    }
  },
);
