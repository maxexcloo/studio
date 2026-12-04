import assert from "node:assert/strict";
import test from "node:test";

import { ownerIdForRequest } from "../account/account-ownership.ts";
import {
  type Caption,
  type CaptionItem,
  type CaptionWriter,
  captionVersion,
  createCaptioner,
} from "./captions.ts";
import {
  type IdleDocument,
  dailyItems,
  passConcurrency,
  registerIdlePassRoutes,
} from "./idle-work.ts";

const image = (id: string, ownerId = "alice", extra: Partial<CaptionItem> = {}): CaptionItem => ({
  id,
  url: `/media/${id}.png`,
  type: "image",
  status: "done",
  ownerId,
  ...extra,
});
const settle = () => new Promise((resolve) => setImmediate(resolve));

/** A captioner over fakes: no model is called and no image is read. */
function fixture(items: CaptionItem[], saved: IdleDocument | null = null) {
  const state = {
    clock: Date.parse("2026-10-26T09:00:00Z"),
    items,
    enabled: true,
    idle: true,
    vision: true,
    text: "cloud" as "cloud" | "local",
    allowed: new Set(["alice", "bob"]),
    sent: [] as string[],
    fail: new Set<string>(),
    logs: [] as string[],
    saved,
    /** While set, replies wait until `release()`; `open` counts calls in flight. */
    hold: false,
    waiting: [] as (() => void)[],
    open: 0,
    most: 0,
  };
  const release = () => state.waiting.splice(0).forEach((resolve) => resolve());
  const writer: CaptionWriter = {
    supportsVision: async () => state.vision,
    caption: async ({ image: picture, signal }) => {
      state.sent.push(picture.data);
      state.most = Math.max(state.most, ++state.open);
      try {
        if (state.fail.has(picture.data)) throw new Error("HTTP 500");
        if (state.hold)
          await new Promise<void>((resolve, reject) => {
            state.waiting.push(resolve);
            signal?.addEventListener("abort", () => reject(new Error("cancelled")));
          });
        return { text: `a picture of ${picture.data}`, tags: ["picture"], model: "vision-model" };
      } finally {
        state.open -= 1;
      }
    },
  };
  const make = () =>
    createCaptioner({
      enabled: () => state.enabled,
      writer,
      idle: () => state.idle,
      allowed: (ownerId) => state.allowed.has(ownerId),
      text: () => ({ side: state.text, uncensored: false }),
      items: () => state.items,
      visible: (item) => !(item as { hidden?: boolean }).hidden,
      image: async (item) => ({ mime: "image/jpeg", data: item.id || "" }),
      save: (item, caption: Caption) => {
        state.items = state.items.map((entry) => (entry === item ? { ...entry, caption } : entry));
      },
      load: () => structuredClone(state.saved),
      persist: (document) => (state.saved = structuredClone(document)),
      now: () => state.clock,
      log: { info: (message) => state.logs.push(message) },
    });
  const later = () => (state.clock += 10_000);
  return { state, captioner: make(), make, later, release };
}
const old = { text: "earlier", model: "vision-model", at: "2026-10-01T08:00:00.000Z" };

test("captions the newest uncaptioned image, one at a time and at most one every 10 s", async () => {
  const { state, captioner, later } = fixture([
    image("new"),
    image("video", "alice", { type: "video" }),
    image("running", "alice", { status: "running" }),
    image("hidden", "alice", { hidden: true } as Partial<CaptionItem>),
    image("captioned", "alice", { caption: old }),
    image("old"),
  ]);
  assert.equal(await captioner.tick(), "done");
  assert.deepEqual(state.items[0].caption, {
    text: "a picture of new",
    tags: ["picture"],
    model: "vision-model",
    at: "2026-10-26T09:00:00.000Z",
    version: captionVersion(),
  });
  assert.deepEqual(
    Object.keys(state.items[0]).sort(),
    ["caption", "id", "ownerId", "status", "type", "url"],
    "nothing else on the record changes",
  );
  assert.equal(await captioner.tick(), "spaced");
  later();
  assert.equal(await captioner.tick(), "done");
  later();
  assert.equal(await captioner.tick(), "none", "outside a pass, older captions stay");
  assert.deepEqual(state.sent, ["new", "old"]);
});

test("waits while work runs and yields the moment work appears", async () => {
  const { state, captioner, later } = fixture([image("a"), image("b")]);
  const captionOf = (index: number) => state.items[index].caption;
  state.idle = false;
  assert.equal(await captioner.tick(), "busy");
  assert.deepEqual(state.sent, []);

  state.idle = true;
  state.hold = true;
  const running = captioner.tick();
  await settle();
  assert.equal(await captioner.tick(), "busy", "one caption at a time");
  captioner.interrupt();
  assert.equal(await running, "yielded");
  assert.equal(captionOf(0), undefined, "a yielded image is tried again later");

  state.hold = false;
  later();
  assert.equal(await captioner.tick(), "done");
  assert.equal(captionOf(0)?.text, "a picture of a");
});

test("text work that starts mid-caption makes it step aside within a second", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const { state, captioner } = fixture([image("a")]);
  state.hold = true;
  const running = captioner.tick();
  await settle();
  state.idle = false;
  t.mock.timers.tick(1000);
  assert.equal(await running, "yielded");
  assert.equal(state.items[0].caption, undefined);
});

test("skips owners whose local text model can't read images, the switch off and accounts without the assistant", async () => {
  const { state, captioner, later } = fixture([image("bob-1", "bob"), image("alice-1")]);
  state.text = "local";
  state.vision = false;
  assert.equal(await captioner.tick(), "none");
  assert.deepEqual(state.sent, []);

  state.text = "cloud";
  state.enabled = false;
  later();
  assert.equal(await captioner.tick(), "off");

  state.enabled = true;
  state.allowed.delete("bob");
  later();
  assert.equal(await captioner.tick(), "done");
  later();
  assert.equal(await captioner.tick(), "none");
  assert.deepEqual(state.sent, ["alice-1"], "bob's image never reaches the model");
  assert.equal(state.items[0].caption, undefined);
});

test("resumes captioning past the previous daily cap", async () => {
  const { state, captioner } = fixture([image("waiting")], {
    trickle: { day: new Date("2026-10-26T09:00:00Z").toDateString(), count: dailyItems },
  });
  assert.equal(await captioner.tick(), "done");
  assert.equal(state.items[0].caption?.text, "a picture of waiting");
});

test("an image that fails is skipped; failures in a row pause instead of skipping everything", async () => {
  const { state, captioner, later } = fixture([image("broken"), image("fine")]);
  state.fail.add("broken");
  assert.equal(await captioner.tick(), "failed");
  later();
  assert.equal(await captioner.tick(), "done");
  assert.equal(state.items[1].caption?.text, "a picture of fine");
  later();
  assert.equal(await captioner.tick(), "none");

  const down = fixture([image("a"), image("b"), image("c"), image("d")]);
  for (const id of ["a", "b", "c", "d"]) down.state.fail.add(id);
  assert.equal(await down.captioner.tick(), "failed");
  down.later();
  assert.equal(await down.captioner.tick(), "failed");
  down.later();
  assert.equal(await down.captioner.tick(), "failing");
  down.later();
  assert.equal(await down.captioner.tick(), "failing", "waits a minute before trying again");
  assert.match((await down.captioner.status()).reason, /failing \(HTTP 500\)/);
  down.state.fail.clear();
  down.state.clock += 60_000;
  assert.equal(await down.captioner.tick(), "done");
  assert.equal(down.state.items[0].caption?.text, "a picture of a", "the paused images come back");
});

test("catch-up can retry the last failed item without counting it twice in the finished pass", async () => {
  const { state, captioner } = fixture([image("mine"), image("other", "bob")]);
  state.fail.add("mine");
  captioner.startPass("outdated", "alice");
  await captioner.settled();
  const first = await captioner.status("alice");
  assert.deepEqual(
    [first.state, first.failed, first.total, first.remaining, first.scopes.outdated],
    ["finished", 1, 1, 0, 1],
  );
  assert.equal((await captioner.status("bob")).scopes.outdated, 1);

  state.fail.clear();
  captioner.startPass("outdated", "alice");
  await captioner.settled();
  const retried = await captioner.status("alice");
  assert.deepEqual([retried.done, retried.failed, retried.scopes.outdated], [1, 0, 0]);
  assert.deepEqual(state.sent, ["mine", "mine"]);
});

test("a pass captions everything flat out, two at a time, including older captions", async () => {
  const { state, captioner, release } = fixture([
    image("a"),
    image("b"),
    image("current", "alice", {
      caption: { ...old, tags: [], version: captionVersion() },
    }),
    image("outdated", "alice", { caption: old }),
    image("bob-1", "bob"),
    image("d"),
  ]);
  state.allowed.delete("bob");
  assert.deepEqual((await captioner.status()).remaining, 4);
  assert.equal((await captioner.status()).state, "ready");
  state.hold = true;
  captioner.startPass("outdated");
  for (let wait = 0; wait < 5; wait++) await settle();
  assert.equal(state.open, passConcurrency, "two in flight at once");
  assert.equal((await captioner.status()).state, "running");
  release();
  for (let wait = 0; wait < 10 && state.sent.length < 4; wait++) {
    await settle();
    release();
  }
  state.hold = false;
  release();
  await captioner.settled();
  assert.equal(state.most, passConcurrency);
  assert.deepEqual(state.sent.sort(), ["a", "b", "d", "outdated"], "no spacing, no current ones");
  const status = await captioner.status();
  assert.deepEqual(
    [status.state, status.done, status.total, status.remaining, status.failed],
    ["finished", 4, 4, 0, 0],
  );
  assert.equal(state.saved?.pass?.state, "finished");
  assert.equal(state.items[3].caption?.version, captionVersion());
  assert.equal(state.saved?.trickle?.count || 0, 0, "a pass doesn't use the trickle's day");
});

test("a pass takes only missing captions, or redoes every caption once", async () => {
  const current = { ...old, tags: [], version: captionVersion() };
  const items = () => [
    image("new"),
    image("current", "alice", { caption: current }),
    image("outdated", "alice", { caption: old }),
  ];
  const missing = fixture(items());
  assert.deepEqual((await missing.captioner.status()).scopes, {
    all: 3,
    outdated: 2,
    missing: 1,
  });
  missing.captioner.startPass("missing");
  await missing.captioner.settled();
  assert.deepEqual(missing.state.sent, ["new"]);
  assert.equal((await missing.captioner.status()).scope, "missing");

  const all = fixture(items());
  all.captioner.startPass("all");
  await all.captioner.settled();
  assert.deepEqual(all.state.sent.sort(), ["current", "new", "outdated"], "each once");
  assert.deepEqual(
    [(await all.captioner.status()).state, (await all.captioner.status()).remaining],
    ["finished", 0],
  );
});

test("a pass yields to work, reports waiting and resumes once idle", async () => {
  const { state, captioner } = fixture([image("a"), image("b"), image("c")]);
  state.hold = true;
  captioner.startPass("outdated");
  for (let wait = 0; wait < 5; wait++) await settle();
  assert.equal(state.open, 2);
  state.idle = false;
  captioner.interrupt();
  await captioner.settled();
  assert.equal(state.open, 0, "both step aside at once");
  assert.equal(state.items.filter((item) => item.caption).length, 0);
  assert.equal((await captioner.status()).state, "waiting");
  assert.equal(await captioner.tick(), "busy");

  state.idle = true;
  state.hold = false;
  assert.equal(await captioner.tick(), "done");
  await captioner.settled();
  assert.equal((await captioner.status()).state, "finished");
  assert.equal(state.items.filter((item) => item.caption).length, 3);
});

test("a stopped pass stays stopped across a restart; a running one resumes", async () => {
  const { state, captioner, make } = fixture([image("a"), image("b"), image("c")]);
  state.hold = true;
  captioner.startPass("outdated");
  await settle();
  captioner.stopPass();
  await captioner.settled();
  assert.equal(state.saved?.pass?.state, "stopped");
  const restarted = make();
  assert.deepEqual(
    [(await restarted.status()).state, (await restarted.status()).remaining],
    ["stopped", 3],
  );
  state.hold = false;
  assert.equal(await restarted.tick(), "done", "the trickle carries on");
  assert.equal(await restarted.tick(), "spaced");

  restarted.startPass("outdated");
  state.hold = true;
  await settle();
  const resumed = make();
  assert.equal(state.saved?.pass?.state, "running");
  state.hold = false;
  restarted.stop();
  restarted.interrupt();
  await restarted.settled();
  assert.equal(await resumed.tick(), "done", "no spacing after a restart mid-pass");
  await resumed.settled();
  assert.equal((await resumed.status()).state, "finished");
});

test("an account-scoped caption pass checks permissions, survives restart and keeps its own progress", async () => {
  const { state, captioner, make } = fixture([
    image("other", "bob", { caption: old }),
    image("mine", "alice", { caption: old }),
    image("fresh"),
  ]);
  state.idle = false;

  type Handler = Parameters<Parameters<typeof registerIdlePassRoutes>[0]["post"]>[1];
  const handlers = new Map<string, Handler>();
  const route = "/api/gallery/captions";
  const app = {
    get: (path: string, handler: Handler) => handlers.set(path, handler),
    post: (path: string, handler: Handler) => handlers.set(path, handler),
  };
  let admin = true;
  registerIdlePassRoutes(app, route, {
    work: captioner,
    requireAdmin: (_req, res) => {
      if (!admin) res.status(403).json({ error: "Administrators only." });
      return admin;
    },
    accounts: { own: ownerIdForRequest, has: (id) => ["alice", "bob"].includes(id) },
  });
  const request = async (
    path: string,
    userId: string,
    owner?: string,
    body?: Record<string, unknown>,
  ) => {
    let reply: unknown;
    let status = 200;
    const req = { studioAccount: { userId }, query: { owner }, body };
    const res = {
      status: (code: number) => {
        status = code;
        return res;
      },
      json: (value: unknown) => (reply = value),
    };
    await handlers.get(route + path)!(req, res);
    if (status !== 200) throw Object.assign(new Error("Pass request rejected"), { status });
    return reply as Awaited<ReturnType<typeof captioner.status>>;
  };

  admin = false;
  await assert.rejects(request("", "bob"), { status: 403 });
  await assert.rejects(request("/start", "bob", "alice"), { status: 403 });
  admin = true;
  await assert.rejects(request("/start", "bob", "unknown"), { status: 400 });
  const counts = await request("", "alice");
  assert.equal(counts.active, false);
  assert.deepEqual(
    { ...counts.ownerScopes },
    {
      alice: { all: 2, outdated: 2, missing: 1 },
      bob: { all: 1, outdated: 1, missing: 0 },
    },
  );
  const own = await request("/start", "alice", "me", { scope: "outdated", ownerId: "bob" });
  assert.equal(state.saved?.pass?.ownerId, "alice");
  assert.equal(own.active, true);
  await request("/stop", "alice", "me");
  const started = await request("/start", "bob", "alice", { scope: "outdated" });
  assert.equal(state.saved?.pass?.ownerId, "alice");
  assert.deepEqual(started.scopes, { all: 2, outdated: 2, missing: 1 });
  assert.equal(started.ownerScopes, undefined);
  assert.equal(started.active, true);
  const other = await request("", "bob", "me");
  assert.deepEqual([other.active, other.blocked, other.done, other.remaining], [false, true, 0, 1]);
  await assert.rejects(request("/stop", "bob", "me"), { status: 409 });
  await assert.rejects(request("/start", "bob", "me"), { status: 409 });
  assert.throws(() => captioner.stopPass(), { status: 409 });
  await captioner.settled();

  const restarted = make();
  state.idle = true;
  await restarted.tick();
  await restarted.settled();
  assert.deepEqual(state.sent.sort(), ["fresh", "mine"]);
  assert.deepEqual(state.items[0].caption, old);
  const done = await restarted.status("alice");
  assert.deepEqual([done.state, done.done, done.total, done.remaining], ["finished", 2, 2, 0]);
  const global = await restarted.status();
  assert.equal(global.done, 0);
  assert.equal(global.remaining, 1);
});

test("stopping a personal caption pass leaves another owner's automatic caption running", async () => {
  const { state, captioner, release } = fixture([image("other", "bob"), image("mine")]);
  state.hold = true;
  const trickle = captioner.tick();
  await settle();
  assert.deepEqual(state.sent, ["other"]);
  captioner.startPass("outdated", "alice");
  await settle();
  assert.deepEqual(state.sent, ["other", "mine"]);
  captioner.stopPass("alice");
  await captioner.settled();
  assert.equal(state.open, 1);
  const stopped = await captioner.status("alice");
  assert.deepEqual([stopped.state, stopped.done, stopped.remaining], ["stopped", 0, 1]);
  assert.equal(state.items[1].caption, undefined);
  release();
  assert.equal(await trickle, "done");
  assert.equal(state.items[0].caption?.version, captionVersion());
});

test("status counts the gallery again only once it changes", async () => {
  let items = [image("a"), image("b")];
  let walks = 0;
  let changes = 0;
  const captioner = createCaptioner({
    enabled: () => true,
    writer: null,
    idle: () => true,
    allowed: () => true,
    text: () => ({ side: "cloud", uncensored: false }),
    items: () => {
      walks += 1;
      return items;
    },
    changes: () => changes,
    visible: () => true,
    image: async (item) => ({ mime: "image/jpeg", data: item.id || "" }),
    save: () => {},
    load: () => null,
    persist: () => {},
    log: { info: () => {} },
  });
  assert.equal((await captioner.status()).remaining, 2);
  const counted = walks;
  assert.equal((await captioner.status()).remaining, 2);
  assert.equal(walks, counted, "a second status reuses the count");
  items = [...items, image("c")];
  changes += 1;
  assert.equal((await captioner.status()).remaining, 3);
});
