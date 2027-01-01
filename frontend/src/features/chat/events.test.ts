import { QueryClient } from "@tanstack/query-core";
import { expect, test, vi } from "vitest";

import { createRegistry } from "../../data/plugins/registry.ts";
import {
  chatKeys,
  chatQueries,
  type Drafts,
  type Reads,
  type Thread,
} from "./conversation/cache.ts";
import chat from "./events.ts";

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

test("text sent or cleared on another device has its thread read again, and nothing else changes it", async () => {
  const client = new QueryClient();
  const registry = createRegistry([chat]);
  const emit = (type: string, payload: unknown) =>
    registry.handle(client, { payload, type } as Parameters<typeof registry.handle>[1]);
  const unsent = () =>
    client.getQueryData<Thread>(chatKeys.conversation("c1"))?.conversation.unsent;
  const reads = (thread: object) =>
    vi.stubGlobal("fetch", async () => Response.json({ conversation: thread, messages: [] }));
  reads({ ...conversation, unsent: "Half a thought" });
  await client.fetchQuery(chatQueries.conversation("c1"));
  emit("chat.conversation.changed", conversation);
  expect(unsent()).toBe("Half a thought");
  reads(conversation);
  emit("chat.unsent.cleared", { conversationId: "c1" });
  await vi.waitFor(() => expect(unsent()).toBe(""));
  vi.unstubAllGlobals();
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

test("a chat keeps its summary through changes that don't say it", () => {
  const client = new QueryClient();
  const registry = createRegistry([chat]);
  const emit = (change: object) =>
    registry.handle(client, {
      payload: { ...conversation, ...change },
      type: "chat.conversation.changed",
    } as Parameters<typeof registry.handle>[1]);
  const now = () => client.getQueryData<Thread>(chatKeys.conversation("c1"))?.conversation;
  client.setQueryData<Thread>(chatKeys.conversation("c1"), {
    conversation,
    messages: [],
    draft: null,
    nextAfter: 0,
  });
  emit({ roomLeft: 0, summary: "Red herons.", summaryTo: 5 });
  emit({ status: "idle", roomLeft: 0 });
  expect(now()).toMatchObject({ roomLeft: 0, status: "idle", summary: "Red herons." });
  emit({ summary: "Blue herons.", summaryTo: 5 });
  expect(now()).toMatchObject({ summary: "Blue herons.", summaryTo: 5 });
  // Another model's room isn't known yet.
  expect(now()?.roomLeft).toBeUndefined();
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

test("what a chat makes joins what it has made as it finishes, and leaves once deleted", () => {
  const client = new QueryClient();
  const registry = createRegistry([chat]);
  const emit = (type: string, payload: unknown) =>
    registry.handle(client, { payload, type } as Parameters<typeof registry.handle>[1]);
  const made = () => client.getQueryData<{ ids?: number[] }>(chatKeys.results("c1"))?.ids;
  // A chat not read yet stays unread.
  emit("media.created", { id: 1, origin: "chat", originRef: "c1" });
  expect(made()).toBeUndefined();
  client.setQueryData(chatKeys.results("c1"), { ids: [1] });
  emit("media.created", { id: 2, origin: "chat", originRef: "c1" });
  emit("media.created", { id: 2, origin: "chat", originRef: "c1" });
  emit("media.created", { id: 3, origin: "chat", originRef: "c2" });
  emit("media.created", { hidden: true, id: 4, origin: "chat", originRef: "c1" });
  expect(made()).toEqual([1, 2]);
  emit("media.deleted", { id: 1 });
  emit("gallery.purged", { ids: [2] });
  expect(made()).toEqual([]);
});

test("a chat read on another device reads so here, and a deleted one is forgotten", async () => {
  const client = new QueryClient();
  const registry = createRegistry([chat]);
  const emit = (type: string, payload: unknown) =>
    registry.handle(client, { payload, type } as Parameters<typeof registry.handle>[1]);
  const reads = () => client.getQueryData<Reads>(chatKeys.reads);
  const load = Promise.withResolvers<Reads>();
  const read = client.fetchQuery({ queryFn: () => load.promise, queryKey: chatKeys.reads });
  // The load under way may have read the chat's place before this.
  emit("chat.read", { at: 2, conversationId: "c1", message: 7 });
  expect(reads()).toBeUndefined();
  load.resolve({ c1: { at: 1, message: 3 }, c2: { at: 1, message: 1 } });
  await read;
  await vi.waitFor(() =>
    expect(reads()).toEqual({ c1: { at: 2, message: 7 }, c2: { at: 1, message: 1 } }),
  );
  emit("chat.conversation.deleted", { id: "c1" });
  expect(reads()).toEqual({ c2: { at: 1, message: 1 } });
});

test("a change to what they never want reads the messages chats offer again", () => {
  const client = new QueryClient();
  const registry = createRegistry([chat]);
  const thread = (id: string, next?: string[]) =>
    client.setQueryData<Thread>(chatKeys.conversation(id), {
      conversation: { ...conversation, id, next, status: "idle" },
      messages: [],
      draft: null,
      nextAfter: 0,
    });
  thread("offers", ["Add a hat"]);
  thread("silent");
  client.setQueryData(chatKeys.conversations, { pageParams: [], pages: [] });
  const stale = (key: readonly unknown[]) => client.getQueryState(key)?.isInvalidated;
  const change = (action: string) =>
    registry.handle(client, { payload: { action }, type: "taste.changed" } as Parameters<
      typeof registry.handle
    >[1]);
  change("asks");
  expect(stale(chatKeys.conversation("offers"))).toBe(false);
  change("preferences");
  expect(stale(chatKeys.conversation("offers"))).toBe(true);
  expect(stale(chatKeys.conversation("silent"))).toBe(false);
  expect(stale(chatKeys.conversations)).toBe(true);
});
