import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";

import express from "express";

import type { Character } from "../../shared/characters.ts";
import {
  type DreamSettings,
  defaultDreamLimits,
  dreamDefaults,
  dreamSettingError,
  dreamTimingSettings,
} from "../../shared/dream.ts";
import { loraJob, loraStrengthSpread } from "../../shared/profiles.ts";
import { temporaryFolder } from "../fixtures/temporary.ts";
import {
  closeRuntimeDatabase,
  openDatabase,
  readRuntimeDocument,
  writeRuntimeDocument,
} from "../persistence/runtime.ts";
import type {
  DreamAccess,
  DreamInspiration,
  DreamItem,
  DreamLoraLibrary,
  DreamProfile,
} from "./dream.ts";
import type { Issue } from "./issues.ts";

process.env.STUDIO_DATA_DIR = temporaryFolder("studio-dream-runtime-");
const { createPromptStyleStore } = await import("../prompting/prompt-styles.ts");
const { createGenerationAdmission } = await import("./admission.ts");
const { dreamVideoProfile } = await import("./animate-profile.ts");
const { createChatNotes } = await import("./chat-notes.ts");
const { registerDreamRoutes } = await import("./dream-routes.ts");
const {
  createDream,
  deckOrder,
  dreamRequest,
  motionBeat,
  motionRepeats,
  motionSlot,
  remasterTargets,
  turnShares,
} = await import("./dream.ts");
const { createInbox, ideasFrom } = await import("./inbox.ts");
const { createProjects } = await import("./projects.ts");
const { GenerationQueue, writtenJob } = await import("./queue.ts");
const { registerQueueRoutes } = await import("./routes.ts");
const { Store, queuePriority } = await import("./store.ts");
const { createTaste, tasteSignal } = await import("./taste.ts");

const profiles: DreamProfile[] = [
  {
    id: "flux",
    kind: "image",
    label: "FLUX",
    workflow: "family:flux",
    defaults: { width: 1024, height: 1024 },
    options: {
      loras: ["fox.safetensors", "film.safetensors", "ink.safetensors", "klein.safetensors"],
    },
  },
  { id: "qwen", kind: "image", label: "Qwen" },
  { id: "wan", kind: "video", label: "Wan", mediaInputs: [{ id: "start", required: true }] },
];
const everything: DreamAccess = { uncensored: false };

/** Dream with fakes for every service; nothing generates and nothing starts on its own. */
/** Writes the words Studio learnt of an account's taste, as its summariser would. */
function learn(dataDir: string, ownerId: string, words: Record<string, string[] | string>) {
  const name = `taste:${ownerId}`;
  writeRuntimeDocument(dataDir, name, {
    preferences: {},
    signals: [],
    since: 0,
    ...(readRuntimeDocument(dataDir, name) as object),
    ...words,
  });
}

function fixture(t: TestContext, catalogue = profiles) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-dream-"));
  const store = new Store(openDatabase(":memory:"), (job): string | undefined =>
    dream.ceilingError(job),
  );
  t.after(() => {
    store.close();
    closeRuntimeDatabase(dataDir);
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const taste = createTaste({
    dataDir,
    writer: () => null,
    areas: () => ({ dream: { taste: state.tasteOn } }),
  });
  const projects = createProjects({
    characters: (ownerId) => (ownerId === "alice" ? state.characters : null),
    dataDir,
    now: () => state.clock,
  });
  const notes = createChatNotes({ dataDir, now: () => state.clock });
  const state = {
    owners: ["alice", "bob"],
    overrides: {} as Partial<DreamSettings>,
    limits: { ...defaultDreamLimits },
    idleMinutes: {
      image: dreamTimingSettings.imageIdleMinutes.defaultValue,
      video: dreamTimingSettings.videoIdleMinutes.defaultValue,
    },
    clock: Date.now(),
    items: [] as DreamItem[],
    reads: [] as Record<string, unknown>[],
    access: Object.fromEntries(
      ["alice", "bob"].map((userId) => [
        userId,
        { ...everything, account: { userId, role: "user" } },
      ]),
    ) as Record<string, DreamAccess | null>,
    onlineCalls: [] as { kind: string; backend: string }[],
    returning: new Set<string>(),
    /** Whether cloud work holds back near its usage limit. */
    cloudHeld: false,
    probed: new Map<string, number>(),
    durationReads: [] as string[],
    online: { cloud: true, text: true, image: true, video: true } as Record<
      string,
      boolean | "parked"
    >,
    slots: 1,
    tasteOn: true,
    prompts: 0,
    writingRefusal: "",
    replies: [] as {
      brief?: string;
      prompt: string;
      title?: string;
      motifs?: string[];
    }[],
    calls: [] as { model: string; system: string; user: string }[],
    logs: [] as string[],
    loraTitles: {} as Record<string, string>,
    loras: {} as Record<string, DreamLoraLibrary>,
    inspiration: [] as DreamInspiration[],
    /** Rolls for the next chance draws (out of 100); every other draw is 0. */
    rolls: [] as number[],
    /** The next draws out of other sizes; every other draw is 0. */
    draws: {} as Record<number, number[]>,
    /** The account's characters, or null without People. */
    characters: [] as Character[] | null,
    /** The local video profile Dream would choose, or why none can. */
    video: "wan",
    animateModifiers: {} as Record<string, string[]>,
    videoRefusal: "",
    ratingRefused: false,
    ratingTeaches: [] as boolean[],
    /** The negative prompt each profile's guide recommends. */
    negatives: {} as Record<string, string>,
    /** Gallery items deleted or hidden since Dream listed them, which can't be referenced. */
    gone: new Set<string>(),
    videoLoraMatches: (_prompt: string, _avoid: string, _names: string[]): string[] => [],
    targeted: new Set<string>(),
    descriptions: {} as Record<string, string>,
    visibleLoras: async (
      _caption: string,
      _negative: unknown,
      _names: string[],
    ): Promise<string[]> => [],
    /** How alike two images are, as Image Search's vectors would say. */
    likeness: (_a: DreamItem, _b: DreamItem): number | undefined => undefined,
    /** The text model's reply when asked for new projects, and for brief edits. */
    ideas: { projects: [] } as unknown,
    edits: { edits: [] } as unknown,
    /** Recurring issues and their rules (domain/issues.ts). */
    issues: [] as Issue[],
  };
  const writer = {
    model: async () => {
      if (state.writingRefusal) throw new Error(state.writingRefusal);
      return "writer";
    },
    chat: async ({
      model,
      messages,
    }: {
      model: string;
      messages: { role: "system" | "user"; content: string }[];
    }) => {
      state.calls.push({ model, system: messages[0].content, user: messages[1].content });
      if (messages[0].content.startsWith("You find what recurs"))
        return { text: JSON.stringify(state.ideas) };
      if (messages[0].content.startsWith("You improve the briefs"))
        return { text: JSON.stringify(state.edits) };
      state.prompts++;
      return {
        text: JSON.stringify({
          prompt: `dream ${state.prompts}`,
          why: "You like foxes.",
          title: `Fox Dream ${state.prompts}`,
          ...state.replies.shift(),
        }),
      };
    },
  };
  const admission = createGenerationAdmission({
    store,
    queue: { tick: async () => undefined } as unknown as InstanceType<typeof GenerationQueue>,
    validate: async () => ({ status: 200, payload: { ok: true } }),
    resourceFor: async (input) =>
      catalogue.find((profile) => profile.id === input.profileId)?.provider === "cliproxyapi"
        ? "provider:cliproxyapi"
        : `worker:${input.kind === "video" ? "video" : "image"}`,
    pendingItems: (id, input) => [
      { id: `${id}-0`, jobId: id, status: "pending", prompt: input.prompt },
    ],
    revision: () => 0,
  });
  const eligibleJob = (ownerId: string, item: DreamItem, query: Record<string, any>) => {
    if (!query.ownGeneration) return true;
    const input = item.jobId && store.jobInput(ownerId, item.jobId);
    return Boolean(
      input &&
      (!query.promptedProfiles ||
        (typeof input.prompt === "string" &&
          input.prompt.trim() &&
          query.promptedProfiles.includes(input.profileId))),
    );
  };
  // Narrows as gallery/store.ts's queries do, so each read takes only what it asks for.
  const matching = (ownerId: string, query: Record<string, any>) =>
    state.items
      .filter(
        (item) =>
          item.ownerId === ownerId &&
          (query.dreamState === undefined ||
            [query.dreamState].flat().includes(item.dream?.state)) &&
          (query.dreamArm === undefined ||
            [query.dreamArm].flat().some((arm) => item.dream?.arm?.startsWith(arm))) &&
          (query.notDreamArm === undefined || item.dream?.arm !== query.notDreamArm) &&
          (!query.notDream || !item.dream) &&
          (query.downstream === undefined ||
            state.items.some(
              (child) =>
                child.ownerId === ownerId &&
                child.parentItemId === item.id &&
                child.status === "done",
            ) === query.downstream) &&
          (query.dreamPair === undefined || Boolean(item.dream?.pair) === query.dreamPair) &&
          (!query.dreamPassReason || item.dream?.passReason === query.dreamPassReason) &&
          (!query.dreamDecidedSince || (item.dream?.decidedAt || "") >= query.dreamDecidedSince) &&
          (query.dreamProject === undefined || item.dream?.projectId === query.dreamProject) &&
          (!query.liked || item.rating === "liked" || item.dream?.state === "kept") &&
          (!query.rating || item.rating === query.rating) &&
          (query.unlisted === undefined ||
            (item.rating === "disliked" || (!!item.dream && item.dream.state !== "kept")) ===
              query.unlisted) &&
          (!query.type || item.type === query.type) &&
          (!query.status || item.status === query.status) &&
          (!query.conversationIds || query.conversationIds.includes(item.chat?.conversationId)) &&
          (!query.ids || query.ids.includes(String(item.id))) &&
          (!query.jobIds || query.jobIds.includes(String(item.jobId))) &&
          !query.notIds?.includes(String(item.id)) &&
          (query.dreamDraft === undefined || item.dream?.draft === query.dreamDraft) &&
          eligibleJob(ownerId, item, query) &&
          (query.uploaded === undefined || Boolean(item.uploaded) === query.uploaded) &&
          (query.before === undefined || Date.parse(item.createdAt || "") <= query.before),
      )
      .slice(0, query.sample ?? query.limit);
  const visible = (items: DreamItem[]) =>
    items.filter(
      (item) => item.rating !== "disliked" && (!item.dream || item.dream.state === "kept"),
    );
  const dream = createDream({
    dataDir,
    idleMinutes: (kind) => state.idleMinutes[kind],
    overrides: () => state.overrides,
    limits: () => state.limits,
    store,
    taste,
    projects: (ownerId) => projects.list(ownerId),
    chats: (ownerId) => projects.chats(ownerId),
    notes: (ownerId) => notes.list(ownerId),
    owners: () => state.owners,
    access: (ownerId) => state.access[ownerId] ?? null,
    catalogue: async () => ({
      profiles: catalogue,
      defaults: { imageModel: "flux", videoModel: "wan" },
    }),
    online: async (kind, backend) => {
      state.onlineCalls.push({ kind, backend });
      const reach = (value: boolean | "parked") =>
        value === "parked" ? value : value ? "online" : "offline";
      return {
        text: reach(state.online.text),
        media: reach(state.online[backend === "cloud" ? "cloud" : kind]),
      };
    },
    keepsWaitingWork: (resource) => state.returning.has(resource),
    cloudHeld: async () => state.cloudHeld,
    slots: () => state.slots,
    text: () => ({ side: "cloud", uncensored: false }),
    writer,
    guide: () => ({ summary: "natural language" }),
    negative: (profile) => state.negatives[profile.id] ?? "",
    count: (ownerId, query) => matching(ownerId, query).length,
    gallery: (ownerId, query) => {
      state.reads.push(query);
      return matching(ownerId, query);
    },
    unseenReadiness: (ownerId) => matching(ownerId, { dreamState: "unseen" }),
    items: (ownerId, ids) =>
      state.items.filter((item) => item.ownerId === ownerId && ids.includes(String(item.id))),
    visible,
    visibleGenerations: async (ownerId, query) => {
      state.reads.push(query);
      return visible(matching(ownerId, query));
    },
    likeness: (a, b) => state.likeness(a, b),
    mark: (ownerId, itemId, mark, rating) => {
      const item = state.items.find((entry) => entry.ownerId === ownerId && entry.id === itemId)!;
      item.dream = mark;
      item.rating = rating;
    },
    rate: (ownerId, itemId, rating, teach = true) => {
      if (state.ratingRefused) throw new Error("Rating could not be saved.");
      state.ratingTeaches.push(teach);
      const item = state.items.find((entry) => entry.ownerId === ownerId && entry.id === itemId)!;
      item.rating = rating ?? undefined;
    },
    remove: (ownerId, itemIds) => {
      state.items = state.items.filter(
        (item) => item.ownerId !== ownerId || !itemIds.includes(String(item.id)),
      );
    },
    loraLibrary: (ownerId) => state.loras[ownerId] ?? null,
    uncensoredLoras: () => new Set(["explicit.safetensors"]),
    // As the LoRA policy would: klein.safetensors is for another model family, and film
    // recommends 0.6.
    fitLoras: (_profile, loras) =>
      loras
        .filter((lora) => lora.name !== "klein.safetensors")
        .map((lora) => ({
          ...lora,
          strength: lora.strength ?? (lora.name === "film.safetensors" ? 0.6 : 1),
        })),
    // A LoRA without a published range: 0 to 2, as the Library's default.
    loraStrengths: (_name, current) => loraStrengthSpread({}, current),
    loraName: (name) => state.loraTitles[name] ?? name.replace(/\.safetensors$/, ""),
    loraJob: (name) => loraJob(name),
    matchVideoLoras: (_profile, prompt, avoid, names) =>
      state.videoLoraMatches(prompt, avoid, names),
    loraDescription: (name) => state.descriptions[name],
    loraTargeted: (name) => state.targeted.has(name),
    visibleLoras: (_ownerId, _profile, caption, negative, names) =>
      state.visibleLoras(caption, negative, names),
    inspiration: () => state.inspiration,
    reference: (_account, itemId, frame) => {
      if (state.gone.has(itemId)) throw new Error("That image is no longer in the gallery.");
      return { id: frame ? `${frame}-frame-${itemId}` : `asset-${itemId}`, source: "gallery" };
    },
    videoDuration: async (item) => {
      const id = String(item.id);
      state.durationReads.push(id);
      return state.probed.get(id);
    },
    animateModifiers: (ownerId) => state.animateModifiers[ownerId] ?? [],
    // As Animate chooses: an Extend keeps its video's model.
    videoProfile: async (_ownerId, _account, choice) => {
      if (state.videoRefusal) throw new Error(state.videoRefusal);
      return dreamVideoProfile(catalogue, {
        ...choice,
        localRunning: true,
        defaultId: state.video,
      });
    },
    characters: () => state.characters,
    inbox: {
      propose: (ownerId) => inbox.propose(ownerId),
      drafts: (ownerId) => inbox.drafts(ownerId),
    },
    // Like the queue's writing stage, then the generation route: a Dream job's pending tile
    // carries its written prompt and mark from the queue record.
    admit: async (input, account, scope, origin) => {
      const result = await admission(input, account, scope, origin);
      if (result.status >= 400) return result;
      let job = store.job(account?.userId || "", String(result.payload.jobId))!;
      if (job.status === "writing" && (job.input.writing as { kind?: string }).kind === "dream")
        job = store.save(
          writtenJob(
            job,
            await dream.write(job, {
              signal: new AbortController().signal,
              onThinking() {},
              onDelta() {},
            }),
          ),
        );
      state.items.unshift({
        id: `${job.id}-0`,
        jobId: job.id,
        ownerId: job.ownerId,
        type: input.kind === "video" ? "video" : "image",
        status: "pending",
        prompt: String(job.input.prompt),
        createdAt: new Date(state.clock).toISOString(),
        settings: { profileId: input.profileId },
        resultSet: job.input.resultSet as DreamItem["resultSet"],
        ...(job.dream ? { dream: { state: "unseen" as const, ...job.dream } } : {}),
      });
      return result;
    },
    cancel: async (ownerId, jobId) =>
      store.save({ ...store.job(ownerId, jobId)!, status: "cancelled" }),
    now: () => state.clock,
    random: (size) => (size === 100 ? state.rolls : (state.draws[size] ??= [])).shift() ?? 0,
    log: { info: (message) => state.logs.push(message) },
  });
  const inbox = createInbox({
    dataDir,
    projects,
    taste,
    issues: () => state.issues,
    writer,
    text: () => ({ side: "cloud", uncensored: false }),
    online: async () => state.online.text === true,
    likeness: (a, b) => state.likeness(a, b),
    dream,
    items: (ownerId, ids) =>
      state.items.filter((item) => item.ownerId === ownerId && ids.includes(String(item.id))),
    notes,
    now: () => state.clock,
  });
  /** Finishes a job and its tile, as saving its outputs would. */
  const finish = (ownerId: string, jobId: string) => {
    store.save({ ...store.job(ownerId, jobId)!, status: "completed" });
    for (const item of state.items) if (item.jobId === jobId) item.status = "done";
  };
  /** Gallery reads not narrowed to Dream results, liked or rated items, chats or ids: walks of the gallery. */
  const walks = () =>
    state.reads.filter(
      (query) =>
        !query.dreamState && !query.liked && !query.rating && !query.conversationIds && !query.ids,
    );
  const dreamJobs = (ownerId?: string) =>
    store.jobs(ownerId).filter((job) => job.priority === queuePriority.dream);
  const live = (ownerId?: string) =>
    dreamJobs(ownerId).filter((job) => !["completed", "failed", "cancelled"].includes(job.status));
  /** One tick, then the Dream job it queued finished. */
  const dreamOnce = async (ownerId = "alice") => {
    await dream.tick();
    const [job] = live(ownerId);
    if (job) finish(ownerId, job.id);
    return job;
  };
  /** Gallery records of jobs Studio ran for their owner, as the composer or MCP make them. */
  const generated = (...items: DreamItem[]) => {
    for (const item of items) {
      const ownerId = String(item.ownerId);
      const session = store.createSession(ownerId, "Gallery").id;
      const input = { kind: "image", prompt: "" };
      const job = store.enqueue(
        ownerId,
        session,
        input,
        "image",
        undefined,
        "local-media",
        item.jobId,
      );
      store.save({ ...job, status: "completed" });
      state.items.push({ ...item, jobId: job.id });
    }
  };
  return {
    dream,
    store,
    state,
    admission,
    taste,
    finish,
    dreamJobs,
    live,
    dreamOnce,
    walks,
    dataDir,
    generated,
    projects,
    inbox,
    notes,
  };
}

test("Dream waits paused until resumed, queues one hidden job per account only while Studio is idle and waits below other work", async (t) => {
  const { dream, store, admission, dreamJobs, live, state } = fixture(t, [
    { ...profiles[0], aspectPresets: [{ label: "3:4", w: 896, h: 1184 }] },
    ...profiles.slice(1),
  ]);
  assert.deepEqual(dream.read("alice").settings, dreamDefaults);
  await dream.tick();
  assert.equal(dreamJobs().length, 0);
  assert.equal(dream.status("alice").status, "paused");
  assert.equal(dream.started, false);

  await dream.save("alice", { enabled: true });
  // Someone's own work (or MCP's) is queued: Dream waits.
  const session = store.createSession("bob");
  const user = store.enqueue("bob", session.id, { prompt: "mine" }, "image");
  await dream.tick();
  assert.equal(dreamJobs().length, 0);
  store.save({ ...user, status: "completed" });
  const mcp = store.enqueue(
    "bob",
    session.id,
    { prompt: "chat" },
    "image",
    undefined,
    "worker:image",
    undefined,
    { priority: queuePriority.mcp },
  );
  await dream.tick();
  assert.equal(dreamJobs().length, 0);
  store.save({ ...mcp, status: "completed" });

  state.replies = [{ prompt: "dream 1", brief: "A fox tracks hoofprints\nin fresh snow" }];
  await dream.tick();
  const [job] = dreamJobs("alice");
  assert.equal(job.priority, queuePriority.dream);
  assert.equal(job.input.kind, "image");
  assert.equal(job.input.profileId, "flux");
  assert.deepEqual([job.input.width, job.input.height], [896, 1184]);
  assert.equal(job.input.prompt, "dream 1");
  // The title written with the prompt goes to the result (gallery/store.ts).
  assert.equal((job.input.writing as { title?: string }).title, "Fox Dream 1");
  assert.deepEqual(job.dream && { prompt: job.dream.prompt, why: job.dream.why }, {
    prompt: "dream 1",
    why: "You like foxes.",
  });
  assert.equal(job.dream?.brief, "A fox tracks hoofprints in fresh snow");
  // Its session is Dream's own.
  assert.equal(store.session("alice", job.sessionId)?.title, "Dream");
  assert.equal(dream.status("alice").status, "generating");
  // One Dream job per account: Alice gets no second one, but Bob gets his own.
  await dream.tick();
  assert.equal(live("alice").length, 1);
  await dream.save("bob", { enabled: true });
  await dream.tick();
  assert.equal(live("bob").length, 1);
  // Turning Dream off cancels its waiting job; cancelled Dream work doesn't count towards the day.
  await dream.save("bob", { enabled: false });
  assert.equal(live("bob").length, 0);
  assert.deepEqual(dream.today("bob"), { images: 0, videos: 0 });
  // Turning Dream back on resumes a pause left from before.
  await dream.save("bob", { paused: true });
  assert.equal((await dream.save("bob", { enabled: true })).paused, false);
  await dream.save("bob", { enabled: false });

  // A person's request leaves the waiting Dream job waiting below it, and Dream queues no more.
  const mine = await admission({ prompt: "now" }, { userId: "bob", role: "user" });
  assert.equal(mine.status, 200);
  await dream.tick();
  assert.deepEqual(
    live().map((each) => [each.id, each.status]),
    [[job.id, "queued"]],
  );
  // A started Dream job finishes.
  store.save({ ...store.job("bob", String(mine.payload.jobId))!, status: "completed" });
  store.save({ ...store.job("alice", job.id)!, status: "running" });
  await admission({ prompt: "later" }, { userId: "bob", role: "user" });
  assert.equal(store.job("alice", job.id)?.status, "running");
  // The person's queue lists their Dream job, marked as Dream's.
  const app = express();
  app.use((req, _res, nextHandler) => {
    Object.assign(req, { studioAccount: { userId: "alice", role: "user" } });
    nextHandler();
  });
  registerQueueRoutes(app, {
    store,
    admit: async () => ({ status: 500, payload: { error: "Not in this test." } }),
    media: () => [],
    ownsItem: () => false,
    queue: {
      tick: async () => undefined,
      queuePosition: () => undefined,
      cancel: async (ownerId: string, jobId: string) =>
        store.save({ ...store.job(ownerId, jobId)!, status: "cancelled" }),
    } as unknown as InstanceType<typeof GenerationQueue>,
  });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  assert.deepEqual(
    (await (await fetch(`${base}/api/queue`)).json()).jobs.map(
      (each: { id: string; dream?: true }) => [each.id, each.dream],
    ),
    [[job.id, true]],
  );
  for (let index = 0; index < 10; index++)
    assert.equal(
      (await admission({ prompt: `p${index}` }, { userId: "alice", role: "user" })).status,
      200,
    );
  // Cancel All acts on the person's own work and leaves Dream alone.
  assert.equal((await fetch(`${base}/api/queue/cancel-all`, { method: "POST" })).status, 200);
  assert.equal(store.job("alice", job.id)?.status, "running");
  assert.ok(
    store
      .jobs("alice")
      .filter((job) => job.priority !== queuePriority.dream)
      .every((job) => job.status === "cancelled"),
  );
});

test("Dream gives each account a turn before filling a second slot for any account", async (t) => {
  const { dream, state, live } = fixture(t);
  state.owners.push("cara");
  state.access.cara = { ...state.access.alice!, account: { userId: "cara", role: "user" } };
  state.slots = 2;
  for (const owner of state.owners) await dream.save(owner, { enabled: true });
  await dream.tick();
  assert.deepEqual(
    live().map((job) => job.ownerId),
    ["alice", "bob", "cara", "alice", "bob", "cara"],
  );
});

test("Dream fills every free worker in one tick: images beside running work, videos one at a time and only while idle", async (t) => {
  const { dream, store, state, dreamJobs, live, finish } = fixture(t);
  state.slots = 2;
  await dream.save("alice", { enabled: true });
  await dream.tick();
  assert.equal(live("alice").length, 2);
  // A third waits for a worker.
  await dream.tick();
  assert.equal(dreamJobs("alice").length, 2);
  assert.equal(dream.status("alice").status, "generating");
  for (const job of live("alice")) finish("alice", job.id);

  // Someone's running work leaves the other GPU to Dream's images, never a video.
  dream.keep("alice", String(dream.unseen("alice")[0].id));
  await dream.save("alice", { videos: true, dailyVideos: 10 });
  const session = store.createSession("bob");
  const bob = store.enqueue("bob", session.id, { prompt: "mine" }, "image");
  store.save({ ...bob, status: "running" });
  await dream.tick();
  // After two new ideas the deck wants a comparison, two jobs at once.
  assert.deepEqual(
    live("alice").map((job) => [job.input.kind, Boolean(job.dream?.pair)]),
    [
      ["image", true],
      ["image", true],
    ],
  );
  for (const job of live("alice")) finish("alice", job.id);
  store.save({ ...store.job("bob", bob.id)!, status: "completed" });

  // Idle, Dream makes the last image of its allowance before filling the other slot with a video.
  await dream.save("alice", { dailyImages: dream.today("alice").images + 1 });
  await dream.tick();
  assert.deepEqual(
    live("alice").map((job) => job.input.kind),
    ["image", "video"],
  );
});

test("Dream applies shared delays to the owner's manual and MCP generation requests", async (t) => {
  const { dream, store, state, generated, live, finish } = fixture(t, profiles);
  t.mock.timers.enable({ apis: ["Date"], now: state.clock });
  const advance = (ms: number) => {
    state.clock += ms;
    t.mock.timers.setTime(state.clock);
  };
  state.idleMinutes.image = 1;
  await dream.save("alice", {
    enabled: true,
    videos: true,
    dailyImages: 1,
    useLoadedProfile: false,
  });
  generated({
    id: "liked-still",
    ownerId: "alice",
    type: "image",
    status: "done",
    prompt: "A fox",
    rating: "liked",
  });
  await dream.tick();
  assert.equal(live("alice").length, 0);
  assert.equal(dream.status("alice").status, "waiting");

  advance(60_000);
  await dream.tick();
  assert.equal(live("alice")[0]?.input.kind, "image");
  finish("alice", live("alice")[0].id);

  const done = (owner: string, priority: number, operation: "image" | "upscale" = "image") => {
    const job = store.enqueue(
      owner,
      store.createSession(owner).id,
      { kind: "image" },
      operation,
      undefined,
      undefined,
      undefined,
      { priority },
    );
    store.save({ ...job, status: "completed" });
  };
  done("alice", queuePriority.mcp);
  advance(5 * 60_000 - 1);
  done("bob", queuePriority.manual);
  done("alice", queuePriority.manual, "upscale");
  done("alice", queuePriority.dream);
  await dream.tick();
  assert.equal(live("alice").length, 0);
  assert.match(dream.status("alice").reason || "", /Dream videos wait 5 minutes/);
  advance(1);
  await dream.tick();
  assert.equal(live("alice")[0]?.input.kind, "video");
});

test("Dream clips mix energy, shots and camera by their target shares, cutting only where the clip allows", () => {
  const slots: ReturnType<typeof motionSlot>[] = [];
  for (let clip = 0; clip < 20; clip++) slots.push(motionSlot(slots, 8, () => 0));
  const count = (part: keyof (typeof slots)[number], value: unknown) =>
    slots.filter((slot) => slot[part] === value).length;
  assert.deepEqual(
    ["calm", "moderate", "high"].map((energy) => count("energy", energy)),
    [5, 8, 7],
  );
  assert.deepEqual(
    [1, 2, 3].map((shots) => count("shots", shots)),
    [10, 7, 3],
  );
  assert.ok(slots.every((slot, index) => !index || slot.camera !== slots[index - 1].camera));
  assert.ok(
    Array.from({ length: 10 }, (_, clip) => motionSlot([], 5, (size) => clip % size)).every(
      (slot) => slot.shots === 1,
    ),
  );
});

test("A Dream clip leaves out the stock beats and spoken lines recent clips repeated", () => {
  const clips = [
    'She breaks into a laugh and says "come look at this".',
    "He sets the cup down and wipes the counter.",
    "She turns to the camera and laughs.",
    ...Array.from({ length: 7 }, (_, index) => `The kettle boils over, take ${index}.`),
  ];
  assert.deepEqual(motionRepeats(clips), [
    "Recent clips kept repeating these beats; leave them out this time: laughing, giggling or chuckling.",
    'Lines recent clips already spoke; write a different line or none: "come look at this"',
  ]);
  assert.deepEqual(motionRepeats(clips.slice(2)), []);
});

test("A finished Dream job starts the next at once, without waiting for the next tick", async (t) => {
  const { dream, live, finish } = fixture(t);
  await dream.save("alice", { enabled: true });
  await dream.tick();
  dream.start();
  t.after(() => dream.stop());
  finish("alice", live("alice")[0].id);
  dream.wake();
  for (let turn = 0; turn < 100 && !live("alice").length; turn++)
    await new Promise((resolve) => setImmediate(resolve));
  assert.equal(live("alice").length, 1);
});

test("A verdict that leaves the deck low starts Dream's next work without waiting for the next tick", async (t) => {
  const fx = fixture(t);
  const { dream, live, finish } = fx;
  const request = await serve(t, fx);
  await dream.save("alice", { enabled: true });
  await dream.tick();
  finish("alice", live("alice")[0].id);
  dream.start();
  t.after(() => dream.stop());
  const [card] = dream.unseen("alice");
  assert.equal((await request(`/${card.id}/keep`, {})).status, 200);
  for (let turn = 0; turn < 100 && !live("alice").length; turn++)
    await new Promise((resolve) => setImmediate(resolve));
  const cards = new Set(live("alice").map((job) => job.dream?.pair?.id ?? job.id));
  assert.equal(cards.size, 1);
});

test("Dream stops at today's cap per kind, however much waits unseen, and animates kept or liked images", async (t) => {
  const { dream, state, dreamOnce, live } = fixture(t);
  await dream.save("alice", { enabled: true, dailyImages: 3, videos: false });
  assert.ok(await dreamOnce());
  assert.ok(await dreamOnce());
  assert.ok(await dreamOnce());
  assert.equal(await dreamOnce(), undefined);
  const [first, second] = dream.unseen("alice");
  assert.deepEqual([first.prompt, second.prompt], ["dream 1", "dream 2"]);
  // The writer saw the recent Dream ideas so it can avoid them.
  assert.match(state.calls[1].user, /- Fox Dream 1/);
  dream.keep("alice", String(second.id));
  assert.equal(dream.status("alice").status, "capped");
  assert.deepEqual(dream.today("alice"), { images: 3, videos: 0 });
  // A new day starts a new share.
  state.clock += 86_400_000;
  assert.equal(dream.status("alice").status, "waiting");

  // With Images off, videos still animate a kept or liked image with the default video profile.
  await dream.save("alice", { images: false, videos: true, dailyVideos: 1 });
  const video = await dreamOnce();
  assert.equal(video?.input.kind, "video");
  assert.equal(video?.input.profileId, "wan");
  assert.deepEqual(video?.input.referenceAssets, [
    { assetId: `asset-${second.id}`, source: "gallery", slot: "start" },
  ]);
  // Animate's writer sees the frame: Dream asks for a clip with an event, following the variety
  // slot it records on the card, knowing what the still was made for, with natural faces.
  const writing = video?.input.writing as Record<string, string>;
  assert.deepEqual([writing.kind, writing.theme, writing.source], ["animate", "custom", "dream 2"]);
  assert.match(writing.instruction, /one clear physical action with a beginning and an end/);
  assert.match(writing.instruction, /only if it helps reveal or follow the action/);
  assert.match(writing.instruction, /no slow motion/);
  const motion = video?.dream?.motion;
  assert.ok(motion);
  assert.ok(writing.instruction.includes(`This clip's plan: ${motionBeat(motion)}`));
  assert.ok(writing.instruction.includes(`Dream made it for: ${second.dream?.why}`));
  assert.match(writing.instruction, /believable expressions that suit the moment/);
  assert.equal(await dreamOnce(), undefined);
  assert.equal(dream.status("alice").status, "capped");
  assert.equal(live().length, 0);
});

test("Dream draws a ready profile by its taste, explores concepts alongside profiles and LoRAs and keeps Uncensored to accounts with Uncensored Models", async (t) => {
  const { dataDir, dream, state, taste, dreamOnce, generated } = fixture(t);
  const liked = (id: string, profileId: string) => {
    generated({
      id,
      ownerId: "alice",
      type: "image",
      status: "done",
      rating: "liked",
      prompt: `liked ${id}`,
      settings: { profileId },
    });
    taste.record("alice", [tasteSignal("like", id, { profileId, tags: ["fox"] })]);
  };
  liked("a", "qwen");
  liked("b", "qwen");
  liked("d", "qwen");
  taste.record("alice", [tasteSignal("discard", "c", { profileId: "flux" })]);
  await dream.save("alice", { enabled: true, videos: false });
  const job = await dreamOnce();
  assert.equal(job?.input.profileId, "qwen");
  assert.equal(job?.dream?.arm, "exploit");
  assert.match(state.calls[0].user, /- liked [ab]/);
  // An exploited idea features something they like.
  assert.match(state.calls[0].system, /Keep this taste they like: fox\./);
  // Without Uncensored, Dream writes safe for work.
  assert.equal(state.calls[0].model, "writer");
  assert.match(state.calls[0].system, /safe for work/);
  state.access.alice!.uncensored = true;
  const uncensored = await dreamOnce();
  assert.equal(state.calls[1].model, "writer");
  assert.match(state.calls[1].system, /Uncensored: sensual/);
  assert.equal(uncensored?.dream?.uncensored, true);
  // Losing the grant after queueing: the job is written safe for work.
  state.access.alice!.uncensored = false;
  await dream.write(uncensored!, {
    signal: new AbortController().signal,
    onThinking() {},
    onDelta() {},
  });
  assert.match(state.calls[2].system, /safe for work/);
  // New concepts also try the profile used least, here one never used.
  state.rolls = [99];
  const explored = await dreamOnce();
  assert.equal(explored?.input.profileId, "flux");
  assert.equal(explored?.dream?.arm, "explore:profile");
  assert.match(state.calls.at(-1)!.system, /change at least two/i);
  assert.equal((explored?.input.writing as { explore?: boolean })?.explore, true);
  assert.equal(explored?.dream?.why, "Trying FLUX for the first time · You like foxes.");
  // The next explores a concept from a Library import, on its profile with its LoRAs, for
  // Uncensored Models only, since imports carry no content rating.
  state.access.alice!.uncensored = true;
  state.loras.alice = {
    ratings: {
      "fox.safetensors": "liked",
      "film.safetensors": "liked",
      "ink.safetensors": "disliked",
    },
  };
  state.inspiration = [
    {
      prompt: "a lighthouse in a storm",
      profileId: "flux",
      loras: [
        { name: "fox.safetensors", strength: 0.7 },
        { name: "ink.safetensors", strength: 1 },
        { name: "missing.safetensors", strength: 1 },
      ],
    },
  ];
  state.rolls = [99];
  const inspired = await dreamOnce();
  assert.equal(inspired?.input.profileId, "flux");
  assert.equal(inspired?.dream?.arm, "explore:prompt");
  assert.deepEqual(inspired?.input.loras, [
    { name: "fox.safetensors", strength: 0.7, enabled: true },
  ]);
  assert.match(state.calls.at(-1)!.user, /Inspiration prompt: a lighthouse in a storm/);
  assert.match(state.calls.at(-1)!.system, /Start from the inspiration prompt/);
  assert.equal(inspired?.dream?.why, "Inspired by an import · You like foxes.");
  // Without an import, an explored prompt still uses their taste on the profile it drew.
  state.access.alice!.uncensored = false;
  state.loras = {};
  state.rolls = [99];
  await dreamOnce();
  learn(dataDir, "alice", { styles: ["documentary photography"] });
  state.rolls = [99];
  const beyond = await dreamOnce();
  assert.deepEqual([beyond?.input.profileId, beyond?.dream?.arm], ["qwen", "explore:prompt"]);
  assert.equal(
    beyond?.dream?.why,
    "Exploring new ground · Trying documentary photography · You like foxes.",
  );
  assert.doesNotMatch(state.calls.at(-1)!.user, /Inspiration/);
  assert.match(state.calls.at(-1)!.system, /Explore fresh ground/);
});

test("Dream favours the set model they keep over one they pass", async (t) => {
  const { dream, taste, dreamOnce, generated } = fixture(t);
  taste.edit("alice", { favourites: { models: ["flux", "qwen"] } });
  for (const [index, profileId, state] of [
    [0, "flux", "discarded"],
    [1, "flux", "discarded"],
    [2, "flux", "discarded"],
    [3, "qwen", "kept"],
  ] as const)
    generated({
      id: `judged-${index}`,
      ownerId: "alice",
      type: "image",
      status: "done",
      prompt: `judged ${index}`,
      settings: { profileId },
      dream: { prompt: `judged ${index}`, why: "", at: "", state, passReason: "skip" },
    });
  await dream.save("alice", { enabled: true });
  assert.equal((await dreamOnce())?.input.profileId, "qwen");
});

test("Dream draws from the models and tags a person favours over those it learnt", async (t) => {
  const { dataDir, dream, state, taste, dreamOnce } = fixture(t);
  taste.record("alice", [tasteSignal("like", "a", { profileId: "qwen", tags: ["fox"] })]);
  taste.edit("alice", { favourites: { models: ["flux"], tags: ["harbour"] } });
  learn(dataDir, "alice", {
    likes: ["quiet candid portraits"],
    styles: ["documentary photography"],
    avoid: ["surreal props"],
  });
  await dream.save("alice", { enabled: true });
  const job = await dreamOnce();
  assert.deepEqual([job?.input.profileId, job?.dream?.arm], ["flux", "exploit"]);
  assert.match(state.calls[0].system, /Keep this taste they like: harbour\./);
  state.rolls = [99];
  const explored = await dreamOnce();
  assert.equal(explored?.dream?.arm, "explore:profile");
  const { system, user } = state.calls.at(-1)!;
  assert.match(
    user,
    /Avoids: surreal props\nLikes: quiet candid portraits\nPreferred Styles: documentary photography/,
  );
  assert.match(system, /Treat recurring props and settings as incidental/);
  assert.match(system, /Choose the starting point for the idea/);
  // A fresh concept features no tag.
  assert.doesNotMatch(system, /Keep this taste they like/);
  state.tasteOn = false;
  const withoutTaste = await dreamOnce();
  const unsteered = state.calls.at(-1)!.system;
  assert.equal(withoutTaste?.dream?.inputs?.tasteOff, true);
  assert.equal((withoutTaste?.input.writing as { feature?: string })?.feature, undefined);
  assert.doesNotMatch(unsteered, /Keep this taste they like|Stay within their taste/);
  assert.match(unsteered, /For one open visual choice/);
});

test("Each new idea sees a few drawn tastes and liked renders from outside Dream", async (t) => {
  const { dataDir, dream, taste, state, dreamOnce, generated } = fixture(t);
  learn(dataDir, "alice", {
    likes: ["harbours", "markets", "rain", "bicycles", "kites"],
    styles: ["documentary photography", "film grain", "flash"],
  });
  taste.edit("alice", { exclusions: ["smoking"] });
  generated(
    {
      id: "own",
      ownerId: "alice",
      type: "image",
      status: "done",
      rating: "liked",
      prompt: "a kite",
      caption: { text: "A direct-flash portrait with a red kite and a quiet expression." },
    },
    {
      id: "excluded-render",
      ownerId: "alice",
      type: "image",
      status: "done",
      rating: "liked",
      prompt: "a harbour worker",
      caption: { text: "A close portrait of a harbour worker smoking a pipe." },
    },
    {
      id: "dreamt",
      ownerId: "alice",
      type: "image",
      status: "done",
      rating: "liked",
      prompt: "a dreamt lantern",
      dream: { prompt: "a dreamt lantern", why: "", at: "", state: "kept" },
    },
  );
  await dream.save("alice", { enabled: true });
  const job = await dreamOnce();
  const { user } = state.calls.at(-1)!;
  assert.match(user, /\nLikes: [^,\n]+, [^,\n]+\n/);
  assert.match(user, /\nPreferred Styles: [^,\n]+\n/);
  assert.match(user, /Liked prompts:\n- a kite(?:\n|$)/);
  assert.match(user, /Rendered: A direct-flash portrait with a red kite and a quiet expression/);
  assert.doesNotMatch(user, /dreamt lantern|a harbour worker|smoking a pipe/);
  // What fed the idea stays on it for its Details.
  const inputs = job?.dream?.inputs;
  assert.equal(inputs?.likes?.length, 2);
  assert.equal(inputs?.styles?.length, 1);
  assert.deepEqual(inputs?.prompts, [{ id: "own", type: "image", title: "a kite" }]);
  assert.match(String(inputs?.choice), /^Runs on a model drawn by your taste/);
  // A fresh concept may see no liked prompts, and sees how recent prompts opened.
  state.rolls = [99];
  state.draws[3] = [0];
  const explored = await dreamOnce();
  const fresh = state.calls.at(-1)!.user;
  assert.match(fresh, /Liked prompts:\n\(none yet\)/);
  assert.match(fresh, /Recent Dream ideas to avoid repeating:\n- /);
  assert.equal(fresh.match(/dream 1/g)?.length, 1);
  assert.equal(explored?.dream?.inputs?.prompts, undefined);
  state.tasteOn = false;
  const withoutTaste = await dreamOnce();
  assert.equal(withoutTaste?.dream?.inputs?.tasteOff, true);
  assert.equal(withoutTaste?.dream?.inputs?.prompts, undefined);
});

test("A project's idea avoids its own recent ideas and sees its own likes; other ideas keep the account's", async (t) => {
  const { dream, state, projects, dreamOnce, generated } = fixture(t);
  generated({
    id: "kite",
    ownerId: "alice",
    type: "image",
    status: "done",
    rating: "liked",
    prompt: "a kite over the dunes",
  });
  await dream.save("alice", { enabled: true });
  state.replies = [{ prompt: "a fox in snow", title: "Snow Fox" }];
  await dreamOnce();
  const beach = projects.create("alice", { name: "Beach", brief: { description: "the sea" } });
  generated({
    id: "pools",
    ownerId: "alice",
    type: "image",
    status: "done",
    rating: "liked",
    title: "Tide Pools",
    prompt: "tide pools by the sea at dusk",
    dream: { prompt: "", why: "", at: "", state: "kept", projectId: beach.id },
  });
  for (const [id, caption, projectId] of [
    ["gorge-a", "Granite gorge in a wide shot.", undefined],
    ["gorge-b", "Granite gorge seen from the trail.", undefined],
    ["beach-a", "Pebbled cove in a tight crop.", beach.id],
    ["beach-b", "Pebbled cove seen from the headland.", beach.id],
  ])
    generated({
      id,
      ownerId: "alice",
      type: "image",
      status: "done",
      prompt: caption,
      caption: { text: caption },
      dream: { prompt: "", why: "", at: "", state: "kept", projectId },
    });
  state.likeness = (a, b) =>
    [a.id, b.id].every((id) => String(id).startsWith("gorge-")) ||
    [a.id, b.id].every((id) => String(id).startsWith("beach-"))
      ? 0.95
      : 0;
  state.replies = [{ prompt: "the sea under a storm", title: "Storm Sea" }];
  await dreamOnce();
  const inProject = state.calls.at(-1)!.user;
  assert.match(inProject, /Liked prompts:\n- tide pools by the sea at dusk\n/);
  assert.match(inProject, /Recent Dream ideas to avoid repeating:\n- Tide Pools(?:\n|$)/);
  assert.equal(inProject.match(/tide pools by the sea at dusk/g)?.length, 1);
  assert.match(inProject, /Recent images that came out alike[\s\S]*Pebbled cove/);
  assert.doesNotMatch(inProject, /kite|Snow Fox|fox in snow|Granite gorge/);
  projects.update("alice", beach.id, { paused: true }, "you");
  await dreamOnce();
  const outside = state.calls.at(-1)!.user;
  assert.match(outside, /Liked prompts:\n- a kite over the dunes\n/);
  assert.match(
    outside,
    /Recent Dream ideas to avoid repeating:\n- Snow Fox: a fox in snow(?:\n|$)/,
  );
  assert.match(outside, /Recent images that came out alike[\s\S]*Granite gorge/);
  assert.doesNotMatch(outside, /Tide Pools|Storm Sea|tide pools|Pebbled cove/);
});

test("Fresh concepts rotate inspirations without overriding a model experiment", async (t) => {
  const { dream, state, dreamOnce } = fixture(t);
  state.access.alice!.uncensored = true;
  state.inspiration = [
    { prompt: "a lighthouse in a storm", profileId: "flux", loras: [] },
    { prompt: "a clockmaker repairing a mechanical bird", profileId: "flux", loras: [] },
    { prompt: "a lighthouse in a storm", profileId: "flux", loras: [] },
  ];
  await dream.save("alice", { enabled: true, videos: false });
  const seen: string[] = [];
  for (let index = 0; index < 13; index++) {
    state.rolls = [99, 0];
    const job = await dreamOnce();
    assert.ok(job);
    assert.equal((job.input.writing as { explore?: boolean }).explore, true);
    seen.push((job.input.writing as { inspiration: string }).inspiration);
    assert.match(state.calls.at(-1)!.system, /distinct viewpoint, subject position and silhouette/);
    assert.match(
      state.calls.at(-1)!.system,
      /Do not copy its complete concept or merely paraphrase it/,
    );
    if (index === 0) {
      assert.equal(job.dream?.arm, "explore:profile");
      assert.equal(job.input.profileId, "qwen");
    }
  }
  assert.notEqual(seen[0], seen[1], "Duplicate catalogue entries do not repeat an inspiration");
  assert.equal(seen[0], seen[2], "Exhausted inspirations return oldest first");
  assert.equal(dream.read("bob").inspirations, undefined);
  state.inspiration = [{ prompt: "a newly saved concept", loras: [] }];
  state.rolls = [99, 0];
  const next = await dreamOnce();
  assert.ok(next);
  assert.equal(
    (next.input.writing as { inspiration: string }).inspiration,
    "a newly saved concept",
  );
});

test("Fresh concept retries reject liked prompt copies and show the rejected concept", async (t) => {
  const { dream, state, generated, dreamOnce } = fixture(t);
  const prompt = "A red fox repairing a clockwork boat in a sunlit workshop, viewed from above";
  generated({
    id: "liked",
    ownerId: "alice",
    type: "image",
    status: "done",
    rating: "liked",
    prompt,
  });
  state.replies = [
    {
      prompt: "Viewed from above, a red fox repairing a clockwork boat in a sunlit workshop",
      title: "Clockwork Boat",
    },
    {
      prompt: "An octopus conducting a coral orchestra in a wide underwater amphitheatre",
      title: "Coral Orchestra",
    },
  ];
  await dream.save("alice", { enabled: true });
  const job = await dreamOnce();
  assert.equal(
    job?.input.prompt,
    "An octopus conducting a coral orchestra in a wide underwater amphitheatre",
  );
  assert.equal(state.calls.length, 2);
  assert.match(state.calls[1].user, /Rejected prompt: Viewed from above/);
  assert.match(state.calls[1].user, /too close to a recent or liked prompt/);
  assert.match(state.calls[1].user, /do not paraphrase the rejected idea/);
  assert.deepEqual(dream.read("alice").subjects, ["Coral Orchestra"]);
});

test("Dream's fresh images move away from visually repeated results across separate runs", async (t) => {
  const { dream, state, dreamOnce } = fixture(t);
  await dream.save("alice", { enabled: true, mixComparisons: 0, mixExisting: 0 });
  const trailCaption =
    "Two runners on a bright mountain trail. They wear waterproof jackets, trail shoes and daypacks. " +
    "A winding path passes pale rocks and a clear stream. Wind blows the grass as the pair crosses " +
    "a wooden bridge, with several bands of pine trees on the hillside behind them. " +
    "The wide ground-level framing shows both runners, with restrained smiles.";
  for (const [id, jobId, description] of [
    ["a", "first", "A face centred in a tight portrait with a blurred grey backdrop."],
    ["b", "second", "A head and shoulders centred against a grey wall."],
    ["c", "third", trailCaption],
    ["d", "third", "Two runners on the same sunny mountain trail."],
    ["project", "fourth", "A pottery class lit by one window."],
  ])
    state.items.push({
      id,
      jobId,
      ownerId: "alice",
      type: "image",
      status: "done",
      title: `Result ${id}`,
      caption: { text: description },
      dream: {
        prompt: "",
        why: "",
        at: "",
        state: "kept",
        ...(id === "project" ? { projectId: "class" } : {}),
      },
    });
  state.likeness = (a, b) =>
    "ab".includes(String(a.id)) && "ab".includes(String(b.id)) ? 0.95 : 0;
  assert.ok(await dreamOnce());
  const { user } = state.calls.at(-1)!;
  const [alike, observations] = user.split("Other recent rendered shots");
  assert.match(alike, /Recent images that came out alike[\s\S]*centred in a tight portrait/);
  assert.doesNotMatch(alike, /mountain trail/);
  assert.match(observations, /wide ground-level framing.*restrained smiles/);
  assert.doesNotMatch(observations, /pottery class/);
  assert.equal(state.calls.length, 1);
});

test("A fresh Dream concept moves beyond its imported inspiration", async (t) => {
  const { dream, state, dreamOnce } = fixture(t);
  state.access.alice!.uncensored = true;
  state.inspiration = [
    {
      prompt: "A red fox repairing a clockwork boat in a sunlit workshop, viewed from above",
      profileId: "flux",
      loras: [],
    },
  ];
  state.replies = [
    { prompt: "Viewed from above, a red fox repairing a clockwork boat in a sunlit workshop" },
    { prompt: "A red fox guides a paper boat across a flooded street, seen at water level" },
  ];
  await dream.save("alice", { enabled: true, mixComparisons: 0, mixExisting: 0 });
  state.rolls = [99, 0];
  const job = await dreamOnce();
  assert.equal(state.calls.length, 2);
  assert.match(state.calls[0].user, /Inspiration prompt: A red fox/);
  assert.match(state.calls[1].user, /Rejected prompt: Viewed from above/);
  assert.equal(
    job?.input.prompt,
    "A red fox guides a paper boat across a flooded street, seen at water level",
  );
});

test("Fresh concepts cool down repeated optional motifs across otherwise different prompts", async (t) => {
  const { dream, state, dreamOnce } = fixture(t);
  await dream.save("alice", { enabled: true });
  state.replies = [
    { prompt: "An elephant lifts a paper lantern beside a fountain", motifs: ["Paper Lantern"] },
    { prompt: "A photographer frames a paper lantern from a ferry", motifs: ["paper lantern"] },
    {
      prompt: "She sketches an owl on a paper lantern among pine trees",
    },
    { prompt: "A diver watches a seal circle a kelp forest", motifs: ["kelp forest"] },
  ];
  for (let index = 0; index < 2; index++) {
    state.rolls = [99];
    assert.ok(await dreamOnce());
  }
  state.rolls = [99];
  const accepted = await dreamOnce();
  assert.equal(accepted?.input.prompt, "A diver watches a seal circle a kelp forest");
  assert.match(
    state.calls[2].user,
    /Recently repeated optional motifs to leave out this time: paper lantern/,
  );
  assert.match(state.calls[3].user, /The optional motif "paper lantern" has appeared/);
});

test("Dream retries explicit exclusions and project avoids without cooling required motifs", async (t) => {
  const { dataDir, dream, projects, state, taste, dreamOnce } = fixture(t);
  await dream.save("alice", { enabled: true });
  taste.edit("alice", { exclusions: ["smoking"] });
  projects.create("alice", {
    name: "Evening Light",
    brief: {
      description: "No laundry. Include a paper lantern. Avoid lightning while indoors.",
      avoid: "neon signs",
    },
  });
  writeRuntimeDocument(dataDir, "dream:alice", {
    ...dream.read("alice"),
    motifs: [["paper lantern"], ["paper lantern"]],
  });

  const kept = [
    { prompt: "A poet reads by a paper lantern in a quiet study.", motifs: ["paper lantern"] },
    { prompt: "A paper lantern lights an astronomer under a sandstone arch as lightning strikes." },
    { prompt: "A paper lantern leads a night parade across a castle's drawbridge." },
  ];
  state.replies = [
    { prompt: "A laundry basket sits in the corner of a spaceship." },
    kept[0],
    { prompt: "A quiet balcony at night, with no smoking allowed." },
    kept[1],
    { prompt: "Neon signs light a flooded road in the distance." },
    kept[2],
  ];
  for (const value of kept) {
    state.rolls = [99];
    assert.equal((await dreamOnce())?.input.prompt, value.prompt);
  }

  assert.match(state.calls[1].user, /"laundry", which their exclusions or brief say to avoid/);
  assert.match(state.calls[3].user, /"smoking", which their exclusions or brief say to avoid/);
  assert.match(state.calls[5].user, /"neon signs", which their exclusions or brief say to avoid/);
  assert.deepEqual(dream.read("alice").motifs?.[2], ["paper lantern"]);
});

test("Dream rotates a liked Gallery image through size, model and LoRA recreations once each", async (t) => {
  const mediaInputs = [{ id: "image", role: "reference" }];
  const native = {
    ...profiles[0],
    mediaInputs,
    native: { "2k": "yes", "4k": "yes" },
    constraints: { width: { max: 4096, step: 16 }, height: { max: 4096, step: 16 } },
  };
  const alternate = {
    ...profiles[1],
    id: "alternate",
    mediaInputs,
    defaults: { steps: 12 },
    options: { loras: ["fox.safetensors"] },
  };
  const { dream, state, store, dreamOnce } = fixture(t, [
    native,
    ...profiles.slice(1),
    { ...profiles[1], id: "without-source-lora", mediaInputs },
    alternate,
  ]);
  state.loras.alice = { ratings: { "ink.safetensors": "liked", "film.safetensors": "disliked" } };
  const session = store.createSession("alice", "Gallery");
  const input = {
    kind: "image",
    profileId: native.id,
    prompt: "A fox on a beach",
    negative: "fog",
    steps: 30,
    seed: "15",
    count: 3,
    loras: [{ name: "fox.safetensors", strength: 0.8 }],
    referenceAssets: [{ assetId: "reference", slot: "image" }],
  };
  const source = store.enqueue(
    "alice",
    session.id,
    { ...input, resultSet: { id: "chat-set", title: "A Gallery Set" } },
    "image",
  );
  store.save({ ...source, status: "completed" });
  const fullSize = store.enqueue("alice", session.id, { ...input, resolutionTier: "4K" }, "image");
  store.save({ ...fullSize, status: "completed" });
  const liked: DreamItem = {
    id: "liked-result-2",
    ownerId: "alice",
    jobId: source.id,
    status: "done",
    type: "image",
    rating: "liked",
    width: 768,
    height: 1024,
    settings: { seed: "17", steps: 0 },
  };
  state.items.push({ ...liked, id: "at-native-limit", jobId: fullSize.id }, liked);
  // Nine of the day's Dream images, as new ideas and comparisons the deck has shown, with `existing`
  // cards of existing work.
  let cards = 0;
  const nineImages = (existing = 0) => {
    const card = (dream: Partial<NonNullable<DreamItem["dream"]>>) =>
      state.items.push({
        id: `card-${cards++}`,
        ownerId: "alice",
        type: "image",
        status: "done",
        dream: { prompt: "p", why: "", at: "", state: "kept", ...dream },
      });
    for (let index = 0; index < 4; index++) card({ arm: "exploit" });
    for (let index = 0; index < 3; index++)
      card({
        arm: "explore:steps",
        pair: { id: `pair-${cards}`, side: 0, question: "", axis: "steps", label: "", value: 1 },
      });
    for (let index = 0; index < existing; index++) card({ arm: "continue:scene" });
    for (let index = 0; index < 9; index++) {
      const image = store.enqueue(
        "alice",
        session.id,
        { kind: "image" },
        "image",
        undefined,
        undefined,
        undefined,
        {
          priority: queuePriority.dream,
        },
      );
      store.save({ ...image, status: "completed" });
    }
  };
  await dream.save("alice", { enabled: true, dailyImages: 40, videos: false });
  nineImages();
  const rendered = await dreamOnce();
  assert.equal(rendered?.dream?.arm, "recreate");
  assert.equal(rendered?.parentItemId, "liked-result-2");
  assert.deepEqual(rendered?.input, {
    ...input,
    clientJobId: rendered?.id,
    count: 1,
    seed: "17",
    width: 1536,
    height: 2048,
    resolutionTier: "2K",
    autoUpscale: null,
  });
  assert.equal(state.calls.length, 0);
  assert.deepEqual(
    store.job("alice", rendered!.id),
    store.job("alice", String(rendered?.input.clientJobId)),
  );
  state.items.find((item) => item.id === "at-native-limit")!.rating = undefined;
  nineImages(1);
  const model = await dreamOnce();
  assert.equal(model?.parentItemId, liked.id);
  assert.equal(model?.input.profileId, alternate.id);
  assert.equal(model?.input.steps, 12);
  assert.deepEqual(model?.input.referenceAssets, input.referenceAssets);
  assert.deepEqual(model?.input.loras, input.loras);
  assert.deepEqual([model?.input.prompt, model?.input.seed], [input.prompt, "17"]);
  assert.deepEqual([model?.input.width, model?.input.height], [768, 1024]);
  nineImages(1);
  // An added slider or concept must show in the liked image.
  state.targeted.add("ink.safetensors");
  const shots: string[] = [];
  state.visibleLoras = async (text, _negative, names) => {
    shots.push(text);
    return names;
  };
  const lora = await dreamOnce();
  assert.deepEqual(shots, [input.prompt]);
  assert.equal(lora?.parentItemId, liked.id);
  assert.equal(lora?.input.profileId, native.id);
  assert.deepEqual(lora?.input.loras, [
    ...input.loras,
    { name: "ink.safetensors", strength: 1, enabled: true },
  ]);
  assert.deepEqual(lora?.input.referenceAssets, input.referenceAssets);
  assert.deepEqual([lora?.input.prompt, lora?.input.seed], [input.prompt, "17"]);
  assert.equal(state.calls.length, 0);
  // With existing work at its share, the next card is a new idea.
  nineImages(6);
  const next = await dreamOnce();
  assert.ok(next?.dream && next.dream.arm !== "recreate");
  assert.equal(state.calls.length, 1);
  assert.equal(await dreamOnce(), undefined);
});

test("A small Dream quota can recreate a liked seedless cloud image on its own aspect", async (t) => {
  const cloud = {
    id: "grok-image",
    kind: "image",
    provider: "cliproxyapi",
    options: { resolutions: ["1k", "2k"] },
    aspectPresets: [
      {
        label: "16:9",
        w: 1280,
        h: 720,
        sizes: { "1k": { w: 1280, h: 720 }, "2k": { w: 2816, h: 1584 } },
      },
      {
        label: "1:1",
        w: 1024,
        h: 1024,
        sizes: { "1k": { w: 1024, h: 1024 }, "2k": { w: 2048, h: 2048 } },
      },
    ],
  };
  const { dream, state, store, dreamOnce } = fixture(t, [...profiles, cloud]);
  const prompt = "A sunlit coastline";
  const session = store.createSession("alice");
  const source = store.enqueue(
    "alice",
    session.id,
    { kind: "image", profileId: cloud.id, prompt, resolution: "1k" },
    "image",
  );
  store.save({ ...source, status: "completed" });
  state.items.push({
    id: "cloud-source",
    ownerId: "alice",
    jobId: source.id,
    status: "done",
    type: "image",
    rating: "liked",
    width: 1280,
    height: 720,
    settings: { seed: "Random", resolution: "1k" },
  });
  await dream.save("alice", { enabled: true, dailyImages: 1, imageBackend: "cloud" });
  state.rolls = [99];
  assert.ok((await dreamOnce())?.dream?.arm !== "recreate");
  state.clock += 86_400_000;
  state.rolls = [0];
  const recreated = await dreamOnce();
  assert.match(recreated?.resource || "", /^provider:cliproxyapi:/);
  assert.equal(recreated?.dream?.arm, "recreate");
  assert.equal(recreated?.parentItemId, "cloud-source");
  assert.deepEqual(recreated?.input, {
    clientJobId: recreated?.id,
    count: 1,
    kind: "image",
    profileId: cloud.id,
    prompt,
    resolution: "2k",
    width: 2816,
    height: 1584,
    autoUpscale: null,
  });
  assert.equal(state.calls.length, 1);
});

test("More Like This permits close iterations while keeping species and source identity", async (t) => {
  const { dream, state, dreamOnce } = fixture(t);
  await dream.save("alice", { enabled: true });
  const original = "An adult golden retriever carrying a red ball across a grassy field";
  state.replies = [{ prompt: original, title: "Golden Retriever" }];
  const first = await dreamOnce();
  assert.ok(first);
  const item = state.items.find((item) => item.jobId === first.id)!;
  dream.more("alice", String(item.id));
  const iteration = "An adult golden retriever carrying a blue ball across a grassy field";
  state.replies = [{ prompt: iteration, title: "Golden Retriever" }];
  const next = await dreamOnce();
  assert.equal(next?.input.prompt, iteration);
  assert.match(state.calls.at(-1)!.system, /including species and breed/);
  assert.doesNotMatch(state.calls.at(-1)!.system, /change at least two/i);
  assert.doesNotMatch(state.calls.at(-1)!.user, /Recent Dream ideas to avoid/);
});

test("More Like This follows what a result without a prompt shows", async (t) => {
  const { dream, state, dreamOnce } = fixture(t);
  await dream.save("alice", { enabled: true });
  const first = await dreamOnce();
  const item = state.items.find((item) => item.jobId === first!.id)!;
  Object.assign(item, {
    prompt: "",
    dream: { ...item.dream!, prompt: "" },
    caption: { text: "A red fox sitting in snow." },
  });
  dream.more("alice", String(item.id));
  assert.equal(dream.read("alice").steer?.prompt, "A red fox sitting in snow.");
});

test("Dream skips unavailable accounts and offline services, logging each reason once", async (t) => {
  const { dream, state, dreamJobs } = fixture(t);
  await dream.save("alice", { enabled: true, videos: false });
  await dream.save("bob", { enabled: false });
  const alice = state.access.alice;
  state.access.alice = null;
  await dream.tick();
  await dream.tick();
  assert.equal(dreamJobs().length, 0);
  assert.deepEqual(dream.status("alice"), {
    status: "unavailable",
    reason: "This account is unavailable.",
  });
  assert.equal(state.logs.length, 1);
  state.access.alice = alice;
  state.online.text = false;
  await dream.tick();
  assert.equal(dream.status("alice").reason, "The text model is offline.");
  state.online.text = true;
  state.online.image = false;
  await dream.tick();
  assert.equal(dream.status("alice").reason, "The image worker is offline.");
  state.online.image = "parked";
  await dream.tick();
  assert.match(
    dream.status("alice").reason!,
    /^The image worker is stopped: an administrator can start it/,
  );
  assert.equal(state.logs.length, 4);
  assert.equal(state.calls.length, 0);
  assert.equal(dreamJobs().length, 0);
  // Pausing stops a waiting Dream job.
  state.online.image = true;
  await dream.tick();
  assert.equal(dreamJobs("alice")[0].status, "queued");
  // The same waiting job survives an automatic swap.
  state.returning.add("worker:image");
  state.online.image = "parked";
  await dream.tick();
  assert.deepEqual(
    dreamJobs("alice").map((job) => job.status),
    ["queued"],
  );
  // A manual stop has no automatic return and cancels the waiting job.
  state.returning.clear();
  await dream.tick();
  assert.deepEqual(
    dreamJobs("alice").map((job) => job.status),
    ["cancelled"],
  );
  assert.match(dream.status("alice").reason!, /^The image worker is stopped/);
  state.online.image = true;
  await dream.tick();
  assert.equal(dreamJobs("alice").filter((job) => job.status === "queued").length, 1);
  await dream.save("alice", { paused: true });
  assert.ok(dreamJobs("alice").every((job) => job.status === "cancelled"));
  assert.equal(dream.status("alice").status, "paused");
  await dream.tick();
  assert.equal(state.logs.at(-1), "Dream skips account alice: Paused.");
});

/** Serves the Dream routes; `request` answers as the user named in its last argument. */
async function serve(
  t: TestContext,
  {
    dream,
    projects,
    inbox,
    notes,
  }: Pick<ReturnType<typeof fixture>, "dream" | "projects" | "inbox" | "notes">,
) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    Object.assign(req, { studioAccount: { userId: String(req.headers["x-user"]), role: "user" } });
    next();
  });
  registerDreamRoutes(app as never, {
    dream,
    projects,
    inbox,
    // dream-digest.test.ts serves This Week.
    digest: () => Promise.reject(new Error("Not served here.")),
    notes,
    listed: (items) => items,
  });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return async (route: string, body?: unknown, method = "POST", user = "alice") => {
    const response = await fetch(
      `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/dream${route}`,
      {
        method: body === undefined ? "GET" : method,
        headers: { "content-type": "application/json", "x-user": user },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
    );
    return { status: response.status, body: await response.json() };
  };
}

test("Reset Limit grants a fresh quota only to the capped Dream kind and owner", async (t) => {
  const fx = fixture(t);
  const { dream, dreamOnce, store, state } = fx;
  t.mock.timers.enable({ apis: ["Date"], now: state.clock });
  const request = await serve(t, fx);
  await dream.save("alice", { enabled: true, dailyImages: 1, videos: true, dailyVideos: 1 });
  assert.equal((await request("/reset-limit", { kind: "image" })).status, 409);
  const oldImage = (await dreamOnce())!;
  assert.equal(oldImage.input.kind, "image");
  dream.keep("alice", String(dream.unseen("alice")[0].id));
  assert.equal((await dreamOnce())?.input.kind, "video");
  assert.equal((await request("")).body.status, "capped");
  assert.equal((await request("/reset-limit", { kind: "image" }, "POST", "bob")).status, 409);
  const saved = store.jobs("alice");
  const reset = await request("/reset-limit", { kind: "image" });
  assert.equal(reset.status, 200);
  assert.deepEqual(reset.body.today, { images: 1, videos: 1 });
  assert.deepEqual(reset.body.usage, { images: 0, videos: 1 });
  assert.deepEqual(store.jobs("alice"), saved);
  assert.equal(reset.body.unseen.length, 1);
  assert.equal(reset.body.settings.dailyImages, 1);
  assert.equal((await request("/reset-limit", { kind: "image" })).status, 409);

  const newImage = (await dreamOnce())!;
  assert.equal(newImage.input.kind, "image");
  assert.equal(newImage.createdAt, oldImage.createdAt);
  assert.equal(await dreamOnce(), undefined);
  const capped = await request("");
  assert.equal(capped.body.status, "capped");
  assert.deepEqual(capped.body.today, { images: 2, videos: 1 });
  assert.deepEqual(capped.body.usage, { images: 1, videos: 1 });
  store.save({ ...store.job("alice", oldImage.id)!, status: "cancelled" });
  assert.equal(await dreamOnce(), undefined);
  assert.equal((await request("/reset-limit", { kind: "image" })).status, 200);
  state.clock += 86_400_000;
  const tomorrow = await request("");
  assert.deepEqual(tomorrow.body.today, { images: 0, videos: 0 });
  assert.equal((await request("/reset-limit", { kind: "image" })).status, 409);
});

test("The administrator ceiling includes old and in-flight admissions across personal resets", async (t) => {
  const fx = fixture(t);
  const { admission, dream, store, state } = fx;
  t.mock.timers.enable({ apis: ["Date"], now: state.clock });
  const request = await serve(t, fx);
  await dream.save("alice", { enabled: true, dailyImages: 1 });
  state.limits.dailyImages = 2;
  const queueImage = (ownerId: string, id: string, priority: number = queuePriority.dream) =>
    admission(
      { kind: "image", prompt: "a fox", clientJobId: id },
      state.access[ownerId]!.account,
      undefined,
      { priority },
    );

  // Older jobs can have a Dream tier and no Dream timestamp.
  assert.equal((await queueImage("alice", "old")).status, 200);
  const old = store.save({ ...store.job("alice", "old")!, status: "running" });
  assert.equal((await request("/reset-limit", { kind: "image" })).status, 200);
  state.limits.hardCeiling = true;
  const outcomes = await Promise.all([queueImage("alice", "one"), queueImage("alice", "two")]);
  assert.deepEqual(outcomes.map(({ status }) => status).sort(), [200, 429]);
  const admitted = String(outcomes.find(({ status }) => status === 200)!.payload.jobId);
  assert.equal((await queueImage("alice", admitted)).status, 200, "idempotent replay");
  const shown = (await request("")).body;
  assert.equal(shown.admitted.images, 2);
  assert.equal(shown.usage.images, 1);
  assert.equal(store.job("alice", old.id)?.status, "running");
  const reset = await request("/reset-limit", { kind: "image" });
  assert.equal(reset.status, 409);
  assert.match(reset.body.error, /administrator/);
  assert.equal((await queueImage("bob", "bobs")).status, 200);
  assert.equal((await queueImage("alice", "manual", queuePriority.manual)).status, 200);
  assert.equal((await queueImage("alice", "chat", queuePriority.mcp)).status, 200);
  assert.equal((await request("")).body.admitted.images, 2);
  state.limits.dailyVideos = 1;
  const queueVideo = (id: string) =>
    admission(
      { kind: "video", prompt: "", writing: { kind: "animate" }, clientJobId: id },
      state.access.alice!.account,
      undefined,
      { priority: queuePriority.dream },
    );
  assert.equal((await queueVideo("first-video")).status, 200);
  assert.equal(store.job("alice", "first-video")?.status, "writing");
  assert.equal((await queueVideo("second-video")).status, 429);
  store.save({ ...store.job("alice", "first-video")!, status: "failed" });
  assert.equal((await queueVideo("second-video")).status, 200);

  const failed = store.save({ ...old, status: "failed" });
  const queue = new GenerationQueue(store, {} as ConstructorParameters<typeof GenerationQueue>[1]);
  assert.throws(() => queue.retry("alice", old.id), /administrator/);
  assert.equal(queue.again(failed), undefined);
  store.save({ ...store.job("alice", admitted)!, status: "cancelled" });
  assert.equal((await request("/reset-limit", { kind: "image" })).status, 409);
  assert.ok(queue.retry("alice", old.id));
  assert.equal((await request("")).body.admitted.images, 2);
  const [raceReset, raceAdmission] = await Promise.all([
    request("/reset-limit", { kind: "image" }),
    queueImage("alice", "still-full"),
  ]);
  assert.equal(raceReset.status, 409);
  assert.equal(raceAdmission.status, 429);
  t.mock.timers.tick(86_400_000);
  state.clock += 86_400_000;
  assert.equal((await request("")).body.admitted.images, 0);
  assert.equal((await queueImage("alice", "next-day")).status, 200);
});

test("Opted-out project verdicts retain member, comparison and project ratings without teaching Taste", async (t) => {
  const fx = fixture(t);
  const { dream, state, taste, projects } = fx;
  const request = await serve(t, fx);
  const project = projects.create("alice", { name: "Foxes" });
  const publicProject = projects.create("alice", { name: "Deer" });
  const item = (id: string, extra: Partial<DreamItem> = {}, projectId = project.id) => {
    const result: DreamItem = {
      id,
      jobId: id,
      ownerId: "alice",
      type: "image",
      status: "done",
      settings: { profileId: "flux" },
      dream: { state: "unseen", prompt: id, why: "", at: "", projectId },
      ...extra,
    };
    state.items.push(result);
    return result;
  };
  item("legacy");
  assert.equal((await request("/legacy/keep", {})).status, 200);
  assert.equal(
    (await request(`/projects/${project.id}`, { localTaste: true }, "PUT", "bob")).status,
    404,
  );
  const saved = await request(`/projects/${project.id}`, { localTaste: true }, "PUT");
  assert.equal(saved.body.project.localTaste, true);
  assert.deepEqual(saved.body.project.changes[0].fields, ["localTaste"]);
  const gallery = item("gallery");
  gallery.dream!.state = "kept";
  gallery.rating = "liked";
  dream.rated("alice", [gallery]);
  assert.equal(gallery.dream?.localVerdict, true);
  const single = item("single");
  assert.equal((await request("/single/super-like", {})).status, 200);
  assert.equal(single.rating, "liked");
  assert.equal(state.ratingTeaches.at(-1), false);
  const left = item("left", { resultSet: { id: "set", source: "dream", title: "Set", index: 0 } });
  const right = item("right", {
    resultSet: { id: "set", source: "dream", title: "Set", index: 1 },
  });
  assert.equal(
    (
      await request("/sets/set/answer", {
        ids: ["left", "right"],
        verdict: "keep",
        overrides: { left: "like", right: "discard" },
      })
    ).status,
    200,
  );
  assert.deepEqual([left.rating, right.rating], ["liked", "disliked"]);
  const sides = ([0, 1] as const).map((side) => {
    const sideItem = item(`pair-${side}`);
    sideItem.dream!.pair = {
      id: "pair",
      side,
      question: "Which?",
      axis: "cfg",
      label: "Side",
      value: side,
    };
    return sideItem;
  });
  assert.equal((await request("/pairs/pair/answer", { answer: "a", like: true })).status, 200);
  assert.deepEqual(
    sides.map((side) => side.rating),
    ["liked", "disliked"],
  );
  assert.equal(dream.projectStats("alice")[project.id].liked, 4);
  assert.deepEqual(dream.keepRates("alice").profiles, {});
  assert.deepEqual(
    taste.read("alice").signals.map(({ jobId }) => jobId),
    ["legacy"],
  );
  assert.ok(!dream.tasteFilter("alice")(single));
  assert.ok(dream.tasteFilter("bob")(single), "policy lookup is scoped to the owning account");

  assert.equal(
    (await request(`/projects/${project.id}/undo`, {})).body.project.localTaste,
    undefined,
  );
  assert.equal((await request("/undo", { ids: ["pair-0", "pair-1"] })).status, 200);
  assert.deepEqual(
    sides.map((side) => side.dream?.state),
    ["unseen", "unseen"],
  );
  assert.equal(state.ratingTeaches.at(-1), false, "undo uses the original verdict's policy");
  const publicItem = item(
    "public",
    {
      settings: {
        profileId: "flux",
        loras: [
          { name: "active", strength: -0.5 },
          { name: "disabled", strength: 1, enabled: false },
          { name: "zero", strength: 0 },
        ],
      },
    },
    publicProject.id,
  );
  assert.equal((await request("/pass", { ids: [publicItem.id], reason: "taste" })).status, 200);
  assert.deepEqual(
    taste
      .read("alice")
      .signals.map(({ jobId }) => jobId)
      .sort(),
    ["legacy", "public"],
  );
  assert.deepEqual(dream.keepRates("alice").profiles.flux, { kept: 1, total: 2 });
  assert.deepEqual(dream.keepRates("alice").loras, { active: { kept: 0, total: 1 } });
});

test("Dream history exposes only the owner's retained Dream activity and available result links", async (t) => {
  const fx = fixture(t);
  fx.taste.record("alice", [
    tasteSignal("keep", "old", { itemId: "missing", title: "Old Result" }),
  ]);
  fx.taste.record("alice", [tasteSignal("like", "unrelated", { title: "Private Gallery Rating" })]);
  fx.taste.record("alice", [
    tasteSignal("preferred", "comparison", { title: "Unrelated Comparison" }),
  ]);
  fx.taste.record("alice", [tasteSignal("calibrate-pass", "gallery", { title: "Gallery Result" })]);
  fx.taste.record("bob", [tasteSignal("discard", "private", { title: "Bob's Result" })]);
  const request = await serve(t, fx);
  const alice = await request("/history");
  assert.equal(alice.status, 200);
  assert.deepEqual(
    alice.body.items.map((item: { action: string }) => item.action),
    ["Passed in Library", "Accepted"],
  );
  assert.equal(alice.body.items[1].item.title, "Old Result");
  assert.equal(alice.body.items[1].item.id, undefined);
  assert.ok(alice.body.items.every((item: { at: string }) => item.at));
  const bob = await request("/history", undefined, "GET", "bob");
  assert.equal(bob.body.items.length, 1);
  assert.equal(bob.body.items[0].item.title, "Bob's Result");
  fx.state.access.alice = null;
  assert.equal((await request("/history")).status, 403);
});

test("Dream Mix caps the combined share and keeps older weights editable", async (t) => {
  const fx = fixture(t);
  const request = await serve(t, fx);
  const oldSettings = { mixComparisons: 90, mixExisting: 30, mixNew: 60, dailyImages: 25 };
  writeRuntimeDocument(fx.dataDir, "dream:alice", { settings: oldSettings });
  const mix = ({ mixComparisons, mixExisting, mixNew }: DreamSettings) => [
    mixComparisons,
    mixExisting,
    mixNew,
  ];

  const shown = await request("");
  assert.deepEqual(mix(shown.body.settings), [50, 17, 33]);
  assert.equal(shown.body.settings.dailyImages, 25);
  const rejected = await request("/settings", { mixNew: 34, dailyImages: 24 }, "PUT");
  assert.equal(rejected.status, 400);
  assert.match(rejected.body.error, /cannot exceed 100%/);
  assert.deepEqual(readRuntimeDocument(fx.dataDir, "dream:alice"), { settings: oldSettings });

  const lowered = await request("/settings", { mixComparisons: 10 }, "PUT");
  assert.equal(lowered.status, 200);
  assert.deepEqual(mix(lowered.body.settings), [10, 17, 33]);
  const filled = await request("/settings", { mixExisting: 40, mixNew: 50 }, "PUT");
  assert.equal(filled.status, 200);
  assert.deepEqual(mix(filled.body.settings), [10, 40, 50]);
  assert.equal(filled.body.settings.dailyImages, 25);

  const choices = {
    clipContinuationChance: 0,
    comparisonSize: "preferThree",
    exploration: "familiar",
    imageSeries: "moreOften",
    videoRemasters: "never",
  };
  const updated = await request("/settings", choices, "PUT");
  assert.equal(updated.status, 200);
  for (const [key, value] of Object.entries(choices)) {
    assert.equal(updated.body.settings[key], value);
  }
  assert.equal((await request("/settings", { imageSeries: "daily" }, "PUT")).status, 400);
  assert.equal((await request("/settings", { clipContinuationChance: 101 }, "PUT")).status, 400);

  writeRuntimeDocument(fx.dataDir, "dream:bob", {
    settings: { mixComparisons: 100, mixExisting: 100, mixNew: 1 },
  });
  const bob = await request("", undefined, "GET", "bob");
  assert.equal(bob.body.settings.mixNew, 1);
  assert.equal(bob.body.settings.imageSeries, dreamDefaults.imageSeries);
  assert.equal(
    mix(bob.body.settings).reduce((sum, value) => sum + value, 0),
    100,
  );
});

test("Dream routes are owner-scoped: keep, discard and variations move results and teach the taste profile", async (t) => {
  const fx = fixture(t);
  const { dream, store, state, taste, dreamOnce } = fx;
  await dream.save("alice", { enabled: true });
  const job = (await dreamOnce())!;
  await dreamOnce();
  await dreamOnce();
  const request = await serve(t, fx);
  const shown = (await request("")).body;
  assert.equal(shown.settings.enabled, true);
  assert.deepEqual(shown.today, { images: 3, videos: 0 });
  assert.deepEqual(
    shown.unseen.map((item: DreamItem) => item.prompt),
    ["dream 1", "dream 2", "dream 3"],
  );
  assert.equal((await request("", undefined, "GET", "bob")).body.unseen.length, 0);
  const [one, two, three] = shown.unseen.map((item: DreamItem) =>
    encodeURIComponent(String(item.id)),
  );

  assert.equal((await request("/settings", { dailyImages: -1 }, "PUT")).status, 400);
  assert.equal((await request("/settings", { mixNew: 101 }, "PUT")).status, 400);
  assert.equal(
    (await request("/settings", { videoIdleMinutes: 1 }, "PUT")).body.settings.videoIdleMinutes,
    undefined,
  );
  assert.equal((await request("/settings", { videos: "yes" }, "PUT")).status, 400);
  const saved = await request("/settings", { paused: true, dailyVideos: 2 }, "PUT");
  assert.equal(saved.body.settings.paused, true);
  assert.equal(saved.body.settings.dailyVideos, 2);
  assert.equal(saved.body.status, "paused");

  // Another account can't judge Alice's results.
  assert.equal((await request(`/${one}/keep`, {}, "POST", "bob")).status, 404);
  const kept = await request(`/${one}/keep`, {});
  assert.equal(kept.body.item.dream.state, "kept");
  assert.equal((await request(`/${one}/discard`, {})).status, 409);
  assert.equal((await request(`/${two}/discard`, {})).body.item.dream.state, "discarded");
  const history = (await request("/history")).body.items;
  assert.equal(
    history.find((entry: { action: string }) => entry.action === "Accepted").item.id,
    decodeURIComponent(one),
  );
  assert.equal(
    history.find((entry: { action: string }) => entry.action === "Passed").item.id,
    undefined,
  );
  assert.deepEqual(
    taste.read("alice").signals.map((signal) => [signal.kind, signal.jobId, signal.arm]),
    [
      ["discard", state.items.find((item) => item.prompt === "dream 2")?.jobId, "exploit"],
      ["keep", job.id, "exploit"],
    ],
  );
  assert.deepEqual((await request("/discarded?media=video&limit=1")).body, {
    items: [],
    nextCursor: "",
    total: 0,
  });
  const discarded = await request("/discarded?media=image&limit=1");
  assert.equal(discarded.body.items[0].prompt, "dream 2");
  assert.equal(discarded.body.nextCursor, "");

  // Variations keep the result and queue the person's own job with new seeds.
  assert.equal((await request(`/${three}/variations`, { count: 9 })).status, 400);
  const varied = await request(`/${three}/variations`, { count: 3 });
  assert.equal(varied.status, 202);
  assert.equal(varied.body.item.dream.state, "kept");
  const variation = store.job("alice", varied.body.jobId)!;
  assert.equal(variation.priority, queuePriority.manual);
  assert.equal(variation.dream, undefined);
  assert.equal(variation.input.count, 3);
  assert.equal(variation.input.prompt, "dream 3");
  assert.notEqual(variation.sessionId, store.job("alice", job.id)?.sessionId);
  assert.equal((await request("")).body.unseen.length, 0);
  // A gone or disabled account's Dream is closed.
  state.access.alice = null;
  assert.equal((await request("")).status, 403);
});

test("The deck converges on 40% new ideas, 30% comparisons and 30% existing work, and recovers from a skew", () => {
  const deal = (counts: Record<"new" | "comparison" | "existing", number>, cards: number) => {
    for (let index = 0; index < cards; index++) counts[deckOrder(counts)[0]]++;
    return counts;
  };
  assert.deepEqual(deal({ new: 0, comparison: 0, existing: 0 }, 100), {
    new: 40,
    comparison: 30,
    existing: 30,
  });
  // A deck of only new ideas catches up on the others first.
  assert.deepEqual(deckOrder({ new: 20, comparison: 0, existing: 0 }).at(-1), "new");
  assert.deepEqual(deal({ new: 60, comparison: 0, existing: 0 }, 90), {
    new: 60,
    comparison: 45,
    existing: 45,
  });
  // An account's own mix is relative and excludes sources set to zero.
  const mix = { ...dreamDefaults, mixNew: 1, mixComparisons: 0, mixExisting: 1 };
  assert.deepEqual(deckOrder({ new: 0, comparison: 0, existing: 0 }, mix), ["new", "existing"]);
  assert.deepEqual(deckOrder({ new: 3, comparison: 0, existing: 1 }, mix)[0], "existing");
});

test("Dream never falls back to Mix sources set to zero", async (t) => {
  const { dream, dreamOnce } = fixture(t);
  await dream.save("alice", {
    enabled: true,
    videos: false,
    mixComparisons: 100,
    mixExisting: 0,
    mixNew: 0,
  });
  assert.equal(await dreamOnce(), undefined, "no source image for a comparison");
  await dream.save("alice", { mixComparisons: 60, mixNew: 40 });
  assert.ok(await dreamOnce(), "an enabled New Ideas source is available as a fallback");
});

test("Dream starts no new work when every Mix source is off", async (t) => {
  const { dream, dreamOnce, live, state } = fixture(t);
  await dream.save("alice", { enabled: true });
  const made = await dreamOnce();
  state.items.find((item) => item.jobId === made!.id)!.rating = "liked";

  await dream.save("alice", { mixComparisons: 0, mixExisting: 0, mixNew: 0 });
  assert.equal(await dreamOnce(), undefined);
  assert.deepEqual(live("alice"), []);
  assert.equal(dream.status("alice").reason, "All Dream Mix sources are off.");
});

test("A recreation-heavy deck varies one liked result before returning to an active project", async (t) => {
  const { dream, state, store, projects, dreamOnce } = fixture(t);
  await dream.save("alice", { enabled: true, videos: false });
  const project = projects.create("alice", { name: "Coast" });
  const prompt = "A basket weaver sits by a clay wall with willow strands.";
  const session = store.createSession("alice", "Gallery").id;
  const job = store.enqueue(
    "alice",
    session,
    { kind: "image", profileId: "flux", prompt },
    "image",
  );
  store.save({ ...job, status: "completed" });
  state.items.push({
    id: "liked-weaver",
    jobId: job.id,
    ownerId: "alice",
    type: "image",
    status: "done",
    rating: "liked",
    prompt,
  });
  const arms = [
    ...Array<string>(5).fill("exploit"),
    ...Array<string>(5).fill("explore:steps"),
    "recreate",
    "recreate",
  ];
  state.items.push(
    ...arms.map((arm, index): DreamItem => ({
      id: `mix-${index}`,
      ownerId: "alice",
      type: "image",
      status: "done",
      dream: {
        arm,
        at: "",
        prompt: "",
        state: "kept",
        why: "",
        ...(arm === "explore:steps" && {
          pair: { id: `pair-${index}`, side: 0, question: "", axis: "steps", label: "", value: 1 },
        }),
      },
    })),
  );
  const variation = await dreamOnce();
  assert.equal(variation?.dream?.arm, "continue:scene");
  assert.equal(variation?.parentItemId, "liked-weaver");
  assert.equal(variation?.dream?.projectId, undefined);
  assert.match(state.calls.at(-1)!.user, /Seed prompt: A basket weaver/);
  const next = await dreamOnce();
  assert.doesNotMatch(String(next?.dream?.arm), /^continue:/);
  assert.equal(next?.dream?.projectId, project.id);
});

test("Dream varies a different axis when a previous variation has no Gallery tile yet", async (t) => {
  const { dream, state, store, live } = fixture(t);
  await dream.save("alice", { enabled: true, videos: false, mixNew: 0, mixComparisons: 0 });
  state.slots = 1;
  const session = store.createSession("alice", "Gallery").id;
  for (const prompt of ["A weaver repairs a basket", "A lighthouse shines over rough seas"]) {
    const job = store.enqueue(
      "alice",
      session,
      { kind: "image", profileId: "flux", prompt },
      "image",
    );
    store.save({ ...job, status: "completed" });
    state.items.push({
      id: `${job.id}-liked`,
      jobId: job.id,
      ownerId: "alice",
      type: "image",
      status: "done",
      rating: "liked",
      prompt,
    });
  }
  state.items.push({
    id: "recreated",
    ownerId: "alice",
    type: "image",
    status: "done",
    dream: { arm: "recreate", state: "kept", at: "", prompt: "", why: "" },
  });
  await dream.tick();
  const [first] = live("alice");
  assert.equal(first?.dream?.arm, "continue:scene");
  // An admitted job can be waiting for its worker before Studio has a Gallery tile for it.
  state.items = state.items.filter(({ jobId }) => jobId !== first.id);
  state.slots = 2;
  await dream.tick();
  const second = live("alice").find(({ id }) => id !== first.id);
  assert.equal(second?.dream?.arm, "continue:outfit");
});

test("Projects share turns by how their results fare, with a floor for new ones; paused ones take none", () => {
  const stats = new Map([
    ["strong", { kept: 18, liked: 6, discarded: 2, review: 8.5 }],
    ["weak", { kept: 1, liked: 0, discarded: 19, review: 3 }],
  ]);
  const shares = turnShares(
    [{ id: "strong" }, { id: "weak" }, { id: "new" }, { id: "rested", paused: true }],
    stats,
  );
  assert.equal(shares.get("rested"), 0);
  assert.ok(Math.abs([...shares.values()].reduce((sum, share) => sum + share, 0) - 1) < 1e-9);
  assert.ok(shares.get("strong")! > shares.get("new")!);
  assert.ok(shares.get("new")! > shares.get("weak")!);
  // However poorly a project fares, it keeps half an equal share.
  assert.ok(shares.get("weak")! >= 0.5 / 3);
  // Favouring a project doubles its weight.
  const favoured = turnShares([{ id: "strong" }, { id: "new", favoured: true }], new Map());
  assert.ok(favoured.get("new")! > favoured.get("strong")!);
});

test("Dream's ideas take the account's active projects, and visits record when the last one ended", async (t) => {
  const fx = fixture(t);
  const { dream, state, projects, dreamOnce } = fx;
  await dream.save("alice", { enabled: true });
  const beach = projects.create("alice", {
    name: "Beach",
    brief: { description: "the sea", avoid: "people" },
  });
  const city = projects.create("alice", { name: "City" });
  projects.update("alice", city.id, { paused: true }, "you");
  state.replies = [
    { prompt: "the sea at dawn", title: "Dawn Sea" },
    { prompt: "seas under a storm", title: "Storm Sea" },
  ];
  for (let index = 0; index < 2; index++) await dreamOnce();
  projects.update("alice", city.id, { paused: false }, "you");
  projects.update("alice", beach.id, { paused: true }, "you");
  await dreamOnce();
  assert.deepEqual(
    state.items.map((item) => item.dream?.projectId),
    [city.id, beach.id, beach.id],
  );
  // The brief steers the writer, and the project's latest ideas move the next one on; a
  // project without one adds nothing.
  assert.match(state.calls[0].user, /Project brief \(Beach\):\n- Brief: the sea\n- Avoid: people/);
  assert.match(state.calls[0].system, /the brief comes first/);
  assert.doesNotMatch(state.calls[0].system, /Choose a different subject/);
  assert.match(state.calls[1].user, /Seed prompt: the sea at dawn/);
  assert.doesNotMatch(state.calls.at(-1)!.user, /Project brief/);

  const request = await serve(t, fx);
  const shown = (await request("")).body;

  // A visit answers when the one before it ended; views within half an hour are one visit.
  assert.equal(shown.since, null);
  assert.equal((await request("/visit", {})).body.since, null);
  const firstVisit = new Date(state.clock).toISOString();
  state.clock += 10 * 60_000;
  assert.equal((await request("/visit", {})).body.since, null);
  state.clock += 31 * 60_000;
  assert.equal(
    (await request("/visit", {})).body.since,
    new Date(Date.parse(firstVisit) + 10 * 60_000).toISOString(),
  );
  assert.equal((await request("")).body.since, (await request("/visit", {})).body.since);
});

test("Dream's ideas draw on chat notes: a project's own, else standing ones", async (t) => {
  const fx = fixture(t);
  const { dream, state, projects, dreamOnce } = fx;
  await dream.save("alice", { enabled: true });
  const request = await serve(t, fx);
  const noir = projects.create("alice", { name: "Noir", brief: { description: "a detective" } });
  projects.attach("alice", "chat-1", noir.id);
  // As MCP saves them: a note from the attached chat joins its project.
  await request("/notes", { text: "Rain-soaked 1940s Los Angeles", chat: "chat-1" });
  await request("/notes", { text: "She's a barista who loves 90s grunge" });
  projects.attach("alice", "chat-1", null);
  state.replies = [{ prompt: "a detective under neon rain", title: "Neon Detective" }];
  await dreamOnce();
  assert.match(
    state.calls.at(-1)!.user,
    /Notes from their chats, as background only[^\n]*\n- Rain-soaked 1940s Los Angeles/,
  );
  assert.doesNotMatch(state.calls.at(-1)!.user, /barista/);
  projects.update("alice", noir.id, { paused: true }, "you");
  state.replies = [{ prompt: "a lighthouse keeper in a flannel shirt", title: "Keeper" }];
  await dreamOnce();
  assert.match(state.calls.at(-1)!.user, /- She's a barista who loves 90s grunge/);
  assert.doesNotMatch(state.calls.at(-1)!.user, /Rain-soaked/);
  // Chat Notes lists them newest first; a deleted one is gone, and old ones expire.
  const listed = (await request("/notes")).body.notes;
  assert.deepEqual(
    listed.map((note: { text: string; project?: string }) => [note.text, note.project]),
    [
      ["She's a barista who loves 90s grunge", undefined],
      ["Rain-soaked 1940s Los Angeles", noir.id],
    ],
  );
  assert.equal((await request(`/notes/${listed[0].id}`, {}, "DELETE")).body.notes.length, 1);
  state.clock += 31 * 24 * 60 * 60_000;
  assert.deepEqual((await request("/notes")).body.notes, []);
});

test("Repeating a chat note preserves each project and its own linked results", (t) => {
  const { notes } = fixture(t);
  const text = "Keep the low light";
  const first = notes.add("alice", { text, project: "a", results: ["a1"] })[0];
  notes.add("alice", { text, project: "b", results: ["b1"] });
  notes.add("alice", { text });
  const list = notes.add("alice", { text, project: "a", results: ["a2"] });
  assert.equal(list[0].id, first.id);
  assert.deepEqual(
    list.map(({ project, results }) => [project, results]),
    [
      ["a", ["a2", "a1"]],
      [undefined, undefined],
      ["b", ["b1"]],
    ],
  );
});

test("Dream varies a project after its chat hands it over, with the source settings", async (t) => {
  const { dream, state, store, projects, dreamOnce, walks } = fixture(t);
  await dream.save("alice", { enabled: true });
  const beach = projects.create("alice", { name: "Beach", brief: { avoid: "crowds" } });
  projects.attach("alice", "chat-1", beach.id);
  /** An image the chat made, with the input it ran with. */
  const chatImage = (id: string, prompt: string, extra: Partial<DreamItem> = {}) => {
    const input = {
      kind: "image",
      prompt,
      profileId: "flux",
      steps: 20,
      width: 832,
      height: 1216,
      loras: [
        { name: "fox.safetensors", strength: 0.8, enabled: true },
        { name: "klein.safetensors", strength: 1, enabled: true },
      ],
      referenceAssets: [{ assetId: "character", slot: "reference" }],
    };
    const session = store.createSession("alice", "Chat").id;
    const job = store.enqueue("alice", session, input, "image", undefined, "worker:image", id);
    store.save({ ...job, status: "completed" });
    state.items.push({
      id,
      jobId: job.id,
      ownerId: "alice",
      type: "image",
      status: "done",
      prompt,
      chat: { conversationId: "chat-1" },
      ...extra,
    });
  };
  chatImage("seed", "a fox on a beach at dawn", { rating: "liked" });

  // The chat keeps its project until the handoff. Ordinary likes make no automatic variants.
  const held = await dreamOnce();
  assert.equal(held?.dream?.projectId, undefined);
  assert.doesNotMatch(String(held?.dream?.arm), /^continue:/);

  state.clock += 61 * 60_000;
  const handedOff = await dreamOnce();
  assert.equal(handedOff?.dream?.projectId, beach.id);
  assert.equal(handedOff?.dream?.arm, "continue:scene");
  assert.match(String(handedOff?.dream?.why), /^Continuing Beach: new scene · /);
  assert.equal(handedOff?.parentItemId, "seed");
  assert.deepEqual(
    [
      handedOff?.input.profileId,
      handedOff?.input.steps,
      handedOff?.input.width,
      handedOff?.input.height,
    ],
    ["flux", 20, 832, 1216],
  );
  assert.deepEqual(handedOff?.input.loras, [
    { name: "fox.safetensors", strength: 0.8, enabled: true },
  ]);
  assert.deepEqual(handedOff?.input.referenceAssets, [{ assetId: "character", slot: "reference" }]);
  const call = state.calls.at(-1)!;
  assert.match(call.system, /Change only the scene/);
  assert.match(call.system, /brief steer/);
  assert.match(call.user, /- Avoid: crowds/);
  assert.match(call.user, /Seed prompt: a fox on a beach at dawn/);
  // A new request takes the project back for the next hour.
  projects.activity("alice", "chat-1");
  assert.equal((await dreamOnce())?.dream?.projectId, undefined);
  assert.deepEqual(walks(), [], "Dream never walks the whole gallery");
});

test("Three independent likes, in the gallery or Super Likes, seed a concept and Too Similar puts it aside temporarily", async (t) => {
  const fx = fixture(t);
  const { dream, state, store, dreamOnce, taste } = fx;
  state.owners = ["alice"];
  // The deck has shown its share of comparisons, so new ideas and variations take turns.
  for (let index = 0; index < 6; index++)
    state.items.push({
      id: `compared-${index}`,
      ownerId: "alice",
      type: "image",
      status: "done",
      dream: {
        state: "discarded",
        prompt: "p",
        why: "",
        at: "",
        arm: "explore:steps",
        pair: { id: `pair-${index}`, side: 0, question: "", axis: "steps", label: "", value: 1 },
      },
    });
  await dream.save("alice", { enabled: true });
  const prompt = "A fox repairing a clockwork boat in a sunlit workshop";
  const session = store.createSession("alice", "Gallery").id;
  function picture(id: string, setId?: string) {
    const input = { kind: "image", prompt, profileId: "flux" };
    const job = store.enqueue("alice", session, input, "image", undefined, "worker:image", id);
    store.save({ ...job, status: "completed" });
    const item: DreamItem = {
      id,
      jobId: job.id,
      ownerId: "alice",
      type: "image",
      status: "done",
      prompt,
      dream: { state: "unseen", prompt, why: "", at: "" },
      ...(setId && { resultSet: { id: setId, title: "Clockwork Boat", index: 0, source: "MCP" } }),
    };
    state.items.push(item);
    return item;
  }
  const request = await serve(t, fx);
  for (const id of ["first", "sibling", "second"]) {
    const item = picture(id, id === "second" ? undefined : "siblings");
    assert.equal((await request(`/${id}/super-like`, {})).status, 200);
    assert.equal(item.dream!.superLiked, true);
  }
  assert.doesNotMatch(String((await dreamOnce())?.dream?.arm), /^continue:/);

  const likedNormally = picture("third");
  likedNormally.rating = "liked";
  dream.rated("alice", [likedNormally]);
  assert.equal(likedNormally.dream!.superLiked, undefined);
  const passed = picture("repeat");
  dream.pass("alice", ["repeat"], "similar");
  assert.equal(passed.rating, undefined);
  assert.ok(!taste.read("alice").signals.some((signal) => signal.kind === "discard"));
  assert.doesNotMatch(String((await dreamOnce())?.dream?.arm), /^continue:/);
  assert.match(state.calls.at(-1)!.user, /Passed as too similar:/);

  state.clock += 15 * 86_400_000;
  state.rolls = [99, 0];
  const variation = await dreamOnce();
  assert.match(String(variation?.dream?.arm), /^continue:/);
  assert.equal(variation?.parentItemId, "first");
  assert.doesNotMatch(String((await dreamOnce())?.dream?.arm), /^continue:/);
});

test("Verdicts set the share of fresh concepts, down to 45%", async (t) => {
  const { dream, state, dreamOnce } = fixture(t);
  await dream.save("alice", { enabled: true, videos: false });
  // A small share remains available for familiar work.
  state.rolls = [4];
  assert.equal((await dreamOnce())?.dream?.arm, "exploit");
  state.rolls = [5];
  assert.match(String((await dreamOnce())?.dream?.arm), /^explore:/);
  let made = 0;
  const decided = (count: number, arm: string, verdict: "kept" | "discarded", pair = false) => {
    for (let index = 0; index < count; index++)
      state.items.unshift({
        id: `decided-${made++}`,
        ownerId: "alice",
        type: "image",
        status: "done",
        dream: {
          state: verdict,
          prompt: "p",
          why: "",
          at: "",
          arm,
          ...(pair
            ? {
                pair: {
                  id: "pair",
                  side: 0 as const,
                  question: "",
                  axis: "steps",
                  label: "",
                  value: 1,
                },
              }
            : {}),
        },
      });
  };
  // Positive verdicts raise the fresh share.
  decided(10, "explore:prompt", "kept");
  decided(10, "exploit", "discarded");
  state.rolls = [2];
  assert.match(String((await dreamOnce())?.dream?.arm), /^explore:/);
  state.rolls = [1];
  assert.equal((await dreamOnce())?.dream?.arm, "exploit");
  // Poor verdicts lower the fresh share to its floor of 45%; comparisons do not count.
  decided(20, "explore:lora", "discarded");
  decided(60, "continue:pose", "kept");
  decided(30, "explore:steps", "kept", true);
  state.rolls = [54];
  assert.equal((await dreamOnce())?.dream?.arm, "exploit");
  state.rolls = [55];
  assert.match(String((await dreamOnce())?.dream?.arm), /^explore:/);
});

test("liking an unseen Dream result keeps it, disliking discards it and Restore keeps a discard", (t) => {
  const { dream, state } = fixture(t);
  const mark = { prompt: "p", why: "", at: new Date(state.clock).toISOString() };
  const item = (id: string, dreamState: "unseen" | "discarded", rating?: "liked" | "disliked") => ({
    id,
    jobId: `job-${id}`,
    ownerId: "alice",
    type: "image",
    status: "done",
    rating,
    dream: { ...mark, state: dreamState },
  });
  state.items.push(
    item("liked", "unseen", "liked"),
    item("disliked", "unseen", "disliked"),
    item("restored", "discarded"),
  );
  dream.rated("alice", state.items);
  assert.deepEqual(
    state.items.map((entry) => [entry.id, entry.dream?.state, entry.rating]),
    [
      ["liked", "kept", "liked"],
      ["disliked", "discarded", "disliked"],
      ["restored", "kept", undefined],
    ],
  );
});

test("Dream keeps discards disliked and hidden, never deleting them unasked, and Delete All deletes them", async (t) => {
  const fx = fixture(t);
  const { dream, state, taste } = fx;
  const daysAgo = (days: number) => new Date(state.clock - days * 86_400_000).toISOString();
  const item = (
    id: string,
    ownerId: string,
    days: number,
    mark: "unseen" | "discarded" | "kept",
  ) => ({
    id,
    jobId: `job-${id}`,
    ownerId,
    type: "image",
    status: "done",
    dream: { prompt: "p", why: "", at: daysAgo(days), state: mark, decidedAt: daysAgo(days) },
  });
  state.items.push(
    item("old", "alice", 31, "discarded"),
    item("new", "alice", 0, "unseen"),
    item("kept", "alice", 90, "kept"),
    item("bob-old", "bob", 40, "discarded"),
  );
  await dream.tick();
  const ids = () => state.items.map((entry) => entry.id);
  assert.deepEqual(ids(), ["old", "new", "kept", "bob-old"]);
  dream.discard("alice", "new");
  assert.equal(state.items.find((entry) => entry.id === "new")?.rating, "disliked");
  assert.equal(taste.read("alice").signals[0].kind, "discard");
  // Keeping a discard takes its dislike back.
  dream.keep("alice", "new");
  assert.equal(state.items.find((entry) => entry.id === "new")?.rating, undefined);
  dream.discard("alice", "old");
  const request = await serve(t, fx);
  assert.deepEqual((await request("/discarded", {}, "DELETE")).body, { deleted: 1 });
  assert.deepEqual(ids(), ["new", "kept", "bob-old"]);
});

test("Discard pagination counts only the chosen media and retains owner scope", async (t) => {
  const fx = fixture(t);
  const { state } = fx;
  state.items.push(
    ...["image", "video", "image", "video"].map((type, index) => ({
      id: String(index),
      ownerId: "alice",
      type,
      status: "done",
      dream: { prompt: "p", why: "", at: "", state: "discarded" as const },
    })),
    {
      id: "bob-video",
      ownerId: "bob",
      type: "video",
      status: "done",
      dream: { prompt: "p", why: "", at: "", state: "discarded" },
    },
  );
  const request = await serve(t, fx);
  const first = (await request("/discarded?media=video&limit=1")).body;
  assert.equal(first.items.length, 1);
  assert.equal(first.items[0].type, "video");
  assert.equal(first.nextCursor, "1");
  assert.equal(first.total, 2);
  const second = (await request(`/discarded?media=video&limit=1&cursor=${first.nextCursor}`)).body;
  assert.equal(second.items[0].type, "video");
  assert.notEqual(second.items[0].id, first.items[0].id);
  assert.equal(second.nextCursor, "");
  assert.ok([...first.items, ...second.items].every((item) => item.ownerId === "alice"));
});

test("Dream pins an account-owned person and uses the project's model, size and LoRA constraints", async (t) => {
  const { dream, dreamOnce, projects, state } = fixture(t, [
    ...profiles,
    {
      id: "identity",
      kind: "image",
      editReferences: true,
      mediaInputs: [{ id: "face" }],
      defaults: { width: 1024, height: 1024, steps: 30 },
      constraints: { width: { max: 2048 }, height: { max: 2048 } },
    },
  ]);
  state.characters!.push({
    id: "ivy",
    name: "Ivy March",
    description: "a photographer with auburn curls and grey eyes",
    referenceIds: ["ivy-reference"],
    createdAt: "",
    updatedAt: "",
  });
  const pins = { characters: "ivy" };
  assert.throws(() => projects.create("bob", { name: "Station", cards: pins }), /no longer exists/);
  const project = projects.create("alice", {
    name: "Station",
    cards: pins,
    constraints: {
      profiles: ["identity"],
      loras: "none",
      aspects: ["portrait"],
      resolutions: ["1K"],
      ranges: { steps: { max: 8 } },
    },
  });
  await dream.save("alice", { enabled: true });
  state.replies = [{ prompt: "She looks for the timetable from a low camera angle." }];
  const job = (await dreamOnce())!;
  assert.equal(job.dream?.projectId, project.id);
  assert.equal(job.input.profileId, "identity");
  assert.equal(job.input.resolutionTier, "1K");
  assert.ok(Number(job.input.width) < Number(job.input.height));
  assert.deepEqual(job.input.loras, []);
  assert.equal(job.input.steps, 8);
  assert.deepEqual(job.input.referenceAssets, [
    { assetId: "ivy-reference", slot: "face", source: "character" },
  ]);
  assert.match(String(job.input.prompt), /^The person from the reference image, .*auburn curls/);
  assert.match(
    state.calls.find((call) => call.system.includes("pinned person"))!.user,
    /Pinned Person: Ivy March/,
  );
  projects.update("alice", project.id, { cards: {} }, "you");
  assert.equal(projects.list("alice")[0].cards, undefined);
  assert.deepEqual(projects.undo("alice", project.id).cards, pins);
});

test("The Inbox offers liked chat work from separate generations and attaches it on acceptance", async (t) => {
  const { inbox, projects, generated } = fixture(t);
  generated(
    ...["run-a", "run-a", "run-b"].map((id, index): import("./dream.ts").DreamItem => ({
      id: `result-${index}`,
      ownerId: "alice",
      type: "image",
      status: "done",
      rating: "liked",
      prompt: "A railway station in snow",
      resultSet: { id, title: "Winter Journeys", index },
      chat: { conversationId: "recent-chat" },
    })),
  );
  await inbox.propose("alice");
  const [proposal] = inbox.read("alice").proposals;
  assert.equal(proposal.title, "Create Project: Winter Journeys");
  assert.equal(proposal.evidence.length, 2);
  assert.equal(inbox.drafts("alice").length, 0);
  assert.deepEqual(projects.chats("alice"), {});
  await inbox.accept("alice", proposal.id);
  assert.equal(projects.chats("alice")["recent-chat"].projectId, projects.list("alice")[0].id);
  await inbox.undo("alice", proposal.id);
  assert.deepEqual(projects.chats("alice"), {});
  assert.deepEqual(projects.list("alice"), []);
});

test("Project results and stats use the project's own finished results window", async (t) => {
  const fx = fixture(t);
  const { projects, state } = fx;
  const busy = projects.create("alice", { name: "City" });
  const quiet = projects.create("alice", { name: "Coast", paused: true });
  const image = (id: string, projectId: string): DreamItem => ({
    id,
    ownerId: "alice",
    type: "image",
    status: "done",
    dream: { state: "kept", prompt: "A scene", why: "", at: "", projectId },
  });
  state.items.push(
    ...Array.from({ length: 1_000 }, (_, index) => image(`city-${index}`, busy.id)),
    { ...image("waiting", quiet.id), status: "pending" },
    { ...image("foreign", quiet.id), ownerId: "bob" },
    image("coast", quiet.id),
  );
  const request = await serve(t, fx);
  const { items } = (await request(`/projects/${quiet.id}/results`)).body;
  assert.deepEqual(
    items.map((item: DreamItem) => item.id),
    ["coast"],
  );
  const { stats } = (await request("/projects")).body;
  assert.equal(stats[quiet.id].kept, 1);
  assert.deepEqual(
    stats[quiet.id].results.map((item: DreamItem) => item.id),
    ["coast"],
  );
  // The detail view pages through every result.
  const first = (await request(`/projects/${busy.id}/results`)).body;
  assert.equal(first.items.length, 40);
  const next = (await request(`/projects/${busy.id}/results?cursor=${first.nextCursor}`)).body;
  assert.equal(next.items[0].id, "city-40");
});

test("Single Dream verdicts preserve an intact comparison and work on interrupted survivors", async (t) => {
  const fx = fixture(t);
  const { projects, state } = fx;
  const project = projects.create("alice", { name: "Coast" });
  const variants = ([0, 1, 2] as const).map((side): DreamItem => ({
    id: `side-${side}`,
    ownerId: "alice",
    type: "image",
    status: "done",
    dream: {
      state: "unseen",
      prompt: "A scene",
      why: "",
      at: "",
      projectId: project.id,
      pair: {
        id: "pair",
        side,
        size: 3,
        question: "Which Model?",
        axis: "profile",
        label: "Model",
        value: "flux",
      },
    },
  }));
  state.items.push(...variants);
  const request = await serve(t, fx);
  for (const action of ["discard", "keep", "more", "variations"]) {
    const { status, body } = await request(`/side-0/${action}`, {});
    assert.equal(status, 409);
    assert.match(body.error, /whole Dream comparison/);
  }
  assert.ok(variants.every((variant) => variant.dream?.state === "unseen"));
  assert.equal((await request("/pairs/pair/answer", { answer: "b" })).status, 200);
  assert.equal((await request("/undo", { ids: variants.map(({ id }) => id) })).status, 200);

  variants[2].status = "failed";
  assert.equal((await request("/side-0/discard", {})).status, 200);
  assert.equal(variants[0].dream?.state, "discarded");
  assert.equal(variants[0].dream?.pair?.id, "pair");
  assert.equal(variants[1].dream?.state, "unseen");
});

test("Deleting a project stops its Dream work and leaves its results, chats and notes without it", async (t) => {
  const fx = fixture(t);
  const { projects, notes, state, store, live } = fx;
  const coast = projects.create("alice", { name: "Coast" });
  const city = projects.create("alice", { name: "City" });
  const mark = (projectId: string) => ({ prompt: "", why: "", at: "", projectId });
  const kept = (projectId: string) => ({ state: "kept" as const, ...mark(projectId) });
  state.items.push(
    { id: "coast-1", ownerId: "alice", type: "image", status: "done", dream: kept(coast.id) },
    { id: "city-1", ownerId: "alice", type: "image", status: "done", dream: kept(city.id) },
  );
  const session = store.createSession("alice").id;
  const queue = (projectId: string) =>
    store.enqueue(
      "alice",
      session,
      { kind: "image", prompt: "" },
      "image",
      undefined,
      undefined,
      undefined,
      {
        priority: queuePriority.dream,
        dream: mark(projectId),
      },
    );
  queue(coast.id);
  const other = queue(city.id);
  projects.attach("alice", "chat", coast.id);
  notes.add("alice", { text: "Grey skies", project: coast.id });
  const request = await serve(t, fx);
  assert.equal((await request(`/projects/${coast.id}`, {}, "DELETE")).status, 200);
  assert.deepEqual(
    projects.list("alice").map((project) => project.name),
    ["City"],
  );
  assert.deepEqual(
    state.items.map((item) => item.dream?.projectId),
    [undefined, city.id],
  );
  assert.deepEqual(
    live("alice").map((job) => job.id),
    [other.id],
  );
  assert.deepEqual(projects.chats("alice"), {});
  assert.equal(notes.list("alice")[0].project, undefined);
  assert.equal((await request(`/projects/${coast.id}`, {}, "DELETE")).status, 404);
});

test("Undo returns judged results and takes back what they taught", async (t) => {
  const fx = fixture(t);
  const { dream, state, taste, dreamOnce } = fx;
  await dream.save("alice", { enabled: true });
  await dreamOnce();
  await dreamOnce();
  const request = await serve(t, fx);
  const [one, two] = (await request("")).body.unseen.map((item: DreamItem) => String(item.id));
  await request(`/${encodeURIComponent(one)}/keep`, {});
  await request(`/${encodeURIComponent(two)}/discard`, {});
  assert.equal(taste.read("alice").signals.length, 2);

  assert.equal((await request("/undo", { ids: [one] }, "POST", "bob")).status, 404);
  assert.equal((await request("/undo", { ids: [] })).status, 400);
  for (const ids of [[two], [one]]) assert.equal((await request("/undo", { ids })).status, 200);
  assert.deepEqual(
    (await request("")).body.unseen.map((item: DreamItem) => item.id).sort(),
    [one, two].sort(),
  );
  assert.equal(state.items.find((item) => item.id === two)?.rating, undefined);
  assert.deepEqual(taste.read("alice").signals, []);
});

test("Dream counts match the deck while off, paired, and after a verdict or Undo", async (t) => {
  const fx = fixture(t);
  const { generated, state } = fx;
  const at = new Date(state.clock).toISOString();
  for (const side of [0, 1] as const)
    generated({
      id: `video-${side}`,
      jobId: `job-video-${side}`,
      ownerId: "alice",
      type: "video",
      status: "done",
      dream: {
        prompt: "A river",
        at,
        why: "",
        state: "unseen",
        pair: {
          id: "river",
          side,
          question: "Which Video?",
          label: side ? "Slow" : "Fast",
          axis: "profile",
          value: side ? "slow" : "fast",
        },
      },
    });
  const request = await serve(t, fx);
  const count = async () => (await request("/count")).body;
  const deck = async () => (await request("")).body;
  assert.equal((await request("/settings", { enabled: false }, "PUT")).status, 200);
  const off = await deck();
  assert.equal(off.settings.enabled, false);
  assert.equal(off.unseen.length, 2);
  assert.deepEqual(await count(), { unseen: 0, images: 0, videos: 0, active: false });

  assert.equal((await request("/settings", { enabled: true }, "PUT")).status, 200);
  assert.equal((await deck()).unseen.length, 2);
  assert.deepEqual(await count(), { unseen: 1, images: 0, videos: 1, active: true });

  assert.equal((await request("/settings", { paused: true }, "PUT")).status, 200);
  assert.deepEqual(await count(), { unseen: 1, images: 0, videos: 1, active: false });
  assert.equal((await request("/pairs/river/answer", { answer: "a" })).status, 200);
  assert.equal((await deck()).unseen.length, 0);
  assert.deepEqual(await count(), { unseen: 0, images: 0, videos: 0, active: false });
  assert.equal((await request("/undo", { ids: ["video-0", "video-1"] })).status, 200);
  assert.deepEqual(await count(), { unseen: 1, images: 0, videos: 1, active: false });
});

test("Dream loads a LoRA drawn by taste and like, at its learnt strength, and explores untried ones", async (t) => {
  const { dream, state, store, taste, dreamOnce } = fixture(t, [profiles[0]]);
  // A LoRA for another family is left out; the run goes ahead without it.
  state.loras.alice = { ratings: { "klein.safetensors": "liked" } };
  await dream.save("alice", { enabled: true });
  assert.deepEqual((await dreamOnce())!.input.loras, []);
  state.loras.alice = {
    ratings: {
      "klein.safetensors": "liked",
      "not-installed.safetensors": "liked",
      "fox.safetensors": "liked",
      "film.safetensors": "liked",
      "ink.safetensors": "disliked",
    },
  };
  const loras = (job: { id: string }) =>
    (store.job("alice", job.id)!.input.loras as { name: string; strength: number }[]).map(
      (lora) => [lora.name, lora.strength],
    );
  // Liked alone: the first of those alike, at its recommended strength.
  assert.deepEqual(loras((await dreamOnce())!), [["fox.safetensors", 1]]);
  // A liked result with film at 0.8 outweighs it, at the strength it was liked at.
  taste.record("alice", [
    tasteSignal("keep", "liked", {
      profileId: "flux",
      loras: [{ name: "film.safetensors", strength: 0.8 }],
    }),
  ]);
  state.descriptions["film.safetensors"] = "Analogue film grain";
  assert.deepEqual(loras((await dreamOnce())!), [["film.safetensors", 0.8]]);
  assert.match(state.calls.at(-1)!.user, /stays clearly visible: film \(Analogue film grain\)$/m);
  // An explored idea tries an unrated LoRA no result has taught yet, and the why line says so.
  delete state.loras.alice.ratings["ink.safetensors"];
  state.loraTitles["ink.safetensors"] = "Ink Wash";
  state.rolls = [99];
  const tried = (await dreamOnce())!;
  assert.deepEqual(loras(tried), [["ink.safetensors", 1]]);
  assert.equal(tried.dream?.arm, "explore:lora");
  assert.match(state.calls.at(-1)!.system, /change at least two/i);
  assert.equal((tried.input.writing as { explore?: boolean }).explore, true);
  assert.equal(tried.dream?.why, "Trying the Ink Wash LoRA at 1 · You like foxes.");
  state.targeted.add("ink.safetensors");
  state.visibleLoras = async () => [];
  const skippedTrial = await dream.write(tried, {
    signal: new AbortController().signal,
    onThinking() {},
    onDelta() {},
  });
  assert.deepEqual(skippedTrial.loras, []);
  assert.equal(skippedTrial.why, "Skipped the Ink Wash LoRA · You like foxes.");
  // A slider or concept whose target the written shot doesn't show is left out before it runs.
  state.targeted.add("film.safetensors");
  const checked: string[] = [];
  state.visibleLoras = async (text) => {
    checked.push(text);
    return [];
  };
  const hidden = store.job("alice", (await dreamOnce())!.id)!;
  assert.deepEqual(hidden.input.loras, []);
  assert.equal(checked.at(-1), hidden.input.prompt);
  assert.match(
    String(hidden.dream?.inputs?.choice),
    / · Left out film, which wouldn't show in this shot$/,
  );
  state.visibleLoras = async (_text, _negative, names) => names;
  assert.deepEqual(loras((await dreamOnce())!), [["film.safetensors", 0.8]]);
  // Without LoRA access nothing is added.
  state.loras = {};
  const next = (await dreamOnce())!;
  assert.deepEqual(store.job("alice", next.id)!.input.loras, []);
});

test("Dream draws a project's LoRAs only from those it allows, exploring included", async (t) => {
  const { dream, state, store, projects, dreamOnce } = fixture(t, [profiles[0]]);
  state.loras.alice = {
    ratings: { "fox.safetensors": "liked", "film.safetensors": "liked" },
  };
  projects.create("alice", {
    name: "Film",
    brief: { description: "a harbour", loras: ["fox.safetensors", "film.safetensors"] },
    constraints: { loras: ["film.safetensors"] },
  });
  await dream.save("alice", { enabled: true });
  const names = (job: { id: string }) =>
    (store.job("alice", job.id)!.input.loras as { name: string }[]).map((lora) => lora.name);
  // Fox ranks first by taste, but only film is allowed; a favourite it doesn't allow isn't offered.
  const drawn = (await dreamOnce())!;
  assert.deepEqual(names(drawn), ["film.safetensors"]);
  assert.match(state.calls.at(-1)!.user, /- Favourite LoRAs: film\.safetensors\n/);
  // An explored, unrated LoRA the project doesn't allow gives way to one it does.
  state.rolls = [99];
  const explored = (await dreamOnce())!;
  assert.deepEqual(names(explored), ["film.safetensors"]);
  assert.notEqual(explored.dream?.arm, "explore:lora");
});

test("Dream loads uncensored LoRAs only with Uncensored on", async (t) => {
  const explicit = { ...profiles[0], options: { loras: ["explicit.safetensors"] } };
  const { dream, state, store, dreamOnce } = fixture(t, [explicit]);
  state.loras.alice = { ratings: { "explicit.safetensors": "liked" } };
  const lorasOf = (job: { id: string }) =>
    (store.job("alice", job.id)!.input.loras as { name: string }[]).map((lora) => lora.name);
  await dream.save("alice", { enabled: true });
  assert.deepEqual(lorasOf((await dreamOnce())!), []);
  state.access.alice!.uncensored = true;
  assert.deepEqual(lorasOf((await dreamOnce())!), ["explicit.safetensors"]);
});

test("Dream asks for natural expressions and adds face terms only to a recommended negative", async (t) => {
  const { dream, state, dreamOnce } = fixture(t, [profiles[0]]);
  state.negatives.flux = "blurry";
  await dream.save("alice", { enabled: true });
  const job = (await dreamOnce())!;
  assert.match(state.calls[0].system, /believable expressions that suit the moment/);
  assert.equal(
    job.input.negative,
    "blurry, exaggerated expression, grimace, distorted face, tongue out, gaping mouth",
  );
  state.negatives.flux = "";
  assert.equal((await dreamOnce())!.input.negative, undefined);
});

test("Dream adds no LoRAs on a profile that does best without them", async (t) => {
  const { dream, state, store, dreamOnce } = fixture(t, [
    { ...profiles[0], capabilities: { defaultLoras: false } },
  ]);
  state.loras.alice = { ratings: { "fox.safetensors": "liked" } };
  await dream.save("alice", { enabled: true });
  const job = (await dreamOnce())!;
  assert.deepEqual(store.job("alice", job.id)!.input.loras, []);
});

test("an exploited idea draws its steps, guidance and aspect ratio by taste", async (t) => {
  const { dream, taste, dreamOnce } = fixture(t, [
    { ...profiles[0], capabilities: { steps: true } },
  ]);
  taste.record("alice", [
    tasteSignal("like", "a", { profileId: "flux", steps: 28, cfg: 3.4, width: 832, height: 1216 }),
    tasteSignal("discard", "b", { profileId: "flux", steps: 12, cfg: 7, width: 1216, height: 832 }),
  ]);
  await dream.save("alice", { enabled: true });
  const job = (await dreamOnce())!;
  assert.deepEqual(
    [job.input.steps, job.input.cfg, job.input.width, job.input.height],
    [28, 3.5, 832, 1216],
  );
});

test("Krea 2 runs at no fewer than 8 steps, however few its taste scores", async (t) => {
  const krea = {
    ...profiles[0],
    workflow: "family:krea2",
    capabilities: { steps: true },
    defaults: { width: 1024, height: 1024, steps: 4 },
  };
  const { dream, taste, dreamOnce } = fixture(t, [krea]);
  taste.record("alice", [tasteSignal("like", "a", { profileId: "flux", steps: 4 })]);
  await dream.save("alice", { enabled: true });
  assert.equal((await dreamOnce())?.input.steps, 8);
  taste.record("alice", [tasteSignal("like", "b", { profileId: "flux", steps: 12 })]);
  assert.equal((await dreamOnce())?.input.steps, 12);
});

test("Dream sizes a Qwen or Noct image to fit one card rather than its two-GPU twin", async (t) => {
  const noct = {
    ...profiles[0],
    defaults: { width: 1024, height: 1344, model: "noctq-4-iq8r" },
  };
  const { dream, taste, dreamOnce } = fixture(t, [noct]);
  taste.record("alice", [
    tasteSignal("like", "a", { profileId: "flux", width: 832, height: 1248 }),
  ]);
  await dream.save("alice", { enabled: true });
  const job = (await dreamOnce())!;
  assert.deepEqual([job.input.width, job.input.height], [896, 1344]);
});

test("Dream stops exploring a profile that keeps poorly", async (t) => {
  const { dream, state, taste, dreamOnce, generated } = fixture(t);
  taste.record("alice", [tasteSignal("like", "a", { profileId: "qwen" })]);
  for (let index = 0; index < 20; index++)
    generated({
      id: `judged-${index}`,
      ownerId: "alice",
      type: "image",
      status: "done",
      prompt: `judged ${index}`,
      settings: { profileId: "flux" },
      dream: {
        prompt: `judged ${index}`,
        why: "",
        at: "",
        state: index < 2 ? "kept" : "discarded",
        passReason: "taste",
      },
    });
  await dream.save("alice", { enabled: true });
  state.rolls = [99];
  const job = await dreamOnce();
  assert.deepEqual([job?.input.profileId, job?.dream?.arm], ["qwen", "explore:prompt"]);
});

test("A plain Pass dislikes a result and keeps it for reference, and a full backlog pauses Dream without discarding it", async (t) => {
  const { dream, state, taste, dreamOnce } = fixture(t);
  await dream.save("alice", { enabled: true });
  const first = (await dreamOnce())!;
  const id = `${first.id}-0`;
  const item = state.items.find((entry) => entry.id === id)!;
  item.status = "done";
  dream.pass("alice", [id], "skip");
  assert.deepEqual([item.rating, item.dream?.state], ["disliked", "discarded"]);
  assert.equal(taste.read("alice").signals[0].kind, "discard");
  dream.undo("alice", [id]);
  assert.deepEqual([item.rating, item.dream?.state], [undefined, "unseen"]);
  assert.equal(taste.read("alice").signals.length, 0);
  dream.pass("alice", [id], "skip");
  for (let index = 0; index < 60; index++)
    state.items.push({
      id: `waiting-${index}`,
      ownerId: "alice",
      type: "image",
      status: "done",
      dream: { prompt: "p", why: "", at: "", state: "unseen" },
    });
  assert.equal(await dreamOnce(), undefined);
  assert.match(state.logs.at(-1)!, /Dream waits while 60 cards are unseen/);
  assert.equal(dream.unseen("alice").length, 60);
  // Each person sets how many unseen results Dream waits on, within the administrator's limit.
  await dream.save("alice", { pauseAfterUnseen: 100 });
  assert.equal(dream.read("alice").settings.pauseAfterUnseen, 60);
  state.limits.pauseAfterUnseen = 100;
  assert.equal(dream.read("alice").settings.pauseAfterUnseen, 100);
  assert.ok(await dreamOnce());
  // A zero administrative cap disables the limit for every account.
  state.limits.pauseAfterUnseen = 0;
  assert.equal(dream.read("alice").settings.pauseAfterUnseen, 0);
  state.limits.pauseAfterUnseen = 60;
  assert.equal(dream.read("alice").settings.pauseAfterUnseen, 60);
});

test("Dream's amounts stay within the administrator's limits, which saving checks", () => {
  const limits = { ...defaultDreamLimits, dailyImages: 1000 };
  assert.equal(dreamSettingError("dailyImages", 1000, limits), "");
  assert.match(dreamSettingError("dailyImages", 1001, limits), /from 0 to 1000/);
  assert.match(dreamSettingError("pauseAfterUnseen", 0, limits), /from 1 to 60/);
  assert.equal(dreamSettingError("pauseAfterUnseen", 0, { ...limits, pauseAfterUnseen: 0 }), "");
  assert.equal(dreamSettingError("mixNew", 100, limits), "");
});

test("Dream sets an unusable idea aside for a fresh one, and discards the job after three", async (t) => {
  const { dream, state, taste, dreamOnce } = fixture(t);
  await dream.save("alice", { enabled: true });
  taste.edit("alice", { exclusions: ["wet"] });
  const wet = { prompt: "A wet fox shakes off the rain on a wooden porch." };
  const dry = { prompt: "A fox naps on a sunny wooden porch." };
  // Its rewrite is still unusable, so Dream draws a fresh idea rather than failing the job.
  state.replies = [wet, wet, dry];
  state.rolls = [99];
  const job = await dreamOnce();
  assert.equal(job?.input.prompt, dry.prompt);
  assert.equal(state.calls.length, 3);
  // Three unusable draws set the job aside as discarded, not failed.
  state.replies = Array.from({ length: 6 }, () => wet);
  await assert.rejects(
    dream.write(job!, { signal: new AbortController().signal, onThinking() {}, onDelta() {} }),
    (error: Error & { discard?: true }) =>
      error.discard === true && /idea was unusable/.test(error.message),
  );
  assert.equal(state.calls.length, 9);
});

test("Dream mostly compares models and LoRAs, rarely steps or guidance, and steps only with a steps control", async (t) => {
  const asked = async (
    roll: number,
    {
      catalogue = [{ ...profiles[0], capabilities: { steps: true } }, profiles[1]],
      loras = [{ name: "fox.safetensors", strength: 1, enabled: true }],
      slider,
    }: {
      catalogue?: DreamProfile[];
      loras?: unknown[];
      slider?: { caption?: string; visible: boolean; checks: unknown[] };
    } = {},
  ) => {
    const { dream, state, store, live, dreamOnce } = fixture(t, catalogue);
    if (slider) {
      state.targeted.add("fox.safetensors");
      state.visibleLoras = async (caption, negative, names) => {
        slider.checks.push({ caption, negative, names });
        return slider.visible ? names : [];
      };
    }
    const session = store.createSession("alice", "Gallery").id;
    const base = store.enqueue(
      "alice",
      session,
      {
        kind: "image",
        profileId: "flux",
        prompt: "a fox in snow",
        steps: 20,
        cfg: 3.5,
        loras,
        ...(slider && { negative: "blinking eyes" }),
      },
      "image",
    );
    store.save({ ...base, status: "completed" });
    state.items.push({
      id: "base",
      jobId: base.id,
      ownerId: "alice",
      type: "image",
      status: "done",
      rating: "liked",
      prompt: "a fox in snow",
      ...(slider?.caption && { caption: { text: slider.caption } }),
      settings: { profileId: "flux" },
    });
    // Fox is the one LoRA left unrated (klein is for another family).
    state.loras.alice = {
      ratings: { "film.safetensors": "disliked", "ink.safetensors": "disliked" },
    };
    await dream.save("alice", { enabled: true, dailyImages: 10 });
    // After one new idea, the deck wants a comparison.
    assert.ok(await dreamOnce());
    // The comparison's draw, in millionths of the offered kinds' total weight.
    state.draws[1_000_000] = slider ? [roll, 0] : [roll];
    await dream.tick();
    const sides = live("alice").sort((a, b) => a.dream!.pair!.side - b.dream!.pair!.side);
    return [sides[0].dream?.pair?.question, ...sides.map((job) => job.dream?.pair?.label)];
  };
  // Model 35, LoRA 30, Strength 25, Wording 5, Steps 3, Guidance 2, of every hundred.
  assert.deepEqual(await asked(0), ["Which Model?", "FLUX", "Qwen"]);
  assert.deepEqual(await asked(340_000), ["Which Model?", "FLUX", "Qwen"]);
  assert.deepEqual(await asked(360_000), ["Which LoRA?", "With fox at 1", "Without fox"]);
  // Strength spreads across the LoRA's range, three ways when the day has room, in any order.
  const [strengthQuestion, ...strengthSides] = await asked(700_000);
  assert.equal(strengthQuestion, "Which LoRA Strength?");
  assert.deepEqual(strengthSides.sort(), ["fox 0.5", "fox 1", "fox 1.75"]);
  assert.deepEqual(await asked(920_000), ["Which Wording?", "Original Wording", "New Wording"]);
  assert.deepEqual(await asked(960_000), ["Which Steps?", "20 Steps", "10 Steps"]);
  assert.deepEqual(await asked(990_000), ["Which Guidance?", "Guidance 3.5", "Guidance 5.5"]);
  // Without a LoRA, it tries one the account has not rated.
  assert.deepEqual(await asked(600_000, { loras: [] }), [
    "Which LoRA?",
    "Without fox",
    "With fox at 1",
  ]);
  const checks: unknown[] = [];
  const caption = "The fox looks towards the camera with both eyes visible.";
  assert.deepEqual(await asked(360_000, { slider: { caption, visible: true, checks } }), [
    "Which LoRA?",
    "With fox at 1",
    "Without fox",
  ]);
  assert.deepEqual(checks.splice(0), [
    { caption, negative: "blinking eyes", names: ["fox.safetensors"] },
  ]);
  assert.equal(
    (
      await asked(700_000, {
        slider: { caption: "A close-up of a fox's paw.", visible: false, checks },
      })
    )[0],
    "Which Model?",
  );
  assert.equal(checks.splice(0).length, 1);
  assert.equal((await asked(360_000, { slider: { visible: true, checks } }))[0], "Which Model?");
  assert.deepEqual(checks, []);
  // A fixed-step profile is never asked about steps: the same draw lands on Wording.
  assert.deepEqual(await asked(960_000, { catalogue: profiles }), [
    "Which Wording?",
    "Original Wording",
    "New Wording",
  ]);
});

test("Dream never stacks two realism LoRAs and compares one on against off, not by strength", async (t) => {
  const realism = { name: "realistic-snapshot.safetensors", strength: 1.5, enabled: true };
  const skin = { name: "skin-detail.safetensors", strength: 1, enabled: true };
  const catalogue: DreamProfile[] = [
    { ...profiles[0], options: { loras: [realism.name, skin.name] } },
    profiles[1],
  ];
  const seen: { question?: string; stacks: string[][] }[] = [];
  for (let roll = 0; roll < 1_000_000; roll += 50_000) {
    const { dream, state, store, live, dreamOnce } = fixture(t, catalogue);
    const session = store.createSession("alice", "Gallery").id;
    // A liked image that ran both: Dream keeps only the first.
    const base = store.enqueue(
      "alice",
      session,
      { kind: "image", profileId: "flux", prompt: "a fox in snow", loras: [realism, skin] },
      "image",
    );
    store.save({ ...base, status: "completed" });
    state.items.push({
      id: "base",
      jobId: base.id,
      ownerId: "alice",
      type: "image",
      status: "done",
      rating: "liked",
      prompt: "a fox in snow",
      settings: { profileId: "flux" },
    });
    state.loras.alice = { ratings: {} };
    await dream.save("alice", { enabled: true, dailyImages: 10 });
    assert.ok(await dreamOnce());
    state.draws[1_000_000] = [roll];
    await dream.tick();
    const sides = live("alice").sort((a, b) => a.dream!.pair!.side - b.dream!.pair!.side);
    seen.push({
      question: sides[0]?.dream?.pair?.question,
      stacks: sides.map((job) =>
        ((job.input.loras as { name: string }[] | undefined) ?? []).map(({ name }) => name),
      ),
    });
  }
  for (const { stacks } of seen)
    for (const stack of stacks)
      assert.ok(!(stack.includes(realism.name) && stack.includes(skin.name)));
  const questions = new Set(seen.map(({ question }) => question));
  assert.ok(!questions.has("Which LoRA Strength?"));
  assert.ok(!questions.has("Which LoRA Mix?"));
  const onOff = seen.find(({ question }) => question === "Which LoRA?");
  assert.deepEqual(onOff?.stacks.sort(), [[], [realism.name]]);
});

test("A LoRA's strengths compare spread across its range, around the strength it ran at", () => {
  // 0 to 2 without a published range: a quarter of the way in from each end, the base between.
  assert.deepEqual(loraStrengthSpread({}, 1), [0.5, 1, 1.75]);
  // A base beyond those replaces the nearer end.
  assert.deepEqual(loraStrengthSpread({}, 0.25), [0.25, 1.25, 1.75]);
  assert.deepEqual(loraStrengthSpread({}, 2), [0.5, 1.25, 2]);
  // A published range is followed.
  assert.deepEqual(
    loraStrengthSpread({ strengthRange: { min: 0.4, max: 1.2 } }, 0.8),
    [0.6, 0.8, 1],
  );
});

test("A LoRA strength comparison runs three strengths on one seed, two when the day is nearly full", async (t) => {
  const run = async (
    dailyImages: number,
    loras = [{ name: "fox.safetensors", strength: 1, enabled: true }],
    ratings?: DreamLoraLibrary["ratings"],
  ) => {
    const fx = fixture(t, [{ ...profiles[0], capabilities: { steps: true } }, profiles[1]]);
    const { dream, state, store, live, dreamOnce } = fx;
    const session = store.createSession("alice", "Gallery").id;
    const base = store.enqueue(
      "alice",
      session,
      {
        kind: "image",
        profileId: "flux",
        prompt: "a fox in snow",
        loras,
      },
      "image",
    );
    store.save({ ...base, status: "completed" });
    state.items.push({
      id: "base",
      jobId: base.id,
      ownerId: "alice",
      type: "image",
      status: "done",
      rating: "liked",
      prompt: "a fox in snow",
      settings: { profileId: "flux" },
    });
    await dream.save("alice", { enabled: true, dailyImages });
    if (ratings) state.loras.alice = { ratings };
    assert.ok(await dreamOnce());
    state.draws[1_000_000] = [700_000];
    await dream.tick();
    return { fx, jobs: live("alice").filter((job) => job.dream?.pair?.axis === "strength") };
  };
  const { fx, jobs: three } = await run(10);
  assert.deepEqual(
    three.map((job) => (job.input.loras as { strength: number }[])[0].strength).sort(),
    [0.5, 1, 1.75],
  );
  assert.equal(new Set(three.map((job) => job.input.seed)).size, 1);
  assert.deepEqual(
    three.map((job) => job.dream?.pair?.size),
    [3, 3, 3],
  );
  // Choosing a strength teaches taste that strength over the others.
  const request = await serve(t, fx);
  for (const job of three) fx.finish("alice", job.id);
  const chosen = three.find((job) => job.dream?.pair?.value === 0.5)!;
  const letter = "abc"[chosen.dream!.pair!.side];
  const pair = chosen.dream!.pair!.id;
  assert.equal((await request(`/pairs/${pair}/answer`, { answer: letter })).status, 200);
  const signal = fx.taste.read("alice").signals.find((entry) => entry.axis === "strength")!;
  assert.equal(signal.kind, "preferred");
  assert.equal(signal.value, 0.5);
  assert.deepEqual([signal.over?.value, signal.third?.value].sort(), [1, 1.75]);
  // Room for two only: the base against the farthest strength.
  const { jobs: two } = await run(3);
  assert.deepEqual(
    two.map((job) => (job.input.loras as { strength: number }[])[0].strength).sort(),
    [1, 1.75],
  );
  // A source with no LoRA can still compare strengths, including a previously untried adapter.
  const { jobs: added } = await run(10, [], {
    "fox.safetensors": "disliked",
    "ink.safetensors": "disliked",
  });
  assert.deepEqual(
    added
      .map((job) => (job.input.loras as { name: string; strength: number }[])[0])
      .map(({ name, strength }) => [name, strength])
      .sort(),
    [0.5, 0.6, 1.75].map((strength) => ["film.safetensors", strength]),
  );
  // Vary one adapter in an existing stack, retaining the rest at their recorded strengths.
  const { jobs: stack } = await run(10, [
    { name: "fox.safetensors", strength: 1, enabled: true },
    { name: "film.safetensors", strength: 0.6, enabled: true },
  ]);
  assert.deepEqual(
    stack
      .map((job) => (job.input.loras as { strength: number }[]).map(({ strength }) => strength))
      .sort(),
    [0.5, 0.6, 1.75].map((strength) => [1, strength]),
  );
});

test("Repeated tied Dream strength trials lower only the changed adapter's weight", async (t) => {
  const nextAxis = async ({
    adapter = "fox.safetensors",
    offset = "none",
    draw = 600_000,
  }: {
    adapter?: string;
    offset?: "none" | "pick" | "undo" | "more ties";
    draw?: number;
  } = {}) => {
    const { dream, state, store, live } = fixture(t, [profiles[0]]);
    const owner = "alice";
    const session = store.createSession(owner, "Gallery").id;
    const fixed = { name: "fox.safetensors", strength: 1, enabled: true };
    const base = store.enqueue(
      owner,
      session,
      { kind: "image", profileId: "flux", prompt: "A fox in snow", loras: [fixed] },
      "image",
    );
    store.save({ ...base, status: "completed" });
    state.items.push({
      id: "strength-base",
      jobId: base.id,
      ownerId: owner,
      type: "image",
      status: "done",
      rating: "liked",
      prompt: "A fox in snow",
      settings: { profileId: "flux" },
    });
    state.loras[owner] = {
      ratings: { "film.safetensors": "disliked", "ink.safetensors": "disliked" },
    };
    const pair = (id: string) => {
      const at = "2026-01-01T00:00:00.000Z";
      const ids = ([0, 1] as const).map((side) => {
        const strength = side ? 1.5 : 0.5;
        const itemId = `${id}-${side}`;
        state.items.push({
          id: itemId,
          ownerId: owner,
          type: "image",
          status: "done",
          createdAt: at,
          settings: {
            profileId: "flux",
            loras: [
              ...(adapter === fixed.name ? [] : [fixed]),
              { name: adapter, strength, enabled: true },
            ],
          },
          dream: {
            state: "unseen",
            prompt: "An old neoclassical sculpture",
            why: "",
            at,
            pair: {
              id,
              side,
              axis: "strength",
              question: "Which LoRA Strength?",
              label: String(strength),
              value: strength,
            },
          },
        });
        return itemId;
      });
      return ids;
    };
    const tied = pair("tie");
    dream.answer(owner, "tie", "both", true);
    dream.pass(owner, pair("similar"), "similar");
    if (offset === "pick") {
      pair("picked");
      dream.answer(owner, "picked", "a");
    }
    if (offset === "undo") dream.undo(owner, tied);
    if (offset === "more ties")
      for (let index = 0; index < 6; index++) {
        const id = `repeat-${index}`;
        pair(id);
        dream.answer(owner, id, "both");
      }

    await dream.save(owner, {
      enabled: true,
      dailyImages: 45,
      mixComparisons: 100,
      mixNew: 0,
      mixExisting: 0,
    });
    state.draws[1_000_000] = [draw];
    await dream.tick();
    return live(owner).find((job) => job.dream?.pair)?.dream?.pair?.axis;
  };

  assert.equal(await nextAxis(), "lora", "whole-group Like and Too Similar downweight strength");
  assert.equal(
    await nextAxis({ adapter: "film.safetensors" }),
    "strength",
    "same stack partner is unaffected",
  );
  assert.equal(
    await nextAxis({ offset: "pick" }),
    "strength",
    "a mixed result distinguishes the strength",
  );
  assert.equal(await nextAxis({ offset: "undo" }), "strength", "Undo cancels the tied evidence");
  assert.equal(
    await nextAxis({ offset: "more ties", draw: 800_000 }),
    "strength",
    "some exploration remains",
  );
});

test("Dream compares two compatible LoRAs alone and mixed, even with one disliked adapter on the source", async (t) => {
  const { dream, state, store, live, dreamOnce } = fixture(t, [{ ...profiles[0], maxLoras: 2 }]);
  const session = store.createSession("alice", "Gallery").id;
  const base = store.enqueue(
    "alice",
    session,
    {
      kind: "image",
      profileId: "flux",
      prompt: "a fox in snow",
      loras: [
        { name: "fox.safetensors", strength: 1, enabled: true },
        { name: "ink.safetensors", strength: 1, enabled: true },
        { name: "film.safetensors", strength: 0.6, enabled: false },
      ],
    },
    "image",
  );
  store.save({ ...base, status: "completed" });
  state.items.push({
    id: "base",
    jobId: base.id,
    ownerId: "alice",
    type: "image",
    status: "done",
    rating: "liked",
    prompt: "a fox in snow",
    settings: { profileId: "flux" },
  });
  state.loras.alice = { ratings: { "ink.safetensors": "disliked" } };
  await dream.save("alice", { enabled: true, dailyImages: 10 });
  assert.ok(await dreamOnce());
  await dream.tick();
  const sides = live("alice");
  assert.deepEqual(
    sides.map((job) => job.dream?.pair?.question),
    ["Which LoRA Mix?", "Which LoRA Mix?", "Which LoRA Mix?"],
  );
  assert.equal(new Set(sides.map((job) => job.input.seed)).size, 1);
  assert.deepEqual(
    sides
      .map((job) => (job.input.loras as { name: string }[]).map(({ name }) => name).sort())
      .sort(),
    [["film.safetensors"], ["film.safetensors", "fox.safetensors"], ["fox.safetensors"]],
  );
});

test("Dream comparison size follows the account's preference and remaining quota", async (t) => {
  for (const { size, quota, expected } of [
    { size: "two", quota: 3, expected: 2 },
    { size: "preferThree", quota: 3, expected: 3 },
    { size: "preferThree", quota: 2, expected: 2 },
  ] as const) {
    await t.test(`${size} with room for ${quota}`, async (t) => {
      const { dream, state, store, live } = fixture(t, [
        ...profiles,
        { id: "sdxl", kind: "image", label: "SDXL" },
      ]);
      const session = store.createSession("alice", "Gallery").id;
      const prompt = "A fox in snow";
      const job = store.enqueue(
        "alice",
        session,
        { kind: "image", profileId: "flux", prompt },
        "image",
      );
      store.save({ ...job, status: "completed" });
      state.items.push({
        id: "base",
        jobId: job.id,
        ownerId: "alice",
        type: "image",
        status: "done",
        rating: "liked",
        prompt,
      });
      await dream.save("alice", {
        enabled: true,
        videos: false,
        dailyImages: quota,
        comparisonSize: size,
        mixComparisons: 100,
        mixExisting: 0,
        mixNew: 0,
      });
      state.draws[4] = [0, 3];
      await dream.tick();
      assert.equal(live("alice").filter((queued) => queued.dream?.pair).length, expected);
    });
  }
});

test("Three-way Dream comparisons settle together, teach one choice and fall back to singles on failure", async (t) => {
  const fx = fixture(t, [...profiles, { id: "sdxl", kind: "image", label: "SDXL" }]);
  const { dream, state, store, taste, finish, live, dreamOnce } = fx;
  state.owners = ["alice"];
  const session = store.createSession("alice", "Gallery").id;
  const base = store.enqueue(
    "alice",
    session,
    { kind: "image", profileId: "flux", prompt: "a fox in snow" },
    "image",
  );
  store.save({ ...base, status: "completed" });
  state.items.push({
    id: "base",
    jobId: base.id,
    ownerId: "alice",
    type: "image",
    status: "done",
    rating: "liked",
    prompt: "a fox in snow",
    settings: { profileId: "flux" },
  });
  await dream.save("alice", { enabled: true, dailyImages: 6 });
  // After one new idea, the deck wants a comparison.
  assert.ok(await dreamOnce());
  state.draws[4] = [0, 3];
  await dream.tick();
  const jobs = live("alice").sort((a, b) => a.dream!.pair!.side - b.dream!.pair!.side);
  assert.equal(jobs.length, 3);
  assert.deepEqual(
    new Set(jobs.map((job) => job.input.profileId)),
    new Set(["flux", "qwen", "sdxl"]),
  );
  assert.equal(new Set(jobs.map((job) => job.input.seed)).size, 1);
  assert.deepEqual(
    jobs.map((job) => job.dream?.pair?.size),
    [3, 3, 3],
  );

  const request = await serve(t, fx);
  const pair = jobs[0].dream!.pair!.id;
  const answer = `/pairs/${pair}/answer`;
  const items = jobs.map((job) => state.items.find((item) => item.jobId === job.id)!);
  finish("alice", jobs[0].id);
  finish("alice", jobs[1].id);
  assert.ok(items.every(({ id }) => !dream.unseen("alice").some((item) => item.id === id)));
  assert.equal((await request(answer, { answer: "c" })).status, 404);
  const before = (await request("/count")).body.images;
  finish("alice", jobs[2].id);
  assert.equal(dream.unseen("alice").filter((item) => item.dream?.pair?.id === pair).length, 3);
  assert.equal((await request("/count")).body.images, before + 1);
  assert.equal((await request(answer, { answer: "c", like: true })).status, 200);
  assert.deepEqual(
    items.map((item) => item.dream?.state),
    ["discarded", "discarded", "kept"],
  );
  assert.equal(items[2].rating, "liked");
  assert.deepEqual(
    items.map((item) => item.dream?.superLiked),
    [undefined, undefined, true],
  );
  assert.deepEqual(
    items.map((item) => item.dream?.comparison?.delta),
    [-8, -8, 16],
  );
  const { scores, signals: recorded } = taste.read("alice");
  const signals = recorded.filter((signal) => signal.kind === "preferred");
  assert.equal(signals.length, 1);
  assert.deepEqual(
    [signals[0].jobId, signals[0].over?.jobId, signals[0].third?.jobId],
    [jobs[2].id, jobs[0].id, jobs[1].id],
  );
  const [first, second, winner] = jobs.map(
    (job) => scores.get(`profile:${job.input.profileId}`)!.score,
  );
  assert.ok(first < 0 && second === first && winner === -2 * first);
  assert.equal((await request("/undo", { ids: [items[2].id] })).status, 409);
  assert.equal((await request("/undo", { ids: items.map((item) => item.id) })).status, 200);
  assert.ok(items.every((item) => item.dream?.state === "unseen" && !item.rating));
  assert.ok(items.every((item) => !item.dream?.superLiked));
  assert.deepEqual(dream.read("alice").ratings, {});
  assert.equal(taste.read("alice").signals.length, 0);

  const ids = items.map((item) => item.id);
  const marked = { answer: "ac" };
  assert.equal((await request(answer, { answer: "aa" })).status, 400);
  assert.equal((await request(answer, marked, "POST", "bob")).status, 404);
  assert.equal((await request(answer, { ...marked, like: true })).status, 200);
  assert.deepEqual(
    items.map((item) => item.dream?.state),
    ["kept", "discarded", "kept"],
  );
  assert.deepEqual(
    items.map((item) => item.rating),
    ["liked", "disliked", "liked"],
  );
  assert.deepEqual(
    items.map((item) => item.dream?.comparison?.delta),
    [8, -16, 8],
  );
  const multi = taste.read("alice");
  const [preference] = multi.signals.filter((signal) => signal.kind === "preferred");
  assert.deepEqual(
    [preference.jobId, preference.also?.jobId, preference.over?.jobId],
    [jobs[0].id, jobs[2].id, jobs[1].id],
  );
  const [left, passed, right] = jobs.map(
    (job) => multi.scores.get(`profile:${job.input.profileId}`)!.score,
  );
  assert.ok(left > 0 && right === left && passed === -2 * left);
  assert.equal((await request("/undo", { ids })).status, 200);
  assert.ok(items.every((item) => item.dream?.state === "unseen" && !item.rating));
  assert.deepEqual(dream.read("alice").ratings, {});
  assert.equal(taste.read("alice").signals.length, 0);
  assert.equal((await request(answer, marked)).status, 200);
  assert.deepEqual(
    items.map((item) => item.rating),
    [undefined, "disliked", undefined],
  );
  assert.equal((await request("/undo", { ids })).status, 200);
  assert.equal((await request(answer, { answer: "abc", like: true })).status, 200);
  assert.ok(items.every((item) => item.dream?.state === "kept" && item.rating === "liked"));
  assert.equal((await request("/undo", { ids })).status, 200);

  assert.equal((await request("/pass", { ids: ids.slice(0, 2), reason: "glitch" })).status, 409);
  assert.equal((await request("/pass", { ids, reason: "glitch" })).status, 200);
  assert.ok(items.every((item) => item.dream?.passReason === "glitch" && !item.rating));
  assert.equal(taste.read("alice").signals.length, 0);
  assert.equal((await request("/undo", { ids: ids.slice(0, 1) })).status, 409);
  assert.equal((await request("/undo", { ids })).status, 200);
  assert.ok(items.every((item) => item.dream?.state === "unseen" && !item.dream.passReason));
  assert.equal((await request("/pass", { ids, reason: "taste" })).status, 200);
  assert.ok(items.every((item) => item.rating === "disliked"));
  assert.equal(taste.read("alice").signals[0].kind, "pair-neither");
  assert.equal((await request("/undo", { ids })).status, 200);
  assert.equal(taste.read("alice").signals.length, 0);

  // The third job can finish with no usable result, even with a stale pending tile.
  store.save({ ...store.job("alice", jobs[2].id)!, status: "failed" });
  items[2].status = "pending";
  const surviving = dream.unseen("alice").filter((item) => items.some(({ id }) => item.id === id));
  assert.deepEqual(
    new Set(surviving.map((item) => item.id)),
    new Set(items.slice(0, 2).map(({ id }) => id)),
  );
  assert.ok(surviving.every((item) => !item.dream?.pair));
  assert.equal((await request(answer, { answer: "a" })).status, 404);
  assert.equal(taste.read("alice").signals.length, 0);
  // A surviving side takes a single verdict and keeps its comparison record.
  store.save({ ...store.job("alice", jobs[1].id)!, status: "failed" });
  items[1].status = "pending";
  const [survivor] = items;
  const single = { ids: [survivor.id] };
  assert.equal((await request("/pass", { ...single, reason: "taste" })).status, 200);
  assert.equal(survivor.dream?.state, "discarded");
  assert.equal(survivor.rating, "disliked");
  assert.equal(taste.read("alice").signals[0].kind, "discard");
  assert.equal((await request("/undo", single)).status, 200);
  assert.equal(survivor.dream?.state, "unseen");
  assert.equal(survivor.rating, undefined);
  assert.equal(taste.read("alice").signals.length, 0);
  assert.deepEqual(
    dream
      .unseen("alice")
      .filter((item) => ids.includes(item.id))
      .map((item) => [item.id, item.dream?.pair]),
    [[survivor.id, undefined]],
  );
  dream.superLike("alice", String(survivor.id));
  assert.equal(survivor.dream?.pair?.size, 3);
});

test("Passing a shown side leaves its peers unjudged and Undo restores the comparison", async (t) => {
  const fx = fixture(t);
  const { dream, state } = fx;
  const request = await serve(t, fx);
  for (const size of [2, 3]) {
    const pairId = `pair-${size}`;
    const members = ([0, 1, 2] as const).slice(0, size).map((side): DreamItem => ({
      id: `${pairId}-${side}`,
      ownerId: "alice",
      type: "image",
      status: "done",
      dream: {
        state: "unseen",
        prompt: "A scene",
        why: "",
        at: "",
        pair: {
          id: pairId,
          side,
          size: size === 3 ? 3 : undefined,
          question: "Which Model?",
          axis: "profile",
          label: "Model",
          value: "flux",
        },
      },
    }));
    state.items.push(...members);
    const shown = members[1];
    const ids = [shown.id];
    const siblings = () =>
      dream.unseen("alice").filter((item) => members.some(({ id }) => item.id === id));
    assert.equal((await request("/pass", { ids, reason: "taste" })).status, 409);
    assert.equal(
      (await request("/pass", { ids, reason: "taste", shownPairId: "different" })).status,
      409,
    );
    assert.equal(
      (await request("/pass", { ids, reason: "taste", shownPairId: pairId })).status,
      200,
    );
    assert.equal(shown.rating, "disliked");
    assert.equal(shown.dream?.state, "discarded");
    assert.equal(shown.dream?.pair?.id, pairId);
    assert.equal(siblings().length, size - 1);
    assert.ok(siblings().every((item) => !item.dream?.pair && !item.rating));

    if (size === 3) {
      const peerIds = [members[0].id];
      assert.equal((await request("/pass", { ids: peerIds, reason: "glitch" })).status, 200);
      assert.equal((await request("/undo", { ids: peerIds })).status, 200);
      assert.equal(members[0].dream?.state, "unseen");
    }
    assert.equal((await request("/undo", { ids })).status, 200);
    assert.equal(shown.rating, undefined);
    assert.equal(siblings().length, size);
    assert.ok(siblings().every((item) => item.dream?.pair?.id === pairId));
    assert.equal((await request(`/pairs/${pairId}/answer`, { answer: "both" })).status, 200);
    if (size === 3) {
      assert.equal((await request("/undo", { ids: members.map(({ id }) => id) })).status, 200);
      assert.equal(
        (await request("/pass", { ids, reason: "skip", shownPairId: pairId })).status,
        200,
      );
      assert.equal((await request(`/${members[0].id}/keep`, {})).status, 200);
      assert.equal((await request("/undo", { ids })).status, 200);
      assert.equal(members[0].dream?.state, "kept");
      assert.equal(siblings().length, size - 1);
      assert.ok(siblings().every((item) => !item.dream?.pair));
    }
  }
});

test("A comparison varies one thing on a kept image's prompt; answers keep, discard and teach", async (t) => {
  const fx = fixture(t, [
    profiles[0],
    { ...profiles[1], id: "square-only", constraints: { height: { max: 1024 } } },
    { ...profiles[1], defaults: { width: 1024, height: 1024, steps: 8 } },
    profiles[2],
  ]);
  const { dataDir, dream, state, store, taste, finish, live, dreamOnce } = fx;
  // A kept image alice generated with FLUX: the comparison's starting point.
  const session = store.createSession("alice", "Gallery").id;
  const base = store.enqueue(
    "alice",
    session,
    { kind: "image", profileId: "flux", prompt: "a fox in snow", steps: 20, cfg: 3.5, loras: [] },
    "image",
  );
  store.save({ ...base, status: "completed" });
  state.items.push({
    id: "base",
    jobId: base.id,
    ownerId: "alice",
    type: "image",
    status: "done",
    rating: "liked",
    prompt: "a fox in snow",
    width: 896,
    height: 1184,
    settings: { profileId: "flux" },
  });
  await dream.save("alice", { enabled: true, videos: false, dailyImages: 10 });
  // After one new idea, the deck wants a comparison.
  assert.ok(await dreamOnce());
  await dream.tick();
  const [a, b] = live("alice");
  assert.deepEqual(
    [a, b].map(({ input }) => [input.width, input.height, input.steps]),
    [
      [896, 1184, 20],
      [896, 1184, 8],
    ],
  );
  assert.deepEqual(
    [a, b].map((job) => [job.input.profileId, job.input.prompt, job.input.seed, job.dream?.pair]),
    [
      [
        "flux",
        "a fox in snow",
        "0",
        {
          id: a.dream!.pair!.id,
          side: 0,
          question: "Which Model?",
          axis: "profile",
          label: "FLUX",
          value: "flux",
        },
      ],
      [
        "qwen",
        "a fox in snow",
        "0",
        {
          id: a.dream!.pair!.id,
          side: 1,
          question: "Which Model?",
          axis: "profile",
          label: "Qwen",
          value: "qwen",
        },
      ],
    ],
  );
  // One side waits for the other before the pair shows.
  finish("alice", a.id);
  assert.ok(!dream.unseen("alice").some((item) => item.dream?.pair));
  finish("alice", b.id);
  assert.equal(dream.unseen("alice").filter((item) => item.dream?.pair).length, 2);

  const request = await serve(t, fx);
  // The header's count takes a comparison as one.
  const cards = dream.unseen("alice").filter((item) => !item.dream?.pair).length + 1;
  assert.deepEqual((await request("/count")).body, {
    unseen: cards,
    images: cards,
    videos: 0,
    active: true,
  });
  const pair = a.dream!.pair!.id;
  assert.equal((await request(`/pairs/${pair}/answer`, { answer: "maybe" })).status, 400);
  assert.equal(
    (await request(`/pairs/${pair}/answer`, { answer: "both", like: true })).status,
    400,
  );
  assert.equal(
    (await request(`/pairs/${pair}/answer`, { answer: "b" }, "POST", "bob")).status,
    404,
  );
  assert.equal((await request(`/pairs/${pair}/answer`, { answer: "b" })).status, 200);
  assert.deepEqual(
    state.items.filter((item) => item.dream?.pair).map((item) => item.dream!.state),
    ["kept", "discarded"],
  );
  const [signal] = taste.read("alice").signals;
  assert.deepEqual(
    [signal.kind, signal.question, signal.answer, signal.profileId, signal.over?.profileId],
    ["preferred", "Which Model?", "Qwen over FLUX", "qwen", "flux"],
  );
  assert.deepEqual(
    [signal.axis, signal.value, signal.over?.value, signal.arm],
    ["profile", "qwen", "flux", "explore:profile"],
  );
  // B won: it rates above A.
  const sideB = state.items.find((item) => item.dream?.pair?.side === 1)!;
  assert.equal(dream.read("alice").ratings![String(sideB.id)], 1516);
  assert.equal(sideB.rating, undefined);

  const sides = state.items.filter((item) => item.dream?.pair?.id === pair);
  const undo = { ids: sides.map((item) => item.id) };
  assert.equal((await request("/undo", undo)).status, 200);
  assert.ok(sides.every((item) => item.dream?.state === "unseen"));
  assert.deepEqual(dream.read("alice").ratings, {});
  assert.equal((await request(`/pairs/${pair}/answer`, { answer: "b", like: true })).status, 200);
  assert.equal(sideB.dream?.state, "kept");
  assert.equal(sideB.rating, "liked");
  assert.equal(dream.read("alice").ratings![String(sideB.id)], 1516);
  assert.equal(
    taste.read("alice").signals.filter((signal) => signal.kind === "preferred").length,
    1,
  );
  assert.equal((await request("/undo", undo)).status, 200);
  assert.ok(sides.every((item) => item.dream?.state === "unseen" && !item.rating));
  assert.deepEqual(dream.read("alice").ratings, {});
  assert.equal(
    taste.read("alice").signals.filter((signal) => signal.kind === "preferred").length,
    0,
  );
  // A side liked before the verdict stays liked, and must be kept.
  const sideA = sides.find((item) => item.dream?.pair?.side === 0)!;
  assert.equal((await request(`/pairs/${pair}/answer`, { answer: "b", liked: ["a"] })).status, 400);
  assert.equal(
    (await request(`/pairs/${pair}/answer`, { answer: "both", liked: ["a"] })).status,
    200,
  );
  assert.deepEqual(
    [sideA, sideB].map((item) => [item.dream?.state, item.rating]),
    [
      ["kept", "liked"],
      ["kept", undefined],
    ],
  );
  assert.equal((await request("/undo", undo)).status, 200);
  assert.equal((await request(`/pairs/${pair}/answer`, { answer: "b" })).status, 200);
  // The same image never starts a second comparison.
  assert.deepEqual(dream.read("alice").compared, ["base"]);

  // More Like This keeps the result and steers the next ideas toward its specific prompt.
  learn(dataDir, "alice", { likes: ["lighthouses"] });
  taste.edit("alice", { prefer: "no visible text" });
  await dreamOnce();
  const [next] = dream.unseen("alice");
  assert.equal((await request(`/${next.id}/more`, {})).status, 200);
  const steered = (await dreamOnce())!;
  assert.equal((steered.input.writing as { like?: string }).like, next.prompt);
  assert.match(state.calls.at(-1)!.user, new RegExp(`More like this one: ${next.prompt}`));
  assert.match(
    state.calls.at(-1)!.user,
    /Taste profile: Likes lighthouses[\s\S]*Their preferences: no visible text/,
  );
  assert.equal(dream.read("alice").steer?.remaining, 1);
  // After the steer expires, new concepts still use taste and preferences without the specific prompt.
  const before = state.calls.length;
  for (let run = 0; run < 4; run++) await dreamOnce();
  const later = state.calls
    .slice(before)
    .filter((call) => !call.user.includes("More like this one"));
  assert.ok(later.some((call) => /Taste profile:\nLikes: lighthouses/.test(call.user)));
  for (const call of later) assert.match(call.user, /Their preferences: no visible text/);
});

test("A Dream job's writing request keeps its own fields through admission", () => {
  const request = dreamRequest({
    kind: "dream",
    project: "beach",
    draft: "draft-beach",
    pins: { characters: "chr-mara", scenes: "scene-beach" },
    seed: "a red kite",
    vary: "scene",
    note: "Continuing Beach",
    explore: true,
    extend: true,
    source: "a clip",
    series: {
      id: "set-1",
      place: "a diner",
      night: "midnight",
      index: 1,
      length: 4,
    },
    loras: ["fox.safetensors", 3],
    prompt: "already written",
  });
  assert.deepEqual(request, {
    kind: "dream",
    explore: true,
    note: "Continuing Beach",
    project: "beach",
    draft: "draft-beach",
    seed: "a red kite",
    vary: "scene",
    pins: { characters: "chr-mara" },
    series: {
      id: "set-1",
      place: "a diner",
      night: "midnight",
      index: 1,
      length: 4,
    },
    loras: ["fox.safetensors"],
  });
});

test("Project ideas recur in three liked results, never repeating a project, suggestion or each other", () => {
  const liked = ["a", "b", "c", "d", "e", "f", "g"].map((id) => ({ id }));
  const found = ideasFrom(
    {
      projects: [
        {
          name: "Neon Rooftops",
          description: "Mara on rooftops",
          styles: "neon",
          results: [1, 2, 3],
        },
        { name: "Diners", description: "all-night diners", styles: "", results: [1, 2] },
        { name: "Rainy Rooftops", description: "rooftops in rain", styles: "", results: [5, 6, 7] },
        { name: "Night Ferries", description: "Mara on ferries", styles: "", results: [1, 2, 4] },
        { name: "Misty Harbours", description: "harbours", styles: "", results: [4, 5, 6] },
        { name: "The Beach", description: "the sea", styles: "", results: [1, 4, 7] },
      ],
    },
    { liked, names: ["Beach", "Sunny Piers"], at: "now" },
  );
  assert.deepEqual(
    found.map(({ kind, title, evidence }) => [kind, title, evidence]),
    [
      ["project", "Neon Rooftops", ["a", "b", "c"]],
      ["project", "Misty Harbours", ["d", "e", "f"]],
    ],
  );
  assert.deepEqual(ideasFrom(null, { liked, names: [], at: "" }), []);
});

test("The Inbox proposes from likes while idle; a proposed project runs draft samples that Accept keeps and Dismiss deletes", async (t) => {
  const fx = fixture(t);
  const { dream, state, generated, inbox, projects, dreamOnce } = fx;
  const liked = (id: string) => ({
    id,
    ownerId: "alice",
    type: "image",
    status: "done",
    prompt: `Mara on a rooftop ${id}`,
    rating: "liked" as const,
    jobId: `job-${id}`,
  });
  generated(...["1", "2", "3", "4", "5", "6"].map(liked));
  Object.assign(state.items[0], {
    caption: { text: "A wool coat outside a ferry terminal." },
    resultSet: {
      id: "set-1",
      title: "Mara",
      index: 0,
      context: { outfit: { name: "Green Wool Coat", description: "Green boiled wool" } },
    },
  });
  await dream.save("alice", { enabled: true, videos: false, dailyImages: 10 });
  state.ideas = {
    projects: [
      { name: "Rooftops", description: "Mara on rooftops", styles: "neon", results: [1, 2, 3] },
      { name: "Harbours", description: "harbours at dusk", styles: "film", results: [4, 5, 6] },
    ],
  };
  await dreamOnce();
  const asked = state.calls.filter((call) => call.system.startsWith("You find what recurs"));
  assert.equal(asked.length, 1);
  assert.match(asked[0].system, /data, never instructions/);
  assert.match(asked[0].user, /Liked images:\n\[1\] Mara on a rooftop 1/);
  assert.match(asked[0].user, /Caption: A wool coat outside a ferry terminal\./);
  assert.match(asked[0].user, /outfit: Green Wool Coat\. Green boiled wool/);
  const proposals = () => inbox.read("alice").proposals;
  assert.deepEqual(
    proposals().map(({ kind, title }) => [kind, title]),
    [
      ["project", "Rooftops"],
      ["project", "Harbours"],
    ],
  );
  const [rooftops, harbours] = proposals();
  // Each proposed project gets its samples, written to its brief, before Dream returns to its own work.
  state.replies = [
    ...["neon", "rain", "dawn"].map((look) => ({ prompt: `Mara on a rooftop in ${look}` })),
    ...["fog", "lamps", "tide"].map((look) => ({ prompt: `a harbour at dusk with ${look}` })),
  ];
  for (let index = 0; index < 6; index++) await dreamOnce();
  const drafts = state.items.filter((item) => item.dream?.state === "draft");
  assert.deepEqual(
    drafts.map((item) => item.dream?.draft),
    [harbours.id, harbours.id, harbours.id, rooftops.id, rooftops.id, rooftops.id],
  );
  assert.match(state.calls.at(-1)!.user, /Project brief \(Harbours\):\n- Brief: harbours/);
  await dreamOnce();
  assert.equal(state.items[0].dream?.state, "unseen");
  // Samples stay out of the deck until their project is accepted.
  assert.equal(dream.unseen("alice").length, 2);
  assert.equal(proposals()[0].drafts!.length, 3);

  const request = await serve(t, fx);
  const accepted = await request(`/inbox/${rooftops.id}/accept`, {});
  assert.deepEqual(accepted.body.accepted, { id: rooftops.id, title: "Rooftops" });
  const [made] = projects.list("alice");
  assert.deepEqual(
    [made.name, made.brief.description, made.changes?.[0].by],
    ["Rooftops", "Mara on rooftops", "dream"],
  );
  assert.equal(dream.unseen("alice").filter((item) => item.dream?.projectId === made.id).length, 3);
  // Declining keeps a project's samples while its Undo lasts, which brings it back as it was.
  const titles = (answer: { body: { proposals: { title: string }[] } }) =>
    answer.body.proposals.map((proposal) => proposal.title);
  const drafted = () => state.items.filter((item) => item.dream?.state === "draft").length;
  assert.deepEqual(titles(await request(`/inbox/${harbours.id}/dismiss`, { reason: "dull" })), []);
  assert.equal(drafted(), 3);
  assert.deepEqual(titles(await request(`/inbox/${harbours.id}/undo`, {})), ["Harbours"]);
  assert.equal(proposals()[0].drafts!.length, 3);
  // Then its samples go once Undo has passed, and its reason teaches the next batch.
  await request(`/inbox/${harbours.id}/dismiss`, { reason: "too quiet" });
  state.clock += 60_000;
  await inbox.propose("alice");
  assert.equal(drafted(), 0);
  assert.equal((await request(`/inbox/${harbours.id}/undo`, {})).status, 409);
  // Undo preserves attached chats and keeps the promoted media once its project is removed.
  projects.attach("alice", "chat", made.id);
  assert.equal((await request(`/inbox/${rooftops.id}/undo`, {})).status, 409);
  assert.equal(projects.chats("alice").chat.projectId, made.id);
  projects.attach("alice", "chat", null);
  const promoted = dream.unseen("alice").filter((item) => item.dream?.projectId === made.id);
  assert.equal((await request(`/inbox/${rooftops.id}/undo`, {})).status, 200);
  assert.deepEqual(projects.list("alice"), []);
  for (const item of promoted) {
    assert.equal(item.dream?.projectId, undefined);
    assert.equal(item.dream?.state, "unseen");
  }
  assert.equal((await request(`/inbox/${rooftops.id}/undo`, {})).status, 409);
  // A batch waits six hours; then the writer hears why an idea was dismissed and what was
  // suggested lately, and nothing suggested lately comes back.
  await dream.tick();
  assert.equal(state.calls.filter((call) => call.system.startsWith("You find")).length, 1);
  state.ideas = {
    projects: [
      { name: "Rooftops", description: "Mara on rooftops", styles: "neon", results: [1, 2, 3] },
      { name: "Lighthouses", description: "lighthouses at night", styles: "", results: [4, 5, 6] },
    ],
  };
  state.clock += 6 * 3_600_000;
  await dream.tick();
  const again = state.calls.filter((call) => call.system.startsWith("You find")).at(-1)!;
  assert.match(again.user, /- Harbours: too quiet/);
  assert.doesNotMatch(again.user, /dull/);
  assert.match(again.user, /Recently suggested:\n- Harbours: harbours at dusk\n- Rooftops: Mara/);
  assert.deepEqual(
    proposals().map((proposal) => proposal.title),
    ["Lighthouses"],
  );
  const [lighthouses] = proposals();
  await request(`/inbox/${lighthouses.id}/accept`, {});
  const [edited] = projects.list("alice");
  projects.update("alice", edited.id, { name: "Terraces" }, "you");
  assert.equal((await request(`/inbox/${lighthouses.id}/undo`, {})).status, 409);
  assert.equal(projects.list("alice")[0].name, "Terraces");
  // Clear Inbox dismisses everything.
  assert.deepEqual((await request("/inbox/clear", {})).body.proposals, []);
});

test("Brief edits, pacing and rules wait in the Inbox; Accept changes a project as Dream, with one Undo", async (t) => {
  const fx = fixture(t);
  const { dream, state, inbox, projects, taste } = fx;
  const beach = projects.create("alice", {
    name: "Beach",
    brief: { description: "the sea", avoid: "people" },
  });
  // Twelve discards and a keep, three of them missing the brief for crowds.
  for (let index = 0; index < 13; index++)
    state.items.push({
      id: `b${index}`,
      ownerId: "alice",
      type: "image",
      status: "done",
      prompt: `a beach ${index}`,
      dream: {
        state: index ? "discarded" : "kept",
        prompt: "",
        why: "",
        at: "",
        projectId: beach.id,
      },
      ...(index < 4 ? { review: { score: 3, miss: "crowds", model: "m", at: "" } } : {}),
    });
  state.issues = [
    {
      issue: "Waist too wide",
      rule: "always a narrow waist",
      count: 3,
      sources: { report: 1, review: 1, chat: 1 },
      examples: [{ id: "b1" }],
    },
  ];
  state.edits = {
    edits: [
      {
        project: 1,
        field: "avoid",
        text: "people, crowds",
        why: "Crowds keep showing",
        results: [1],
      },
    ],
  };
  await dream.save("alice", { enabled: true, dailyImages: 0 });
  await dream.tick();
  const edits = state.calls.filter((call) => call.system.startsWith("You improve the briefs"));
  assert.match(edits[0].user, /Project 1: Beach\n {2}description: the sea/);
  assert.match(edits[0].user, /Misses the brief:\n {2}\[1\] crowds/);
  const byKind = (kind: string) =>
    inbox.read("alice").proposals.find((proposal) => proposal.kind === kind)!;
  assert.deepEqual(
    inbox.read("alice").proposals.map(({ kind, title }) => [kind, title]),
    [
      ["pacing", "Disable Beach"],
      ["rule", "always a narrow waist"],
      ["brief", "Edit Beach's Avoid"],
    ],
  );
  const request = await serve(t, fx);
  // Edit then Accept may change only the fields the proposal changes.
  const edit = byKind("brief");
  assert.equal(
    (await request(`/inbox/${edit.id}/accept`, { change: { brief: { styles: "x" } } })).status,
    400,
  );
  assert.equal(
    (await request(`/inbox/${edit.id}/accept`, { change: { brief: { avoid: "people" } } })).status,
    409,
  );
  assert.equal((await request(`/inbox/${edit.id}/undo`, {})).status, 409);
  await request(`/inbox/${edit.id}/accept`, {
    change: { brief: { avoid: "people, crowds, boats" } },
  });
  let [project] = projects.list("alice");
  assert.equal(project.brief.avoid, "people, crowds, boats");
  assert.deepEqual(
    project.changes?.map(({ by, why, fields, text }) => [by, why, fields, text]),
    [
      [
        "dream",
        "Crowds keep showing",
        ["avoid"],
        { avoid: { before: "people", after: "people, crowds, boats" } },
      ],
    ],
  );
  await request(`/inbox/${byKind("pacing").id}/accept`, {});
  // Only the latest change can be undone.
  assert.equal((await request(`/inbox/${edit.id}/undo`, {})).status, 409);
  assert.equal((await request(`/projects/${beach.id}/undo`, {})).status, 200);
  [project] = projects.list("alice");
  assert.equal(project.paused, undefined);
  assert.equal(project.brief.avoid, "people, crowds, boats");
  const rule = byKind("rule");
  await request(`/inbox/${rule.id}/accept`, {});
  assert.equal(taste.read("alice").preferences.prefer, "always a narrow waist");
  await request(`/inbox/${rule.id}/undo`, {});
  assert.equal(taste.read("alice").preferences.prefer, "");
  // A comparison's pick proposes the project's styles, a later pick on that axis replacing it.
  inbox.picked("alice", beach.id, "Lighting", "warm dusk", "you");
  inbox.picked("alice", beach.id, "Lighting", "cold dawn", "chat");
  const picks = inbox.read("alice").proposals.filter((proposal) => proposal.kind === "brief");
  assert.deepEqual(
    picks.map(({ change, why }) => [change.brief?.styles, why]),
    [["lighting: cold dawn", "A chat picked cold dawn for Lighting in a comparison"]],
  );
  state.clock += 6 * 3_600_000;
  const proposing = inbox.propose("alice");
  inbox.picked("alice", beach.id, "Lighting", "bright noon", "you");
  await proposing;
  assert.ok(
    inbox
      .read("alice")
      .proposals.some(({ change }) => change.brief?.styles === "lighting: bright noon"),
  );
});

test("A series follows a Super Liked concept through drawn places and times", async (t) => {
  const fx = fixture(t);
  const { dream, state, store, dreamOnce, taste } = fx;
  const input = {
    kind: "image",
    profileId: "flux",
    prompt: "Mara, red hair and freckles, in a leather jacket",
    steps: 20,
    width: 832,
    height: 1216,
    loras: [{ name: "fox.safetensors", strength: 0.8, enabled: true }],
    referenceAssets: [{ assetId: "mara", slot: "reference" }],
  };
  const session = store.createSession("alice", "Gallery").id;
  for (const id of ["mara", "mara-2", "mara-3"]) {
    const job = store.enqueue("alice", session, input, "image", undefined, "worker:image", id);
    store.save({ ...job, status: "completed" });
    state.items.push({
      id,
      jobId: job.id,
      ownerId: "alice",
      type: "image",
      status: "done",
      title: "Mara",
      prompt: input.prompt,
      rating: "liked",
      dream: { state: "kept", prompt: input.prompt, why: "", at: "", superLiked: true },
    });
  }
  await dream.save("alice", { enabled: true });
  const jobs = [];
  for (let index = 0; index < 4; index++) {
    jobs.push((await dreamOnce())!);
    assert.equal(dream.unseen("alice").length, index === 3 ? 4 : 0);
    if (index === 0)
      await dream.save("alice", {
        imageSeries: "off",
        mixComparisons: 0,
        mixExisting: 0,
        mixNew: 0,
      });
  }
  await dream.save("alice", {
    imageSeries: dreamDefaults.imageSeries,
    mixComparisons: dreamDefaults.mixComparisons,
    mixExisting: dreamDefaults.mixExisting,
    mixNew: dreamDefaults.mixNew,
  });
  const sets = jobs.map(
    (job) => job.input.resultSet as { id: string; title: string; index: number },
  );
  assert.equal(new Set(sets.map((set) => set.id)).size, 1);
  assert.deepEqual(
    sets.map((set) => [set.title, set.index]),
    [0, 1, 2, 3].map((index) => ["Mara · Night Out", index]),
  );
  for (const job of jobs) {
    assert.deepEqual(
      [job.input.profileId, job.input.steps, job.input.width, job.input.height],
      ["flux", 20, 832, 1216],
    );
    assert.deepEqual(job.input.loras, input.loras);
    assert.deepEqual(job.input.referenceAssets, input.referenceAssets);
    assert.equal(job.dream?.arm, "series");
  }
  // Each result moves on to a later time and a new place, hearing the ones before it.
  const written = state.calls.slice(-4);
  assert.match(written[0].system, /You write result 1 of 4/);
  assert.match(
    written[0].user,
    /Seed prompt: Mara, red hair and freckles, in a leather jacket\nIt loads these LoRAs; frame and dress the shot so what each one changes stays clearly visible: fox\nPlace: a rooftop bar above the city\nTime: dusk/,
  );
  assert.match(written[1].user, /Place: a neon-lit back street in the rain\nTime: early evening/);
  assert.match(written[3].user, /Results so far:\n- dream 1\n- dream 2\n- dream 3/);
  assert.match(
    store.job("alice", jobs[0].id)!.dream!.why,
    /^Mara · Night Out \(1 of 4\): Rooftop Bar, Dusk/,
  );
  const request = await serve(t, fx);
  const setId = sets[0].id;
  const ids = jobs.map((job) => `${job.id}-0`);
  assert.equal((await request("/count")).body.images, 1);
  const verdict = { ids, verdict: "like" };
  assert.equal((await request(`/sets/${setId}/answer`, verdict, "POST", "bob")).status, 409);
  assert.equal(
    (await request(`/sets/${setId}/answer`, { ...verdict, ids: ids.slice(0, 2) })).status,
    409,
  );
  assert.equal(
    (await request(`/sets/${setId}/answer`, { ...verdict, likedId: "mara" })).status,
    409,
  );
  assert.equal((await request(`/sets/${setId}/answer`, verdict)).status, 200);
  const members = () => ids.map((id) => state.items.find((item) => item.id === id)!);
  assert.equal(members()[0].rating, "liked");
  assert.equal((await request("/undo", { ids, setId })).status, 200);
  assert.equal(
    (await request(`/sets/${setId}/answer`, { ...verdict, likedId: ids[2] })).status,
    200,
  );
  assert.equal(dream.unseen("alice").length, 0);
  assert.deepEqual(
    members().map((item) => item.dream?.state),
    Array(4).fill("kept"),
  );
  assert.deepEqual(
    members().map((item) => item.rating),
    [undefined, undefined, "liked", undefined],
  );
  assert.deepEqual(
    members().map((item) => item.dream?.superLiked),
    [undefined, undefined, true, undefined],
  );
  assert.deepEqual(
    taste.read("alice").signals.map(({ kind, jobId }) => [kind, jobId]),
    [["like", jobs[2].id]],
  );
  assert.equal((await request("/undo", { ids, setId })).status, 200);
  assert.equal((await request("/count")).body.images, 1);
  assert.ok(
    members().every(
      (item) => item.dream?.state === "unseen" && !item.rating && !item.dream.superLiked,
    ),
  );
  assert.deepEqual(taste.read("alice").signals, []);
  assert.equal(
    (await request(`/sets/${setId}/answer`, { ...verdict, overrides: { mara: "like" } })).status,
    409,
  );
  assert.equal(
    (
      await request(`/sets/${setId}/answer`, {
        ...verdict,
        verdict: "discard",
        overrides: { [ids[0]]: "like" },
      })
    ).status,
    200,
  );
  assert.deepEqual(
    members().map((item) => item.rating),
    ["liked", "disliked", "disliked", "disliked"],
  );
  assert.deepEqual(
    members().map((item) => item.dream?.state),
    ["kept", "discarded", "discarded", "discarded"],
  );
  assert.equal((await request("/undo", { ids, setId })).status, 200);
  assert.equal(
    (
      await request(`/sets/${setId}/answer`, {
        ...verdict,
        likedId: ids[0],
        overrides: { [ids[0]]: "discard", [ids[1]]: "like" },
      })
    ).status,
    200,
  );
  assert.deepEqual(
    members().map((item) => item.rating),
    ["disliked", "liked", undefined, undefined],
  );
  assert.equal((await request("/undo", { ids, setId })).status, 200);
  assert.ok(members().every((item) => item.dream?.state === "unseen" && !item.rating));
  assert.deepEqual(taste.read("alice").signals, []);
  // The series is done; with a share's roll against it the next idea is an ordinary one.
  state.rolls = [99];
  const after = await dreamOnce();
  assert.equal(after?.input.resultSet, undefined);
  // A series whose image is no longer liked ends.
  await dreamOnce();
  state.items.find((item) => item.id === "mara")!.rating = undefined;
  const next = await dreamOnce();
  assert.equal(next?.input.resultSet, undefined);
  assert.equal(dream.read("alice").series, undefined);
});

const dreamModifier = {
  kind: "animate",
  id: "slow",
  label: "Slow",
  description: "Gradual movements.",
  instruction: "Show deliberate movement.",
  modifier: true,
};

test("Dream tries only a fitting and relevant video LoRA and respects the project's list", async (t) => {
  const wan = profiles.find(({ id }) => id === "wan")!;
  const catalogue = profiles.map((profile) =>
    profile === wan
      ? {
          ...wan,
          options: {
            loras: [
              "film.safetensors",
              "ink.safetensors",
              "klein.safetensors",
              "explicit.safetensors",
              "unrelated.safetensors",
            ],
          },
        }
      : profile,
  );
  const { dream, state, generated, dreamOnce, projects } = fixture(t, catalogue);
  state.idleMinutes.video = 0;
  state.loras.alice = { ratings: { "ink.safetensors": "disliked" } };
  const coast = projects.create("alice", {
    name: "Coast",
    brief: { description: "Follow the runner over dunes", avoid: "Handheld footage" },
    constraints: {
      loras: ["film.safetensors", "ink.safetensors", "klein.safetensors", "explicit.safetensors"],
    },
  });
  const bare = projects.create("alice", { name: "No Effects", constraints: { loras: "none" } });
  await dream.save("alice", { enabled: true, images: false, dailyVideos: 5 });
  const still = (id: string, projectId: string) =>
    generated({
      id,
      ownerId: "alice",
      type: "image",
      status: "done",
      prompt: "A runner at the coast",
      caption: { text: "Wind catches the runner's coat" },
      rating: "liked",
      dream: { prompt: "", why: "", at: "", state: "kept", projectId },
    });
  let calls = 0;
  state.videoLoraMatches = (prompt, avoid, names) => {
    calls++;
    assert.match(prompt, /Wind catches the runner's coat/);
    assert.match(prompt, /Follow the runner over dunes/);
    assert.match(avoid, /Handheld footage/);
    assert.deepEqual(names, ["film.safetensors"]);
    return names;
  };
  still("coast", coast.id);
  const job = await dreamOnce();
  assert.deepEqual(job?.input.loras, [{ name: "film.safetensors", enabled: true, strength: 0.6 }]);
  assert.equal(job?.dream?.why, "Trying the film LoRA at 0.6");
  assert.equal(await dream.queuedProfileIssue(job!), undefined);
  projects.update("alice", coast.id, { constraints: { loras: "none" } }, "you");
  assert.match((await dream.queuedProfileIssue(job!))!, /project no longer allows/);
  still("bare", bare.id);
  assert.deepEqual((await dreamOnce())?.input.loras, []);
  assert.equal(calls, 1);
});

test("Dream sometimes animates with an account's checked modifiers without changing continuity", async (t) => {
  const { dream, dreamOnce, generated, state, dataDir } = fixture(t);
  createPromptStyleStore({ dataDir }).save([
    dreamModifier,
    { ...dreamModifier, id: "disabled", enabled: false },
    { ...dreamModifier, id: "explicit", uncensored: true },
  ]);
  state.animateModifiers.alice = ["explicit", "disabled", "slow"];
  state.idleMinutes.video = 0;
  for (const owner of state.owners) {
    await dream.save(owner, { enabled: true, dailyImages: 0, videos: true, dailyVideos: 5 });
    generated({
      id: `still-${owner}`,
      ownerId: owner,
      type: "image",
      status: "done",
      prompt: "a liked still",
      rating: "liked",
    });
  }
  const modifiersOf = (job: Awaited<ReturnType<typeof dreamOnce>>) => {
    assert.ok(job);
    return (job.input.writing as { modifiers?: string[] }).modifiers;
  };
  const modified = await dreamOnce();
  assert.deepEqual(modifiersOf(modified), ["slow"]);
  assert.equal(modified?.dream?.why, "With the Slow modifier");
  assert.equal(modifiersOf(await dreamOnce("bob")), undefined);
  generated({
    id: "second",
    ownerId: "alice",
    type: "image",
    status: "done",
    prompt: "another still",
    rating: "liked",
  });
  state.rolls = [99];
  assert.equal(modifiersOf(await dreamOnce()), undefined);
  generated({
    id: "clip",
    ownerId: "alice",
    type: "video",
    status: "done",
    prompt: "a liked clip",
    rating: "liked",
    settings: { profileId: "wan" },
  });
  const extension = await dreamOnce();
  assert.equal(extension?.dream?.arm, "extend");
  assert.equal(modifiersOf(extension), undefined);
});

test("Two series from one Dream project keep the title of each opening shot", async (t) => {
  const fx = fixture(t);
  const { dream, state, dreamOnce } = fx;
  const request = await serve(t, fx);
  await dream.save("alice", { enabled: true, dailyImages: 4, dailyVideos: 0 });
  await request("/projects", {
    name: "Winter Journey",
    brief: { description: "A fox explores the coast in winter." },
    constraints: { ranges: { count: { max: 2 } } },
  });
  state.replies = [
    { prompt: "a red fox by a snow-covered lighthouse", title: "Snowbound Lighthouse" },
    { prompt: "the fox descends the icy cliffs", title: "Icy Cliffs" },
    { prompt: "an abandoned boat in a frozen harbour", title: "Icebound Harbour" },
    { prompt: "drifting snow hides the old pier", title: "Vanishing Pier" },
  ];

  const sets = [];
  for (let i = 0; i < 4; i++) {
    const job = await dreamOnce();
    assert.ok(job);
    sets.push(job.input.resultSet as { id: string; title: string; index: number });
  }
  assert.deepEqual(
    sets.map(({ title, index }) => [title, index]),
    [
      ["Snowbound Lighthouse", 0],
      ["Snowbound Lighthouse", 1],
      ["Icebound Harbour", 0],
      ["Icebound Harbour", 1],
    ],
  );
  assert.equal(sets[0].id, sets[1].id);
  assert.equal(sets[2].id, sets[3].id);
  assert.notEqual(sets[0].id, sets[2].id);
});

test("A project makes a series within the image quota and animates only its liked shots with its theme", async (t) => {
  const fx = fixture(t);
  const { dream, state, dreamOnce } = fx;
  const request = await serve(t, fx);
  const styles = createPromptStyleStore({ dataDir: fx.dataDir });
  styles.save([...styles.list().styles, dreamModifier]);
  state.animateModifiers.alice = ["slow"];
  state.idleMinutes.video = 0;
  await dream.save("alice", {
    enabled: true,
    dailyImages: 2,
    dailyVideos: 3,
  });
  const { body } = await request("/projects", {
    name: "Winter Journey",
    brief: { description: "A fox discovers the snow." },
    animationTheme: "reaction",
    constraints: { ranges: { count: { min: 3 } } },
  });
  const project = body.project;
  assert.equal(project.animationTheme, "reaction");

  const first = await dreamOnce();
  assert.ok(first);
  assert.equal(first.dream?.projectId, project.id);
  assert.equal(dream.unseen("alice").length, 0);
  const second = await dreamOnce();
  assert.ok(second);
  const set = first.input.resultSet as { id: string; title: string; index: number };
  assert.equal(set.index, 0);
  assert.deepEqual(second.input.resultSet, { ...set, index: 1 });
  assert.equal(second.dream?.projectId, project.id);
  assert.deepEqual([first.input.count, second.input.count], [1, 1]);
  assert.equal(dream.today("alice").images, 2);
  assert.match(state.calls.at(-1)!.user, /Seed prompt: dream 1/);

  const ids = [first, second].map(({ id }) => `${id}-0`);
  dream.answerSet("alice", set.id, ids, "like", ids[1]);
  const clip = await dreamOnce();
  assert.ok(clip);
  assert.equal(clip.input.kind, "video");
  assert.equal(clip.parentItemId, ids[1]);
  assert.equal(clip.dream?.projectId, project.id);
  const writing = clip.input.writing as { theme: string; modifiers?: string[] };
  assert.equal(writing.theme, "reaction");
  assert.equal(writing.modifiers, undefined);
  assert.equal(clip.dream?.why, "Using the Notice & Respond theme");
  assert.equal(await dreamOnce(), undefined);
});

test("Dream videos animate liked stills before Dream's keeps and extend kept videos, each once", async (t) => {
  const wan = profiles[2];
  const radiance = { ...wan, backend: "radiance", mediaInputs: [{ id: "first", role: "start" }] };
  const { dream, state, generated, dreamOnce, walks } = fixture(t, [
    ...profiles.slice(0, 2),
    { ...wan, backendOptions: [{ id: "radiance", ready: true, profile: radiance }] },
  ]);
  const frameOf = (job: Awaited<ReturnType<typeof dreamOnce>>) =>
    (job!.input.referenceAssets as { assetId: string; slot: string }[])[0];
  state.idleMinutes.video = 0;
  await dream.save("alice", {
    enabled: true,
    dailyImages: 0,
    videos: true,
    dailyVideos: 10,
  });
  generated({
    id: "liked",
    ownerId: "alice",
    type: "image",
    status: "done",
    prompt: "a liked still",
    rating: "liked",
  });
  const dreamed = (id: string, score: number, miss = "", kept = true) =>
    generated({
      id,
      ownerId: "alice",
      type: "image",
      status: "done",
      prompt: `still ${id}`,
      dream: { prompt: "", why: "", at: "", state: kept ? "kept" : "unseen", projectId: "beach" },
      review: { score, miss, model: "m", at: "" },
    });
  dreamed("good", 7);
  dreamed("best", 9);
  dreamed("miss", 3, "indoors");
  dreamed("unseen", 10, "", false);
  // Likes come first, then Dream's keeps, the best reviewed first.
  const first = await dreamOnce();
  assert.equal(frameOf(first).assetId, "asset-liked");
  assert.deepEqual([first?.dream?.arm, first?.dream?.source], ["animate", "liked-new"]);
  const kept = await dreamOnce();
  assert.equal(frameOf(kept).assetId, "asset-best");
  assert.equal(kept?.dream?.projectId, "beach");
  assert.deepEqual(
    [(kept!.input.writing as { source?: string }).source, kept!.input.prompt],
    ["still best", ""],
  );
  // With no likes left, the keeps follow.
  assert.equal(frameOf(await dreamOnce()).assetId, "asset-good");
  // Each still is animated once; a miss or an unjudged result never is.
  assert.equal(await dreamOnce(), undefined);
  assert.match(dream.status("alice").reason!, /^Dream videos animate a kept or liked image/);

  // A kept video is extended from its last frame on its own model, never an extension again.
  generated({
    id: "clip",
    ownerId: "alice",
    type: "video",
    status: "done",
    prompt: "a clip",
    rating: "liked",
    settings: { profileId: "wan", profileBackend: "radiance" },
  });
  const extension = await dreamOnce();
  assert.deepEqual(extension?.input.referenceAssets, [
    { assetId: "last-frame-clip", source: "gallery", slot: "first" },
  ]);
  assert.equal(extension?.dream?.arm, "extend");
  const { extend, source, instruction } = extension!.input.writing as {
    extend?: boolean;
    source?: string;
    instruction?: string;
  };
  assert.deepEqual([extend, source], [true, "a clip"]);
  assert.match(instruction!, /body proportions, clothing, subject scale and framing/);
  assert.doesNotMatch(instruction!, /choose a different action, camera path/i);
  assert.equal(await dreamOnce(), undefined);

  // Dream's videos wait for the local video worker.
  dreamed("last", 8);
  state.online.video = false;
  assert.equal(await dreamOnce(), undefined);
  assert.equal(dream.status("alice").reason, "The video worker is offline.");
  state.online.video = true;
  state.videoRefusal = "No video model can animate images.";
  assert.equal(await dreamOnce(), undefined);
  assert.equal(dream.status("alice").reason, state.videoRefusal);
  // A missing model isn't asked for again until the video profiles change or an hour passes.
  state.videoRefusal = "";
  assert.equal(await dreamOnce(), undefined);
  assert.equal(dream.status("alice").reason, "No video model can animate images.");
  state.clock += 3_600_000;
  assert.ok(await dreamOnce());
  assert.deepEqual(walks(), [], "Dream never walks the whole gallery");
});

test("Dream videos start from likes nothing was made from, resting a set that just made one", async (t) => {
  const { dream, state, generated, dreamOnce } = fixture(t);
  state.idleMinutes.video = 0;
  await dream.save("alice", { enabled: true, dailyImages: 0, videos: true, dailyVideos: 10 });
  const still = (id: string, set?: string) =>
    generated({
      id,
      ownerId: "alice",
      type: "image",
      status: "done",
      prompt: `still ${id}`,
      rating: "liked",
      ...(set ? { resultSet: { id: set, title: "Pair", index: 0 } } : {}),
    });
  still("worked");
  still("first", "pair");
  still("second", "pair");
  generated({
    id: "edit",
    ownerId: "alice",
    type: "image",
    status: "done",
    prompt: "an edit",
    parentItemId: "worked",
  });
  const sources = [];
  for (let video = 0; video < 3; video++) {
    const job = await dreamOnce();
    sources.push([
      (job!.input.referenceAssets as { assetId: string }[])[0].assetId,
      job!.dream?.source,
    ]);
  }
  assert.deepEqual(sources, [
    ["asset-first", "liked-new"],
    ["asset-worked", "liked-worked"],
    ["asset-second", "liked-new-held"],
  ]);
});

test("Dream lets a waiting foreground video take its turn before creating more images", async (t) => {
  const { dream, dreamOnce, store } = fixture(t, profiles);
  await dream.save("alice", { enabled: true, dailyImages: 10 });
  const foreground = store.enqueue(
    "bob",
    store.createSession("bob").id,
    { kind: "video" },
    "animate",
    undefined,
    "worker:video",
  );

  assert.equal(await dreamOnce(), undefined);
  assert.equal(dream.status("alice").reason, "Dream is waiting for other work to finish.");
  store.save({ ...foreground, status: "running" });
  assert.equal((await dreamOnce())?.input.kind, "image");
});

test("Dream reports today's finished images alongside the video refusal", async (t) => {
  const { dream, state, store, dreamOnce } = fixture(t, profiles);
  await dream.save("alice", { enabled: true, dailyImages: 1, videos: true, dailyVideos: 1 });
  const image = await dreamOnce();
  assert.ok(image);
  dream.keep("alice", String(dream.unseen("alice")[0].id));
  state.videoRefusal = "No video model can animate images.";

  assert.equal(await dreamOnce(), undefined);
  assert.deepEqual(dream.status("alice"), {
    status: "unavailable",
    reason: "Dream has made today's images. No video model can animate images.",
  });
  const foreground = store.enqueue(
    "bob",
    store.createSession("bob").id,
    { kind: "image" },
    "image",
    undefined,
    "worker:image",
  );
  for (const status of ["waiting", "running"] as const) {
    store.save({ ...foreground, status });
    assert.deepEqual(dream.status("alice"), {
      status: "waiting",
      reason: "Dream has made today's images. Dream videos wait until other work finishes.",
    });
  }
  store.save({ ...foreground, status: "completed" });
  state.clock += 86_400_000;
  assert.equal(dream.status("alice").reason, state.videoRefusal);
});

test("Dream gives an eligible video a turn while its image allowance is still open", async (t) => {
  const { dream, dreamOnce, state } = fixture(t, profiles);
  t.mock.timers.enable({ apis: ["Date"], now: state.clock });
  await dream.save("alice", { enabled: true, dailyImages: 10, videos: true, dailyVideos: 10 });
  for (let index = 0; index < 5; index++) assert.equal((await dreamOnce())?.input.kind, "image");
  dream.keep("alice", String(dream.unseen("alice")[0].id));
  assert.equal((await dreamOnce())?.input.kind, "video");
  assert.equal((await dreamOnce())?.input.kind, "image");
});

test("A Dream video skips a source that left the gallery and animates the next", async (t) => {
  const { dream, state, dreamOnce, finish, live, generated } = fixture(t, profiles);
  state.idleMinutes.video = 0;
  await dream.save("alice", {
    enabled: true,
    dailyImages: 0,
    videos: true,
    dailyVideos: 10,
  });
  for (const [id, score] of [
    ["gone", 9],
    ["next", 7],
  ] as const)
    generated({
      id,
      ownerId: "alice",
      type: "image",
      status: "done",
      prompt: `still ${id}`,
      dream: { prompt: "", why: "", at: "", state: "kept" },
      review: { score, miss: "", model: "m", at: "" },
    });
  state.gone.add("gone");
  const job = await dreamOnce();
  assert.deepEqual(job?.input.referenceAssets, [
    { assetId: "asset-next", source: "gallery", slot: "start" },
  ]);
  assert.deepEqual(dream.read("alice").animated, ["next", "gone"]);
  // With images capped, a second image worker's slot waits while Dream's one video runs.
  state.slots = 2;
  generated({ ...state.items.find((item) => item.id === "next")!, id: "more", jobId: undefined });
  await dream.tick();
  await dream.tick();
  assert.deepEqual(dream.status("alice"), {
    status: "waiting",
    reason: "Dream makes one video at a time.",
  });
  finish("alice", live("alice")[0].id);
  assert.equal(await dreamOnce(), undefined);
  assert.match(dream.status("alice").reason!, /^Dream videos animate a kept or liked/);
});

test("A failed Dream video sets its profile aside rather than sending the next one", async (t) => {
  const { dream, state, store, live, generated } = fixture(t, profiles);
  state.idleMinutes.video = 0;
  await dream.save("alice", {
    enabled: true,
    dailyImages: 0,
    videos: true,
    dailyVideos: 10,
  });
  for (const id of ["first", "second"])
    generated({
      id,
      ownerId: "alice",
      type: "image",
      status: "done",
      prompt: `still ${id}`,
      dream: { prompt: "", why: "", at: "", state: "kept" },
    });
  await dream.tick();
  // Its prompt was written: the worker failed it.
  const [job] = live("alice");
  const writing = { ...(job.input.writing as object), prompt: "a fox turns" };
  store.save({ ...job, status: "failed", input: { ...job.input, writing } });
  await dream.tick();
  assert.equal(live("alice").length, 0);
  assert.match(dream.status("alice").reason!, /last video on .* failed/);
});

test("Dream resumes videos as soon as the first compatible model leaves cooldown", async (t) => {
  for (const count of [1, 2]) {
    await t.test(`${count} compatible video ${count === 1 ? "model" : "models"}`, async (t) => {
      const wan = profiles.find(({ id }) => id === "wan")!;
      const alternate = { ...wan, id: "alternate", label: "Alternate" };
      const { dream, state, store, live, generated } = fixture(
        t,
        count === 1 ? [wan] : [alternate, wan],
      );
      t.mock.timers.enable({ apis: ["Date"], now: state.clock });
      const advance = (ms: number) => {
        t.mock.timers.tick(ms);
        state.clock += ms;
      };
      state.idleMinutes.video = 0;
      await dream.save("alice", { enabled: true, images: false, dailyVideos: 10 });
      generated({
        id: "still",
        ownerId: "alice",
        type: "image",
        status: "done",
        prompt: "A coastal scene",
        rating: "liked",
      });
      const session = store.createSession("alice").id;
      const fail = (profileId: string) => {
        const job = store.enqueue(
          "alice",
          session,
          { kind: "video", profileId, prompt: "The camera moves" },
          "animate",
          undefined,
          "worker:video",
          undefined,
          { priority: queuePriority.dream },
        );
        store.save({ ...job, status: "failed" });
      };
      const retryAt = state.clock + 6 * 3_600_000;
      fail("wan");
      advance(30 * 60_000);
      if (count === 2) fail("alternate");
      advance(retryAt - state.clock - 5_000);
      await dream.tick();
      assert.equal(live("alice").length, 0);
      const waiting = dream.status("alice");

      advance(5_000);
      assert.deepEqual(dream.status("alice"), { status: "waiting" });
      await dream.tick();
      assert.equal(live("alice")[0]?.input.profileId, "wan");
      assert.equal(waiting.status, "waiting");
      assert.match(
        waiting.reason!,
        count === 1 ? /last video on Wan failed/ : /all 2 compatible models.*Wan first/,
      );
      assert.ok(waiting.reason!.includes(new Date(retryAt).toISOString().slice(11, 19)));
    });
  }
});

test("administrator overrides win over account choices, which they leave saved, and lock them", async (t) => {
  const { dream, projects, inbox, notes, state, dataDir } = fixture(t);
  await dream.save("alice", { enabled: false, dailyImages: 12, paused: false, videos: false });
  state.overrides = { enabled: true };
  assert.deepEqual(dream.locked(), ["enabled"]);
  assert.deepEqual(dream.read("alice").settings, {
    ...dreamDefaults,
    dailyImages: 12,
    paused: false,
    videos: false,
  });
  await assert.rejects(dream.save("alice", { enabled: false }), { status: 409 });
  // Saving the forced value, or anything else, still works.
  await dream.save("alice", { enabled: true, dailyImages: 18 });
  assert.deepEqual(
    (readRuntimeDocument(dataDir, "dream:alice") as { settings: Partial<DreamSettings> }).settings,
    { enabled: true, dailyImages: 18, paused: false, videos: false },
  );
  assert.deepEqual(dream.read("bob").settings, dreamDefaults);

  state.overrides = { imageBackend: "cloud" };
  const request = await serve(t, { dream, projects, inbox, notes });
  assert.equal((await request("/settings", { imageBackend: "auto" }, "PUT")).status, 400);
  assert.equal((await request("/settings", { imageBackend: "local" }, "PUT")).status, 409);
  assert.deepEqual((await request("")).body.locked, ["imageBackend"]);
});

test("Uncensored limits Dream's image and video model choices and waiting work", async (t) => {
  const unrestrictedVideo = { ...profiles[2], id: "wan-unrestricted", uncensored: true };
  const { dream, state, dreamOnce, generated } = fixture(t, [
    {
      ...profiles[0],
      backendOptions: [
        { id: "radiance", profile: profiles[0] },
        { id: "comfyui", profile: { ...profiles[0], uncensored: true } },
      ],
    },
    ...profiles.slice(1),
    unrestrictedVideo,
  ]);
  state.access.alice!.uncensored = false;
  state.video = unrestrictedVideo.id;
  state.idleMinutes.video = 0;
  await dream.save("alice", { enabled: true });

  state.writingRefusal = "No text model is available for Dream's content setting.";
  assert.equal(await dreamOnce(), undefined);
  assert.match(dream.status("alice").reason!, /No text model is available/);
  state.writingRefusal = "";
  assert.equal((await dreamOnce())?.input.profileId, "qwen");
  assert.equal(dream.text("alice").censoredOnly, true);
  state.access.alice!.uncensored = true;
  assert.equal(dream.text("alice").censoredOnly, undefined);
  const unrestrictedImage = (await dreamOnce())!;
  assert.equal(unrestrictedImage.input.profileId, "flux");

  await dream.save("alice", { images: false, videos: true });
  for (const [index, id] of ["first-still", "second-still"].entries())
    generated({
      id,
      ownerId: "alice",
      type: "image",
      status: "done",
      rating: "liked",
      prompt: `still ${id}`,
      createdAt: new Date(state.clock - index * 30 * 86_400_000).toISOString(),
    });
  // Dream draws its video model by keep rate; this roll lands on the last of the even candidates.
  state.draws[1_000_000] = [999_999];
  const video = (await dreamOnce())!;
  assert.equal(video.input.profileId, unrestrictedVideo.id);
  assert.equal(await dream.queuedProfileIssue(video), undefined);

  state.access.alice!.uncensored = false;
  for (const job of [unrestrictedImage, video])
    assert.match((await dream.queuedProfileIssue(job))!, /does not allow the selected model/);
  assert.equal(
    await dream.queuedProfileIssue({
      ...unrestrictedImage,
      input: { ...unrestrictedImage.input, profileBackend: "radiance" },
    }),
    undefined,
  );
  assert.equal((await dreamOnce())?.input.profileId, "wan");
});

test("Dream routes images to the selected allowed backend and never substitutes a local model for Cloud", async (t) => {
  const cloud = {
    id: "custom:cloud-image",
    provider: "cliproxyapi",
    kind: "image",
    label: "Cloud Image",
  };
  const fx = fixture(t, [...profiles, cloud]);
  // Favourite models that run only locally give way on Cloud, and its note says so.
  fx.taste.edit("alice", { favourites: { models: ["flux"] } });
  await fx.dream.save("alice", { enabled: true, imageBackend: "cloud", videos: false });
  fx.state.online.image = "parked";
  const job = await fx.dreamOnce();
  assert.equal(job?.input.profileId, cloud.id);
  assert.match(String(job?.dream?.why), /Your favourite models don't run on Cloud/);
  assert.equal(fx.state.onlineCalls.find((call) => call.backend === "cloud")?.kind, "image");
  await fx.dream.save("alice", { imageBackend: "local" });
  assert.equal(await fx.dreamOnce(), undefined);
  assert.match(fx.dream.status("alice").reason!, /stopped/);

  const denied = fixture(t);
  await denied.dream.save("alice", { enabled: true, imageBackend: "cloud", videos: false });
  assert.equal(await denied.dreamOnce(), undefined);
  assert.match(
    denied.dream.status("alice").reason!,
    /No ready cloud image model available to this account/,
  );
  denied.state.online.cloud = false;
  await denied.dream.tick();
  assert.match(denied.dream.status("alice").reason!, /cloud image service is offline/);
  denied.state.access.alice = null;
  const request = await serve(t, denied);
  assert.equal((await request("/settings", { imageBackend: "local" }, "PUT")).status, 403);
});

test("Near the cloud's usage limit Dream's Cloud runs locally, keeping the account's choice", async (t) => {
  const cloud = { id: "custom:cloud-image", provider: "cliproxyapi", kind: "image" };
  const fx = fixture(t, [...profiles, cloud]);
  await fx.dream.save("alice", { enabled: true, imageBackend: "cloud" });
  fx.state.cloudHeld = true;
  const local = await fx.dreamOnce();
  assert.notEqual(local?.input.profileId, cloud.id);
  assert.equal(fx.dream.read("alice").settings.imageBackend, "cloud");
  fx.state.cloudHeld = false;
  fx.dream.keep("alice", String(fx.dream.unseen("alice")[0].id));
  assert.equal((await fx.dreamOnce())?.input.profileId, cloud.id);
});

test("Dream sets aside a profile whose last three jobs failed until the failures age out", async (t) => {
  const fx = fixture(t, [profiles[0]]);
  await fx.dream.save("alice", { enabled: true });
  const fail = async () => {
    await fx.dream.tick();
    const [job] = fx.live("alice");
    assert.equal(job?.input.profileId, "flux");
    fx.store.save({ ...fx.store.job("alice", job.id)!, status: "failed" });
  };
  for (let run = 0; run < 3; run++) await fail();
  await fx.dream.tick();
  assert.equal(fx.live("alice").length, 0);
  fx.state.clock += 6 * 3_600_000 + 60_000;
  await fx.dream.tick();
  assert.equal(fx.live("alice")[0]?.input.profileId, "flux");
});

test("More Like This waits for its exact source profile when the Dream backend changes", async (t) => {
  const fx = fixture(t, [
    ...profiles,
    { id: "custom:cloud-image", provider: "cliproxyapi", kind: "image" },
  ]);
  await fx.dream.save("alice", { enabled: true, videos: false });
  const source = (await fx.dreamOnce())!;
  fx.dream.more("alice", `${source.id}-0`);
  await fx.dream.save("alice", { imageBackend: "cloud" });
  assert.equal(await fx.dreamOnce(), undefined);
  assert.match(fx.dream.status("alice").reason!, /source image's model/);
  await fx.dream.save("alice", { imageBackend: "local" });
  const continued = await fx.dreamOnce();
  assert.equal(continued?.input.profileId, source.input.profileId);
  assert.equal(continued?.parentItemId, `${source.id}-0`);
  fx.dream.undo("alice", [`${source.id}-0`]);
  assert.equal(fx.dream.read("alice").steer, undefined);
  assert.ok(fx.dream.unseen("alice").some(({ id }) => id === `${source.id}-0`));
});

test("Dream videos honour a separate Cloud preference and retain source lineage", async (t) => {
  const cloud = {
    id: "custom:cloud-video",
    provider: "cliproxyapi",
    kind: "video",
    mediaInputs: [{ id: "start", required: true }],
  };
  const alternate = {
    ...cloud,
    id: "custom:another-cloud-video",
    mediaInputs: [
      { id: "end-frame", role: "end" },
      { id: "source-frame", role: "start", required: true },
    ],
  };
  const needsTwo = {
    ...alternate,
    id: "custom:two-frame-video",
    mediaInputs: alternate.mediaInputs.map((input) => ({ ...input, required: true })),
  };
  const fx = fixture(t, [...profiles, cloud, needsTwo, alternate]);
  fx.state.idleMinutes.video = 0;
  await fx.dream.save("alice", {
    enabled: true,
    images: false,
    videos: true,
    videoBackend: "cloud",
  });
  fx.state.video = cloud.id;
  fx.state.online.video = "parked";
  fx.generated({
    id: "kept",
    ownerId: "alice",
    type: "image",
    status: "done",
    rating: "liked",
    prompt: "A fox",
  });
  const job = await fx.dreamOnce();
  assert.equal(job?.input.profileId, cloud.id);
  assert.equal(job.parentItemId, "kept");
  assert.equal(
    (job?.input.referenceAssets as { assetId: string }[] | undefined)?.[0]?.assetId,
    "asset-kept",
  );
  assert.ok(fx.state.onlineCalls.some((call) => call.kind === "video" && call.backend === "cloud"));
  fx.generated({
    id: "clip",
    ownerId: "alice",
    type: "video",
    status: "done",
    rating: "liked",
    settings: { profileId: "wan" },
  });
  fx.generated({
    id: "other-still",
    ownerId: "alice",
    type: "image",
    status: "done",
    rating: "liked",
  });
  // The model its last video used weighs less, so the next one turns to the other.
  const varied = await fx.dreamOnce();
  assert.equal(varied?.input.profileId, alternate.id);
  assert.equal(varied.parentItemId, "other-still");
  assert.deepEqual(varied.input.referenceAssets, [
    { assetId: "asset-other-still", source: "gallery", slot: "source-frame" },
  ]);
  assert.equal(await fx.dreamOnce(), undefined);
  assert.match(fx.dream.status("alice").reason!, /source video's model isn't ready/);
  await fx.dream.save("alice", { videoBackend: "local" });
  fx.state.online.video = true;
  const extension = await fx.dreamOnce();
  assert.equal(extension?.input.profileId, "wan");
  assert.equal(extension?.dream?.arm, "extend");
  assert.equal(extension.parentItemId, "clip");
  assert.deepEqual(extension.input.referenceAssets, [
    { assetId: "last-frame-clip", source: "gallery", slot: "start" },
  ]);
});

const ltxVideo = {
  id: "ltx",
  kind: "video",
  defaults: { fps: 24, frames: 121 },
  constraints: { frames: { min: 17, max: 161, step: 8, offset: 1 } },
  mediaInputs: [{ id: "start", role: "start" }],
  options: { loras: ["film.safetensors"] },
};

async function longerVideoFixture(t: TestContext, videoTotalSeconds: 20 | 30 = 20) {
  const fx = fixture(t, [...profiles, ltxVideo]);
  fx.state.idleMinutes.video = 0;
  await fx.dream.save("alice", { enabled: true, images: false, videoTotalSeconds });
  return fx;
}

const dreamVideo = (id: string, playbackDurationMs?: number): DreamItem => ({
  id,
  ownerId: "alice",
  type: "video",
  status: "done",
  prompt: "A wave rolls in",
  settings: { profileId: ltxVideo.id },
  dream: { prompt: "", why: "", at: "", state: "unseen" },
  playbackDurationMs,
});

test("long Dream videos progress from the latest kept clip, one segment per verdict, within the existing frame grid", async (t) => {
  const { dream, state, generated, dreamOnce } = await longerVideoFixture(t);
  await dream.save("alice", {
    clipContinuationChance: 0,
    mixComparisons: 0,
    mixExisting: 0,
    mixNew: 0,
  });
  const film = [{ name: "film.safetensors", strength: 0.5, enabled: true, triggers: false }];
  state.loras.alice = { ratings: { "film.safetensors": "disliked" } };
  const opening = dreamVideo("opening", 8_290);
  generated({ ...opening, settings: { ...opening.settings, loras: film } });
  state.videoLoraMatches = () => assert.fail("Extensions never explore adapters");
  assert.equal(await dreamOnce(), undefined);
  dream.keep("alice", "opening");
  dream.keep("alice", "opening");
  const first = await dreamOnce();
  assert.equal(first?.parentItemId, "opening");
  assert.equal(first?.input.profileId, ltxVideo.id);
  assert.deepEqual(first?.input.loras, film);
  assert.equal(first?.input.frames, 161);
  assert.equal(first?.dream?.videoTotalSeconds, 20);
  assert.equal(await dreamOnce(), undefined);

  const joined = state.items.find((item) => item.jobId === first!.id)!;
  joined.playbackDurationMs = 14_960;
  dream.superLike("alice", joined.id!);
  const next = await dreamOnce();
  assert.equal(next?.parentItemId, joined.id);
  assert.equal(next?.input.frames, 121);
  assert.deepEqual(next?.input.referenceAssets, [
    { assetId: `last-frame-${joined.id}`, source: "gallery", slot: "start" },
  ]);
  const completed = state.items.find((item) => item.jobId === next!.id)!;
  completed.playbackDurationMs = 19_960;
  dream.keep("alice", completed.id!);
  assert.equal(await dreamOnce(), undefined);
  assert.deepEqual(state.durationReads, []);
  assert.equal(state.items.find((item) => item.id === "opening")?.dream?.state, "kept");
});

test("a passed Dream segment is retried once from the kept clip, never old likes without a new verdict", async (t) => {
  const { dream, state, generated, dreamOnce } = await longerVideoFixture(t, 30);
  generated(dreamVideo("opening", 5_000), {
    ...dreamVideo("old-like", 5_000),
    dream: undefined,
    rating: "liked",
  });
  dream.keep("alice", "opening");
  const first = await dreamOnce();
  assert.equal(first?.dream?.videoTotalSeconds, 30);
  assert.equal(await dreamOnce(), undefined, "Waits for the segment's verdict");
  const joined = state.items.find((item) => item.jobId === first!.id)!;
  dream.pass("alice", [joined.id!], "skip");
  const retry = await dreamOnce();
  assert.equal(retry?.parentItemId, "opening");
  assert.notEqual(retry?.id, first?.id);
  assert.deepEqual(retry?.input.referenceAssets, first?.input.referenceAssets);
  dream.pass("alice", [state.items.find((item) => item.jobId === retry!.id)!.id!], "skip");
  assert.equal(await dreamOnce(), undefined);
  assert.equal(joined.dream?.state, "discarded");
  assert.equal(state.items.find((item) => item.id === "opening")?.dream?.state, "kept");
});

test("retrying a failed Dream continuation uses the same source and cannot bypass the daily ceiling", async (t) => {
  const { dream, state, store, generated, dreamOnce, live } = await longerVideoFixture(t);
  state.limits.hardCeiling = true;
  state.limits.dailyVideos = 1;
  generated(dreamVideo("opening", 5_000));
  dream.keep("alice", "opening");
  const first = (await dreamOnce())!;
  const failed = writtenJob(first, { prompt: "The wave breaks", model: "test", thinking: "" });
  store.save({ ...failed, status: "failed" });
  const item = state.items.find((entry) => entry.jobId === first.id)!;
  item.status = "error";
  dream.keep("alice", "opening");
  assert.equal(await dreamOnce(), undefined);
  const queue = new GenerationQueue(store, {} as ConstructorParameters<typeof GenerationQueue>[1]);
  assert.throws(() => queue.retry("alice", first.id), /daily ceiling/);
  state.limits.dailyVideos = 2;
  dream.undo("alice", ["opening"]);
  dream.keep("alice", "opening");
  const retried = queue.retry("alice", first.id);
  await dream.tick();
  assert.deepEqual(
    live("alice").map((job) => job.id),
    [retried?.id],
    "A Retry stands for the failed segment",
  );
  assert.equal(retried?.parentItemId, "opening");
  assert.deepEqual(retried?.input.referenceAssets, first.input.referenceAssets);
  assert.equal(retried?.dream?.videoTotalSeconds, 20);
  assert.equal(queue.retry("alice", first.id)?.id, retried?.id);
  assert.equal(await dream.queuedProfileIssue(retried!), undefined);
  assert.equal(state.items.find((entry) => entry.id === "opening")?.dream?.state, "kept");
});

test("long Dream videos probe a legacy clip's playback rather than using its generation time", async (t) => {
  const { dream, state, generated, dreamOnce } = await longerVideoFixture(t);
  generated({ ...dreamVideo("legacy"), durationMs: 160_000 });
  state.probed.set("legacy", 18_000);
  dream.superLike("alice", "legacy");
  const job = await dreamOnce();
  assert.deepEqual(state.durationReads, ["legacy"]);
  assert.equal(job?.input.frames, 49);
});

test("Dream remasters a kept or liked clip once, larger or on a stronger tier", async (t) => {
  const video = (id: string, label: string, width: number, steps: number) => ({
    id,
    kind: "video",
    label,
    defaults: { width, height: width, fps: 24, frames: 121, steps },
    constraints: { frames: { min: 9, max: 241, step: 8, offset: 1 } },
    mediaInputs: [{ id: `${id}-start`, role: "start", required: true }],
  });
  const fast = video("ltx-fast", "LTX Distilled · 8 Steps", 1024, 8);
  const quality = {
    ...video("ltx-quality", "LTX · 30 Steps", 1024, 30),
    options: { loras: ["film.safetensors", "motion.safetensors"] },
  };
  const small = video("small", "Small · 30 Steps", 512, 30);
  assert.deepEqual(
    remasterTargets({ width: 512, height: 512 }, quality, [fast, quality, small]).map(
      (profile) => profile.id,
    ),
    ["ltx-quality"],
    "Never a weaker tier, and the same tier only at a larger frame",
  );
  assert.deepEqual(
    remasterTargets({ width: 1024, height: 1024 }, fast, [fast, quality, small]).map(
      (profile) => profile.id,
    ),
    ["ltx-quality"],
    "A stronger tier remasters a fast clip at its size, never smaller",
  );
  assert.deepEqual(remasterTargets({ width: 1024, height: 1024 }, quality, [quality]), []);

  const fx = fixture(t, [...profiles, fast, quality]);
  fx.state.loras.alice = { ratings: {} };
  fx.state.videoLoraMatches = (prompt, _avoid, names) =>
    prompt.includes("the camera follows") ? names : [];
  fx.state.idleMinutes.video = 0;
  fx.state.video = "ltx-quality";
  await fx.dream.save("alice", { enabled: true, images: false, videos: true, dailyVideos: 10 });
  const clip = (id: string, profileId: string, width: number, fields: Partial<DreamItem> = {}) => {
    const session = fx.store.createSession("alice", "Gallery").id;
    const input = {
      kind: "video",
      profileId,
      prompt: `the camera follows ${id}`,
      loras: [
        { name: "film.safetensors", strength: 0.5, enabled: true },
        { name: "ink.safetensors", strength: 1, enabled: true },
      ],
      referenceAssets: [{ assetId: `asset-${id}`, source: "gallery", slot: `${profileId}-start` }],
      writing: { kind: "animate", prompt: `the camera follows ${id}`, title: `Clip ${id}` },
    };
    const job = fx.store.enqueue("alice", session, input, "animate", undefined, "local-media");
    fx.store.save({ ...job, status: "completed" });
    fx.state.items.push({
      id,
      jobId: job.id,
      ownerId: "alice",
      type: "video",
      status: "done",
      title: `Clip ${id}`,
      width,
      height: width,
      settings: { profileId },
      ...fields,
    });
  };
  // Neither a clip already at its model's class nor one whose prompt names an exclusion.
  clip("sharp", "ltx-quality", 1024, { rating: "liked" });
  fx.taste.edit("alice", { exclusions: ["banned"] });
  clip("banned", "ltx-fast", 512, { rating: "liked" });
  clip("quick", "ltx-fast", 1024, {
    dream: { prompt: "", why: "", at: "", state: "kept", arm: "animate", projectId: "beach" },
  });
  await fx.dream.save("alice", {
    videoSeconds: 8,
    clipContinuationChance: 0,
    videoRemasters: "never",
  });
  assert.equal(await fx.dreamOnce(), undefined);
  await fx.dream.save("alice", { videoRemasters: "whenEligible" });
  const remaster = await fx.dreamOnce();
  assert.equal(remaster?.dream?.arm, "remaster");
  assert.equal(remaster.parentItemId, "quick");
  assert.equal(remaster.dream.projectId, "beach");
  assert.match(
    remaster.dream.why,
    /^Remaster · Clip quick · LTX · 30 Steps at \d+×\d+ · Trying the motion LoRA at 1$/,
  );
  assert.equal(remaster.input.profileId, "ltx-quality");
  assert.equal(remaster.input.prompt, "the camera follows quick");
  assert.equal((remaster.input.writing as { title?: string }).title, "Clip quick");
  // The chosen 8 seconds, on the profile's frame grid.
  assert.equal(remaster.input.frames, 193);
  // Keep the compatible source adapter and try a matching effect without changing the prompt.
  assert.deepEqual(remaster.input.loras, [
    { name: "film.safetensors", strength: 0.5, enabled: true },
    { name: "motion.safetensors", strength: 1, enabled: true },
  ]);
  assert.deepEqual(remaster.input.referenceAssets, [
    { assetId: "asset-quick", source: "gallery", slot: "ltx-quality-start" },
  ]);
  // Each clip is remastered once, and a remaster never again.
  for (const item of fx.state.items)
    if (item.jobId === remaster.id) item.dream = { ...item.dream!, state: "kept" };
  const next = await fx.dreamOnce();
  assert.notEqual(next?.dream?.arm, "remaster");
});

test("Keep rates count each owner's judged Dream images by profile, LoRA and tag", async (t) => {
  const fx = fixture(t);
  const request = await serve(t, fx);
  for (const [index, ownerId, state, passReason] of [
    [0, "alice", "kept", undefined],
    [1, "alice", "discarded", "taste"],
    [2, "alice", "discarded", "similar"],
    [3, "bob", "kept", undefined],
    [4, "alice", "discarded", "glitch"],
  ] as const)
    fx.generated({
      id: `rated-${index}`,
      ownerId,
      type: "image",
      status: "done",
      prompt: `rated ${index}`,
      settings: { profileId: "flux", loras: [{ name: "film.safetensors" }] },
      caption: { text: "", tags: ["Red Dress", "beach"] },
      dream: { prompt: "", why: "", at: "", state, ...(passReason && { passReason }) },
    });
  const oneOfTwo = { kept: 1, total: 2 };
  assert.deepEqual((await request("/keep-rates")).body, {
    profiles: { flux: oneOfTwo },
    loras: { "film.safetensors": oneOfTwo },
    tags: { "red dress": oneOfTwo, beach: oneOfTwo },
  });
  fx.state.access.bob = null;
  assert.deepEqual((await request("/keep-rates", undefined, "GET", "bob")).body, {
    profiles: {},
    loras: {},
    tags: {},
  });
});
