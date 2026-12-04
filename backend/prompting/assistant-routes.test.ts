import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";

import express, { type Express } from "express";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-assistant-routes-"));
process.env.STUDIO_DATA_DIR = dir;
process.env.STUDIO_ENV_FILE = path.join(dir, "studio-env");
const {
  registerAssistantRoutes,
  deploymentTextModel,
  assistantRecord,
  describeExternalImage,
  imageFromDataUrl,
} = await import("./assistant-routes.ts");
const { createAssistant } = await import("./assistant.ts");
const { builtInAccessProfile, effectiveAccountAccess } =
  await import("../account/account-policy.ts");
const { findDirectRoute } = await import("../domain/direct-route.ts");
// A synthetic Uncensored preset/theme, so an account with Uncensored Models has one to see: the
// live deployment's own uncensored wording is not test data.
const { seedUncensoredStyles } = await import("../fixtures/uncensored-styles.ts");
const styleStore = seedUncensoredStyles(dir);

type RouteOptions = NonNullable<Parameters<typeof registerAssistantRoutes>[1]>;
type Profile = Awaited<ReturnType<NonNullable<RouteOptions["profiles"]>>>[number];
type Engine = NonNullable<RouteOptions["engine"]>;
type Describe = NonNullable<Parameters<Engine["describe"]>[0]>;
type AccountRequest = Parameters<NonNullable<RouteOptions["profiles"]>>[0];
type Account = NonNullable<AccountRequest["studioAccount"]> & { features: Record<string, boolean> };
type MenuEntry = { id: string; description?: string; group?: string; uncensored?: boolean };
type Catalogue = {
  presets: MenuEntry[];
  themes: MenuEntry[];
  changes: MenuEntry[];
  modifiers: MenuEntry[];
  models: string[];
  defaultPreset: string;
  writingModel: string;
  uncensored: boolean;
  available: boolean;
  loras: boolean;
  noNegative: string[];
};
const environment = {
  STUDIO_ASSISTANT_URL: "http://bifrost.invalid:4000",
  STUDIO_ASSISTANT_KEY: "fixture-key",
  STUDIO_ASSISTANT_CLOUD_MODEL: "cloud/auto",
  STUDIO_ASSISTANT_UNCENSORED_CLOUD_MODEL: "cloud/uncensored",
};
const plain = {
  id: "custom:plain",
  label: "Plain Image",
  kind: "image",
  family: "krea2",
} as Profile;
const uncensored = {
  id: "custom:uncensored",
  label: "Uncensored Image",
  kind: "image",
  family: "krea2",
  uncensored: true,
} as Profile;
const user = builtInAccessProfile;
const profiles = {
  user,
  uncensored: {
    ...user,
    id: "uncensored",
    features: { ...user.features, uncensoredModels: true, loras: true },
  },
};
const accounts = {
  admin: { id: "a1", role: "administrator" },
  user: { id: "u1", role: "user", accessProfileId: "user" },
  uncensored: { id: "u3", role: "user", accessProfileId: "uncensored" },
};

test("external image descriptions use the account's writer and send only the decoded image", async () => {
  const account = effectiveAccountAccess(accounts.user, profiles);
  const signal = new AbortController().signal;
  const image = {
    bytes: Buffer.from("R0lGODlhAQABAPAAAAAAAAAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==", "base64"),
    mime: "image/gif",
    signal,
  };
  const engine = {
    supportsVision(writer: Parameters<Engine["supportsVision"]>[0]) {
      assert.equal(writer!.uncensored, false);
      return true;
    },
    describe({ images, explicit, signal: stop, writer }: Describe) {
      assert.equal(explicit, false);
      assert.equal(writer!.uncensored, false);
      assert.equal(stop, signal);
      assert.equal(images!.length, 1);
      assert.equal(images![0].mime, "image/jpeg");
      return { available: true, prompt: "A black square", negative: "" };
    },
  };
  assert.deepEqual(
    await describeExternalImage(engine as unknown as Engine, account as Account, image),
    {
      prompt: "A black square",
      negative: "",
    },
  );
  await assert.rejects(
    describeExternalImage(engine as unknown as Engine, account as Account, {
      ...image,
      bytes: Buffer.alloc(1),
    }),
    {
      status: 422,
    },
  );
});

const encoder = new TextEncoder();
const calls: { model: string; messages: { content: string }[] }[] = [];
const likes: { profile: string; limit: number | undefined }[] = [];
const fetchImpl: typeof fetch = async (url, options = {}) => {
  if (String(url).endsWith("/v1/models"))
    return Response.json({
      data: [{ id: "cloud/auto" }, { id: "cloud/uncensored" }, { id: "local/auto" }],
    });
  const body = JSON.parse(options.body as string);
  calls.push(body);
  if (body.stream)
    return new Response(
      new ReadableStream({
        start(controller) {
          for (const piece of ["A cabin", " at dusk."])
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({ choices: [{ delta: { content: piece } }] })}\n\n`,
              ),
            );
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
          controller.close();
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    );
  return Response.json({
    choices: [
      {
        message: {
          content: body.messages[0].content.startsWith("You help edit one field")
            ? "Quiet waterfront streets in soft morning light."
            : body.messages[0].content.startsWith("You write negative prompts")
              ? "blurry"
              : body.messages[0].content.startsWith("You rewrite")
                ? "A cabin at dusk."
                : '{"loras": [{"name": "cabin.safetensors", "strength": 0.8, "reason": "Cabins"}]}',
        },
      },
    ],
  });
};

const app = express();
app.use(express.json({ limit: "25mb" }));
app.use((req, _res, next) => {
  const name = req.headers["x-test-account"];
  if (typeof name === "string")
    (req as AccountRequest).studioAccount = effectiveAccountAccess(
      accounts[name as keyof typeof accounts],
      profiles,
      [plain.id, uncensored.id],
    ) as Account;
  next();
});
const engine = createAssistant(environment, { fetchImpl, log: {} });
const loras = [
  {
    name: "cabin.safetensors",
    info: { title: "Cabin", families: ["krea2"], triggers: ["cabinx"] },
  },
];
registerAssistantRoutes(app, {
  engine,
  // A stopped workload's text model is offered too, though the gateway lists only running ones.
  workloadModels: () => ["local/auto", "local/stopped", "local/qwen3.8-27b-iq4r"],
  profiles: async (req) =>
    [plain, uncensored].filter(
      (profile) =>
        !req.studioAccount ||
        req.studioAccount.role === "administrator" ||
        !profile.uncensored ||
        (req.studioAccount as Account).features.uncensoredModels,
    ),
  guide: (profile) =>
    profile.id === uncensored.id
      ? { summary: "Tags.", negative: { effect: "none" } }
      : { summary: "Lead with light.", presets: { guide: "Keep the custom guide layout." } },
  loras: async () => loras,
  liked: async (_req, profile, limit) => {
    likes.push({ profile: profile.id, limit });
    return {
      examples: [`a liked prompt ${"x".repeat(200)} omitted ending`, "two", "three", "four"],
      loras: [],
    };
  },
  // Prompt Writing uses this account's taste, with its guidance and exclusions.
  taste: () => ({
    on: true,
    guidance: "Keep it photographic.",
    prefer: "",
    learnt: "",
    exclusions: ["smoking"],
  }),
});
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address()! as import("node:net").AddressInfo).port}`;
test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(dir, { recursive: true, force: true });
});
const post = async (
  route: string,
  body: Record<string, unknown>,
  account?: string,
  headers = {},
) => {
  const response = await fetch(base + route, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(account ? { "x-test-account": account } : {}),
      ...headers,
    },
    body: JSON.stringify(body),
  });
  return {
    status: response.status,
    type: response.headers.get("content-type") || "",
    text: await response.text(),
  };
};
const get = async (route: string, account?: string): Promise<Catalogue> =>
  (await fetch(base + route, { headers: account ? { "x-test-account": account } : {} })).json();

test("Template catalogue reads the same account-filtered menus without looking up models", async () => {
  const catalogueApp = express();
  const fail = () => assert.fail("Template metadata must not load any model or profile");
  registerAssistantRoutes(catalogueApp, {
    engine: { listModels: fail, supportsVision: fail, model: fail } as unknown as Engine,
    profiles: fail,
    workloadModels: fail,
  });
  const route = "/api/assistant";
  const direct = findDirectRoute(catalogueApp, "GET", route);
  assert.ok(direct);
  const catalogue = async (account: Account) => {
    const result = await direct.run(account, { params: direct.params, query: { templates: "1" } });
    assert.ok("payload" in result);
    return result;
  };
  const accountsFor = (name: string) =>
    effectiveAccountAccess(accounts[name as keyof typeof accounts], profiles, [
      plain.id,
      uncensored.id,
    ]) as Account;
  const plainAccount = accountsFor("user");
  for (const name of ["user", "uncensored"]) {
    const { status, payload } = await catalogue(accountsFor(name));
    const { presets, themes, changes, modifiers, defaultPreset } = await get(route, name);
    assert.equal(status, 200);
    assert.deepEqual(payload, {
      ok: true,
      available: true,
      presets,
      themes,
      changes,
      modifiers,
      defaultPreset,
    });
    assert.equal(
      [...presets, ...themes, ...changes, ...modifiers].some(({ uncensored }) => uncensored),
      name === "uncensored",
    );
    assert.equal(changes.find(({ id }) => id === "relight")!.group, "Lighting & Weather");
    assert.ok(changes.every((style: MenuEntry) => !Object.hasOwn(style, "instruction")));
  }
  const denied = await catalogue({
    ...plainAccount,
    features: { ...plainAccount.features, promptAssistant: false },
  });
  assert.deepEqual(denied.payload, {
    ok: true,
    available: false,
    presets: [],
    themes: [],
    changes: [],
  });
});

test("A project brief suggestion can fill an empty field and responds only with that text", async () => {
  const route = "/api/assistant/project-brief";
  const input = { name: "Harbour Study", brief: { description: "Waterfront streets" } };
  assert.equal((await post(route, { ...input, field: "loras" }, "admin")).status, 400);
  const result = await post(route, { ...input, field: "styles" }, "admin");
  assert.equal(result.status, 200, result.text);
  assert.deepEqual(JSON.parse(result.text), {
    text: "Quiet waterfront streets in soft morning light.",
  });
  const { messages } = calls.at(-1)!;
  assert.match(messages[0].content, /When the field is empty, suggest/);
  assert.deepEqual(JSON.parse(messages[1].content), { field: "styles", ...input });
});

test("the assistant is for every account, and only for profiles the account may use", async () => {
  const status = await get("/api/assistant", "user");
  const relight = status.changes.find(({ id }) => id === "relight")!;
  assert.equal(relight.group, "Lighting & Weather");
  assert.equal("instruction" in relight, false);
  assert.deepEqual(
    [
      status.available,
      status.uncensored,
      status.loras,
      status.presets.map((preset: MenuEntry) => preset.id),
    ],
    [
      true,
      false,
      false,
      [
        "candid",
        "cinematic",
        "concise",
        "enhance",
        "fix",
        "illustration",
        "photographic",
        "portrait",
        "guide",
        "structure",
        "custom",
      ],
    ],
  );
  assert.equal(
    (await post("/api/assistant/rewrite", { profileId: uncensored.id, prompt: "a cabin" }, "user"))
      .status,
    404,
    "an uncensored profile this account can't use",
  );
  assert.equal(
    (
      await post(
        "/api/assistant/rewrite",
        { profileId: "custom:missing", prompt: "a cabin" },
        "admin",
      )
    ).status,
    404,
  );
  const previouslyLookedUp = likes.length;
  const json = await post(
    "/api/assistant/rewrite",
    { profileId: plain.id, prompt: "a cabin", preset: "concise" },
    "user",
  );
  assert.equal(json.status, 200);
  assert.deepEqual(
    [JSON.parse(json.text).prompt, JSON.parse(json.text).source],
    ["A cabin at dusk.", "assistant"],
  );
  assert.equal(likes.length, previouslyLookedUp);
  assert.doesNotMatch(calls.at(-1)!.messages[0].content, /a liked prompt/);
  assert.equal(
    JSON.stringify(calls.at(-1)!.messages[1].content).includes(
      "Prompt: a cabin\\nTheir guidance: Keep it photographic.\\nNever include these or anything equivalent: smoking",
    ),
    true,
    "the writing taste follows the prompt",
  );

  const styled = await post(
    "/api/assistant/rewrite",
    { profileId: plain.id, prompt: "a cabin", preset: "cinematic" },
    "user",
  );
  assert.equal(styled.status, 200);
  assert.deepEqual(likes.slice(previouslyLookedUp), [{ profile: plain.id, limit: 3 }]);
  const system = calls.at(-1)!.messages[0].content;
  assert.match(system, /"a liked prompt x{145}" "two" "three"/);
  assert.doesNotMatch(system, /omitted ending|"four"/);
});

test("change template details reflect the saved instruction and its account and action gates", async (t) => {
  const read = (id: string, action: string, account = "user") =>
    fetch(`${base}/api/assistant/change-templates/${id}?action=${action}`, {
      headers: { "x-test-account": account },
    });
  const original = await read("relight", "edit");
  assert.equal(original.status, 200);
  assert.equal(original.headers.get("cache-control"), "no-store");
  assert.match((await original.json()).instruction, /framing and setting\.$/);
  assert.equal((await read("repair-detail", "recreate")).status, 404);
  assert.equal((await read("uncensored", "edit")).status, 404);
  assert.equal((await read("uncensored", "edit", "uncensored")).status, 200);

  const current = styleStore.list().styles;
  t.after(() => styleStore.save(current));
  styleStore.save(
    current.map((entry) =>
      entry.id === "relight" ? { ...entry, instruction: "Use light from the left window." } : entry,
    ),
  );
  const saved = await read("relight", "edit");
  assert.equal((await saved.json()).instruction, "Use light from the left window.");
});

test("a rewrite streams as server-sent events: deltas, then the final result", async () => {
  const streamed = await post(
    "/api/assistant/rewrite",
    { profileId: plain.id, prompt: "a cabin" },
    "user",
    { accept: "text/event-stream" },
  );
  assert.match(streamed.type, /text\/event-stream/);
  const events = streamed.text
    .trim()
    .split("\n\n")
    .map((block) => ({
      event: /^event: (.+)$/m.exec(block)![1],
      data: JSON.parse(/^data: (.+)$/m.exec(block)![1]),
    }));
  assert.deepEqual(events.slice(0, -1), [
    { event: "delta", data: { text: "A cabin" } },
    { event: "delta", data: { text: " at dusk." } },
  ]);
  assert.deepEqual(
    [events.at(-1)!.event, events.at(-1)!.data.prompt, events.at(-1)!.data.preset],
    ["done", "A cabin at dusk.", "enhance"],
  );
});

test("omitted presets agree across the menu, JSON and streaming when saved presets change", async (t) => {
  const { styles } = styleStore.list();
  styleStore.save(styles.filter((style) => style.kind !== "improve" || style.uncensored));
  t.after(() => styleStore.save(styles));
  const body = { profileId: plain.id, prompt: "a cabin" };
  for (const [account, expected] of [
    ["user", "guide"],
    ["uncensored", "uncensored"],
  ]) {
    const status = await get("/api/assistant", account);
    assert.equal(status.defaultPreset, expected);
    assert.ok(status.presets.some((preset: MenuEntry) => preset.id === expected));
    const json = await post("/api/assistant/rewrite", body, account);
    assert.equal(json.status, 200);
    assert.equal(JSON.parse(json.text).preset, expected);
    if (account === "user")
      assert.match(calls.at(-1)!.messages[0].content, /Keep the custom guide layout/);

    const streamed = await post("/api/assistant/rewrite", { ...body, stream: true }, account);
    assert.equal(streamed.status, 200);
    assert.match(streamed.type, /text\/event-stream/);
    assert.match(streamed.text, new RegExp(`event: done\ndata: .*"preset":"${expected}"`));
  }
  const blocked = await post(
    "/api/assistant/rewrite",
    { ...body, preset: "uncensored", stream: true },
    "user",
  );
  assert.equal(blocked.status, 403);
  assert.match(blocked.type, /application\/json/);
  assert.match(blocked.text, /needs Uncensored access/);
});

test("Uncensored needs Uncensored Models, whatever the profile, and runs on the uncensored alias", async () => {
  assert.equal(
    (
      await post(
        "/api/assistant/rewrite",
        { profileId: plain.id, prompt: "a couple", preset: "uncensored" },
        "user",
      )
    ).status,
    403,
  );
  assert.equal((await get("/api/assistant", "user")).uncensored, false);
  // Uncensored Models add the uncensored styles to every menu without taking any away.
  const menus = (status: Catalogue) =>
    [status.presets, status.themes, status.changes].map((list) =>
      list.map((style: MenuEntry) => style.id),
    );
  const status = await get("/api/assistant", "user");
  const general = menus(status);
  assert.ok(status.themes.some((theme: MenuEntry) => theme.id === "action" && theme.description));
  assert.ok(status.themes.every((theme: MenuEntry) => !Object.hasOwn(theme, "instruction")));
  menus(await get("/api/assistant", "uncensored")).forEach((ids, index) =>
    assert.deepEqual(
      ids.filter((id: string) => general[index].includes(id)),
      general[index],
    ),
  );
  // Text offers and defaults to uncensored models only for accounts that may use them.
  const writing = (status: Catalogue) => [status.writingModel, status.models];
  assert.deepEqual(writing(await get("/api/assistant", "user")), [
    "cloud/auto",
    ["cloud/auto", "local/stopped"],
  ]);
  assert.deepEqual(writing(await get("/api/assistant", "uncensored")), [
    "cloud/uncensored",
    ["cloud/auto", "cloud/uncensored", "local/auto", "local/stopped", "local/qwen3.8-27b-iq4r"],
  ]);
  assert.equal(
    (await get("/api/assistant", "uncensored")).presets.some(
      (preset: MenuEntry) => preset.id === "uncensored",
    ),
    true,
  );
  const uncensored = await post(
    "/api/assistant/rewrite",
    { profileId: plain.id, prompt: "a couple", preset: "uncensored" },
    "uncensored",
  );
  assert.equal(uncensored.status, 200, "an unmarked profile is fine with Uncensored Models");
  assert.equal(calls.at(-1)!.model, "cloud/uncensored");
});

test("Custom needs an instruction and keeps it non-explicit without Uncensored Models", async () => {
  const custom = (account: string, instruction: string) =>
    post(
      "/api/assistant/rewrite",
      { profileId: plain.id, prompt: "a couple", preset: "custom", instruction },
      account,
    );
  assert.equal((await custom("user", "")).status, 400);
  assert.equal((await custom("user", "make it explicit")).status, 200);
  assert.match(calls.at(-1)!.messages[0].content, /Don't make it any more sexual/);
  assert.equal((await custom("uncensored", "make it explicit")).status, 200);
  assert.match(calls.at(-1)!.messages[0].content, /\nExplicit content is allowed/);
});

test("negatives for anyone with the assistant; LoRA suggestions need LoRAs; drafts are for administrators", async () => {
  assert.equal(
    JSON.parse(
      (await post("/api/assistant/negative", { profileId: plain.id, prompt: "a cabin" }, "user"))
        .text,
    ).negative,
    "blurry",
  );
  assert.equal(
    (await post("/api/assistant/loras", { profileId: plain.id, prompt: "a cabin" }, "user")).status,
    403,
  );
  const suggested = JSON.parse(
    (await post("/api/assistant/loras", { profileId: plain.id, prompt: "a cabin" }, "uncensored"))
      .text,
  );
  assert.deepEqual(
    suggested.loras.map((item: { name: string; triggers: string[] }) => [item.name, item.triggers]),
    [["cabin.safetensors", ["cabinx"]]],
  );
});

test("LoRA suggestions read the selected backend's catalogue and reference mode", async (t) => {
  const app = express();
  app.use(express.json());
  const referenceBase = { model: "reference.safetensors", family: "krea2", accepts: true };
  let requested: Parameters<Engine["matchLoras"]>[0];
  let available;
  registerAssistantRoutes(app, {
    engine: {
      matchLoras(options: NonNullable<Parameters<Engine["matchLoras"]>[0]>) {
        requested = options;
        return { loras: [] };
      },
    } as unknown as Engine,
    profiles: async () => [
      {
        ...plain,
        backend: "radiance",
        backendOptions: [
          {
            id: "comfyui",
            references: 1,
            profile: {
              ...plain,
              options: { loras: ["cabin.safetensors"] },
              imageModes: { reference: { loraBase: referenceBase } },
            },
          },
          { id: "radiance", references: 0, profile: plain },
        ],
      } as Profile,
    ],
    loras: async (_req, names) => {
      available = names;
      return loras;
    },
  });
  const url = await listen(t, app);
  const response = await fetch(url + "/api/assistant/loras", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      profileId: plain.id,
      profileBackend: "comfyui",
      hasReferences: true,
      prompt: "a snowy cabin",
      negative: "lit windows",
    }),
  });
  assert.equal(response.status, 200);
  assert.deepEqual(available, ["cabin.safetensors"]);
  assert.ok(requested);
  assert.deepEqual((requested.profile as typeof plain).loraBase, referenceBase);
  assert.equal(requested.negative, "lit windows");
  assert.equal(requested.writer!.uncensored, true);
});

test("Settings shows the model Studio's own text calls use", async () => {
  assert.equal(await deploymentTextModel({ environment, engine }), "cloud/auto");
  assert.equal(await deploymentTextModel({ environment: {}, engine: null }), "");
  assert.deepEqual(imageFromDataUrl("data:image/png;base64,AAAA"), {
    mime: "image/png",
    data: "AAAA",
  });
  assert.equal(imageFromDataUrl("data:text/html;base64,AAAA"), null);
});

test("the composer learns which profiles take no negative", async () => {
  assert.deepEqual((await get("/api/assistant", "uncensored")).noNegative, [uncensored.id]);
  assert.deepEqual(
    (await get("/api/assistant", "user")).noNegative,
    [],
    "only profiles the account may use",
  );
});

test("a generation records the preset, model, source and only the chosen LoRAs it stacked", () => {
  const stack = [
    { name: "a.safetensors", enabled: true },
    { name: "b.safetensors", enabled: false },
  ];
  assert.deepEqual(
    assistantRecord(
      {
        preset: "enhance",
        model: "cloud/auto",
        source: "ui",
        lorasSuggested: ["a.safetensors", "b.safetensors", "c.safetensors", "a.safetensors"],
      },
      stack,
    ),
    { preset: "enhance", model: "cloud/auto", source: "ui", lorasSuggested: ["a.safetensors"] },
  );
  assert.deepEqual(assistantRecord({ preset: "cinematic", source: "chat", model: "bad\nmodel" }), {
    preset: "cinematic",
    source: "chat",
  });
  assert.equal(assistantRecord({ preset: "nonsense" }), null);
  assert.equal(assistantRecord("enhance"), null);
  assert.equal(assistantRecord(null), null);
});

async function listen(t: TestContext, app: Express | http.Server) {
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

test("stopping prompt assistance disconnects the actual gateway request without falling back", async (t) => {
  for (const operation of ["rewrite", "negative", "loras"])
    await t.test(operation, async (t) => {
      const started = Promise.withResolvers<void>();
      const disconnected = Promise.withResolvers<void>();
      const warnings: string[] = [];
      const upstream = http.createServer(async (req, res) => {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks).toString());
        assert.equal(body.stream, operation === "rewrite");
        res.once("close", disconnected.resolve);
        if (body.stream) {
          res.writeHead(200, { "Content-Type": "text/event-stream" });
          res.write('data: {"choices":[{"delta":{"content":"First words"}}]}\n\n');
        }
        started.resolve();
      });
      const gatewayUrl = await listen(t, upstream);
      const app = express();
      app.use(express.json());
      registerAssistantRoutes(app, {
        engine: createAssistant(
          { ...environment, STUDIO_ASSISTANT_URL: gatewayUrl },
          {
            log: {
              warn: (message) => {
                warnings.push(message);
                return message;
              },
            },
          },
        ),
        profiles: async () => [
          { ...plain, capabilities: { negativePrompt: true }, defaults: { cfg: 3 } },
        ],
        loras: async () => loras,
      });
      const url = await listen(t, app);
      const controller = new AbortController();
      const response = fetch(`${url}/api/assistant/${operation}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          profileId: plain.id,
          prompt: "A cabin",
          preset: "enhance",
          stream: operation === "rewrite",
        }),
      }).then((reply) => reply.text());
      const cancelled = assert.rejects(
        response,
        (error) => error instanceof Error && error.name === "AbortError",
      );
      await started.promise;
      controller.abort();
      await cancelled;
      await disconnected.promise;
      assert.deepEqual(
        warnings,
        [],
        "cancellation must not produce a fallback prompt or LoRA suggestion",
      );
    });
});

test("stopping during profile discovery does not start a rewrite after discovery finishes", async (t) => {
  const discovering = Promise.withResolvers<void>();
  const discovery = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();
  let completions = 0;
  const app = express();
  app.use(express.json());
  app.use((_req, res, next) => {
    res.once("close", closed.resolve);
    next();
  });
  registerAssistantRoutes(app, {
    engine: createAssistant(environment, {
      fetchImpl: async () => {
        completions++;
        return Response.json({});
      },
      log: {},
    }),
    profiles: async () => {
      discovering.resolve();
      await discovery.promise;
      return [plain];
    },
  });
  const url = await listen(t, app);
  const controller = new AbortController();
  const request = fetch(`${url}/api/assistant/rewrite`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: controller.signal,
    body: JSON.stringify({ profileId: plain.id, prompt: "A cabin" }),
  });
  const cancelled = assert.rejects(
    request,
    (error) => error instanceof Error && error.name === "AbortError",
  );
  await discovering.promise;
  controller.abort();
  await cancelled;
  await closed.promise;
  discovery.resolve();
  // Drain the already-started route's asynchronous continuation, without timing an animation or poll.
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(completions, 0);
});
