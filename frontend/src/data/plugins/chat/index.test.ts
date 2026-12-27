import { QueryClient, QueryObserver } from "@tanstack/query-core";
import { expect, test, vi } from "vitest";

import { createRegistry } from "../registry.ts";
import chat from "./index.ts";
import { chatKeys, chatQueries, type Drafts, type Thread } from "./queries.ts";

const conversation = {
  id: "c1",
  model: "m",
  status: "running",
  title: "T",
  updatedAt: 1,
  preview: "Hello",
};

test("a reply streams into a draft that its saved message replaces once", () => {
  const client = new QueryClient();
  const registry = createRegistry([chat]);
  const emit = (type: string, payload: unknown) =>
    registry.handle(client, { payload, type } as Parameters<typeof registry.handle>[1]);
  client.setQueryData<Thread>(chatKeys.conversation("c1"), {
    conversation,
    messages: [],
    draft: null,
    nextAfter: 0,
  });

  emit("chat.thinking", { conversationId: "c1", text: "Greet ", turn: "t1" });
  emit("chat.thinking", { conversationId: "c1", text: "them.", turn: "t1" });
  emit("chat.delta", { conversationId: "c1", text: "Hel", turn: "t1" });
  emit("chat.delta", { conversationId: "c1", text: "lo", turn: "t1" });
  expect(client.getQueryData<Drafts>(chatKeys.drafts)?.c1).toEqual({
    text: "Hello",
    thinking: "Greet them.",
    turn: "t1",
  });

  const message = { content: "Hello", id: 7, role: "assistant", turn: "t1" };
  emit("chat.message", { conversationId: "c1", message });
  emit("chat.message", { conversationId: "c1", message });
  expect(client.getQueryData<Drafts>(chatKeys.drafts)?.c1).toBeUndefined();
  expect(client.getQueryData<Thread>(chatKeys.conversation("c1"))?.messages).toEqual([message]);

  const queued = { content: "Also", id: 8, queue: "next", role: "user", turn: "t1" };
  emit("chat.message", { conversationId: "c1", message: queued });
  emit("chat.message", { conversationId: "c1", message: { ...queued, queue: "steer" } });
  expect(client.getQueryData<Thread>(chatKeys.conversation("c1"))?.messages).toEqual([
    message,
    { ...queued, queue: "steer" },
  ]);
});

test("a reply written again leaves nothing of its last attempt", () => {
  const client = new QueryClient();
  const registry = createRegistry([chat]);
  const emit = (type: string, payload: unknown) =>
    registry.handle(client, { payload, type } as Parameters<typeof registry.handle>[1]);
  emit("chat.thinking", { conversationId: "c1", text: "First try.", turn: "t1" });
  emit("chat.draft.dropped", { conversationId: "c1" });
  emit("chat.thinking", { conversationId: "c1", text: "Second try.", turn: "t1" });
  expect(client.getQueryData<Drafts>(chatKeys.drafts)?.c1).toEqual({
    text: "",
    thinking: "Second try.",
    turn: "t1",
  });
});

test("a finished turn settles its conversation in the list and the open thread", () => {
  const client = new QueryClient();
  const registry = createRegistry([chat]);
  const running = { ...conversation, turn: "t1" };
  client.setQueryData(chatKeys.conversations, {
    pageParams: [undefined],
    pages: [{ items: [running], nextAfter: "" }],
  });
  client.setQueryData<Thread>(chatKeys.conversation("c1"), {
    conversation: running,
    messages: [],
    draft: null,
    nextAfter: 0,
  });
  registry.handle(client, {
    payload: { conversationId: "c1", error: "Failed", status: "failed", turn: "t1" },
    type: "chat.turn",
  } as Parameters<typeof registry.handle>[1]);
  const thread = client.getQueryData<Thread>(chatKeys.conversation("c1"));
  expect(thread?.conversation).toMatchObject({ error: "Failed", status: "failed" });
  const list = client.getQueryData<{ pages: { items: (typeof running)[] }[] }>(
    chatKeys.conversations,
  );
  expect(list?.pages[0]?.items[0]?.status).toBe("failed");
});

test("a search keeps a renamed conversation in place and drops a deleted one", () => {
  const client = new QueryClient();
  const registry = createRegistry([chat]);
  const emit = (type: string, payload: unknown) =>
    registry.handle(client, { payload, type } as Parameters<typeof registry.handle>[1]);
  const other = { ...conversation, id: "c2", title: "Other Fox" };
  client.setQueryData(chatKeys.search({ q: "fox" }), {
    pageParams: [undefined],
    pages: [{ items: [other, conversation], nextAfter: "" }],
  });
  emit("chat.conversation.changed", { ...conversation, title: "Fox Renamed" });
  emit("chat.conversation.deleted", { id: "c2" });
  const search = client.getQueryData<{ pages: { items: (typeof conversation)[] }[] }>(
    chatKeys.search({ q: "fox" }),
  );
  expect(search?.pages[0]?.items.map(({ title }) => title)).toEqual(["Fox Renamed"]);
});

test("a conversation pinned while a search loads shows pinned in what it brings", async () => {
  const client = new QueryClient();
  const registry = createRegistry([chat]);
  let answer = (_: Response) => {};
  vi.stubGlobal("fetch", () => new Promise<Response>((resolve) => (answer = resolve)));
  const search = client.fetchInfiniteQuery(chatQueries.conversations({ q: "fox" }));
  await vi.waitFor(() => expect(client.isFetching()).toBe(1));
  registry.handle(client, {
    payload: { ...conversation, pinned: true },
    type: "chat.conversation.changed",
  } as Parameters<typeof registry.handle>[1]);
  answer(Response.json({ items: [conversation], nextAfter: "" }));
  await search;
  await vi.waitFor(() =>
    expect(
      client.getQueryData<{ pages: { items: { pinned?: boolean }[] }[] }>(
        chatKeys.search({ q: "fox" }),
      )?.pages[0]?.items[0]?.pinned,
    ).toBe(true),
  );
  vi.unstubAllGlobals();
});

test("next steps written in the background fill the item's menu for their mode", () => {
  const client = new QueryClient();
  const registry = createRegistry([chat]);
  const written = { mediaId: 4, mode: "", steps: [{ label: "Add Rain", request: "Add rain." }] };
  client.setQueryData(chatKeys.nextSteps(4, ""), { status: "writing" });
  registry.handle(client, { payload: written, type: "chat.next-steps" } as Parameters<
    typeof registry.handle
  >[1]);
  expect(client.getQueryData(chatKeys.nextSteps(4, ""))).toEqual(written);
});

test("a failure to write next steps counts when it comes before the answer that they are being written", async () => {
  const client = new QueryClient();
  const registry = createRegistry([chat]);
  const failed = { mediaId: 4, mode: "", error: "No reply" };
  const writing = { status: "writing" };
  const fail = () =>
    registry.handle(client, { payload: failed, type: "chat.next-steps" } as Parameters<
      typeof registry.handle
    >[1]);
  const fetched = vi.fn(async () => Response.json(writing, { status: 202 }));
  vi.stubGlobal("fetch", fetched);
  fetched.mockImplementationOnce(async () => {
    fail();
    return Response.json(writing, { status: 202 });
  });
  const ask = () => client.fetchQuery({ ...chatQueries.nextSteps(4, ""), staleTime: 0 });
  expect(await ask()).toEqual(failed);
  // Asked again, the old failure gives way to the new writing.
  expect(await ask()).toEqual(writing);
  vi.unstubAllGlobals();
});

test("a recreation written in the background fills its item and model", () => {
  const client = new QueryClient();
  const registry = createRegistry([chat]);
  const written = { mediaId: 4, model: "krea", prompt: "A red barn at noon." };
  client.setQueryData(chatKeys.recreation(4, "krea"), { status: "writing" });
  registry.handle(client, { payload: written, type: "chat.recreation" } as Parameters<
    typeof registry.handle
  >[1]);
  expect(client.getQueryData(chatKeys.recreation(4, "krea"))).toEqual(written);
});

test("removed messages leave the open thread, and queued ones still wait", () => {
  const client = new QueryClient();
  const registry = createRegistry([chat]);
  const message = (id: number) => ({ content: "", id, role: "user", turn: "t1" });
  const queued = { ...message(4), queue: "next" };
  client.setQueryData<Thread>(chatKeys.conversation("c1"), {
    conversation,
    messages: [message(1), message(2), message(3), queued],
    draft: null,
    nextAfter: 0,
  });
  registry.handle(client, {
    payload: { after: 1, conversationId: "c1" },
    type: "chat.messages.removed",
  } as Parameters<typeof registry.handle>[1]);
  expect(client.getQueryData<Thread>(chatKeys.conversation("c1"))?.messages).toEqual([
    message(1),
    queued,
  ]);
});

test("a message saved while the thread is loading shows once the load ends", async () => {
  const client = new QueryClient();
  const registry = createRegistry([chat]);
  const emit = (type: string, payload: unknown) =>
    registry.handle(client, { payload, type } as Parameters<typeof registry.handle>[1]);
  // The thread was read before the message was saved, so the load ends without it.
  let finish!: (thread: Thread) => void;
  const loading = client.fetchQuery({
    queryKey: chatKeys.conversation("c1"),
    queryFn: () => new Promise<Thread>((resolve) => (finish = resolve)),
  });
  const message = { content: "Hi", id: 3, role: "user", turn: "t1" };
  emit("chat.message", { conversationId: "c1", message });
  finish({ conversation, messages: [], draft: null, nextAfter: 0 });
  await loading;
  await Promise.resolve();
  expect(client.getQueryData<Thread>(chatKeys.conversation("c1"))?.messages).toEqual([message]);
});

test("a trail step waits for its event, and a gap in the events leaves it unknown", async () => {
  const client = new QueryClient();
  const registry = createRegistry([chat]);
  const heard = (key: string) => {
    const results: { error: Error | null; jobs?: number[] }[] = [];
    new QueryObserver(client, chatQueries.trailStep("trail:t1", key)).subscribe((r) =>
      results.push({ error: r.error, jobs: r.data?.jobIds }),
    );
    return results;
  };
  const written = heard("1"),
    lost = heard("2");
  expect([...written, ...lost]).toEqual([]);
  registry.handle(client, {
    payload: { jobIds: [7], key: "1", trail: "trail:t1", varied: false },
    type: "chat.trail-step",
  } as Parameters<typeof registry.handle>[1]);
  await vi.waitFor(() => expect(written.at(-1)).toEqual({ error: null, jobs: [7] }));
  expect(lost).toEqual([]);
  await client.invalidateQueries();
  await vi.waitFor(() => expect(lost.at(-1)?.error?.message).toMatch(/lost touch/));
});

test("a deleted character leaves the open threads that kept it", () => {
  const client = new QueryClient();
  const registry = createRegistry([chat]);
  client.setQueryData<Thread>(chatKeys.conversation("c1"), {
    conversation: { ...conversation, characters: [3, 5] },
    messages: [],
    draft: null,
    nextAfter: 0,
  });
  registry.handle(client, { payload: { id: 5 }, type: "character.deleted" } as Parameters<
    typeof registry.handle
  >[1]);
  expect(client.getQueryData<Thread>(chatKeys.conversation("c1"))?.conversation.characters).toEqual(
    [3],
  );
});
