import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

import sharp from "sharp";

import type { Profile } from "../../shared/profiles.ts";
import { fixtureObjectInfo, startFakeComfy } from "../fixtures/fake-comfy.ts";
import { clusterDns, fakeKubernetes, serviceUrl } from "../fixtures/fake-kubernetes.ts";
import { writeTestWorkflows } from "../fixtures/test-workflows.ts";

async function cancellationFixture(t: TestContext, lostAcknowledgement = false) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "studio-generation-cancel-"));
  writeTestWorkflows(path.join(directory, "runtime"));
  const info = fixtureObjectInfo();
  info.CheckpointLoaderSimple.input.required.ckpt_name[0] = ["sd_xl_base_1.0.safetensors"];
  const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: "white" } })
    .png()
    .toBuffer();
  type Prompt = Parameters<
    NonNullable<NonNullable<Parameters<typeof startFakeComfy>[0]>["acknowledgePrompt"]>
  >[0];
  const { promise: pendingAcknowledgement, resolve: dropAcknowledgement } =
    Promise.withResolvers<void>();
  const { promise: providerAccepted, resolve: acceptedByWorker } = Promise.withResolvers<Prompt>();
  const worker = await startFakeComfy({
    objectInfo: info,
    ...(lostAcknowledgement
      ? {
          acknowledgePrompt: async (prompt) => {
            acceptedByWorker(prompt);
            await pendingAcknowledgement;
            return false;
          },
        }
      : {}),
    outputFiles: new Map([["own.png", png]]),
  });
  // Media and text share the one GPU; media starts running.
  const gpu = { pool: "gpu", gpus: 1 };
  const kube = fakeKubernetes(
    [
      {
        namespace: "gpu",
        name: "media",
        replicas: 1,
        workload: { ...gpu, kind: "image", url: worker.url },
      },
      { namespace: "gpu", name: "text" },
    ],
    { tickOnRead: true },
  );
  const operations = kube.log;
  const engine = http.createServer(kube.handle);
  engine.listen(0, "127.0.0.1");
  await once(engine, "listening");
  const text = http.createServer((request, response) => {
    if (request.url === "/health") return response.end("{}");
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ choices: [{ message: { content: "Fixture text" } }] }));
  });
  text.listen(0, "127.0.0.1");
  await once(text, "listening");
  kube.deployments.get("gpu/text")!.workload = {
    ...gpu,
    kind: "image",
    annotations: { "studio.excloo.dev/capabilities": "text" },
    url: `http://127.0.0.1:${(text.address()! as import("node:net").AddressInfo).port}`,
  };
  const launch = () =>
    fork(fileURLToPath(new URL("../index.ts", import.meta.url)), [], {
      execArgv: [...process.execArgv, ...clusterDns],
      env: {
        PATH: process.env.PATH,
        PORT: "0",
        HOST: "127.0.0.1",
        STUDIO_ENV_FILE: "/dev/null",
        STUDIO_DATA_DIR: path.join(directory, "runtime"),
        STUDIO_WORKERS: JSON.stringify([
          {
            id: "chosen",
            name: "Chosen",
            url: serviceUrl("gpu", "media", worker.url),
            capabilities: ["image"],
          },
        ]),
        STUDIO_KUBERNETES_GPUS: JSON.stringify({ gpu: 1 }),
        STUDIO_KUBERNETES_URL: `http://127.0.0.1:${(engine.address()! as import("node:net").AddressInfo).port}`,
        STUDIO_KUBERNETES_NAMESPACES: "gpu",
        STUDIO_LOCAL_TEXT_MODEL: "local/auto",
      },
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
  let child = launch();
  t.after(async () => {
    worker.setDown(false);
    const stopped = child.exitCode === null ? once(child, "exit") : undefined;
    child.kill("SIGTERM");
    await stopped;
    await worker.close();
    for (const server of [engine, text]) {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const [ready] = await Promise.race([
    once(child, "message"),
    once(child, "exit").then(() => {
      throw new Error("Cancellation fixture exited before readiness");
    }),
  ]);
  let base = ready.url.replace("localhost", "127.0.0.1");
  const recordedJob = (id: string) => {
    const db = new DatabaseSync(path.join(directory, "runtime", "studio.sqlite"), {
      readOnly: true,
    });
    try {
      return JSON.parse(
        db.prepare("SELECT record FROM studio_queue WHERE id = ?").get(id)!.record as string,
      );
    } finally {
      db.close();
    }
  };
  const api = async (route: string, body?: Record<string, unknown>, headers = {}) => {
    const response = await fetch(base + route, {
      method: body === undefined ? "GET" : "POST",
      headers: { "Content-Type": "application/json", ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const payload = response.headers.get("content-type")?.includes("application/json")
      ? await response.json()
      : (await response.arrayBuffer(), {});
    return { status: response.status, body: payload };
  };
  const waitFor = async <T>(read: () => Promise<T>, condition: (value: T) => boolean) => {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const value = await read();
      if (condition(value)) return value;
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    throw new Error("Cancellation fixture did not reach the observed provider state");
  };
  const { profiles }: { profiles: Profile[] } = (await api("/api/models")).body;
  const profile = profiles.find((profile) => profile.id === "custom:test-image");
  assert.ok(profile);
  const submitted = worker.nextPrompt();
  const accepted = await api("/api/generate", {
    ...profile.defaults,
    kind: "image",
    profileId: profile.id,
    workflow: profile.workflow,
    model: profile.model,
    prompt: "Neutral white teapot",
    width: 64,
    height: 64,
    steps: 2,
  });
  assert.equal(accepted.status, 200);
  const prompt = await (lostAcknowledgement ? providerAccepted : submitted);
  const job = async () => {
    const {
      jobs,
    }: {
      jobs: {
        id: string;
        status: string;
        reason: string;
        cancelling?: boolean;
        items: { url: string }[];
      }[];
    } = (await api("/api/queue")).body;
    return jobs.find(({ id }) => id === accepted.body.jobId)!;
  };
  if (lostAcknowledgement) {
    assert.equal((await api(`/api/queue/${accepted.body.jobId}/cancel`, {})).status, 200);
    worker.setDown(true);
    dropAcknowledgement();
    await waitFor(job, (job) => /Checking the recorded generation/.test(job.reason));
    const exited = once(child, "exit");
    child.kill("SIGTERM");
    await exited;
    worker.setDown(true);
    child = launch();
    const [restarted] = await once(child, "message");
    base = restarted.url.replace("localhost", "127.0.0.1");
  }
  worker.setDown(true);
  if (!lostAcknowledgement)
    assert.equal((await api(`/api/queue/${accepted.body.jobId}/cancel`, {})).status, 503);
  worker.setDown(false);
  // The worker accepts an interrupt request but deliberately leaves this prompt running.
  await waitFor(
    async () => worker.requests.filter((request) => request.pathname === "/interrupt"),
    (requests) => requests.length > 0,
  );
  const active = await job();
  assert.equal(recordedJob(active.id).cancelRequested, true);
  assert.equal(active.status, "running");
  assert.equal(active.cancelling, true);
  // An administrator switches the GPU to text; the change waits for the cancelled job.
  const preview = await api("/api/runtime/preview", { workloads: ["text"] });
  assert.equal(preview.status, 200);
  const apply = await api("/api/runtime/apply", {
    workloads: ["text"],
    signature: preview.body.signature,
  });
  assert.equal(apply.status, 202);
  assert.equal(operations.length, 0);
  const save = Object.entries(prompt.prompt!).find(
    ([, node]) => node.class_type === "SaveImage",
  )![0];
  worker.finish(prompt.id, {
    outputs: { [save]: { images: [{ filename: "own.png", type: "output", subfolder: "" }] } },
  });
  worker.send(accepted.body.jobId, { type: "execution_success", data: { prompt_id: prompt.id } });
  const completed = await waitFor(job, (job) => job.status === "completed");
  assert.equal(recordedJob(completed.id).cancelRequested, true);
  assert.equal(completed.items.length, 1);
  assert.equal(new URL(completed.items[0].url, base).searchParams.get("type"), "media");
  const saved = await fetch(new URL(completed.items[0].url, base));
  assert.equal(saved.status, 200);
  assert.ok((await saved.arrayBuffer()).byteLength > 0);
  // The switch waited for the saved output; now it stops media, waits for its pod and starts text.
  await waitFor(
    async () => operations,
    (list) => list.includes("scale gpu/text 1"),
  );
  assert.deepEqual(operations, ["scale gpu/media 0", "gone gpu/media", "scale gpu/text 1"]);
  assert.equal(worker.prompts.length, 1);
}

for (const lost of [false, true])
  test(
    lost
      ? "lost generation acknowledgement and cancellation recover after restart without resubmission"
      : "cancelled generation holds GPU admission until provider stops and outputs save",
    { timeout: 30_000 },
    (t) => cancellationFixture(t, lost),
  );
