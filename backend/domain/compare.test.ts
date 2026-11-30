import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";

import express from "express";

import { type ComparisonRating, compareVariants } from "../../shared/compare.ts";
import type { GenerationInput } from "../../shared/queue.ts";
import { openDatabase } from "../persistence/runtime.ts";
import { createGenerationAdmission } from "./admission.ts";
import { type ComparisonRecord, registerCompareRoutes } from "./compare.ts";
import { findDirectRoute } from "./direct-route.ts";
import type { GenerationQueue } from "./queue.ts";
import { Store, queuePriority } from "./store.ts";

test("compare runs queue one seeded set, read back per owner and record the starred winner", async (t) => {
  const store = new Store(openDatabase(":memory:"));
  let records: ComparisonRecord[] = [
    // A legacy record: gallery job IDs only, no labels.
    {
      id: "legacy",
      ownerId: "alice",
      createdAt: "2026-01-01T00:00:00.000Z",
      seed: "7",
      jobIds: ["old-a", "old-b"],
      vote: null,
    },
  ];
  let gallery: Record<string, unknown>[] = [
    { id: "old-a-0", jobId: "old-a", ownerId: "alice", type: "image", status: "done", prompt: "p" },
  ];
  // Answered Dream comparisons: one of videos with a kept side, one discarded outright, and
  // another account's.
  const side = (pair: string, side: number, state: string, ownerId = "alice", type = "image") => ({
    id: `${pair}-${side}`,
    jobId: `${pair}-job-${side}`,
    ownerId,
    type,
    status: "done",
    createdAt: "2026-01-02T00:00:00.000Z",
    settings: { seed: 5 },
    dream: {
      state,
      pair: { id: pair, side, label: `${side * 10 + 20} Steps`, question: "Which Steps?" },
    },
  });
  const dreamSides = [
    side("kept", 1, "kept", "alice", "video"),
    side("kept", 0, "discarded", "alice", "video"),
    side("neither", 0, "discarded"),
    side("neither", 1, "discarded"),
    side("foreign", 0, "kept", "bob"),
    side("foreign", 1, "discarded", "bob"),
  ];
  const validate = async (input: GenerationInput) =>
    input.profileId === "broken"
      ? { status: 400, payload: { ok: false, error: "That profile is unavailable." } }
      : { status: 200, payload: { ok: true } };
  const admit = createGenerationAdmission({
    store,
    queue: { tick: async () => undefined } as unknown as GenerationQueue,
    validate,
    resourceFor: async () => "local-media",
    pendingItems: (id, input) => [
      { id: `${id}-0`, jobId: id, type: "image", status: "pending", prompt: input.prompt },
    ],
    revision: () => 0,
  });
  const local = {
    kind: "image",
    capabilities: { seed: true },
    constraints: {
      width: { min: 64, max: 2048, step: 64 },
      height: { min: 64, max: 2048, step: 64 },
    },
    native: { "2k": "yes" },
  };
  const cloud = {
    kind: "image",
    capabilities: { seed: false },
    options: { resolutions: ["1k", "2k"] },
    aspectPresets: [
      { w: 864, h: 1152, sizes: { "1k": { w: 864, h: 1152 }, "2k": { w: 1776, h: 2368 } } },
    ],
  };
  const ratings = new Map<string, Record<string, ComparisonRating>>();
  const votes: string[][] = [];
  const picks: string[][] = [];
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    Object.assign(req, { studioAccount: { userId: String(req.headers["x-user"]), role: "user" } });
    next();
  });
  registerCompareRoutes(app as unknown as Parameters<typeof registerCompareRoutes>[0], {
    store,
    admit,
    validate,
    profile: async (id) => (id === "flux" ? local : id === "cloud" ? cloud : undefined),
    cancel: async (ownerId, id) => store.save({ ...store.job(ownerId, id)!, status: "cancelled" }),
    read: () => structuredClone(records),
    write: (next) => {
      records = structuredClone(next);
    },
    ratings: (ownerId) => ratings.get(ownerId) ?? {},
    rate: (ownerId, id, rating) => {
      const saved = ratings.get(ownerId) ?? {};
      if (rating === null) delete saved[id];
      else saved[id] = rating;
      ratings.set(ownerId, saved);
    },
    gallery: (req) =>
      gallery.filter((item) => item.ownerId === (req.studioAccount?.userId || "")) as never,
    dreamSides: (req) =>
      dreamSides.filter((item) => item.ownerId === (req.studioAccount?.userId || "")) as never,
    pendingItems: (id, input) => [
      { id: `${id}-0`, jobId: id, type: "image", status: "pending", prompt: input.prompt },
    ],
    numbered: (items) => items.map((item) => ({ ...item, number: 7 })),
    voted: (ownerId, winner, others, projectId) =>
      votes.push([
        ownerId,
        winner.id!,
        ...others.map((item) => item.id!),
        ...(projectId ? [projectId] : []),
      ]),
    picked: ({ projectId, axis }, choice, by) => {
      picks.push([projectId!, axis!, choice, by]);
      return { projectId: projectId!, name: "Foxes" };
    },
  });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
    store.close();
  });
  const request = async (route: string, body?: unknown, method = "POST", user = "alice") => {
    const response = await fetch(
      `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/comparisons${route}`,
      {
        method: body === undefined ? "GET" : method,
        headers: { "content-type": "application/json", "x-user": user },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
    );
    return { status: response.status, body: await response.json() };
  };
  const variant = (label: string, patch: Record<string, unknown> = {}) => ({
    label,
    input: { prompt: "a fox", profileId: "flux", seed: "", count: 3, ...patch },
  });

  // A refused variant cancels the variants already queued and records nothing.
  const refused = await request("/run", {
    variants: [variant("Flux"), variant("Broken", { profileId: "broken" })],
  });
  assert.equal(refused.status, 400);
  assert.deepEqual(
    store.jobs("alice").map((job) => job.status),
    ["cancelled"],
  );
  assert.equal(records.length, 1);

  const run = await request("/run", {
    variants: [variant("Steps 20", { steps: 20 }), variant("Steps 40", { steps: 40 })],
    axis: "steps",
    projectId: "foxes",
  });
  assert.equal(run.status, 201);
  assert.equal(run.body.title, "Compare Steps: Fox");
  const jobs = run.body.variants.map((entry: { jobId: string }) =>
    store.job("alice", entry.jobId)!,
  );
  assert.match(run.body.seed, /^\d+$/);
  assert.deepEqual(
    jobs.map((job: { input: Record<string, unknown> }) => [job.input.seed, job.input.count]),
    [
      [run.body.seed, 1],
      [run.body.seed, 1],
    ],
  );
  assert.equal(new Set(jobs.map((job: { queueSet?: string }) => job.queueSet)).size, 1);
  // The run is a result set of its own ID, so the gallery keeps it together and links back.
  assert.deepEqual(
    jobs.map((job: { input: Record<string, unknown> }) => job.input.resultSet),
    [
      { id: run.body.id, title: "Compare Steps: Fox", index: 0, variation: "Steps 20" },
      { id: run.body.id, title: "Compare Steps: Fox", index: 1, variation: "Steps 40" },
    ],
  );
  assert.equal(new Set(jobs.map((job: { sessionId: string }) => job.sessionId)).size, 1);
  assert.equal(run.body.prompt, "a fox");
  assert.deepEqual(
    run.body.variants.map((entry: { label: string; item: { status: string } }) => [
      entry.label,
      entry.item.status,
    ]),
    [
      ["Steps 20", "pending"],
      ["Steps 40", "pending"],
    ],
  );
  assert.equal(run.body.axis, "steps");
  assert.equal(run.body.variants[0].item.number, 7);
  assert.equal((await request(`/${run.body.id}`, undefined, "GET", "bob")).status, 404);

  // Only a finished variant can win; the choice is stored for the taste profile.
  const [winner, other] = run.body.variants;
  assert.equal((await request(`/${run.body.id}/vote`, { jobId: winner.jobId }, "PUT")).status, 400);
  gallery = [
    ...gallery,
    {
      id: "w-0",
      jobId: winner.jobId,
      ownerId: "alice",
      type: "image",
      status: "done",
      prompt: "a fox",
    },
    { id: "o-0", jobId: other.jobId, ownerId: "alice", type: "image", status: "done" },
  ];
  const voted = await request(`/${run.body.id}/vote`, { jobId: winner.jobId, by: "chat" }, "PUT");
  assert.equal(voted.body.vote, winner.jobId);
  // A pick on an axis is proposed for the project's brief, which answers the project.
  assert.deepEqual(picks, [["foxes", "steps", "Steps 20", "chat"]]);
  assert.deepEqual(voted.body.proposal, { projectId: "foxes", name: "Foxes" });
  assert.equal(records[0].vote, winner.jobId);
  assert.ok(records[0].votedAt);
  // The winner is a taste signal, preferred over each other finished variant; a refused vote is not.
  assert.deepEqual(votes, [["alice", "w-0", "o-0", "foxes"]]);

  // Variants of a result rerun its job with its seed, one prompt each, lettered, as its versions.
  const lighting = {
    itemId: "w-0",
    axis: "lighting",
    variants: [
      { label: "Blue Hour", prompt: "a fox at blue hour" },
      { label: "Golden Dusk", prompt: "a fox at golden dusk" },
    ],
  };
  const jobsBefore = store.jobs("alice").length;
  const comparisonsBefore = records.length;
  const preview = await request("/variants", { ...lighting, preview: true });
  assert.equal(preview.status, 200);
  assert.equal(preview.body.preview, true);
  assert.deepEqual(
    preview.body.variants.map(({ label, prompt, seed }: Record<string, unknown>) => [
      label,
      prompt,
      seed,
    ]),
    [
      ["A · Blue Hour", "a fox at blue hour", run.body.seed],
      ["B · Golden Dusk", "a fox at golden dusk", run.body.seed],
    ],
  );
  assert.equal(
    (await request("/variants", { ...lighting, preview: true }, "POST", "bob")).status,
    404,
  );
  assert.equal(
    (
      await request("/run", {
        preview: true,
        variants: [variant("One"), variant("Two", { profileId: "broken" })],
      })
    ).status,
    400,
  );
  assert.equal(store.jobs("alice").length, jobsBefore);
  assert.equal(records.length, comparisonsBefore);
  const offered = await request("/variants", lighting);
  assert.equal(offered.status, 201);
  assert.deepEqual(
    offered.body.variants.map((entry: { label: string }) => entry.label),
    ["A · Blue Hour", "B · Golden Dusk"],
  );
  const offeredJobs = offered.body.variants.map((entry: { jobId: string }) =>
    store.job("alice", entry.jobId)!,
  );
  assert.deepEqual(
    offeredJobs.map((job: { input: Record<string, unknown> }) => [
      job.input.prompt,
      job.input.steps,
      job.input.seed,
    ]),
    [
      ["a fox at blue hour", 20, run.body.seed],
      ["a fox at golden dusk", 20, run.body.seed],
    ],
  );
  assert.ok(offeredJobs.every((job: { parentJobId?: string }) => job.parentJobId === winner.jobId));
  assert.equal((await request("/variants", { itemId: "w-0", variants: [{}, {}] })).status, 400);
  assert.equal((await request("/variants", { itemId: "missing", variants: [] })).status, 404);

  // Existing jobs, such as an MCP fan-out run, form a set; foreign jobs are refused.
  const created = await request("", {
    jobIds: jobs.map((job: { id: string }) => job.id),
    labels: ["Flux", "Qwen"],
    axis: "profile",
    projectId: "foxes",
    title: "Fox Beside Pines",
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.title, "Compare Profile: Fox Beside Pines");
  assert.equal(records.find(({ id }) => id === created.body.id)?.axis, "profile");
  assert.equal(records.find(({ id }) => id === created.body.id)?.projectId, "foxes");
  assert.deepEqual(
    created.body.variants.map((entry: { label: string }) => entry.label),
    ["Flux", "Qwen"],
  );
  assert.equal((await request("", { jobIds: [jobs[0].id, "old-a"] }, "POST", "bob")).status, 404);

  // Compare Selected names each job's chosen image, which shows and wins in place of its first.
  gallery.push({
    id: "w-1",
    resultMetadata: { title: "Fox Beside Pines" },
    jobId: winner.jobId,
    ownerId: "alice",
    type: "image",
    status: "done",
    settings: { seed: "8" },
  });
  const selected = await request("", {
    jobIds: [winner.jobId, other.jobId],
    itemIds: ["w-1", "o-0"],
  });
  assert.equal(selected.status, 201);
  assert.deepEqual(
    selected.body.variants.map((entry: { item: { id: string } }) => entry.item.id),
    ["w-1", "o-0"],
  );
  assert.equal(
    (await request("", { jobIds: [winner.jobId, other.jobId], itemIds: ["o-0", "w-1"] })).status,
    404,
    "an image must belong to its job",
  );

  assert.equal(selected.body.title, "Compare: Fox Beside Pines");
  records.find(({ id }) => id === selected.body.id)!.title =
    "Compare: Photorealistic Candid DSLR Photo";
  assert.equal((await request(`/${selected.body.id}`)).body.title, "Compare: Fox Beside Pines");
  const picked = await request(`/${selected.body.id}/vote`, { itemId: "o-0" }, "PUT");
  assert.equal(picked.body.winnerItemId, "o-0");
  assert.equal((await request(`/${selected.body.id}`)).body.title, selected.body.title);

  // The whole list adds the owner's kept Dream comparisons, in date order.
  const history = (await request("")).body.comparisons;
  assert.deepEqual(
    history.map((entry: { id: string }) => entry.id),
    [selected.body.id, created.body.id, offered.body.id, run.body.id, "dream-kept", "legacy"],
  );
  assert.deepEqual(
    history[5].variants.map((entry: { label: string; item: unknown }) => [
      entry.label,
      Boolean(entry.item),
    ]),
    [
      ["Variant A", true],
      ["Variant B", false],
    ],
  );

  gallery.push(
    {
      id: "upload",
      ownerId: "alice",
      type: "image",
      status: "done",
      uploaded: true,
      url: "/upload.png",
    },
    {
      id: "foreign-upload",
      ownerId: "bob",
      type: "image",
      status: "done",
      uploaded: true,
      url: "/foreign.png",
    },
  );
  const jobCount = store.jobs("alice").length;
  const importComparison = await request("", {
    jobIds: [winner.jobId, ""],
    itemIds: ["w-0", "upload"],
  });
  assert.equal(importComparison.status, 201);
  assert.equal(store.jobs("alice").length, jobCount);
  const importedReloaded = await request(`/${importComparison.body.id}`);
  assert.deepEqual(
    importedReloaded.body.variants.map((entry: { item: { id: string } }) => entry.item.id),
    ["w-0", "upload"],
  );
  const importedVote = await request(
    `/${importComparison.body.id}/vote`,
    { itemId: "upload" },
    "PUT",
  );
  assert.equal(importedVote.body.winnerItemId, "upload");
  assert.equal(
    (await request("", { jobIds: [winner.jobId, ""], itemIds: ["w-0", "foreign-upload"] })).status,
    404,
  );

  // Two outputs of the same job stay distinct, including their winner and taste signal.
  const batch = await request("", {
    jobIds: [winner.jobId, winner.jobId],
    itemIds: ["w-0", "w-1"],
  });
  assert.equal(batch.status, 201);
  assert.equal(batch.body.seed, "", "different output seeds are not labelled as a shared seed");
  assert.deepEqual(
    batch.body.variants.map((entry: { item: { id: string } }) => entry.item.id),
    ["w-0", "w-1"],
  );
  const batchVote = await request(`/${batch.body.id}/vote`, { itemId: "w-1" }, "PUT");
  assert.equal(batchVote.body.vote, winner.jobId);
  assert.equal(batchVote.body.winnerItemId, "w-1");
  assert.deepEqual(votes.at(-1), ["alice", "w-1", "w-0"]);
  const replay = findDirectRoute(app, "POST", `/api/comparisons/${batch.body.id}/again`)!;
  const replayRequest = (userId: string, preview = false) =>
    replay.run(
      { userId, role: "user", credential: "mcp-token" },
      {
        params: replay.params,
        query: {},
        body: { chat: { conversationId: "comparison-chat", turnId: "repeat" }, preview },
      },
    );
  assert.equal((await replayRequest("bob")).status, 404);
  assert.equal((await replayRequest("bob", true)).status, 404);
  const beforePreview = [store.jobs("alice").length, records.length];
  const repeatedPreview = await replayRequest("alice", true);
  assert.equal(repeatedPreview.status, 200);
  assert.ok("payload" in repeatedPreview);
  const plan = repeatedPreview.payload as {
    preview: boolean;
    variants: { sourceItemId: string; label: string; seed: string }[];
  };
  assert.equal(plan.preview, true);
  assert.deepEqual(
    plan.variants.map(({ sourceItemId, label, seed }) => [sourceItemId, label, seed]),
    [
      ["w-1", "Variant A", "8"],
      ["w-0", "Variant B", run.body.seed],
    ],
  );
  assert.deepEqual([store.jobs("alice").length, records.length], beforePreview);
  const again = await replayRequest("alice");
  assert.equal(again.status, 201);
  assert.ok("payload" in again);
  const saved = again.payload as {
    id: string;
    sourceComparisonId: string;
    variants: { jobId: string; label: string }[];
  };
  assert.equal(saved.sourceComparisonId, batch.body.id);
  const repeats = saved.variants.map(
    ({ jobId, label }) => [store.job("alice", jobId)!, label] as const,
  );
  assert.deepEqual(
    repeats.map(([job, label]) => [
      job.parentItemId,
      job.input.seed,
      job.input.profileId,
      job.priority,
      label,
    ]),
    [
      ["w-1", "8", "flux", queuePriority.mcp, "Variant A"],
      ["w-0", run.body.seed, "flux", queuePriority.mcp, "Variant B"],
    ],
  );
  assert.ok(repeats.every(([job]) => job.exactReferences && job.queueSet === saved.id));
  assert.equal((await request(`/${importComparison.body.id}/again`, {})).status, 400);
  const changedVote = await request(`/${batch.body.id}/vote`, { itemId: "w-0" }, "PUT");
  assert.equal(changedVote.body.winnerItemId, "w-0");
  const clearedVote = await request(`/${batch.body.id}/vote`, { itemId: null }, "PUT");
  assert.equal(clearedVote.body.vote, null);
  assert.equal(clearedVote.body.winnerItemId, null);
  assert.equal(
    (await request("", { jobIds: [winner.jobId, winner.jobId], itemIds: ["w-0", "w-0"] })).status,
    400,
  );
  const three = await request("", {
    jobIds: [winner.jobId, other.jobId, winner.jobId],
    itemIds: ["w-0", "o-0", "w-1"],
    labels: ["A · Original", "B · Another Model", "C · Another Seed"],
  });
  assert.equal(three.status, 201);
  await request(`/${three.body.id}/vote`, { itemId: "w-1" }, "PUT");
  const againPath = `/${three.body.id}/again`;
  const beforeSelection = [store.jobs("alice").length, records.length];
  const choices = "AC";
  assert.equal((await request(againPath, { choices }, "POST", "bob")).status, 404);
  assert.equal((await request(againPath, { choices: "AA" })).status, 400);
  assert.equal((await request(againPath, { choices: "AZ" })).status, 400);
  const selectedPlan = await request(againPath, { choices: "ac", preview: true });
  assert.equal(selectedPlan.status, 200);
  assert.equal(selectedPlan.body.skipped, 0);
  assert.deepEqual(
    selectedPlan.body.variants.map(
      (variant: { sourceChoice: string; sourceItemId: string; seed: string; label: string }) => [
        variant.sourceChoice,
        variant.sourceItemId,
        variant.seed,
        variant.label,
      ],
    ),
    [
      ["C", "w-1", "8", "A · Another Seed"],
      ["A", "w-0", run.body.seed, "B · Original"],
    ],
  );
  assert.deepEqual([store.jobs("alice").length, records.length], beforeSelection);
  const selectedAgain = await request(againPath, { choices });
  assert.equal(selectedAgain.status, 201);
  assert.equal(selectedAgain.body.sourceComparisonId, three.body.id);
  assert.deepEqual(
    selectedAgain.body.variants.map(({ jobId }: { jobId: string }) => {
      const rerun = store.job("alice", jobId)!;
      return [rerun.parentJobId, rerun.parentItemId, rerun.input.seed, rerun.exactReferences];
    }),
    [
      [winner.jobId, "w-1", "8", true],
      [winner.jobId, "w-0", run.body.seed, true],
    ],
  );

  // An empty chosen image is its job's first, as for Recreate On's run while it is queued.
  const recreated = await request("", {
    jobIds: [winner.jobId, other.jobId],
    itemIds: ["w-1", ""],
  });
  assert.equal(recreated.status, 201);
  assert.deepEqual(
    recreated.body.variants.map((entry: { item: { id: string } }) => entry.item.id),
    ["w-1", "o-0"],
  );

  const beforeRecreate = records.length;
  const body = {
    itemId: "w-1",
    labels: ["Original", "Replacement"],
    input: { profileId: "broken", seed: "7" },
  };
  assert.equal((await request("/recreate", body)).status, 400);
  assert.equal(records.length, beforeRecreate);
  assert.equal((await request("/recreate", body, "POST", "bob")).status, 404);
  const replacement = await request("/recreate", {
    ...body,
    input: { ...body.input, profileId: "replacement", count: 3, prompt: "A replacement" },
  });
  assert.equal(replacement.status, 201);
  const job = store.job("alice", replacement.body.variants[1].jobId)!;
  assert.equal(job.parentItemId, "w-1");
  assert.equal(job.input.count, 1);
  assert.equal(job.input.profileId, "replacement");
  assert.equal(replacement.body.variants[0].item.id, "w-1");
  assert.equal(job.priority, queuePriority.manual);

  const recreate = findDirectRoute(app, "POST", "/api/comparisons/recreate")!;
  const input = {
    params: recreate.params,
    query: {},
    body: { ...body, input: { profileId: "replacement", clientJobId: "mcp-recreate-1" } },
  };
  const mcp = { userId: "alice", role: "user", credential: "mcp-token" };
  assert.equal((await recreate.run(mcp, input)).status, 201);
  assert.equal((await recreate.run(mcp, input)).status, 409);
  assert.equal(store.job("alice", "mcp-recreate-1")!.priority, queuePriority.mcp);
  assert.equal(store.job("alice", "mcp-recreate-1")!.parentItemId, "w-1");
  assert.equal(records.filter(({ jobIds }) => jobIds.includes("mcp-recreate-1")).length, 1);

  // Variants with seeds of their own keep them, and no shared seed is recorded.
  const seeded = await request("/run", {
    variants: [variant("Seed 1", { seed: "1" }), variant("Seed 2", { seed: 2 })],
  });
  assert.deepEqual(
    seeded.body.variants.map(
      (entry: { jobId: string }) => store.job("alice", entry.jobId)!.input.seed,
    ),
    ["1", "2"],
  );
  assert.equal(seeded.body.seed, "");
  const filtered = await request(`?jobIds=${encodeURIComponent(other.jobId)}`);
  assert.ok(filtered.body.comparisons.length > 0);
  assert.ok(
    filtered.body.comparisons.every((entry: { variants: { jobId: string }[] }) =>
      entry.variants.some((variant) => variant.jobId === other.jobId),
    ),
  );
  const members = await request("?members=1");
  assert.deepEqual(members.body.comparisons.at(-1), {
    id: "legacy",
    jobIds: ["old-a", "old-b"],
  });
  assert.deepEqual(
    members.body.comparisons.find((entry: { id: string }) => entry.id === selected.body.id).itemIds,
    ["w-1", "o-0"],
  );
  const direct = findDirectRoute(app, "GET", "/api/comparisons")!;
  assert.ok(direct, "MCP can dispatch comparison reads without HTTP");
  const directRead = await direct.run(
    { userId: "alice", role: "user" },
    { params: {}, query: { jobIds: other.jobId } },
  );
  assert.ok("payload" in directRead);
  assert.deepEqual(directRead.payload, filtered.body);
  const foreignRead = await direct.run(
    { userId: "bob", role: "user" },
    { params: {}, query: { jobIds: other.jobId } },
  );
  assert.ok("payload" in foreignRead);
  assert.deepEqual(foreignRead.payload, { comparisons: [] });

  // A kept Dream comparison retains its winning side when the comparison itself is rated.
  const dream = await request("/dream-kept");
  const directDream = findDirectRoute(app, "GET", "/api/comparisons/dream-kept")!;
  const readDream = (userId: string) =>
    directDream.run({ userId, role: "user" }, { params: directDream.params, query: {} });
  assert.deepEqual(await readDream("alice"), { status: 200, payload: dream.body });
  assert.equal((await readDream("bob")).status, 404);
  assert.deepEqual(
    [dream.body.dream, dream.body.seed, dream.body.vote, dream.body.winnerItemId],
    [{ question: "Which Steps?" }, "5", "kept-job-1", "kept-1"],
  );
  assert.deepEqual(
    dream.body.variants.map((entry: { label: string; item: { id: string } }) => [
      entry.label,
      entry.item.id,
    ]),
    [
      ["20 Steps", "kept-0"],
      ["30 Steps", "kept-1"],
    ],
  );
  assert.equal((await request("/dream-foreign")).status, 404);
  assert.equal((await request("/dream-kept", undefined, "GET", "bob")).status, 404);
  assert.equal((await request("/dream-kept/vote", { itemId: "kept-0" }, "PUT")).status, 404);

  const rate = (id: string, rating: unknown, user = "alice") =>
    request(`/${id}/rating`, { rating }, "PUT", user);
  assert.equal((await rate("legacy", "liked", "bob")).status, 404);
  assert.equal((await rate("dream-foreign", "liked")).status, 404);
  assert.equal((await rate("dream-neither", "liked")).status, 404);
  assert.equal((await rate("legacy", "winning")).status, 400);
  assert.equal((await rate("legacy", "liked")).body.rating, "liked");
  assert.equal((await rate("dream-kept", "disliked")).body.rating, "disliked");
  const list = (await request("")).body.comparisons;
  const liked = list.find((entry: { id: string }) => entry.id === "legacy");
  const disliked = list.find((entry: { id: string }) => entry.id === "dream-kept");
  assert.deepEqual(
    [liked.rating, liked.variants[0].item.rating, liked.winnerItemId],
    ["liked", undefined, null],
  );
  assert.deepEqual([disliked.rating, disliked.winnerItemId], ["disliked", "kept-1"]);
  assert.equal((await rate("dream-kept", null)).body.rating, null);
  assert.equal((await request("/dream-kept")).body.rating, null);

  // Comparison iterations retain their exact source, without grouping unrelated session work.
  const iteration = await request("/run", {
    sessionId: jobs[0].sessionId,
    parentJobId: winner.jobId,
    parentItemId: "w-1",
    sourceComparisonId: run.body.id,
    variants: [variant("Steps 30", { steps: 30 }), variant("Steps 50", { steps: 50 })],
  });
  assert.equal(iteration.status, 201);
  assert.equal((await request(`/${iteration.body.id}`)).body.sourceComparisonId, run.body.id);
  const before = store.jobs("bob").length;
  const crossAccount = await request(
    "/run",
    { sourceComparisonId: run.body.id, variants: [variant("A"), variant("B")] },
    "POST",
    "bob",
  );
  assert.equal(crossAccount.status, 404);
  assert.equal(store.jobs("bob").length, before);
  for (const entry of iteration.body.variants) {
    const job = store.job("alice", entry.jobId)!;
    assert.equal(job.parentJobId, winner.jobId);
    assert.equal(job.parentItemId, "w-1");
  }
  assert.equal(
    (
      await request("/run", {
        parentItemId: "someone-elses-result",
        variants: [variant("A"), variant("B")],
      })
    ).status,
    404,
  );

  const options = Array.from({ length: compareVariants.max }, (_, i) => ({
    label: `Option ${i + 1}`,
    prompt: `A fox in scene ${i + 1}`,
  }));
  const offer = { itemId: "w-0", axis: "scene", projectId: "foxes", variants: options };
  const large = await request("/variants", offer);
  assert.equal(large.status, 201);
  assert.equal(large.body.variants.length, compareVariants.max);
  const last = large.body.variants.at(-1);
  assert.equal(last.label, "Z · Option 26");
  gallery.push({
    id: "option-z",
    jobId: last.jobId,
    ownerId: "alice",
    type: "image",
    status: "done",
  });
  assert.equal(
    (await request(`/${large.body.id}/vote`, { itemId: "option-z", by: "chat" }, "PUT")).status,
    200,
  );
  assert.deepEqual(picks.at(-1), ["foxes", "scene", "Option 26", "chat"]);
  assert.equal(
    (await request("/variants", { ...offer, variants: [...options, options[0]] })).status,
    400,
  );

  const enabled = { name: "grain.safetensors", strength: 0.5 };
  const referenceAssets = [{ slot: "reference", assetId: "saved-reference" }];
  const stackSource = gallery.find((item) => item.id === "w-0")!;
  stackSource.negative = "Strong backlighting";
  stackSource.settings = {
    referenceAssets,
    loras: [
      enabled,
      { name: "disabled", strength: 1, enabled: false },
      { name: "zero", strength: 0 },
    ],
  };
  const mix = [
    { ...enabled, strength: 0.25 },
    { name: "paper.safetensors", strength: 0.75 },
  ];
  const stackOptions = {
    itemId: "w-0",
    axis: "LoRA Mix",
    variants: [
      { label: "Source Stack" },
      { label: "No LoRAs", loras: [] },
      { label: "Mixed Strengths", loras: mix },
    ],
  };
  const stacks = [[enabled], [], mix];
  const stackPreview = await request("/variants", { ...stackOptions, preview: true });
  assert.equal(stackPreview.status, 200);
  assert.deepEqual(
    stackPreview.body.variants.map(
      ({ prompt, seed, loras, referenceAssets }: Record<string, unknown>) => [
        prompt,
        seed,
        loras,
        referenceAssets,
      ],
    ),
    stacks.map((loras) => ["a fox", run.body.seed, loras, referenceAssets]),
  );
  const stackRun = await request("/variants", stackOptions);
  assert.equal(stackRun.status, 201);
  assert.deepEqual(
    stackRun.body.variants.map(({ jobId }: { jobId: string }) => {
      const job = store.job("alice", jobId)!;
      return [job.input.loras, job.input.negative, job.input.referenceAssets, job.exactReferences];
    }),
    stacks.map((loras) => [loras, "Strong backlighting", referenceAssets, true]),
  );

  // Sized and seeded comparisons keep the saved image's exact references and actual canvas.
  Object.assign(
    gallery.find(({ id }) => id === "w-0")!,
    { width: 768, height: 1024 },
  );
  const seedOptions = {
    itemId: "w-0",
    axis: "Seed",
    variants: [
      { label: "Zero", seed: 0 },
      { label: "Seventeen", seed: 17 },
    ],
  };
  const resolutionOptions = {
    itemId: "w-0",
    axis: "Resolution",
    variants: [
      { label: "Native", resolution: "1k" },
      { label: "Large", resolution: "2K" },
    ],
  };
  const countBefore = store.jobs("alice").length;
  for (const [requestBody, expected] of [
    [
      seedOptions,
      [
        ["0", 768, 1024],
        ["17", 768, 1024],
      ],
    ],
    [
      resolutionOptions,
      [
        [run.body.seed, 768, 1024],
        [run.body.seed, 1536, 2048],
      ],
    ],
  ] as const) {
    const planned = await request("/variants", { ...requestBody, preview: true });
    assert.equal(planned.status, 200);
    assert.deepEqual(
      planned.body.variants.map(
        ({ seed, width, height, referenceAssets: refs }: GenerationInput) => [
          seed,
          width,
          height,
          refs,
        ],
      ),
      expected.map((values) => [...values, referenceAssets]),
    );
    const queued = await request("/variants", requestBody);
    assert.equal(queued.status, 201);
    assert.equal(queued.body.seed, requestBody.axis === "Seed" ? "" : run.body.seed);
    assert.deepEqual(
      queued.body.variants.map(({ jobId }: { jobId: string }) => {
        const { input, parentJobId, parentItemId, exactReferences } = store.job("alice", jobId)!;
        return [
          input.seed,
          input.width,
          input.height,
          input.referenceAssets,
          parentJobId,
          parentItemId,
          exactReferences,
        ];
      }),
      expected.map((values) => [...values, referenceAssets, winner.jobId, "w-0", true]),
    );
  }
  const unsupported = {
    ...resolutionOptions,
    variants: [{ label: "Too Large", resolution: "4K" }, resolutionOptions.variants[1]],
  };
  assert.match(
    (await request("/variants", unsupported)).body.error,
    /Choose a resolution from 1K, 2K/,
  );
  const invalid = {
    ...seedOptions,
    variants: [{ label: "Invalid", seed: -1 }, seedOptions.variants[1]],
  };
  assert.equal((await request("/variants", invalid)).status, 400);
  assert.equal(store.jobs("alice").length, countBefore + 4);

  const source = gallery.find(({ id }) => id === "w-0")!;
  const savedSource = structuredClone(source);
  Object.assign(source, {
    width: 864,
    height: 1152,
    settings: { ...(source.settings as GenerationInput), profileId: "cloud" },
  });
  const native = await request("/variants", { ...resolutionOptions, preview: true });
  assert.equal(native.status, 200);
  assert.deepEqual(
    native.body.variants.map(({ resolution, width, height, seed }: GenerationInput) => [
      resolution,
      width,
      height,
      seed,
    ]),
    [
      ["1k", 864, 1152, undefined],
      ["2k", 1776, 2368, undefined],
    ],
  );
  assert.match(
    (await request("/variants", { ...seedOptions, preview: true })).body.error,
    /does not support choosing a seed/,
  );
  Object.assign(source, savedSource);

  store.save({ ...store.job("alice", other.jobId)!, status: "completed" });
  gallery = gallery.filter(({ id }) => id !== "o-0");
  const afterDelete = await request(`/${run.body.id}`);
  assert.equal(afterDelete.body.variants[0].item.id, "w-0");
  assert.equal(afterDelete.body.variants[1].item, null);

  const listedAfterDelete = await request("");
  assert.ok(listedAfterDelete.body.comparisons.some(({ id }: { id: string }) => id === "legacy"));
  gallery = gallery.filter(({ id }) => id !== "old-a-0");
  const empty = await request("/legacy");
  assert.equal(empty.status, 200);
  assert.deepEqual(
    empty.body.variants.map(({ item }: { item: unknown }) => item),
    [null, null],
  );
  for (const path of ["", "?jobIds=old-a"]) {
    const listed = await request(path);
    assert.ok(listed.body.comparisons.every(({ id }: { id: string }) => id !== "legacy"));
  }
});
