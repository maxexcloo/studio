import assert from "node:assert/strict";
import test from "node:test";

import { openDatabase } from "../persistence/runtime.ts";
import { createGenerationAdmission } from "./admission.ts";
import type { GenerationQueue } from "./queue.ts";
import { Store, queuePriority } from "./store.ts";

test("Count splits into provider-sized seeded runs in one set", async () => {
  const store = new Store(openDatabase(":memory:"));
  const admit = createGenerationAdmission({
    store,
    queue: { tick: async () => undefined } as unknown as GenerationQueue,
    validate: async () => ({ status: 200, payload: { ok: true } }),
    resourceFor: async () => "local-media",
    pendingItems: () => [],
    revision: () => 0,
    imageBatchSize: (input) =>
      input.profileId === "single" ? 1 : input.profileId === "medium" ? 4 : undefined,
  });
  const run = async (profileId: string, seed?: number | string, count = 3) => {
    const done = await admit({ kind: "image", prompt: "p", profileId, count, seed } as never, {
      userId: "alice",
      role: "user",
    });
    return store.jobs("alice").filter((job) => job.sessionId === done.payload.sessionId);
  };
  const split = await run("single", "10");
  assert.deepEqual(split.map((job) => [job.input.count, job.input.seed]).sort(), [
    [1, "10"],
    [1, "11"],
    [1, "12"],
  ]);
  assert.equal(new Set(split.map((job) => job.queueSet)).size, 1);
  assert.ok(split[0].queueSet);
  assert.equal(split[0].queueBatch, split[0].id);
  assert.ok(split.every((job) => job.queueBatch === split[0].id));
  for (const seed of [0, "0", "", undefined]) {
    const jobs = await run("single", seed);
    assert.deepEqual(
      jobs.map((job) => job.input.seed),
      seed === 0 || seed === "0" ? ["0", "1", "2"] : ["", "", ""],
    );
  }
  const batched = await run("batch", "10");
  assert.deepEqual(
    batched.map((job) => job.input.count),
    [3],
  );
  assert.equal(batched[0].queueBatch, undefined);
  const oversized = await run("medium", "10", 7);
  assert.deepEqual(
    oversized.map((job) => [job.input.count, job.input.seed]),
    [
      [4, "10"],
      [3, "14"],
    ],
  );
  assert.ok(oversized.every((job) => job.queueBatch === oversized[0].id));
  assert.deepEqual(
    (await run("medium", "10", 4)).map((job) => job.input.count),
    [4],
  );
});

test("Dream's work queues in one set, while the account's own work stays alone", async () => {
  const store = new Store(openDatabase(":memory:"));
  const admit = createGenerationAdmission({
    store,
    queue: { tick: async () => undefined } as unknown as GenerationQueue,
    validate: async () => ({ status: 200, payload: { ok: true } }),
    resourceFor: async () => "local-media",
    pendingItems: () => [],
    revision: () => 0,
  });
  const account = { userId: "alice", role: "user" };
  try {
    for (const id of ["dream-a", "dream-b"])
      await admit({ kind: "image", prompt: id, clientJobId: id } as never, account, undefined, {
        priority: queuePriority.dream,
      });
    await admit({ kind: "image", prompt: "own", clientJobId: "own" } as never, account);
    assert.equal(store.job("alice", "dream-a")?.queueSet, "dream");
    assert.equal(store.job("alice", "dream-b")?.queueSet, "dream");
    assert.equal(store.job("alice", "own")?.queueSet, undefined);
  } finally {
    store.close();
  }
});

test("MCP's later runs reserve the first run's worker without conflating different prompts", async () => {
  const store = new Store(openDatabase(":memory:"));
  let routes = 0;
  const admit = createGenerationAdmission({
    store,
    queue: { tick: async () => undefined } as unknown as GenerationQueue,
    validate: async () => ({ status: 200, payload: {} }),
    resourceFor: async () => `worker:${++routes}`,
    pendingItems: () => [],
    revision: () => 0,
  });
  const account = { userId: "alice", role: "user" };
  try {
    for (const [id, batch] of [
      ["first", "first"],
      ["second", "first"],
      ["other", "other"],
    ])
      await admit({ count: 1, clientJobId: id }, account, undefined, {
        queueSet: "set",
        queueBatch: batch,
      });
    assert.equal(store.job("alice", "first")?.resource, "worker:1");
    assert.equal(store.job("alice", "second")?.resource, "worker:1");
    assert.equal(store.job("alice", "other")?.resource, "worker:2");
    assert.equal(routes, 2);
  } finally {
    store.close();
  }
});

test("a Count whose derived ID is taken queues nothing, then and on retry", async () => {
  const store = new Store(openDatabase(":memory:"));
  const admit = createGenerationAdmission({
    store,
    queue: { tick: async () => undefined } as unknown as GenerationQueue,
    validate: async () => ({ status: 200, payload: { ok: true } }),
    resourceFor: async () => "local-media",
    pendingItems: () => [],
    revision: () => 0,
    imageBatchSize: () => 1,
  });
  store.enqueue("bob", store.createSession("bob").id, {}, "image", undefined, undefined, "run-2");
  const request = (clientJobId: string) =>
    admit({ kind: "image", prompt: "p", count: 3, clientJobId } as never, {
      userId: "alice",
      role: "user",
    });
  assert.equal((await request("run")).status, 409);
  assert.deepEqual(store.jobs("alice"), []);
  assert.equal(
    store.db.prepare("SELECT COUNT(*) AS n FROM studio_sessions WHERE owner_id = 'alice'").get()?.n,
    0,
  );
  assert.equal((await request("run")).status, 409);
  assert.deepEqual(store.jobs("alice"), []);
  assert.equal((await request("other")).status, 200);
  assert.deepEqual(
    store.jobs("alice").map((job) => job.id),
    ["other", "other-2", "other-3"],
  );
});

test("an MCP revision keeps its exact source while remaining in the chat's session", async () => {
  const store = new Store(openDatabase(":memory:"));
  const admit = createGenerationAdmission({
    store,
    queue: { tick: async () => undefined } as unknown as GenerationQueue,
    validate: async () => ({ status: 200, payload: {} }),
    resourceFor: async () => "local-media",
    pendingItems: () => [],
    revision: () => 0,
  });
  const account = { userId: "alice", role: "user" };
  try {
    const source = await admit({ prompt: "Original", clientJobId: "source" } as never, account);
    const first = await admit(
      {
        prompt: "A chat request",
        clientJobId: "chat-first",
        chat: { conversationId: "chat-1" },
        resultSet: { id: "set-first", title: "Moonlit Fox Studies" },
      } as never,
      account,
      undefined,
      { priority: queuePriority.mcp },
    );
    const revised = await admit(
      {
        prompt: "Revise its second output",
        clientJobId: "chat-revision",
        chat: { conversationId: "chat-1" },
      } as never,
      account,
      undefined,
      { priority: queuePriority.mcp, parentItemId: "source-2" },
    );
    assert.equal(revised.status, 200);
    assert.equal(revised.payload.sessionId, first.payload.sessionId);
    assert.equal(
      store.session("alice", String(first.payload.sessionId))?.title,
      "Moonlit Fox Studies",
    );
    assert.notEqual(revised.payload.sessionId, source.payload.sessionId);
    assert.equal(store.job("alice", "chat-revision")?.parentItemId, "source-2");
    assert.equal(store.job("alice", "chat-revision")?.parentJobId, undefined);
    const other = await admit(
      {
        prompt: "Another account",
        chat: { conversationId: "chat-1" },
        resultSet: { title: "Mountain Lake" },
      },
      { userId: "bob", role: "user" },
      undefined,
      { priority: queuePriority.mcp },
    );
    assert.equal(store.session("bob", String(other.payload.sessionId))?.title, "Mountain Lake");
    assert.notEqual(other.payload.sessionId, first.payload.sessionId);
  } finally {
    store.close();
  }
});
