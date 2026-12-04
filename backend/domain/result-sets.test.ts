import assert from "node:assert/strict";
import test from "node:test";

import type { MediaItem } from "../../shared/media.ts";
import { temporaryFolder } from "../fixtures/temporary.ts";
import { openDatabase } from "../persistence/runtime.ts";
import type { RouteAccount } from "./direct-route.ts";
import type { OwnedJob } from "./store.ts";

process.env.STUDIO_DATA_DIR = temporaryFolder("studio-result-sets-runtime-");
const { findDirectRoute } = await import("./direct-route.ts");
const { registerResultSetRoutes, setPrompts } = await import("./result-sets.ts");
const { Store, queuePriority } = await import("./store.ts");
type Store = InstanceType<typeof Store>;
const { createPromptStage, writingRequest } = await import("../prompting/prompt-stage.ts");

type FixtureJob = OwnedJob & { input: OwnedJob["input"] & { prompt: string } };
type RouteOptions = Parameters<typeof registerResultSetRoutes>[1];
type Admission = Parameters<RouteOptions["admit"]>;
type StageOptions = Parameters<typeof createPromptStage>[0];
type ChatRequest = Parameters<NonNullable<StageOptions["engine"]>["chat"]>[0];
type Stream = Parameters<ReturnType<typeof createPromptStage>>[1];
type Observation = {
  input: Admission[0];
  account?: Admission[1];
  scope?: Admission[2];
  origin?: Admission[3];
};
const noItem = () => undefined;

const set = { id: "set-a", title: "Generate images of a tiny", source: "LibreChat" };
const job = (
  id: string,
  index: number,
  prompt: string,
  extra: Partial<OwnedJob> = {},
): FixtureJob =>
  ({
    id,
    ownerId: "alice",
    sessionId: "chat-a",
    operation: "image",
    input: {
      kind: "image",
      profileId: "image:test",
      prompt,
      count: 2,
      seed: "7",
      clientJobId: id,
      assistant: { preset: "rewrite" },
      resultSet: { ...set, index, variation: `Variation ${index}` },
    },
    ...extra,
  }) as FixtureJob;
const jobs: FixtureJob[] = [
  job("puppy", 0, "A tiny sleeping Maltese Shih Tzu puppy on a velvet cushion"),
  job("frog", 1, "A frog on a lily pad", { parentJobId: "puppy" }),
  { ...job("other", 0, "Elsewhere"), input: { kind: "image", prompt: "Elsewhere" } },
];
const store = {
  job: (ownerId: string, id: string) =>
    jobs.find((item) => item.ownerId === ownerId && item.id === id),
  jobs: (ownerId: string, sessionId: string) =>
    jobs.filter((item) => item.ownerId === ownerId && item.sessionId === sessionId),
};

test("More Like This Set queues two written variations after the set's last, with its run's settings", async () => {
  const admitted: Observation[] = [];
  const app = { post() {} };
  registerResultSetRoutes(app, {
    store: store as unknown as Store,
    defaultImageProfile: async () => undefined,
    admit: async (input, _account, scope, origin) => {
      admitted.push({ input, scope, origin });
      return { status: 200, payload: { jobId: `new-${admitted.length}` } };
    },
    item: (ownerId: string, id: string) =>
      ownerId === "alice" && id === "puppy:0"
        ? ({ id, jobId: "puppy", resultSet: set } as MediaItem)
        : undefined,
  });
  const route = findDirectRoute(app, "POST", "/api/result-sets/more");
  assert.ok(route);
  const reply = await route.run({ userId: "alice" } as RouteAccount, {
    params: {},
    query: {},
    body: { itemId: "puppy:0" },
  });
  assert.ok("payload" in reply);
  assert.deepEqual(reply.payload, { jobIds: ["new-1", "new-2"] });
  assert.deepEqual(
    admitted.map(({ input, scope }) => [input.resultSet, input.writing, input.prompt, scope]),
    [2, 3].map((index) => [
      { ...set, index },
      { kind: "set" },
      "",
      { sessionId: "chat-a", operation: "image", parentJobId: "puppy", parentItemId: "puppy:0" },
    ]),
  );
  // A fresh seed and id, the run's count and profile, and no record of the original's writing.
  const [{ input }] = admitted;
  assert.equal(input.seed, "");
  assert.equal(input.count, 2);
  assert.equal(input.profileId, "image:test");
  assert.equal(input.clientJobId, undefined);
  assert.equal(input.assistant, undefined);
  await route.run({ userId: "alice", credential: "mcp-token" } as unknown as RouteAccount, {
    params: {},
    query: {},
    body: { itemId: "puppy:0" },
  });
  assert.deepEqual(
    admitted.slice(-2).map(({ origin }) => origin!.priority),
    [queuePriority.mcp, queuePriority.mcp],
  );
  // Only the owner's own set item continues.
  assert.equal(
    (
      await route.run({ userId: "bob" } as RouteAccount, {
        params: {},
        query: {},
        body: { itemId: "puppy:0" },
      })
    ).status,
    404,
  );
});

test("set writing keeps the selected source authoritative over a truncated title and off-topic additions", async () => {
  assert.deepEqual(writingRequest({ kind: "set", prompt: "smuggled" }), { kind: "set" });
  assert.deepEqual(setPrompts(store, jobs[0], noItem), {
    source: jobs[0].input.prompt,
    prompts: [jobs[1].input.prompt],
  });
  const calls: ChatRequest[] = [];
  const stage = createPromptStage({
    engine: {
      model: async () => "writer",
      chat: async (request: ChatRequest) => {
        calls.push(request);
        return {
          text: '{"title": "Sleeping Puppy", "prompt": "A tiny sleeping Maltese Shih Tzu puppy curled beside a window"}',
        };
      },
    },
    account: () => undefined,
    profiles: async () => [{ id: "image:test", label: "Image Quality" }],
    guide: () => null,
    dream: () => null,
    frame: async () => null,
    setPrompts: (current: OwnedJob) => setPrompts(store, current, noItem),
  } as unknown as StageOptions);
  const written = await stage(
    {
      ...job("new", 2, ""),
      parentJobId: "puppy",
      input: { ...job("new", 2, "").input, writing: { kind: "set" } },
    },
    { signal: undefined, onThinking() {}, onDelta() {} } as unknown as Stream,
  );
  assert.equal(written.prompt, "A tiny sleeping Maltese Shih Tzu puppy curled beside a window");
  assert.equal(written.title, "Sleeping Puppy");
  const [system, context] = calls[0].messages!;
  assert.match(
    system.content as string,
    /Preserve its species, breed, identity and defining appearance/,
  );
  assert.match(system.content as string, /never switch animal species or replace the subject/);
  assert.match(system.content as string, /ignore any that drift away from the source/);
  assert.match(
    context.content as string,
    /Source prompt \(authoritative subject and theme\):\nA tiny sleeping Maltese Shih Tzu puppy/,
  );
  assert.match(context.content as string, /Previous variations.*\n- A frog on a lily pad/);
  assert.equal(
    (context.content as string).split(jobs[0].input.prompt).length,
    2,
    "the full source appears only once",
  );
});

test("continuing an off-topic addition follows durable lineage back to the selected original", () => {
  const drifted = {
    ...jobs[1],
    input: { ...jobs[1].input, writing: { kind: "set", title: "Frog" } },
  };
  const lineageStore = {
    ...store,
    job: (ownerId: string, id: string) =>
      id === "frog" && ownerId === "alice" ? drifted : store.job(ownerId, id),
  };
  const next = job("next", 3, "", { parentJobId: "frog" });
  next.input.writing = { kind: "set" };
  assert.equal(setPrompts(lineageStore, next, noItem).source, jobs[0].input.prompt);
  next.ownerId = "bob";
  assert.throws(() => setPrompts(lineageStore, next, noItem), /source is unavailable/);
  next.ownerId = "alice";
  next.sessionId = "another-chat";
  assert.throws(() => setPrompts(lineageStore, next, noItem), /source is unavailable/);
});

test("missing or cyclic continuation lineage fails instead of making recent off-topic prompts authoritative", () => {
  const next = job("next", 3, "", { parentJobId: "missing" });
  next.input.writing = { kind: "set" };
  assert.throws(() => setPrompts(store, next, noItem), /source is unavailable/);
  delete next.parentJobId;
  assert.throws(() => setPrompts(store, next, noItem), /source is unavailable/);
  next.parentJobId = next.id;
  assert.throws(
    () => setPrompts({ ...store, job: () => next }, next, noItem),
    /source is unavailable/,
  );
});

test("image scope anchors the exact selected output rather than its set ancestor, keeping references and intent", async () => {
  const references = [
    { assetId: "alice-face", slot: "subject", strength: 0.75 },
    { assetId: "alice-scene", slot: "scene" },
  ];
  const selected = {
    id: "frog:1",
    jobId: "frog",
    type: "image" as const,
    resultSet: set,
    prompt: "trigger, A green frog with golden eyes",
    settings: { typedPrompt: "A green frog with golden eyes" },
  };
  const current: FixtureJob = {
    ...jobs[1],
    input: {
      ...jobs[1].input,
      writing: { kind: "set" },
      typedPrompt: "old typed prompt",
      referenceAssets: references,
      referenceDetails: [{ id: "alice-face", slot: "subject" }],
      character: { id: "alice-character" },
    },
  };
  const currentStore = {
    ...store,
    job: (owner: string, id: string) =>
      owner === "alice" && id === "frog" ? current : store.job(owner, id),
  };
  const item = (owner: string, id: string) =>
    owner === "alice" && id === selected.id ? (selected as unknown as MediaItem) : undefined;
  const admitted: Observation[] = [];
  const app = { post() {} };
  registerResultSetRoutes(app, {
    store: currentStore as unknown as Store,
    defaultImageProfile: async () => undefined,
    item,
    admit: async (input, account, scope) => {
      admitted.push({ input, account, scope });
      return { status: 200, payload: { jobId: `new-${admitted.length}` } };
    },
  });
  const route = findDirectRoute(app, "POST", "/api/result-sets/more");
  assert.ok(route);
  const account = { userId: "alice" } as RouteAccount;
  assert.equal(
    (
      await route.run(account, {
        params: {},
        query: {},
        body: { itemId: selected.id, scope: "image" },
      })
    ).status,
    200,
  );
  assert.equal(admitted.length, 2);
  const first = admitted[0];
  assert.equal(first.account, account);
  assert.deepEqual(first.input.referenceAssets, references);
  assert.deepEqual(first.input.referenceDetails, current.input.referenceDetails);
  assert.deepEqual(first.input.character, current.input.character);
  assert.equal(first.input.profileId, current.input.profileId);
  assert.equal(first.input.count, current.input.count);
  assert.equal(
    first.input.typedPrompt,
    undefined,
    "the writer's new prompt must not inherit a stale typed prompt",
  );
  assert.deepEqual(first.input.writing, { kind: "set", scope: "image" });
  assert.deepEqual(first.scope, {
    sessionId: "chat-a",
    operation: "image",
    parentJobId: "frog",
    parentItemId: selected.id,
  });
  const queued = { ...current, ...first.scope, id: "new-1", input: first.input };
  assert.deepEqual(setPrompts(currentStore, queued, item), {
    source: selected.prompt,
    intent: selected.settings.typedPrompt,
    prompts: [],
  });
  const staleTyped = { ...selected, settings: { typedPrompt: jobs[0].input.prompt } };
  assert.equal(
    setPrompts(currentStore, queued, () => staleTyped as unknown as MediaItem).source,
    selected.prompt,
    "an old typed prompt must not replace the selected output's recorded species or identity",
  );
  assert.equal(
    setPrompts(
      currentStore,
      { ...queued, input: { ...queued.input, writing: { kind: "set" } } },
      item,
    ).source,
    jobs[0].input.prompt,
  );
  assert.deepEqual(writingRequest({ kind: "set", scope: "image", source: "smuggled puppy" }), {
    kind: "set",
    scope: "image",
  });
  const calls: ChatRequest[] = [];
  const frames: { account: RouteAccount; id?: string }[] = [];
  const stage = createPromptStage({
    engine: {
      model: async () => "writer",
      supportsVision: async () => true,
      chat: async (request: ChatRequest) => {
        calls.push(request);
        return { text: '{"prompt":"A green frog with golden eyes beside a pond"}' };
      },
    },
    account: () => undefined,
    profiles: async () => [{ id: "image:test", label: "Image Quality" }],
    guide: () => null,
    frame: async (account: RouteAccount, id?: string) => {
      frames.push({ account, id });
      return { mime: "image/png", data: "SELECTED_FRAME" };
    },
    caption: () => {
      throw new Error("vision must read the selected frame");
    },
    setPrompts: (job: OwnedJob) => setPrompts(currentStore, job, item),
  } as unknown as StageOptions);
  const written = await stage(queued, { onThinking() {}, onDelta() {} } as unknown as Stream);
  assert.equal(written.prompt, "A green frog with golden eyes beside a pond");
  assert.match(calls[0].messages![0].content as string, /variation of the selected image/);
  assert.match(calls[0].messages![0].content as string, /Preserve its species, breed, identity/);
  assert.deepEqual(frames, [{ account: undefined, id: selected.id }]);
  const content = calls[0].messages![1].content;
  assert.ok(Array.isArray(content));
  assert.deepEqual(content[1], {
    type: "image_url",
    image_url: { url: "data:image/png;base64,SELECTED_FRAME" },
  });
  assert.match((content[0] as { text: string }).text, /A green frog with golden eyes/);
  assert.doesNotMatch((content[0] as { text: string }).text, /Maltese|Shih Tzu|puppy|lily pad/);
  for (const invalid of [
    { ...queued, ownerId: "bob" },
    { ...queued, sessionId: "another-chat" },
    { ...queued, parentItemId: "puppy:0" },
  ])
    assert.throws(() => setPrompts(currentStore, invalid, item), /source image is unavailable/);
  assert.equal(
    (
      await route.run({ userId: "bob" } as RouteAccount, {
        params: {},
        query: {},
        body: { itemId: selected.id, scope: "image" },
      })
    ).status,
    404,
  );
  assert.equal(
    (
      await route.run(account, {
        params: {},
        query: {},
        body: { itemId: selected.id, scope: "all" },
      })
    ).status,
    400,
  );
  assert.equal(admitted.length, 2, "refused scopes never admit a job");
});

test("image scope works outside result sets, and still enforces assistant access at writing", async () => {
  const original = { ...jobs[2], input: { ...jobs[2].input, profileId: "image:test" } };
  const selected = {
    id: "other:0",
    jobId: original.id,
    type: "image" as const,
    prompt: original.input.prompt,
  };
  const item = (owner: string, id: string) =>
    owner === "alice" && id === selected.id ? (selected as unknown as MediaItem) : undefined;
  const admitted: Observation[] = [];
  const app = { post() {} };
  registerResultSetRoutes(app, {
    store: { ...store, job: () => original } as unknown as Store,
    defaultImageProfile: async () => undefined,
    item,
    admit: async (input, _account, scope) => {
      admitted.push({ input, scope });
      return { status: 200, payload: { jobId: "new" } };
    },
  });
  const route = findDirectRoute(app, "POST", "/api/result-sets/more");
  assert.ok(route);
  const account = { userId: "alice" } as RouteAccount;
  assert.equal(
    (await route.run(account, { params: {}, query: {}, body: { itemId: selected.id } })).status,
    404,
  );
  assert.equal(
    (
      await route.run(account, {
        params: {},
        query: {},
        body: { itemId: selected.id, scope: "image" },
      })
    ).status,
    200,
  );
  assert.equal(admitted[0].input.resultSet, undefined);
  const queued = { ...original, ...admitted[0].scope, input: admitted[0].input };
  assert.equal(setPrompts(store, queued, item).source, "Elsewhere");
  const stage = createPromptStage({
    engine: {},
    account: () => ({ authenticated: true, features: { promptAssistant: false } }),
  } as unknown as StageOptions);
  await assert.rejects(stage(queued, {} as Stream), /prompt assistant is off/);
});

test("More Like This queues a jobless import's caption in its exact original's session", async (t) => {
  const store = new Store(openDatabase(":memory:"));
  t.after(() => store.close());
  const found = {
    id: "harbour",
    ownerId: "alice",
    type: "image" as const,
    status: "done",
    uploaded: true,
    url: "/test/harbour.png",
    caption: { text: "A cluster of trawlers in a misty harbour." },
  };
  const item = (ownerId: string, id: string) => {
    if (ownerId === found.ownerId && id === found.id) return found;
    if (ownerId === found.ownerId && id === "other-import") return { ...found, id };
  };
  const admitted: Observation[] = [];
  const app = { post() {} };
  const profile = { id: "image:test", model: "image.safetensors", workflow: "image-test" };
  registerResultSetRoutes(app, {
    store,
    item,
    defaultImageProfile: async (ownerId: string, account: RouteAccount) => {
      assert.equal(ownerId, "alice");
      assert.equal(account!.userId, "alice");
      return profile;
    },
    admit: async (input, _account, scope) => {
      admitted.push({ input, scope });
      return { status: 200, payload: { jobId: `new-${admitted.length}` } };
    },
  });
  const { run } = findDirectRoute(app, "POST", "/api/result-sets/more")!;
  const request = { params: {}, query: {}, body: { itemId: found.id, scope: "image" } };
  assert.equal((await run({ userId: "bob" } as RouteAccount, request)).status, 404);
  assert.equal(store.jobs().length, 0);
  const reply = await run({ userId: "alice" } as RouteAccount, request);
  assert.ok("payload" in reply);
  assert.deepEqual(reply.payload.jobIds, ["new-1", "new-2"]);
  assert.equal((await run({ userId: "alice" } as RouteAccount, request)).status, 200);
  assert.equal(store.jobs("alice").length, 1, "the import keeps the same source across requests");
  const original = store.uploadJob("alice", found.id);
  assert.ok(original);
  for (const { input, scope } of admitted) {
    assert.equal(input.profileId, profile.id);
    assert.deepEqual(input.writing, { kind: "set", scope: "image" });
    assert.deepEqual(scope, {
      operation: "image",
      sessionId: original.sessionId,
      parentJobId: original.id,
      parentItemId: found.id,
    });
    const queued: OwnedJob = { ...original, ...scope, input };
    assert.equal(setPrompts(store, queued, item).source, found.caption.text);
    assert.throws(
      () => setPrompts(store, { ...queued, parentItemId: "other-import" }, item),
      /source image is unavailable/,
    );
  }
});

test("image scope uses only its selected image's caption for a writer without vision", async () => {
  const item = { id: "frog:1", jobId: "frog", type: "image" as const, prompt: "A green frog" };
  const queued = { ...job("new", 3, ""), parentJobId: "frog", parentItemId: item.id };
  queued.input.writing = { kind: "set", scope: "image" };
  const described: { account: RouteAccount; id?: string }[] = [];
  const calls: ChatRequest[] = [];
  const stage = createPromptStage({
    engine: {
      model: async () => "text-writer",
      supportsVision: async () => false,
      chat: async (request: ChatRequest) => {
        calls.push(request);
        return { text: '{"prompt":"A green frog with golden eyes beside a pond"}' };
      },
    },
    account: () => undefined,
    profiles: async () => [{ id: "image:test" }],
    guide: () => null,
    setPrompts: (current: OwnedJob) => setPrompts(store, current, () => item as MediaItem),
    frame: () => {
      throw new Error("a text writer must not fetch pixels");
    },
    caption: (account: RouteAccount, id?: string) => {
      described.push({ account, id });
      return "A green frog with golden eyes on a stone";
    },
  } as unknown as StageOptions);
  await stage(queued, {} as Stream);
  assert.deepEqual(described, [{ account: undefined, id: item.id }]);
  assert.match(
    calls[0].messages![1].content as string,
    /What the selected image shows: A green frog with golden eyes/,
  );
  assert.doesNotMatch(calls[0].messages![1].content as string, /Maltese|Shih Tzu|puppy/);
});
