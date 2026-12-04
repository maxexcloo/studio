import assert from "node:assert/strict";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import express from "express";

import type { GenerationInput } from "../../shared/queue.ts";
import { fakeStudio } from "../fixtures/fake-studio.ts";
import { temporaryFolder } from "../fixtures/temporary.ts";
import { closeRuntimeDatabase, databaseFile, runtimeDatabase } from "../persistence/runtime.ts";

process.env.STUDIO_DATA_DIR = temporaryFolder("studio-mcp-assistant-runtime-");
const { createChatAssistantMemory } = await import("./assistant.ts");
const { registerMcpRoutes } = await import("./mcp.ts");

const gateway = {
  STUDIO_ASSISTANT_URL: "http://fixture-writer.invalid:4000",
  STUDIO_ASSISTANT_KEY: "fixture-writer-key",
  STUDIO_ASSISTANT_CLOUD_MODEL: "cloud/auto",
};
const profile = {
  id: "fixture-image",
  kind: "image",
  family: "flux",
  label: "Fixture Image",
  model: "fixture.safetensors",
  workflow: "fixture-image",
  ready: true,
  capabilities: { negativePrompt: true },
  defaults: { width: 512, height: 512, steps: 4 },
  options: { loras: ["glow.safetensors"] },
  mediaInputs: [],
};
type AuthenticateAccount = NonNullable<
  Parameters<typeof registerMcpRoutes>[1]["authenticateAccountToken"]
>;
const tokens: Record<string, ReturnType<AuthenticateAccount>> = {
  "assistant-token-long-enough-for-the-fixture-0001": {
    userId: "with",
    role: "user",
    authenticated: true,
    generationProfiles: [profile.id],
    features: { loras: true, promptAssistant: true },
  },
  "assistant-token-long-enough-for-the-fixture-0002": {
    userId: "without",
    role: "user",
    authenticated: true,
    generationProfiles: [profile.id],
    features: { loras: true, promptAssistant: false },
  },
};

async function fixture(t: TestContext, environment: NodeJS.ProcessEnv = gateway) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-mcp-assistant-"));
  const app = express();
  app.use(express.json({ limit: "30mb" }));
  const asked: { operation: string; body: GenerationInput; authorization?: string }[] = [];
  const submitted: GenerationInput[] = [];
  app.get("/api/models", (_req, res) =>
    res.json({ profiles: [profile], defaults: { imageModel: profile.id } }),
  );
  app.get("/api/loras/info", (_req, res) =>
    res.json({
      ok: true,
      loras: { "glow.safetensors": { families: ["flux"], triggers: ["glowfx"], title: "Glow" } },
    }),
  );
  app.post("/api/assistant/:operation", (req, res) => {
    asked.push({
      operation: req.params.operation,
      body: req.body,
      authorization: req.headers.authorization,
    });
    if (req.params.operation === "rewrite")
      return res.json(
        req.body.prompt === "fail"
          ? {
              ok: true,
              prompt: "fail",
              source: "fallback",
              reason: "timeout",
              preset: req.body.preset ?? "guide",
            }
          : {
              ok: true,
              prompt: `A ${req.body.preset} cabin at dusk.`,
              preset: req.body.preset,
              model: "cloud/auto",
              source: "assistant",
              referencesRead: false,
            },
      );
    if (req.params.operation === "negative")
      return res.json({ ok: true, negative: "blurry", unused: false });
    res.json({
      ok: true,
      loras: [
        {
          name: "glow.safetensors",
          title: "Glow",
          strength: 0.8,
          triggers: ["glowfx"],
          reason: "Glow",
        },
      ],
    });
  });
  app.post("/api/generate", (req, res) => {
    submitted.push(req.body);
    res.json({ jobId: `job-${submitted.length}` });
  });
  app.get("/api/jobs/:id", (_req, res) => res.json({ status: "running", outputs: [] }));
  app.get("/api/queue", (_req, res) => res.json({ jobs: [] }));
  let base: string;
  registerMcpRoutes(app, {
    baseUrl: () => base,
    domainRequest: fakeStudio(() => base),
    dataDir,
    environment: { STUDIO_MCP_PUBLIC_URL: "https://studio.example.test", ...environment },
    accountMode: true,
    authenticateAccountToken: (token) => tokens[token ?? ""] || null,
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const clients: Client[] = [];
  t.after(async () => {
    await Promise.allSettled(clients.map((client) => client.close()));
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const client = async (token: string) => {
    const connected = new Client(
      { name: "assistant-fixture", version: "1.0.0" },
      { capabilities: {} },
    );
    clients.push(connected);
    await connected.connect(
      new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
      }),
    );
    return connected;
  };
  return { asked, submitted, client };
}
const names = async (client: Client) => (await client.listTools()).tools.map((tool) => tool.name);
type AssistantReply = {
  prompt: string;
  template?: string;
  profile_id?: string;
  unchanged?: boolean;
  loras: { name: string; triggers: string[] }[];
};
const data = (result: CallToolResult): AssistantReply => {
  assert.notEqual(result.isError, true, JSON.stringify(result.content));
  return JSON.parse(result.content.find((item) => item.type === "text")!.text);
};
const call = (client: Client, name: string, args: Record<string, unknown>) =>
  client.callTool({ name, arguments: args }) as Promise<CallToolResult>;

test("the assistant tools are only offered with a gateway and the Prompt Assistant feature", async (t) => {
  const f = await fixture(t);
  const online = await names(await f.client("assistant-token-long-enough-for-the-fixture-0001"));
  const without = await names(await f.client("assistant-token-long-enough-for-the-fixture-0002"));
  for (const name of ["rewrite_prompt", "suggest_negative", "suggest_loras"]) {
    assert.ok(online.includes(name), name);
    assert.equal(without.includes(name), false, name);
  }
  const offline = await fixture(t, {});
  assert.equal(
    (
      await names(await offline.client("assistant-token-long-enough-for-the-fixture-0001"))
    ).includes("rewrite_prompt"),
    false,
  );
});

test("the tools call the shared engine with the account credential, and Generate records what the chat used", async (t) => {
  const f = await fixture(t);
  const client = await f.client("assistant-token-long-enough-for-the-fixture-0001");
  const written = data(
    await call(client, "rewrite_prompt", {
      prompt: "a cabin",
      profile_id: "Fixture Image",
      template: "cinematic",
      context: "Mara hid here after the war.",
    }),
  );
  assert.deepEqual(
    [written.prompt, written.template, written.profile_id],
    ["A cinematic cabin at dusk.", "cinematic", profile.id],
  );
  assert.equal(f.asked[0].authorization, "Bearer assistant-token-long-enough-for-the-fixture-0001");
  // The chat's backstory goes to the writer with the prompt.
  assert.equal(f.asked[0].body.context, "Mara hid here after the war.");
  assert.deepEqual(
    data(await call(client, "suggest_negative", { prompt: "a cabin", profile_id: profile.id })),
    { negative: "blurry" },
  );
  assert.deepEqual(
    data(
      await call(client, "suggest_loras", {
        prompt: "a cabin",
        profile_id: profile.id,
        negative_prompt: "lit windows",
      }),
    ).loras.map((item) => [item.name, item.triggers]),
    [["glow.safetensors", ["glowfx"]]],
  );
  assert.equal(f.asked.at(-1)!.body.negative, "lit windows");
  const fallback = data(
    await call(client, "rewrite_prompt", { prompt: "fail", profile_id: profile.id }),
  );
  assert.equal(fallback.unchanged, true);
  assert.equal("preset" in f.asked.at(-1)!.body, false);
  assert.equal(fallback.template, "guide");
  await call(client, "generate", {
    prompts: [written.prompt],
    profile_id: profile.id,
    loras: [{ name: "glow.safetensors" }],
  });
  assert.deepEqual(f.submitted[0].assistant, {
    preset: "cinematic",
    model: "cloud/auto",
    source: "chat",
    lorasSuggested: ["glow.safetensors"],
  });
  await call(client, "generate", {
    prompts: ["Something the chat wrote itself"],
    profile_id: profile.id,
  });
  assert.equal(f.submitted[1].assistant, undefined);
});

test("the chat memory matches prompts loosely, per owner, and forgets after a while", () => {
  let clock = 0;
  const memory = createChatAssistantMemory({ now: () => clock });
  memory.rewrote("a", "A  Cabin at dusk.", { preset: "enhance", model: "m" });
  memory.suggested("a", ["x.safetensors"]);
  assert.deepEqual(
    memory.record(
      "a",
      ["a cabin at dusk."],
      [{ name: "x.safetensors" }, { name: "y.safetensors" }],
    ),
    { preset: "enhance", model: "m", source: "chat", lorasSuggested: ["x.safetensors"] },
  );
  assert.equal(memory.record("b", ["a cabin at dusk."]), null);
  clock = 7 * 60 * 60 * 1000;
  assert.equal(memory.record("a", ["a cabin at dusk."]), null);
});

test("what the chat wrote is kept on disk, so a Generate after a restart still records it", (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-mcp-assistant-memory-"));
  t.after(() => {
    closeRuntimeDatabase(dataDir);
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  let clock = 1000;
  const before = createChatAssistantMemory({ now: () => clock, dataDir });
  before.rewrote("owner-a", "A cabin at dusk.", { preset: "cinematic", model: "cloud/auto" });
  before.suggested("owner-a", ["glow.safetensors"]);
  assert.equal((fs.statSync(databaseFile(dataDir)).mode & 0o777).toString(8), "600");
  const after = createChatAssistantMemory({ now: () => clock, dataDir });
  assert.deepEqual(after.record("owner-a", ["a cabin at dusk."], [{ name: "glow.safetensors" }]), {
    preset: "cinematic",
    model: "cloud/auto",
    source: "chat",
    lorasSuggested: ["glow.safetensors"],
  });
  clock += 7 * 60 * 60 * 1000;
  assert.equal(
    createChatAssistantMemory({ now: () => clock, dataDir }).record("owner-a", [
      "a cabin at dusk.",
    ]),
    null,
    "old records are dropped on load",
  );
  runtimeDatabase(dataDir)
    .prepare("UPDATE studio_documents SET value = '{ broken' WHERE name = 'mcp-assistant'")
    .run();
  assert.equal(
    createChatAssistantMemory({
      now: () => clock,
      dataDir,
      log: { info: () => "", warn: () => "", error: () => "" },
    }).record("owner-a", ["a cabin at dusk."]),
    null,
    "an unreadable record starts afresh",
  );
});
