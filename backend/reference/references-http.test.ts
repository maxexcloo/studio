import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import sharp from "sharp";

import type { MediaItem } from "../../shared/media.ts";
import { startDemoWorker } from "../fixtures/demo-worker.ts";

test(
  "exact reference metadata restores owned uploads and generated aliases",
  { timeout: 30_000 },
  async (t) => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "studio-reference-http-"));
    const worker = await startDemoWorker(directory);
    const child = fork(fileURLToPath(new URL("../index.ts", import.meta.url)), [], {
      env: {
        PATH: process.env.PATH,
        PORT: "0",
        HOST: "127.0.0.1",
        STUDIO_ENV_FILE: "/dev/null",
        STUDIO_DATA_DIR: directory,
        STUDIO_IMAGE_SEARCH: "0",
        STUDIO_MULTI_USER: "1",
        STUDIO_WORKERS: JSON.stringify([
          { id: "demo", url: worker.url, capabilities: ["image", "video"] },
        ]),
      },
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    t.after(async () => {
      const stopped = child.exitCode === null ? once(child, "exit") : undefined;
      child.kill("SIGTERM");
      await stopped;
      await worker.close();
      fs.rmSync(directory, { recursive: true, force: true });
    });
    const [ready] = await Promise.race([
      once(child, "message"),
      once(child, "exit").then(() => {
        throw new Error("Reference fixture exited before readiness.");
      }),
    ]);
    const base = ready.url.replace("localhost", "127.0.0.1");
    let cookie = "";
    async function request(route: string, method = "GET", body?: Record<string, unknown>) {
      return fetch(base + route, {
        method,
        headers: { "content-type": "application/json", cookie },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    }
    async function api(route: string, method = "GET", body?: Record<string, unknown>) {
      const response = await request(route, method, body);
      assert.equal(response.ok, true, `${method} ${route}: ${response.status}`);
      const nextCookie = response.headers
        .getSetCookie()
        .find((value) => value.startsWith("studio_account="));
      if (nextCookie) cookie = nextCookie.split(";")[0];
      return response.json();
    }
    await api("/api/accounts/bootstrap", "POST", {
      username: "administrator",
      password: "fixture administrator password",
    });
    const administratorCookie = cookie;
    await api("/api/accounts/profiles", "POST", {
      id: "artists",
      name: "Artists",
      allModels: true,
    });
    await api("/api/accounts/users", "POST", {
      username: "artist",
      password: "fixture artist password",
      accessProfileId: "artists",
    });
    cookie = "";
    await api("/api/accounts/sign-in", "POST", {
      username: "artist",
      password: "fixture artist password",
    });
    const bytes = await sharp({
      create: { width: 32, height: 16, channels: 3, background: "white" },
    })
      .png()
      .toBuffer();
    const form = new FormData();
    form.append(
      "image",
      new Blob([bytes as Buffer<ArrayBuffer>], { type: "image/png" }),
      "saved-reference.png",
    );
    const uploaded = await fetch(base + "/api/reference-assets/upload", {
      method: "POST",
      headers: { cookie, "X-Studio": "1" },
      body: form,
    });
    assert.equal(uploaded.status, 201);
    const upload = (await uploaded.json()).asset;
    const metadata = (id: string) => api(`/api/reference-assets/${encodeURIComponent(id)}`);
    assert.deepEqual((await metadata(upload.id)).asset, upload);
    assert.equal(
      (await request("/api/reference-assets/missing/subject-mask", "POST")).status,
      404,
      "members can reach subject selection with their own session",
    );
    // The installed app's share target saves the image and opens the composer with it.
    const share = (
      headers: HeadersInit,
      file = new Blob([bytes as Buffer<ArrayBuffer>], { type: "image/png" }),
    ) => {
      const shared = new FormData();
      shared.append("image", file, "shared.png");
      return fetch(base + "/share", { method: "POST", headers, body: shared, redirect: "manual" });
    };
    const sharedReply = await share({ cookie });
    assert.equal(sharedReply.status, 303);
    const sharedId = new URL(sharedReply.headers.get("location")!, base).searchParams.get("shared");
    assert.ok(sharedId, sharedReply.headers.get("location")!);
    assert.equal(
      (await metadata(sharedId)).asset.id,
      upload.id,
      "the same bytes reuse the reference",
    );
    const failedShare = await share({ cookie }, new Blob(["invalid image"], { type: "image/png" }));
    assert.equal(failedShare.status, 303);
    const failedLocation = new URL(failedShare.headers.get("location")!, base);
    assert.equal(failedLocation.searchParams.get("compose"), "1");
    assert.equal(failedLocation.searchParams.get("shareFailed"), "1");
    assert.equal(failedLocation.searchParams.has("shared"), false);
    // Without a session, or from another site, nothing is saved.
    for (const headers of [{}, { cookie, "sec-fetch-site": "cross-site" }] as HeadersInit[])
      assert.equal((await share(headers)).headers.get("location"), "/images");
    // The upload is a gallery image of the artist's, listed only under the Uploads filter.
    assert.equal(
      ((await api("/api/gallery")).items as MediaItem[]).some(
        (item) => item.id === upload.galleryItemId,
      ),
      false,
    );
    const uploads: MediaItem[] = (await api("/api/gallery?uploads=1")).items;
    assert.deepEqual(
      uploads.map((item) => [item.id, item.uploaded, item.type, item.width, item.height]),
      [[upload.galleryItemId, true, "image", 32, 16]],
    );
    for (const route of [
      uploads[0].url,
      `/api/reference-assets/${encodeURIComponent(upload.id)}/media`,
    ]) {
      const media = await request(route);
      assert.equal(media.status, 200, route);
      assert.deepEqual(Buffer.from(await media.arrayBuffer()), bytes);
    }
    const thumbnail = await fetch(
      `${base}/api/reference-assets/${encodeURIComponent(upload.id)}/thumbnail`,
      { headers: { cookie }, redirect: "manual" },
    );
    assert.equal(thumbnail.headers.get("location"), uploads[0].thumbnailUrl);
    const generated: MediaItem[] = [];
    for (const kind of ["image", "video"]) {
      const profile = `custom:test-${kind}`;
      const ack = await api("/api/generate", "POST", {
        kind,
        profileId: profile,
        workflow: profile,
        model: profile,
        prompt: "Neutral reference fixture",
        width: 256,
        height: 256,
        steps: 2,
      });
      const deadline = Date.now() + 10_000;
      let job: { id: string; status: string } | undefined;
      while (Date.now() < deadline) {
        job = ((await api("/api/queue")).jobs as { id: string; status: string }[]).find(
          (item) => item.id === ack.jobId,
        );
        if (["completed", "failed", "cancelled"].includes(job!.status)) break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      assert.equal(job!.status, "completed");
      generated.push(
        ((await api("/api/gallery")).items as MediaItem[]).find(
          (item) => item.jobId === ack.jobId,
        )!,
      );
    }
    const [image, video] = generated;
    const imageAsset = (
      await api("/api/reference-assets/from-gallery", "POST", { galleryItemId: image.id })
    ).asset;
    const lastFrame = (
      await api("/api/reference-assets/from-gallery", "POST", {
        galleryItemId: video.id,
        frame: "last",
      })
    ).asset;
    assert.deepEqual((await metadata(imageAsset.id)).asset, imageAsset);
    assert.deepEqual((await metadata(lastFrame.id)).asset, lastFrame);
    const frameAt = (
      await api("/api/reference-assets/from-gallery", "POST", {
        galleryItemId: video.id,
        frame: 1500,
      })
    ).asset;
    assert.match(frameAt.id, /:frame-1500$/);
    assert.deepEqual((await metadata(frameAt.id)).asset, frameAt);
    const legacy = (await metadata(image.id)).asset;
    assert.equal(legacy.id, image.id);
    assert.equal(legacy.url, imageAsset.url);
    assert.equal(legacy.width, imageAsset.width);
    cookie = administratorCookie;
    for (const id of [upload.id, imageAsset.id, lastFrame.id]) {
      const route = `/api/reference-assets/${encodeURIComponent(id)}`;
      assert.equal((await request(route)).status, 404);
      assert.equal((await request(`${route}/subject-mask`, "POST")).status, 404);
    }
  },
);
