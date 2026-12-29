import { afterAll, beforeEach, expect, test, vi } from "vitest";

import { StudioError, unreachable, uploadStopped } from "../../api/client";

const { events } = vi.hoisted(() => ({
  events: [] as [string, (payload: never) => void][],
}));
vi.mock("../../app/gallery-state", () => ({
  perKind: (make: () => unknown) => ({ image: make(), discards: make() }),
}));
vi.mock("../../queries/events", () => ({
  connection: () => "live",
  onEvent: (type: string, handle: (payload: never) => void) => events.push([type, handle]),
}));

const emit = (type: string, payload: object) =>
  events.forEach(([on, handle]) => on === type && handle(payload as never));

vi.mock("@tanstack/solid-query", async (original) => ({
  ...(await original<object>()),
  useMutation: (options: () => { mutationFn: unknown }) => ({
    mutate: options().mutationFn,
    isPending: false,
  }),
}));

type Sent = { action?: string; ids: number[] };
const sent: { path: string; body: Sent }[] = [];
const answers = { bulk: (body: Sent): unknown => body.ids.map((id) => ({ id })) };
vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
  const body = JSON.parse(init.body as string) as Sent;
  sent.push({ path, body });
  return Response.json(path.endsWith("/bulk") ? answers.bulk(body) : {});
});
afterAll(() => void vi.unstubAllGlobals());
beforeEach(() => void (sent.length = 0));

const range = (from: number, count: number) => Array.from({ length: count }, (_, i) => from + i);
const load = async () => {
  Object.assign(globalThis, { window: globalThis });
  const { createRoot, flush } = await import("solid-js");
  const state = await import("../../app/selected");
  const { useBulkRun } = await import("./bulk-run");
  const { notice } = await import("../../ui/toast");
  const select = (ids: number[]) => (state.setSelection("image", ids), flush());
  return { createRoot, flush, notice, select, state, useBulkRun };
};

test("Undo gives back every rating Studio says 300 items had, none of them loaded", async () => {
  const { createRoot, flush, notice, select, useBulkRun } = await load();
  const had = (id: number) => ["star", "hide", "neutral"][id % 3]!;
  const verdicts = new Map(range(1, 300).map((id) => [id, had(id)]));
  answers.bulk = ({ action, ids }) =>
    ids.map((id) => {
      const was = verdicts.get(id);
      verdicts.set(id, action!);
      return { id, was };
    });
  const { bulk, dispose } = createRoot((dispose) => ({
    bulk: useBulkRun(() => "image"),
    dispose,
  }));
  select(range(1, 300));
  bulk.run("hide");
  await vi.waitFor(() => (flush(), expect(notice()?.message).toBe("300 items disliked")));
  expect(sent.map((s) => s.body.ids.length)).toEqual([100, 100, 100]);
  notice()!.action!.onClick();
  await vi.waitFor(() => {
    for (const [id, verdict] of verdicts) expect(verdict).toBe(had(id));
  });
  dispose();
});

test("What fails partway stays selected and is told beside Undo", async () => {
  const { createRoot, flush, notice, select, state, useBulkRun } = await load();
  answers.bulk = ({ ids }) => {
    if (ids.includes(101)) throw new TypeError("offline");
    return ids.map((id) => ({ id, was: "neutral" }));
  };
  const { bulk, dispose } = createRoot((dispose) => ({
    bulk: useBulkRun(() => "image"),
    dispose,
  }));
  select(range(1, 150));
  bulk.run("hide");
  await vi.waitFor(() => (flush(), expect(notice()?.message).toContain("100 items disliked")));
  expect(notice()!.message).toContain("50 items couldn't be disliked");
  expect([...state.selection("image")]).toEqual(range(101, 50));
  dispose();
});

test("An item deleted elsewhere leaves every selection", async () => {
  const { flush, select, state } = await load();
  state.setEverything("image", "kind=image", range(1, 150));
  flush();
  emit("media.deleted", { id: 2 });
  emit("media.deleted", { id: 3 });
  emit("gallery.purged", { ids: [4, 5] });
  flush();
  expect(state.selection("image").size).toBe(146);
  expect(state.chosen("image")).toEqual({ query: "kind=image", upTo: 150, except: [] });
  select([]);
});

test("150 hand-picked items are collected a hundred a request", async () => {
  const { createRoot } = await load();
  const { useAddToCollection } = await import("../../queries/views");
  const { add, dispose } = createRoot((dispose) => ({ add: useAddToCollection(), dispose }));
  await add.mutate({ collection: "c", media: { ids: range(1, 150) } });
  dispose();
  expect(sent.map((s) => s.body.ids.length)).toEqual([100, 50]);
});

test("A failed upload is named and the rest still go, until Studio can't be reached", async () => {
  const { sendEach } = await import("./send-each");
  const files = ["a.png", "b.mp4", "c.png", "d.png"].map((name) => new File(["x"], name));
  const lost = (message = unreachable) => new StudioError("POST /api/media/import", 0, message);
  const run = async (fail: Record<string, string | Error>, reachable = true) => {
    const tried: string[] = [];
    const result = await sendEach(
      files,
      async ({ name }) => {
        tried.push(name);
        if (fail[name] instanceof Error) throw fail[name];
        return fail[name];
      },
      async () => reachable,
    );
    return { ...result, tried: tried.length };
  };
  expect(await run({ "b.mp4": "File is too large" })).toEqual({
    sent: 3,
    problem: "b.mp4: File is too large",
    tried: 4,
  });
  // Studio closing the connection on one file still answers for the others.
  expect(await run({ "b.mp4": lost() })).toMatchObject({ sent: 3, tried: 4 });
  expect(await run({ "b.mp4": lost() }, false)).toEqual({
    sent: 1,
    problem: `3 files weren't sent: ${unreachable}`,
    tried: 2,
  });
  expect(await run({ "b.mp4": lost(uploadStopped) })).toMatchObject({ sent: 1, tried: 2 });
});
