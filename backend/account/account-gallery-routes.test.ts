import assert from "node:assert/strict";
import test from "node:test";

import type { Express } from "express";

import { comparisonMemberIds } from "../../shared/compare.ts";
import type { RouteAccount } from "../domain/direct-route.ts";
import { temporaryFolder } from "../fixtures/temporary.ts";
import type { GalleryRecord } from "../gallery/store.ts";

const temporary = temporaryFolder("studio-account-gallery-");
process.env.STUDIO_DATA_DIR = temporary;
process.env.STUDIO_MULTI_USER = "1";
process.env.STUDIO_WORKERS = JSON.stringify([
  {
    id: "primary",
    url: "http://127.0.0.1:9",
    capabilities: ["image", "video", "upscale", "models"],
  },
]);
const { openDatabase, runtimeDatabase } = await import("../persistence/runtime.ts");
const { writeGalleryRows } = await import("../fixtures/gallery-rows.ts");
const { Store } = await import("../domain/store.ts");
const { saveAccountPreferences } = await import("./account-preferences.ts");
const [{ registerGalleryHistoryRoutes, registerGalleryReadRoutes }, galleryStore] =
  await Promise.all([import("../gallery/routes.ts"), import("../gallery/store.ts")]);
const { setGallery, gallery: galleryRows } = await import("../fixtures/gallery.ts");
const { findDirectRoute } = await import("../domain/direct-route.ts");

type Handler = (request: object, response: object) => unknown;
type GalleryResponse = {
  items: GalleryRecord[];
  item: GalleryRecord & { error?: string };
  days: { day: string; count: number; cursor: string }[];
  aspects: { label: string }[];
  tags: { value: string }[];
  sizes: { value: string }[];
  collections: {
    id: string;
    title: string;
    count: number;
    subject: string;
    url: string;
    thumbnailUrl: string;
  }[];
  [key: string]: unknown;
};
type ReadOptions = Parameters<typeof registerGalleryReadRoutes>[1];
type HistoryOptions = NonNullable<Parameters<typeof registerGalleryHistoryRoutes>[1]>;
const registerHistory = (app: object, options?: HistoryOptions) =>
  registerGalleryHistoryRoutes(app as Express, options);
const routes: Record<string, Handler> = {};
// Image search (domain/image-search.ts): a test per search, or null.
type Search = NonNullable<Parameters<typeof registerGalleryReadRoutes>[1]["near"]>;
let near: (query: Parameters<Search>[0]) => Awaited<ReturnType<Search>> = () => null;
const queue = new Store(openDatabase(":memory:"));
let comparisons: (Parameters<typeof comparisonMemberIds>[0][number] & { ownerId?: string })[] = [];
const app = {
  get: (route: string, handler: Handler) => {
    routes[route] = handler;
  },
};
registerGalleryReadRoutes(
  app as unknown as Express,
  {
    comparisonMembers: (owner: string) =>
      comparisonMemberIds(comparisons.filter(({ ownerId }) => ownerId === owner)),
    near: async (q: Parameters<Search>[0]) => near(q),
    store: queue,
    resultLink: (owner: string, { id }: { id: string }) =>
      `https://studio.test/mcp/results/${owner}/${id}`,
  } as unknown as ReadOptions,
);

async function call(handler: Handler, req: object): Promise<GalleryResponse> {
  const res = {
    body: null as unknown,
    status() {
      return this;
    },
    json(value: unknown) {
      this.body = value;
      return this;
    },
  };
  await handler(req, res);
  return res.body as GalleryResponse;
}

const item = (ownerId: string, jobId: string) => ({
  id: `${jobId}-0`,
  ownerId,
  jobId,
  index: 0,
  type: "image",
  status: "done",
  prompt: `private prompt for ${ownerId}`,
  model: "test-model",
  createdAt: "2026-10-19T00:00:00.000Z",
  url: `/files/${jobId}.png`,
  filename: `${jobId}.png`,
});

test("Result metadata updates only the saved output and is searchable by its owner", async () => {
  const owner = { userId: "account-a" };
  const other = { userId: "account-b" };
  const original = {
    ...item(owner.userId, "metadata"),
    title: "Generated Title",
    parentItemId: "source-output",
    settings: { seed: "42", profileId: "image:test" },
    chat: { conversationId: "chat-a", turnId: "turn-a" },
    resultSet: {
      id: "set-a",
      title: "Chat Study",
      index: 0,
      variation: "Original Variation",
      context: { notes: "original chat note" },
    },
  };
  const sibling = { ...original, id: "metadata-1", url: "/files/sibling.png", index: 1 };
  const pending = { ...item(owner.userId, "still-working"), status: "pending", url: "" };
  setGallery([original, sibling, pending, item(other.userId, "other-output")]);
  let patch!: Handler;
  registerHistory({
    patch: (_path: string, handler: Handler) => {
      patch = handler;
    },
    get() {},
    post() {},
  });
  const write = async (
    studioAccount: { userId: string } | undefined,
    body: Record<string, unknown>,
    id = original.id,
  ) => {
    const result = {
      code: 200,
      status(code: number) {
        this.code = code;
        return this;
      },
      json(payload: unknown) {
        return { status: this.code, payload };
      },
    };
    return patch({ studioAccount, params: { id }, body }, result) as {
      status: number;
      payload: { item: GalleryRecord };
    };
  };
  const search = (studioAccount: { userId: string }, q: string) =>
    call(routes["/api/gallery"], { studioAccount, query: { q, type: "image", finished: "1" } });
  const body = { title: "  Moonlit Jetty  ", notes: "  Keep the framing.\nTry warmer lighting. " };
  const before = await call(routes["/api/gallery/items/:id"], {
    studioAccount: owner,
    params: { id: original.id },
  });
  assert.equal((await write(other, body)).status, 404);
  assert.equal((await write(undefined, body)).status, 404);
  assert.equal((await write(owner, body, pending.id)).status, 404);
  assert.equal((await write(owner, { ...body, title: "Two\nLines" })).status, 400);
  assert.equal((await write(owner, { ...body, notes: "x".repeat(2001) })).status, 400);
  assert.deepEqual(galleryStore.galleryItem(original.id, owner.userId), original);
  assert.equal((await search(owner, "Moonlit Jetty")).totalApprox, 0);

  const saved = await write(owner, { ...body, settings: {}, resultSet: {}, ownerId: other.userId });
  assert.equal(saved.status, 200);
  const resultMetadata = {
    title: "Moonlit Jetty",
    notes: "Keep the framing.\nTry warmer lighting.",
  };
  assert.deepEqual(saved.payload.item, { ...before.item, resultMetadata });
  assert.deepEqual(galleryStore.galleryItem(sibling.id, owner.userId), sibling);
  const { id: _id, number: _number, ...clone } = saved.payload.item;
  galleryStore.putGalleryItems([
    original,
    {
      ...clone,
      id: "new-version",
      url: "/files/version.png",
      jobId: "version",
      resultSet: undefined,
    } as GalleryRecord,
  ]);
  assert.deepEqual(
    galleryStore.galleryItem(original.id, owner.userId)!.resultMetadata,
    resultMetadata,
  );
  assert.equal(galleryStore.galleryItem("new-version", owner.userId)!.resultMetadata, undefined);
  for (const q of ["Moonlit Jetty", "framing warmer", "original chat note"]) {
    const { items } = await search(owner, q);
    assert.deepEqual(
      items.map(({ id }) => id).sort(),
      q === "original chat note" ? [original.id, sibling.id].sort() : [original.id],
    );
  }
  assert.equal((await search(other, "Moonlit Jetty")).totalApprox, 0);
  const linked = await call(routes["/api/gallery/results/:number"], {
    studioAccount: owner,
    params: { number: String(before.item.number) },
  });
  assert.deepEqual(linked, saved.payload);
  assert.equal((await write(owner, {})).status, 400);
  const renamed = await write(owner, { title: "Dawn Study" });
  assert.deepEqual(renamed.payload.item.resultMetadata, { ...resultMetadata, title: "Dawn Study" });
  const withoutNotes = await write(owner, { notes: "" });
  assert.deepEqual(withoutNotes.payload.item.resultMetadata, { title: "Dawn Study", notes: "" });
  const cleared = await write(owner, { title: "" });
  assert.deepEqual(cleared.payload, before);
  assert.equal((await search(owner, "Moonlit Jetty")).totalApprox, 0);
});

test("Gallery reads repair only the requested account's pending work", async (t) => {
  const ownerId = "account-a";
  const working = queue.enqueue(
    ownerId,
    queue.createSession(ownerId).id,
    { kind: "image", prompt: "a lantern" },
    "image",
  );
  t.after(() => queue.save({ ...working, status: "cancelled" }));
  const pending = (owner: string, jobId: string) => ({ ...item(owner, jobId), status: "pending" });
  setGallery([
    pending(ownerId, "target"),
    pending(ownerId, "other-job"),
    pending(ownerId, working.id),
    pending("account-b", "other-account"),
  ]);
  const status = (jobId: string) => galleryStore.galleryItem(`${jobId}-0`)!.status;
  const req = { studioAccount: { userId: ownerId, authenticated: true }, query: {} };
  await call(routes["/api/gallery/jobs/:id"], { ...req, params: { id: "target" } });
  assert.equal(status("target"), "failed");
  assert.equal(status("other-job"), "pending");
  assert.equal(status("other-account"), "pending");
  await call(routes["/api/gallery"], req);
  assert.equal(status("other-job"), "failed");
  assert.equal(status(working.id), "pending");
  assert.equal(status("other-account"), "pending");
  galleryStore.cleanupGalleryState(queue);
  assert.equal(status("other-account"), "failed");
});

test("Gallery cleanup shares a job lookup across its pending outputs", () => {
  const pending = (ownerId: string, index: number) => ({
    ...item(ownerId, "shared-job"),
    id: `${ownerId}-${index}`,
    url: "",
    index,
    status: "pending",
  });
  setGallery([pending("account-a", 0), pending("account-a", 1), pending("account-b", 0)]);
  let running = true;
  const checked: string[][] = [];
  const queue = {
    unfinished(ownerId: string, id: string) {
      checked.push([ownerId, id]);
      return running && ownerId === "account-a";
    },
  };
  galleryStore.cleanupGalleryState(queue);
  assert.deepEqual(checked.sort(), [
    ["account-a", "shared-job"],
    ["account-b", "shared-job"],
  ]);
  const status = (id: string) => galleryStore.galleryItem(id)!.status;
  assert.equal(status("account-a-0"), "pending");
  assert.equal(status("account-a-1"), "pending");
  assert.equal(status("account-b-0"), "failed");
  running = false;
  galleryStore.cleanupGalleryState(queue);
  assert.equal(status("account-a-0"), "failed");
  assert.equal(status("account-a-1"), "failed");
});

test("the owned timeline indexes local days and seeks a filtered window in both directions", async () => {
  const own = (jobId: string, timestamp: string, fields?: Record<string, unknown>) => ({
    ...item("account-a", jobId),
    createdAt: timestamp,
    ...fields,
  });
  setGallery([
    own("latest", "2026-10-20T08:00:00Z"),
    own("evening", "2026-10-20T02:00:00Z"),
    own("morning", "2026-10-19T14:00:00Z"),
    own("earliest", "2026-10-15T14:00:00Z", { galleryAt: "2026-10-18T14:00:00Z" }),
    own("other-model", "2026-10-21T14:00:00Z", { model: "another-model" }),
    own("other-owner", "2026-10-17T14:00:00Z", { ownerId: "account-b" }),
    own("dream", "2026-10-16T14:00:00Z", { dream: { state: "unseen" } }),
    own("upload", "2026-10-14T14:00:00Z", { uploaded: true }),
  ]);
  const request = (query: Record<string, unknown>) => ({
    studioAccount: { userId: "account-a", authenticated: true },
    query: { type: "image", model: "test-model", ...query },
  });
  const timeline = (sort: string) =>
    call(routes["/api/gallery/timeline"], request({ sort, timeZone: "America/Los_Angeles" }));
  const page = (query: Record<string, unknown>) =>
    call(routes["/api/gallery"], request({ window: "1", limit: "1", ...query }));
  const { days } = await timeline("newest");
  assert.deepEqual(
    days.map(({ day, count }) => [day, count]),
    [
      ["2026-10-20", 1],
      ["2026-10-19", 2],
      ["2026-10-18", 1],
    ],
  );
  const newer = await page({ cursor: days[1].cursor });
  assert.equal(newer.items[0].jobId, "evening");
  const older = await page({ cursor: newer.nextCursor });
  assert.equal(older.items[0].jobId, "morning");
  const preceding = await page({ beforeCursor: newer.previousCursor });
  assert.equal(preceding.items[0].jobId, "latest");
  assert.equal(preceding.previousCursor, "");
  const ascending = await timeline("oldest");
  assert.equal(ascending.days[0].day, "2026-10-18");
  assert.equal(
    (await page({ sort: "oldest", cursor: ascending.days[1].cursor })).items[0].jobId,
    "morning",
  );
});

test("Gallery Review orders before paging and continues when its cursor is reviewed", async () => {
  const ownerId = "account-a";
  const candidates = Array.from({ length: 8 }, (_, index) => ({
    ...item(ownerId, `review-${index}`),
    createdAt: new Date(Date.UTC(2026, 0, index + 1)).toISOString(),
  }));
  setGallery([
    ...candidates,
    { ...item(ownerId, "liked"), rating: "liked" },
    item("account-b", "other"),
  ]);
  const read = (query = {}) =>
    call(routes["/api/gallery"], {
      studioAccount: { userId: ownerId },
      query: { unreviewed: "1", unrated: "1", ...query },
    });
  const ids = ({ items }: Pick<GalleryResponse, "items">) => items.map(({ id }) => id);
  assert.deepEqual(
    ids(await read({ sort: "oldest" })),
    candidates.map(({ id }) => id),
  );
  assert.deepEqual(
    ids(await read()),
    candidates.toReversed().map(({ id }) => id),
  );
  assert.ok((await read({ sort: "random" })).error);

  const random = { sort: "random", reviewSeed: "first" };
  const shuffled = await read(random);
  assert.notDeepEqual(ids(shuffled), ids(await read({ ...random, reviewSeed: "second" })));
  const first = await read({ ...random, limit: "2" });
  assert.ok(galleryStore.setLibraryReviewed(ownerId, first.items.at(-1)!.id, true));
  const rest = await read({ ...random, cursor: first.nextCursor });
  assert.deepEqual([...ids(first), ...ids(rest)], ids(shuffled));
});

test("Review Variety mixes origin, model and age before revisiting a set, keeping its cursor after a verdict", async () => {
  const ownerId = "variety-account";
  const base = {
    createdAt: "2026-11-01T00:00:00.000Z",
    chat: { conversationId: "chat" },
    model: "frequent-model",
  };
  const candidate = (jobId: string, fields = {}) => ({
    ...item(ownerId, jobId),
    ...base,
    ...fields,
  });
  const set = Array.from({ length: 8 }, (_, index) =>
    candidate(`a-set-${index}`, { resultSet: { id: "batch", index } }),
  );
  const older = candidate("older", { createdAt: "2025-11-01T00:00:00.000Z" });
  const lessUsedModel = candidate("less-used", { model: "another-model" });
  const dream = candidate("dream", { chat: undefined, dream: { state: "kept" } });
  const extras = Array.from({ length: 7 }, (_, index) => candidate(`extra-${index}`));
  setGallery([
    ...set,
    ...extras,
    older,
    lessUsedModel,
    dream,
    candidate("seen"),
    candidate("missing", {
      url: "/comfy/view?filename=missing-variety.png&subfolder=studio&type=media",
    }),
    { ...candidate("other-account"), ownerId: "outside-variety" },
  ]);
  assert.equal(galleryStore.setGalleryViewed(ownerId, "seen-0"), true);
  const read = (extra = {}) =>
    call(routes["/api/gallery"], {
      studioAccount: { userId: ownerId },
      query: {
        unreviewed: "1",
        unrated: "1",
        viewed: "unviewed",
        sort: "variety",
        reviewSeed: "gallery-variety",
        ...extra,
      },
    });
  const ids = ({ items }: Pick<GalleryResponse, "items">) => items.map(({ id }) => id);
  assert.ok((await read({ reviewSeed: "" })).error);
  const full = await read();
  assert.notDeepEqual(ids(full), ids(await read({ reviewSeed: "different" })));
  const first = await read({ limit: "4" });
  assert.deepEqual(new Set(ids(first)), new Set([set[0].id, older.id, lessUsedModel.id, dream.id]));
  assert.ok(full.items.findIndex(({ id }) => id === set[1].id) > extras.length);
  assert.equal(full.totalApprox, set.length + extras.length + 3, JSON.stringify(ids(full)));
  assert.deepEqual(ids(await read({ origin: "dream" })), [dream.id]);
  const newest = { sort: "newest", reviewSeed: "" };
  assert.equal((await read({ ...newest, limit: "1" })).totalApprox, full.totalApprox);
  const count = await read({ ...newest, origin: "dream", count: "1" });
  assert.equal(count.totalApprox, 1);
  assert.equal(count.items, undefined);

  assert.equal(galleryStore.setGalleryViewed(ownerId, first.items[0].id), true);
  assert.ok(galleryStore.setLibraryReviewed(ownerId, first.items.at(-1)!.id, true));
  const next = await read({ cursor: first.nextCursor });
  assert.deepEqual([...ids(first), ...ids(next)], ids(full));
  assert.equal((await read({ ...newest, count: "1" })).totalApprox, full.totalApprox - 2);
  assert.equal(next.totalApprox, full.totalApprox - 2);
});

test("viewed status keeps inspection, ratings and downstream evidence private to the account", async () => {
  const owner = "account-a";
  const opened = item(owner, "opened");
  const rated = { ...item(owner, "rated"), rating: "liked" };
  const reviewed = { ...item(owner, "reviewed"), libraryReviewedAt: Date.now() };
  const source = item(owner, "source");
  const otherSource = item(owner, "other-source");
  const oldSource = item(owner, "old-source");
  const untouched = item(owner, "untouched");
  const pending = { ...item(owner, "pending"), status: "pending", url: "" };
  const child = { ...item(owner, "child"), parentItemId: source.id };
  setGallery([opened, rated, reviewed, source, otherSource, oldSource, untouched, pending]);
  const oldChild = { ...item(owner, "old-child"), parentItemId: oldSource.id };
  writeGalleryRows(runtimeDatabase(temporary), [
    oldChild,
    { ...item("account-b", "other-child"), parentItemId: otherSource.id },
  ]);
  const handlers: Record<string, Handler> = {};
  registerHistory({
    get() {},
    post: (path: string, handler: Handler) => {
      handlers[path] = handler;
    },
  });
  const view = (result: { id: string }, userId = owner) =>
    call(handlers["/api/gallery/items/:id/viewed"], {
      studioAccount: userId ? { userId } : undefined,
      params: { id: result.id },
    });
  const gallery = (query: Record<string, unknown>) =>
    call(routes["/api/gallery"], { studioAccount: { userId: owner }, query });
  const ids = (page: Pick<GalleryResponse, "items">) => new Set(page.items.map(({ id }) => id));

  assert.ok((await view(opened, "account-b")).error);
  assert.ok((await view(opened, "")).error);
  assert.ok((await view(pending)).error);
  assert.equal((await view(opened)).ok, true);
  assert.equal((await view(opened)).ok, true);
  assert.deepEqual(galleryStore.galleryItem(opened.id, owner), { ...opened, viewed: true });

  galleryStore.setGalleryRatings([rated.id], null, owner);
  galleryStore.setLibraryReviewed(owner, reviewed.id, false);
  galleryStore.putGalleryItems([child, opened]);
  galleryStore.forgetGalleryItems([child]);
  assert.deepEqual(
    ids(await gallery({ viewed: "viewed", unreviewed: "1", unrated: "1" })),
    new Set([opened.id, rated.id, reviewed.id, source.id, oldSource.id]),
  );
  assert.deepEqual(
    ids(await gallery({ viewed: "unviewed", sort: "oldest" })),
    new Set([untouched.id, otherSource.id, "old-child-0"]),
  );
  assert.ok(ids(await gallery({ unreviewed: "1", unrated: "1" })).has(opened.id));
  galleryStore.forgetGalleryItems([oldChild]);
  assert.equal(galleryStore.galleryItem(oldSource.id, owner)!.viewed, true);
});

test("library Accept and gallery ratings undo through their own routes", async () => {
  const media = item("account-a", "review");
  setGallery([media]);
  const handlers: Record<string, Handler> = {};
  const ratings: Parameters<NonNullable<HistoryOptions["rated"]>>[] = [];
  registerHistory(
    {
      get() {},
      post: (path: string, handler: Handler) => {
        handlers[path] = handler;
      },
    },
    { rated: (...args) => ratings.push(args) },
  );
  const review = (reviewed: boolean, userId = media.ownerId, rating?: string | null) =>
    call(handlers["/api/gallery/library-review/:id"], {
      studioAccount: { userId },
      params: { id: media.id },
      body: { reviewed, rating },
    });
  const gallery = (query = {}) =>
    call(routes["/api/gallery"], {
      studioAccount: { userId: media.ownerId },
      query,
    });
  const reviewList = (query?: Record<string, unknown>) => gallery({ ...query, unreviewed: "1" });
  const unrated = async () => (await reviewList({ unrated: "1", count: "1" })).totalApprox;
  const rate = (rating?: string | null) =>
    call(handlers["/api/gallery/favorite"], {
      studioAccount: { userId: media.ownerId },
      body: { ids: [media.id], rating },
    });
  assert.ok((await review(true, "account-b")).error);
  assert.equal(await unrated(), 1);
  assert.equal((await reviewList()).items[0].id, media.id);
  assert.equal((await review(true)).ok, true);
  assert.equal(await unrated(), 0);
  assert.equal((await reviewList()).totalApprox, 0);
  assert.equal((await gallery()).items[0].id, media.id);
  assert.equal(galleryStore.galleryItem(media.id)!.rating, undefined);
  assert.equal((await review(false)).ok, true);
  assert.equal(await unrated(), 1);
  assert.equal((await reviewList()).items[0].id, media.id);
  assert.equal(ratings.length, 0);
  assert.equal((await rate("disliked")).ok, true);
  assert.equal(await unrated(), 0);
  assert.equal(galleryStore.visibleGallery({ ownerId: media.ownerId }).length, 0);
  assert.equal(galleryStore.galleryItem(media.id)!.rating, "disliked");
  const disliked = { rating: "disliked" };
  assert.equal((await reviewList(disliked)).items[0].id, media.id);
  assert.equal((await review(true)).ok, true);
  assert.equal((await reviewList(disliked)).totalApprox, 0);
  assert.equal((await gallery(disliked)).items[0].rating, "disliked");
  assert.equal((await review(false)).ok, true);
  assert.equal((await reviewList(disliked)).items[0].rating, "disliked");
  assert.equal((await rate(null)).ok, true);
  assert.equal(await unrated(), 1);

  assert.equal((await review(true, media.ownerId, "liked")).ok, true);
  assert.equal((await reviewList({ count: "1" })).totalApprox, 0);
  assert.equal((await gallery()).items[0].rating, "liked");
  assert.equal((await review(false, media.ownerId, null)).ok, true);
  assert.equal((await reviewList({ count: "1" })).totalApprox, 1);
  assert.equal((await gallery()).items[0].rating, undefined);
  assert.deepEqual(
    ratings.map(([, [change]]) => [change.was, change.rating]),
    [
      [null, "disliked"],
      ["disliked", undefined],
      [null, "liked"],
      ["liked", undefined],
    ],
  );
});

test("gallery pages and exact job reads return only the signed-in account's records", async () => {
  const first = {
    ...item("account-a", "job-a"),
    writing: { kind: "request", model: "writer", thinking: "long thoughts" },
  };
  const second = item("account-b", "job-b");
  // A Dream result awaiting its verdict is listed nowhere, but a result made from it links to it.
  const dream = { ...item("account-a", "job-dream"), dream: { state: "unseen" } };
  setGallery([first, second, dream]);
  const request = {
    studioAccount: {
      userId: "account-a",
      role: "user",
      authenticated: true,
      features: {},
    },
    query: {},
  };

  const page = await call(routes["/api/gallery"], request);
  assert.deepEqual(
    page.items.map((record) => record.id),
    [first.id],
  );
  // Pages leave the prompt's thinking to Details, which reads the item itself.
  assert.deepEqual(page.items[0].writing, { kind: "request", model: "writer" });
  const read = (id: string) =>
    call(routes["/api/gallery/items/:id"], { ...request, params: { id } });
  assert.equal((await read(first.id)).item.writing!.thinking, "long thoughts");
  assert.equal((await read(second.id)).item, undefined);
  assert.equal((await read(dream.id)).item.id, dream.id);
  // A failure without a gallery record opens with the item its queue job recorded, for its owner.
  const session = queue.createSession("account-a");
  const refused = queue.enqueue(
    "account-a",
    session.id,
    { kind: "image", prompt: "refused", profileId: "image:test", count: 2 },
    "image",
  );
  const recorded = { ...item("account-a", refused.id), status: "failed", url: "" };
  const failed = queue.save({ ...refused, status: "failed", reason: "Worker refused the run." });
  const derived = (await read(recorded.id)).item;
  assert.equal(derived.status, "failed");
  assert.equal(derived.error, failed.reason);
  assert.equal(derived.prompt, "refused");
  assert.equal(derived.settings!.profileId, "image:test");
  assert.equal((await read(`${failed.id}-1`)).item, undefined);
  assert.equal(
    (
      await call(routes["/api/gallery/items/:id"], {
        studioAccount: { userId: "account-b", role: "user", authenticated: true, features: {} },
        query: {},
        params: { id: recorded.id },
      })
    ).item,
    undefined,
  );
  queue.save({ ...failed, items: [recorded] });
  assert.equal((await read(recorded.id)).item.status, "failed");
  assert.equal(
    (
      await call(routes["/api/gallery/items/:id"], {
        studioAccount: { userId: "account-b", role: "user", authenticated: true, features: {} },
        query: {},
        params: { id: recorded.id },
      })
    ).item,
    undefined,
  );
  assert.deepEqual(
    (await call(routes["/api/gallery/jobs/:id"], { ...request, params: { id: "job-b" } })).items,
    [],
  );
  assert.deepEqual(
    (
      await call(routes["/api/gallery/jobs/:id"], {
        ...request,
        params: { id: "job-a" },
      })
    ).items.map((record) => record.jobId),
    ["job-a"],
  );
});

test("quick selection reaches older matches within the same account, search and filters", async () => {
  const ownerId = "selection-account";
  const account = { userId: ownerId, role: "user", authenticated: true, features: {} };
  const records = Array.from({ length: 1_205 }, (_, index) => ({
    ...item(ownerId, `selection-${index}`),
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
    prompt: "harbour dawn",
    model: "match-model",
    status: index < 2 ? "failed" : "done",
    caption: { text: "display caption", tags: ["water"] },
  }));
  setGallery([
    ...records,
    { ...records[0], id: "another-owner", url: "", ownerId: "stranger" },
    { ...records[0], id: "wrong-model", url: "", model: "other" },
    { ...records[0], id: "wrong-prompt", url: "", prompt: "mountain" },
    { ...records[0], id: "wrong-rating", url: "", rating: "disliked" },
    { ...records[0], id: "wrong-type", url: "", type: "video" },
  ]);
  const listing = { type: "image", q: "harbour", model: "match-model", limit: "60" };
  const get = (query: Record<string, unknown>, studioAccount: typeof account | null = account) =>
    call(routes["/api/gallery"], { studioAccount, query: { ...listing, ...query } });
  const first = await get({});
  assert.equal(first.items.length, 60);
  assert.equal(first.hasMore, true);
  assert.ok(first.items.every(({ status }) => status === "done"));
  const failed = await get({ select: "failed" });
  assert.deepEqual(
    failed.items.map(({ id }) => id),
    [records[1].id, records[0].id],
  );
  assert.equal(failed.hasMore, false);
  const all = await get({ select: "all" });
  assert.deepEqual(
    all.items.map(({ id }) => id),
    records.map(({ id }) => id).reverse(),
  );
  assert.equal(all.items[0].url, first.items[0].url);
  assert.equal(all.items[0].caption, undefined);
  assert.equal(all.items[0].number, undefined);
  assert.deepEqual((await get({ select: "all" }, null)).items, []);
  assert.deepEqual(await get({}), first, "quick selection leaves ordinary pagination intact");
});

test("viewer numbers resolve only the caller's output and survive its pending media ID", async () => {
  const ownerId = "viewer-account";
  const account = { userId: ownerId, role: "user", authenticated: true, features: {} };
  const request = { studioAccount: account, query: {} };
  const job = queue.enqueue(
    ownerId,
    queue.createSession(ownerId).id,
    { kind: "image", count: 2, prompt: "Viewer Result" },
    "image",
  );
  const pending = { ...item(ownerId, job.id), id: `${job.id}-1`, index: 1, status: "pending" };
  setGallery([pending]);
  const number = galleryStore.resultNumbers.numbered([pending])[0].number;
  const read = (
    number: number | string | undefined,
    studioAccount: typeof account | null = account,
  ) =>
    call(routes["/api/gallery/results/:number"], {
      ...request,
      studioAccount,
      params: { number: String(number) },
    });
  assert.equal((await read(number)).item.id, pending.id);
  // Work not yet saved in the gallery resolves from the same owned queue output.
  setGallery([]);
  assert.equal((await read(number)).item.id, pending.id);
  // Finishing replaces the pending media ID without replacing its URL number.
  const finished = {
    ...pending,
    id: "/comfy/view?filename=finished.png&subfolder=private",
    status: "done",
  };
  setGallery([finished]);
  assert.equal((await read(number)).item.id, finished.id);
  assert.equal((await read(number)).item.number, number);
  assert.equal((await read(number, { ...account, userId: "stranger" })).item, undefined);
  const video = { ...finished, type: "video", rating: "disliked" };
  setGallery([video]);
  assert.equal((await read(number)).item.type, "video");
  assert.equal((await read(number)).item.rating, "disliked");
  assert.equal((await read(number, null)).item, undefined);
  assert.equal((await read("invalid")).item, undefined);
  assert.equal((await read(999999999)).item, undefined);
  assert.deepEqual(
    await call(routes["/api/results/:number"], { ...request, params: { number: String(number) } }),
    { jobId: job.id, index: 1 },
  );
  queue.save({ ...queue.job(ownerId, job.id)!, status: "completed" });
  setGallery([]);
  assert.equal((await read(number)).item, undefined);
});

test("unfinished work shows as the account chooses: none, in progress, or queued work first", async () => {
  const done = item("account-a", "job-done");
  const session = queue.createSession("account-a");
  // Started work has its tiles; waiting work has none yet.
  const started = queue.enqueue(
    "account-a",
    session.id,
    { prompt: "a hare", kind: "image" },
    "image",
  );
  const running = {
    ...item("account-a", started.id),
    status: "pending",
    createdAt: "2026-10-20T00:00:00.000Z",
  };
  setGallery([running, done]);
  const waiting = queue.enqueue(
    "account-a",
    session.id,
    { prompt: "a fox", kind: "image" },
    "image",
  );
  queue.enqueue("account-b", queue.createSession("account-b").id, { kind: "image" }, "image");
  const request = {
    studioAccount: { userId: "account-a", role: "user", authenticated: true, features: {} },
    query: {},
  };
  const shown = async () =>
    (await call(routes["/api/gallery"], request)).items.map((record) => record.id);
  assert.deepEqual(await shown(), [done.id]);
  saveAccountPreferences("account-a", { galleryWork: "running" });
  assert.deepEqual(await shown(), [running.id, done.id]);
  saveAccountPreferences("account-a", { galleryWork: "queued" });
  assert.deepEqual(await shown(), [`${waiting.id}-0`, running.id, done.id]);
  const videos = await call(routes["/api/gallery"], { ...request, query: { type: "video" } });
  assert.deepEqual(videos.items, []);
  for (const job of [started, waiting])
    queue.save({ ...queue.job("account-a", job.id)!, status: "cancelled" });
});

test("Failed item counts match the administrator's account and all-account delete scopes", async () => {
  const { registerGalleryErrorRoutes } = await import("../gallery/routes.ts");
  const handlers: Record<string, Handler> = {};
  registerGalleryErrorRoutes({
    get: (route: string, handler: Handler) => (handlers[route] = handler),
    post: (route: string, handler: Handler) => (handlers[route] = handler),
  } as unknown as Express);
  const failed = (ownerId: string, jobId: string, status = "failed") => ({
    ...item(ownerId, jobId),
    status,
    url: "",
  });
  const account = (userId: string, role = "user") => ({
    studioAccount: { userId, role, authenticated: true, features: { gallery: true } },
  });
  const admin = account("admin", "administrator");
  const counts = (req = admin) => call(handlers["/api/gallery/errors/counts"], req);
  const clear = (req: object) => call(handlers["/api/gallery/errors/clear"], req);
  const left = () =>
    galleryRows()
      .map((record) => record.jobId)
      .sort();
  setGallery([
    failed("account-a", "a-failed"),
    failed("account-b", "b-failed"),
    failed("account-b", "b-cancelled", "cancelled"),
    failed("account-c", "c-failed"),
    failed("", "unowned-failed"),
    item("account-b", "b-done"),
  ]);

  assert.deepEqual(await counts(), {
    total: 5,
    owners: { "account-a": 1, "account-b": 2, "account-c": 1 },
  });
  assert.equal((await counts(account("account-a"))).reason, "computer-only");
  assert.equal((await clear({ ...account("account-a"), body: {} })).cleared, 1);
  assert.deepEqual(left(), ["b-cancelled", "b-done", "b-failed", "c-failed", "unowned-failed"]);
  assert.equal(
    (await clear({ ...account("account-a"), body: { owner: "all" } })).reason,
    "computer-only",
    "only administrators clear other accounts' items",
  );
  assert.equal((await clear({ ...admin, body: { owner: "account-b" } })).cleared, 2);
  assert.deepEqual(await counts(), { total: 2, owners: { "account-c": 1 } });
  assert.equal((await clear({ ...admin, body: { owner: "all" } })).cleared, 2);
  assert.deepEqual(await counts(), { total: 0, owners: {} });
  assert.deepEqual(left(), ["b-done"]);
});

test("LoRA previews use the account's newest finished image made with each LoRA and count its uses", async () => {
  const made = (
    ownerId: string,
    jobId: string,
    createdAt: string,
    loras: { name: string; strength?: number | string; enabled?: boolean }[],
    status = "done",
  ) => ({
    ...item(ownerId, jobId),
    status,
    createdAt,
    thumbnailUrl: `/thumbs/${jobId}.webp`,
    settings: { loras },
  });
  const detail = { name: "detail.safetensors", strength: 1 };
  setGallery([
    made("account-a", "old", "2026-10-18T00:00:00.000Z", [detail]),
    made("account-a", "new", "2026-10-19T00:00:00.000Z", [detail]),
    made("account-a", "off", "2026-10-20T00:00:00.000Z", [{ ...detail, enabled: false }]),
    made("account-a", "zero", "2026-10-21T00:00:00.000Z", [{ ...detail, strength: 0 }]),
    made("account-a", "legacy-zero", "2026-10-21T01:00:00.000Z", [{ ...detail, strength: "0" }]),
    made("account-a", "failed", "2026-10-21T00:00:00.000Z", [detail], "failed"),
    made("account-b", "foreign", "2026-10-22T00:00:00.000Z", [
      detail,
      { name: "private.safetensors" },
    ]),
  ]);
  const request = {
    studioAccount: {
      userId: "account-a",
      role: "user",
      authenticated: true,
      features: {},
    },
    query: {},
  };
  const found = await call(routes["/api/loras/previews"], request);
  assert.deepEqual(found.previews, { "detail.safetensors": "/thumbs/new.webp" });
  assert.deepEqual(found.uses, { "detail.safetensors": 2 });
});

test("finished outputs keep the pending tiles' owner and never replace another owner's tiles", async () => {
  const pending = (ownerId: string) => ({
    ...item(ownerId, "shared-job"),
    id: `pending-${ownerId}`,
    url: "",
    status: "pending",
  });
  setGallery([pending("account-a"), pending("account-b")]);
  const jobs = new Map([["shared-job", { ownerId: "account-a", startedAt: Date.now() }]]);
  const [done] = await galleryStore.replaceGalleryJob(
    "shared-job",
    [{ type: "image", url: "/files/finished-a.png", filename: "finished-a.png" }],
    { prompt: "a", ownerId: "account-a" },
    jobs,
  );
  assert.equal(done.ownerId, "account-a");
  const remaining = galleryRows().filter((record) => record.jobId === "shared-job");
  assert.deepEqual(remaining.map((record) => record.ownerId).sort(), ["account-a", "account-b"]);
  assert.equal(remaining.find((record) => record.ownerId === "account-b")!.status, "pending");
});

test("repeated gallery filters match any of their values and combine across filters", async () => {
  const made = (jobId: string, model: string, width: number, height: number) => ({
    ...item("account-a", jobId),
    model,
    width,
    height,
  });
  setGallery([
    made("job-flux", "flux.safetensors", 1024, 1024),
    made("job-sdxl", "sdxl.safetensors", 1344, 768),
    made("job-wan", "wan.safetensors", 1024, 1024),
  ]);
  const request = (query: Record<string, unknown>) => ({
    studioAccount: {
      userId: "account-a",
      role: "user",
      authenticated: true,
      features: {},
    },
    query,
  });
  const ids = async (query: Record<string, unknown>) =>
    (await call(routes["/api/gallery"], request({ limit: "50", ...query }))).items
      .map((record) => record.jobId)
      .sort();
  assert.deepEqual(await ids({ model: ["flux", "sdxl"] }), ["job-flux", "job-sdxl"]);
  assert.deepEqual(await ids({ model: "wan" }), ["job-wan"]);
  assert.deepEqual(await ids({ model: ["flux", "sdxl"], aspect: ["square", "portrait"] }), [
    "job-flux",
  ]);
  assert.deepEqual(
    await ids({ model: ["", ""] }),
    ["job-flux", "job-sdxl", "job-wan"],
    "blank values are no filter",
  );
});

test("gallery filter options cover the owned gallery without exposing other accounts or media kinds", async () => {
  setGallery([
    ...Array.from({ length: 65 }, (_, index) => ({
      ...item("account-a", `page-${index}`),
      model: "shared-model",
      caption: { tags: [`tag ${index}`] },
    })),
    {
      ...item("account-a", "last-page"),
      model: "late-model",
      settings: {
        modelName: "base-model",
        loras: [
          { name: "detail.safetensors", strength: -0.5 },
          { name: "portrait-slider", strength: "0" },
          { name: "disabled-slider", strength: 1, enabled: false },
        ],
      },
    },
    {
      ...item("account-b", "private"),
      model: "private-model",
      caption: { tags: ["private tag"] },
      settings: { loras: [{ name: "private-lora" }] },
    },
    { ...item("account-a", "video"), type: "video", model: "video-model" },
  ]);
  const request = {
    studioAccount: {
      userId: "account-a",
      role: "user",
      authenticated: true,
      features: {},
    },
    query: { type: "image", limit: "60", q: "no-match" },
  };
  const facets = await call(routes["/api/gallery/filters"], request);
  assert.deepEqual(facets.models, ["base-model", "late-model", "shared-model"]);
  assert.deepEqual(facets.loras, ["detail.safetensors"]);
  assert.deepEqual(
    new Set(facets.tags.map(({ value }) => value)),
    new Set(Array.from({ length: 65 }, (_, index) => `tag ${index}`)),
  );
  for (const query of [{ lora: "portrait-slider" }, { q: "disabled-slider" }]) {
    const result = await call(routes["/api/gallery"], { ...request, query });
    assert.deepEqual(result.items, []);
  }
  assert.equal(facets.sizes[0].value, "up-to-1k");
  assert.deepEqual(
    facets.aspects.map((aspect: Record<string, unknown>) => aspect.label),
    ["Landscape", "Portrait", "Square"],
  );
});

test("search matches an image's caption as well as its prompt, within the account's own records", async () => {
  const caption = (text: string, tags: string[] = []) => ({
    text,
    tags,
    model: "vision-model",
    at: "2026-10-26T09:00:00.000Z",
    version: 2,
  });
  setGallery([
    {
      ...item("account-a", "job-fox"),
      caption: caption("A red fox in deep snow at dusk.", ["wildlife", "winter scene"]),
    },
    { ...item("account-a", "job-plain"), prompt: "red fox portrait" },
    { ...item("account-b", "job-other"), caption: caption("A red fox in the snow.") },
  ]);
  const ids = async (q: string) =>
    (
      await call(routes["/api/gallery"], {
        studioAccount: {
          userId: "account-a",
          role: "user",
          authenticated: true,
          features: {},
        },
        query: { q },
      })
    ).items
      .map((record) => record.jobId)
      .sort();
  assert.deepEqual(await ids("Fox SNOW"), ["job-fox"]);
  assert.deepEqual(await ids("red fox"), ["job-fox", "job-plain"]);
  assert.deepEqual(
    await ids("dusk private"),
    ["job-fox"],
    "words may come from caption and prompt",
  );
  assert.deepEqual(await ids("winter wildlife"), ["job-fox"], "and from the caption's tags");
});

test("search adds images that look like it to the text matches, and filters still apply", async () => {
  setGallery([
    { ...item("account-a", "job-cat"), model: "flux" },
    { ...item("account-a", "job-cat-sdxl"), model: "sdxl" },
    { ...item("account-a", "job-prompt"), model: "flux", prompt: "ginger cat" },
    { ...item("account-a", "job-other"), model: "flux" },
    { ...item("account-a", "ginger-cat"), uploaded: true },
    { ...item("account-a", "different-upload"), uploaded: true },
  ]);
  const looksLike = new Set(["/files/job-cat.png", "/files/job-cat-sdxl.png"]);
  near = (q) => {
    const keys =
      q === "ginger cat"
        ? looksLike
        : q === "ginger-cat.png"
          ? new Set(["/files/different-upload.png"])
          : null;
    return keys
      ? Object.assign((record: { url?: string }) => keys.has(record.url!), { keys })
      : null;
  };
  const ids = async (query: Record<string, unknown>) =>
    (
      await call(routes["/api/gallery"], {
        studioAccount: {
          userId: "account-a",
          role: "user",
          authenticated: true,
          features: {},
        },
        query,
      })
    ).items
      .map((record) => record.jobId)
      .sort();
  try {
    assert.deepEqual(await ids({ q: "ginger cat" }), ["job-cat", "job-cat-sdxl", "job-prompt"]);
    assert.deepEqual(await ids({ q: "ginger cat", model: "flux" }), ["job-cat", "job-prompt"]);
    assert.deepEqual(await ids({ q: "dog" }), [], "no look-alikes, no text match");
    assert.deepEqual(await ids({ uploads: "1", q: "ginger-cat.png" }), [
      "different-upload",
      "ginger-cat",
    ]);
    assert.deepEqual(await ids({ uploads: "1", q: "ginger-cat.png", textOnly: "1" }), [
      "ginger-cat",
    ]);
  } finally {
    near = () => null;
  }
});

test("origin filters retain ownership, other filters and stable cursors as matching results arrive", async () => {
  const ownerId = "origin-account";
  const request = {
    studioAccount: { userId: ownerId, role: "user", authenticated: true, features: {} },
    query: {},
  };
  const dream = (jobId: string, extra = {}) => ({
    ...item(ownerId, jobId),
    dream: { state: "kept" },
    prompt: "a lantern",
    rating: "liked",
    resultSet: { id: "origin-set", title: "Lanterns" },
    width: 1024,
    height: 1024,
    ...extra,
  });
  const rows = [
    dream("origin-z"),
    dream("origin-m"),
    dream("origin-a"),
    dream("origin-other-owner", { ownerId: "origin-stranger" }),
    dream("origin-pooled", { dream: { state: "unseen" } }),
    dream("origin-discarded", { dream: { state: "discarded" }, rating: "disliked" }),
    dream("origin-unrated", { rating: undefined }),
    dream("origin-video", { type: "video" }),
    dream("origin-other-model", { model: "other" }),
    dream("origin-other-set", { resultSet: { id: "other-set", title: "Other" } }),
    dream("origin-old", { createdAt: "2025-01-01" }),
    dream("origin-chat", { dream: undefined, chat: { conversationId: "chat" } }),
    dream("origin-unknown", { dream: undefined }),
  ];
  setGallery(rows);
  const query = {
    origin: "dream",
    q: "lantern",
    rating: "liked",
    type: "image",
    model: "test-model",
    set: "origin-set",
    since: "2026-01-01",
    size: "up-to-1k",
    aspect: "square",
    limit: "1",
  };
  const read = (extra = {}) =>
    call(routes["/api/gallery"], { ...request, query: { ...query, ...extra } });
  const ids = (page: Pick<GalleryResponse, "items">) => page.items.map((row) => row.id);
  const first = await read();
  assert.deepEqual(ids(first), ["origin-z-0"]);
  assert.equal(first.totalApprox, 3);
  const added = dream("origin-new", { createdAt: "2026-11-01" });
  setGallery([added, ...rows]);
  assert.deepEqual(ids(await read()), [added.id], "refresh includes new matching work");
  const rest = await read({ cursor: first.nextCursor, limit: "500" });
  assert.deepEqual(
    ids(rest),
    ["origin-m-0", "origin-a-0"],
    "quick select's later page keeps the same matches without repeats",
  );
  assert.equal(rest.hasMore, false);
  assert.equal(rest.totalApprox, 4);
  const all = await read({ origin: ["chat", "dream"], limit: "500" });
  assert.equal(all.items.length, 5);
  assert.ok(ids(all).includes("origin-chat-0"));
  assert.deepEqual(ids(await read({ origin: "chat", limit: "500" })), ["origin-chat-0"]);
  assert.deepEqual(ids(await read({ origin: "other", limit: "500" })), ["origin-unknown-0"]);
  assert.deepEqual(ids(await read({ origin: ["chat", "other"], limit: "500" })).sort(), [
    "origin-chat-0",
    "origin-unknown-0",
  ]);
  const disliked = await read({ rating: "disliked", limit: "500" });
  assert.deepEqual(ids(disliked), ["origin-discarded-0"]);
});

test("comparison filters page exact saved and Dream results within the account", async (t) => {
  const ownerId = "comparison-account";
  const other = "comparison-other";
  saveAccountPreferences(ownerId, { galleryWork: "queued" });
  const session = queue.createSession(ownerId);
  const pending = queue.enqueue(
    ownerId,
    session.id,
    { kind: "image", prompt: "a lantern" },
    "image",
  );
  const dated = (jobId: string, day: string, extra = {}) => ({
    ...item(ownerId, jobId),
    createdAt: `2026-11-${day}T00:00:00.000Z`,
    prompt: "a lantern",
    ...extra,
  });
  const batch = dated("comparison-batch", "04", { chat: { conversationId: "comparison-chat" } });
  const dream = dated("comparison-dream", "02", {
    dream: { state: "kept", pair: { id: "pair", side: 0 } },
  });
  setGallery([
    batch,
    { ...batch, id: "unchosen", index: 1, url: "/files/unchosen.png" },
    dated("comparison-job", "03"),
    dream,
    dated("only-compared-by-other", "05"),
    dated("comparison-stranger", "06", { ownerId: other }),
  ]);
  comparisons = [
    { ownerId, jobIds: [batch.jobId, "comparison-job", pending.id], itemIds: [batch.id, "", ""] },
    { ownerId: other, jobIds: ["only-compared-by-other", "comparison-stranger"] },
  ];
  t.after(() => {
    comparisons = [];
  });
  const read = (extra = {}) =>
    call(routes["/api/gallery"], {
      studioAccount: { userId: ownerId },
      query: { type: "image", q: "lantern", comparison: "compared", limit: "1", ...extra },
    });
  const first = await read();
  assert.deepEqual(
    first.items.map((row) => row.jobId),
    [pending.id, batch.jobId],
  );
  assert.equal(first.totalApprox, 3);
  const remaining = await read({ cursor: first.nextCursor, limit: "10" });
  assert.deepEqual(
    remaining.items.map((row) => row.id),
    ["comparison-job-0", dream.id],
  );
  const selected = await read({ select: "all" });
  assert.deepEqual(
    selected.items.map((row) => row.jobId),
    [pending.id, batch.jobId, "comparison-job", dream.jobId],
  );
  const standalone = await read({ comparison: "standalone", limit: "10" });
  assert.deepEqual(
    standalone.items.map((row) => row.id),
    ["only-compared-by-other-0", "unchosen"],
  );

  assert.equal(galleryStore.setGalleryViewed(ownerId, batch.id), true);
  const review = { unreviewed: "1", viewed: "unviewed", limit: "10" };
  const variety = await read({ ...review, sort: "variety", reviewSeed: "compared-review" });
  assert.deepEqual(
    new Set(variety.items.map(({ id }) => id)),
    new Set(["comparison-job-0", dream.id]),
  );
  const count = await read({ ...review, count: "1" });
  assert.equal(count.totalApprox, variety.items.length);
  assert.equal(count.items, undefined);
});

test("origin filters narrow queued and running tiles without hiding matching unfinished work", async () => {
  const ownerId = "origin-pending-account";
  saveAccountPreferences(ownerId, { galleryWork: "queued" });
  const session = queue.createSession(ownerId);
  const input = { kind: "image", prompt: "a lantern", chat: { conversationId: "chat" } };
  const waiting = queue.enqueue(ownerId, session.id, input, "image");
  const unknown = queue.enqueue(
    ownerId,
    session.id,
    { kind: "image", prompt: "a lantern" },
    "image",
  );
  const started = queue.enqueue(ownerId, session.id, input, "image");
  const running = {
    ...item(ownerId, started.id),
    status: "pending",
    chat: input.chat,
  };
  setGallery([running]);
  const read = (origin: string) =>
    call(routes["/api/gallery"], {
      studioAccount: { userId: ownerId, role: "user", authenticated: true, features: {} },
      query: { origin, q: "unfinished prompt", model: "unfinished model" },
    });
  const chat = await read("chat");
  assert.deepEqual(
    chat.items.map((item) => item.jobId),
    [waiting.id, running.jobId],
  );
  assert.deepEqual((await read("dream")).items, []);
  assert.equal((await read("")).items.length, 3);
  for (const job of [started, waiting, unknown]) queue.save({ ...job, status: "cancelled" });
});

test("queued work leads the first page, but a retry waits in its original's place", async () => {
  const ownerId = "retry-place-account";
  saveAccountPreferences(ownerId, { galleryWork: "queued" });
  const session = queue.createSession(ownerId);
  const input = { kind: "image", prompt: "a lantern" };
  const waiting = queue.enqueue(ownerId, session.id, input, "image");
  const retry = queue.enqueue(
    ownerId,
    session.id,
    input,
    "image",
    undefined,
    undefined,
    undefined,
    {
      galleryAt: "2026-10-15T00:00:00.000Z",
    },
  );
  setGallery([
    { ...item(ownerId, "newer"), createdAt: "2026-10-20T00:00:00.000Z" },
    { ...item(ownerId, "older"), createdAt: "2026-10-10T00:00:00.000Z" },
  ]);
  const get = (query: Record<string, unknown>) =>
    call(routes["/api/gallery"], {
      studioAccount: { userId: ownerId, role: "user", authenticated: true, features: {} },
      query,
    });
  const page = await get({});
  assert.deepEqual(
    page.items.map((row) => row.jobId),
    [waiting.id, "newer", retry.id, "older"],
  );
  assert.equal(page.items[2].createdAt, retry.createdAt);
  assert.equal(page.items[2].galleryAt, retry.galleryAt);
  assert.deepEqual(
    (await get({ select: "all", limit: "1" })).items.map((row) => row.jobId),
    [waiting.id, "newer", "older"],
    "a quick select includes queued tiles in the list, leaving a retry beyond page one to start",
  );
  for (const job of [waiting, retry]) queue.save({ ...job, status: "cancelled" });
});

test("Collections page finished account-owned chats and sets with a recent cover", async () => {
  const owner = "account-a";
  const other = "account-b";
  const result = (id: string, fields = {}) => ({ ...item(owner, id), ...fields });
  setGallery([
    result("first-study", {
      chat: { conversationId: "chat-one" },
      resultSet: { id: "study", title: "Coastal Study", index: 0 },
    }),
    result("second-study", {
      createdAt: "2026-10-20T00:00:00Z",
      chat: { conversationId: "chat-one" },
      title: "Fog Over the Breakwater",
      rating: "liked",
      resultSet: { id: "study", title: "Coastal Study", index: 1 },
      upscaleActive: true,
      upscale: { url: "/files/upscaled.png", thumbnailUrl: "/files/upscaled-thumb.png" },
    }),
    result("solo", {
      chat: { conversationId: "chat-two" },
      resultMetadata: { title: "Creek Walk" },
    }),
    result("video", {
      type: "video",
      chat: { conversationId: "chat-one" },
      title: "Coastal Motion",
    }),
    result("missing", { url: "", chat: { conversationId: "chat-one" } }),
    result("unseen", { dream: { state: "unseen" }, chat: { conversationId: "chat-one" } }),
    result("disliked", { rating: "disliked", chat: { conversationId: "chat-one" } }),
    result("upload", { uploaded: true, chat: { conversationId: "chat-one" } }),
    result("pending", { status: "pending", chat: { conversationId: "chat-two" } }),
    result("foreign", {
      ownerId: other,
      chat: { conversationId: "chat-one" },
      resultSet: { id: "study", title: "Private", index: 0 },
    }),
    ...Array.from({ length: 24 }, (_, i) =>
      result(`older-${i}`, {
        createdAt: "2026-10-01T00:00:00Z",
        chat: { conversationId: `chat-older-${i}` },
      }),
    ),
  ]);
  galleryStore.setGalleryResultMetadata(galleryStore.galleryItem("solo-0", owner)!, {
    title: "Creek Walk",
  } as Parameters<typeof galleryStore.setGalleryResultMetadata>[1]);
  const read = (userId: string | undefined, query = {}) =>
    call(routes["/api/gallery/collections"], {
      studioAccount: userId ? { userId } : undefined,
      query: { type: "image", group: "chats", ...query },
    });
  const first = await read(owner);
  assert.equal(first.collections.length, 24);
  assert.equal(first.nextOffset, 24);
  assert.equal(first.total, 26);
  assert.deepEqual(
    first.collections.slice(0, 2).map(({ id, title, count }) => ({ id, title, count })),
    [
      { id: "chat-one", title: "Coastal Study", count: 2 },
      { id: "chat-two", title: "Creek Walk", count: 1 },
    ],
  );
  assert.equal(first.collections[0].thumbnailUrl, "/files/upscaled-thumb.png");
  assert.deepEqual(await read(owner, { group: undefined }), { chats: 26, sets: 1 });
  assert.deepEqual(await read(other, { group: undefined }), { chats: 1, sets: 1 });
  assert.deepEqual(await read(undefined, { group: undefined }), { chats: 0, sets: 0 });
  assert.equal((await read(owner, { sort: "oldest" })).collections[0].id, "chat-older-0");
  assert.equal((await read(owner, { sort: "most" })).collections[0].id, "chat-one");
  assert.equal((await read(owner, { sort: "name" })).collections[0].title, "Coastal Study");
  assert.equal((await read(owner, { sort: "nameReverse" })).collections[0].title, "Untitled Chat");
  const small = await read(owner, { limit: "1", offset: "1" });
  assert.deepEqual(
    small.collections.map(({ id }) => id),
    ["chat-two"],
  );
  assert.equal(small.nextOffset, 2);
  const older = await read(owner, { before: "2026-10-01T23:59:59.999Z" });
  assert.equal(older.total, 24);
  const second = await read(owner, { offset: "24" });
  assert.equal(second.collections.length, 2);
  assert.equal(second.nextOffset, null);
  assert.equal(new Set([...first.collections, ...second.collections].map(({ id }) => id)).size, 26);
  const liked = await read(owner, { group: "sets", rating: "liked" });
  assert.equal(liked.total, 1);
  assert.deepEqual(
    liked.collections.map(({ id, count }) => ({ id, count })),
    [{ id: "study", count: 1 }],
  );
  const [set] = (await read(owner, { group: "sets", q: "breakwater" })).collections;
  assert.deepEqual(
    { title: set.title, subject: set.subject, count: set.count },
    { title: "Coastal Study", subject: "Fog Over the Breakwater", count: 2 },
  );
  assert.deepEqual(
    (await read(owner, { type: "video" })).collections.map(({ title }) => title),
    ["Coastal Motion"],
  );
  assert.deepEqual(
    (await read(other)).collections.map(({ title }) => title),
    ["Private"],
  );
  assert.deepEqual((await read(undefined)).collections, []);

  setGallery([
    result("original-batch", {
      createdAt: "2026-10-31T00:00:00Z",
      chat: { conversationId: "chat-one" },
      resultSet: { id: "original-batch", title: "Batch 1", index: 0 },
    }),
    result("coast", {
      createdAt: "2026-11-01T00:00:00Z",
      chat: { conversationId: "chat-one" },
      resultSet: { id: "beach", title: "Coastal Study", index: 0 },
    }),
    result("winter", {
      createdAt: "2026-11-02T00:00:00Z",
      url: "/files/winter.png",
      rating: "liked",
      chat: { conversationId: "chat-one" },
      resultSet: { id: "winter", title: "Winter Breakwater", index: 0 },
    }),
  ]);
  const [chat] = (await read(owner, { q: "coast" })).collections;
  assert.deepEqual(
    { title: chat.title, subject: chat.subject, url: chat.url, count: chat.count },
    { title: "Coastal Study", subject: "Winter Breakwater", url: "/files/winter.png", count: 3 },
  );
  const filtered = await read(owner, { q: "coast", rating: "liked" });
  assert.deepEqual(
    filtered.collections.map(({ title, count }) => ({ title, count })),
    [{ title: "Coastal Study", count: 1 }],
  );
  const [batch] = (await read(owner, { group: "sets", q: "Batch 1" })).collections;
  assert.equal(batch.title, "Batch 1");
});

test("Chat About This links only the account's own finished results", async () => {
  const pending = { ...item("account-a", "linking"), status: "pending", url: "" };
  setGallery([item("account-a", "linked"), pending, item("account-b", "private")]);
  const link = (userId: string | undefined, id: string) => {
    const route = findDirectRoute(app, "POST", `/api/gallery/items/${id}/link`);
    assert.ok(route);
    return route.run((userId ? { userId } : undefined) as RouteAccount, {
      params: route.params,
      query: {},
    });
  };
  assert.deepEqual(await link("account-a", "linked-0"), {
    status: 200,
    payload: { link: "https://studio.test/mcp/results/account-a/linked-0" },
  });
  for (const [userId, id] of [
    ["account-a", "private-0"],
    ["account-a", pending.id],
    [undefined, "linked-0"],
  ] as const)
    assert.equal((await link(userId, id)).status, 404);
});
