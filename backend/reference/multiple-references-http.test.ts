import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import sharp from "sharp";

import type { Profile } from "../../shared/profiles.ts";
import type { Graph } from "../domain/workflow-modes.ts";
import { fixtureObjectInfo, startFakeComfy } from "../fixtures/fake-comfy.ts";
import { testVideoProfile } from "../fixtures/test-workflows.ts";
import { closeRuntimeDatabase } from "../persistence/runtime.ts";

test(
  "declared references reach the requested Comfy graph bindings",
  { timeout: 30_000 },
  async (t) => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "studio-ten-references-"));
    const raw = JSON.parse(
      fs.readFileSync(
        new URL("../fixtures/profiles/flux3-klein-base-10-references.json", import.meta.url),
        "utf8",
      ),
    ) as { graph: Graph; studio: { id: string; imageModes?: Record<string, { graph: Graph }> } };
    fs.mkdirSync(path.join(directory, "workflows"));
    fs.writeFileSync(
      path.join(directory, "workflows", `${raw.studio.id}.json`),
      JSON.stringify(raw),
    );
    const { studio: videoMeta, ...videoGraph } = testVideoProfile;
    const subject = { id: "subject", role: "reference", control: { node: "9", input: "image" } };
    (videoGraph as Graph)[9] = { class_type: "LoadImage", inputs: { image: "" } };
    fs.writeFileSync(
      path.join(directory, "workflows", `${videoMeta.id}.json`),
      JSON.stringify({
        studio: { ...videoMeta, mediaInputs: [subject] },
        graph: videoGraph,
      }),
    );
    const info: Record<string, { input?: { required: Record<string, unknown[]> } }> =
      fixtureObjectInfo();
    for (const graph of [
      raw.graph,
      videoGraph,
      ...Object.values(raw.studio.imageModes || {})
        .map((mode) => mode.graph)
        .filter(Boolean),
    ]) {
      for (const node of Object.values(graph)) {
        info[node.class_type] ||= { input: { required: {} } };
        for (const [key, value] of Object.entries(node.inputs || {})) {
          if (typeof value === "string" && value) {
            const input = (info[node.class_type].input ||= { required: {} });
            input.required ||= {};
            const options = input.required[key]?.[0];
            input.required[key] = [
              [...new Set([...(Array.isArray(options) ? options : []), value])],
            ];
          }
        }
      }
    }
    const outputFiles = new Map();
    const worker = await startFakeComfy({ objectInfo: info, outputFiles });
    const child = fork(fileURLToPath(new URL("../index.ts", import.meta.url)), [], {
      env: {
        PATH: process.env.PATH,
        PORT: "0",
        HOST: "127.0.0.1",
        STUDIO_ENV_FILE: "/dev/null",
        STUDIO_DATA_DIR: directory,
        STUDIO_IMAGE_SEARCH: "0",
        STUDIO_WORKERS: JSON.stringify([
          { id: "chosen", name: "Chosen", url: worker.url, capabilities: ["image", "video"] },
        ]),
      },
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    t.after(async () => {
      const stopped = child.exitCode === null ? once(child, "exit") : undefined;
      child.kill("SIGTERM");
      await stopped;
      await worker.close();
      closeRuntimeDatabase(directory);
      fs.rmSync(directory, { recursive: true, force: true });
    });
    const [ready] = await Promise.race([
      once(child, "message"),
      once(child, "exit").then(() => {
        throw new Error("Reference fixture exited before readiness");
      }),
    ]);
    const base = ready.url.replace("localhost", "127.0.0.1");
    async function api(route: string, body?: Record<string, unknown>) {
      const response = await fetch(base + route, {
        method: body === undefined ? "GET" : "POST",
        headers: { "Content-Type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: response.status, body: await response.json() };
    }
    type FixtureProfile = Omit<Profile, "mediaInputs"> & {
      mediaInputs: { id: string; control: { node: string; input: string } }[];
    };
    const { profiles }: { profiles: FixtureProfile[] } = (await api("/api/models")).body;
    const profile = profiles.find((profile) => profile.id === `custom:${raw.studio.id}`);
    const video = profiles.find((profile) => profile.id === `custom:${videoMeta.id}`);
    assert.ok(video?.editReferences && video.mediaInputs[0]?.id === subject.id);

    assert.ok(profile, "the real ten-slot profile is offered by the worker catalogue");
    assert.equal(profile.mediaInputs.length, 10);
    const [image, panel, other] = await Promise.all(
      ["white", "blue", "red"].map((background) =>
        sharp({ create: { width: 32, height: 32, channels: 3, background } })
          .png()
          .toBuffer(),
      ),
    );
    outputFiles.set("fixture.png", image);
    const assetIds: string[] = [];
    for (let index = 0; index < 10; index++) {
      const form = new FormData();
      form.append(
        "image",
        new Blob([[image, panel, other][index] || image], { type: "image/png" }),
        `reference-${index}.png`,
      );
      const response = await fetch(base + "/api/reference-assets/upload", {
        method: "POST",
        headers: { "X-Studio": "1" },
        body: form,
      });
      assert.equal(response.status, 201);
      assetIds.push((await response.json()).asset.id);
    }
    const references = profile.mediaInputs.map((slot, index) => ({
      slot: slot.id,
      assetId: assetIds[index],
    }));
    // Reusing an owned asset in another explicit role must remain a second binding.
    references[9].assetId = references[0].assetId;
    const input = {
      ...profile.defaults,
      profileId: profile.id,
      kind: "image",
      model: profile.model,
      workflow: profile.workflow,
      prompt: "Combine these ten references",
      count: 1,
      referenceAssets: references,
    };
    const excess = await api("/api/generate", {
      ...input,
      referenceAssets: [...references, references[0]],
    });
    assert.equal(excess.status, 400);
    assert.match(excess.body.error, /accepts at most 1 image/);
    const unknown = await api("/api/generate", {
      ...input,
      referenceAssets: [...references, { slot: "not-declared", assetId: assetIds[0] }],
    });
    assert.equal(unknown.status, 400);
    assert.match(unknown.body.error, /does not accept reference slot/);
    const submitted = worker.nextPrompt();
    const accepted = await api("/api/generate", input);
    assert.equal(accepted.status, 200);
    const job = (await api("/api/queue")).body.jobs.find(
      (job: { id: string }) => job.id === accepted.body.jobId,
    );
    assert.deepEqual(job.input.referenceAssets, references);
    const actual = await submitted;
    assert.equal(worker.uploads.length, 10);
    for (const [index, slot] of profile.mediaInputs.entries())
      assert.equal(
        actual.prompt![slot.control.node].inputs[slot.control.input],
        `fixture-input-${index + 1}.png`,
      );
    assert.equal(worker.prompts.length, 1);
  },
);
