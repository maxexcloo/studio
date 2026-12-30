import { QueryClient } from "@tanstack/query-core";
import { afterEach, expect, test, vi } from "vitest";

import type { ChatMessage } from "../../api/types.gen.ts";
import { createRegistry } from "../../data/plugins/registry.ts";
import {
  chatKeys,
  chatQueries,
  loadBackTo,
  loadOlder,
  readWhole,
  type Thread,
} from "./conversation/cache.ts";
import { markSending } from "./conversation/sending.ts";
import chat from "./events.ts";

const conversation = { id: "p1", model: "m", status: "idle", title: "T", updatedAt: 1 };
const message = (id: number): ChatMessage => ({
  content: `Message ${id}`,
  id,
  role: id % 2 ? "user" : "assistant",
  turn: `t${Math.ceil(id / 2)}`,
});
const all = Array.from({ length: 10 }, (_, i) => message(i + 1));
const key = chatKeys.conversation("p1");

/** Serves the ten messages four to a page, as Studio does, noting what was asked. */
function serve(messages = all, held?: Promise<unknown>) {
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : String(input), "http://studio");
    asked.push(url.search);
    const before = url.searchParams.get("before");
    let page: ChatMessage[],
      nextAfter = 0,
      nextBefore: number | undefined;
    if (before !== null) {
      if (before !== "0") await held;
      const older = messages.filter((m) => before === "0" || m.id < Number(before));
      page = older.slice(-4);
      nextBefore = older.length > 4 ? page[0]!.id : undefined;
    } else {
      const newer = messages.filter((m) => m.id > Number(url.searchParams.get("after") ?? 0));
      page = newer.slice(0, 4);
      nextAfter = newer.length > 4 ? page.at(-1)!.id : 0;
    }
    return Response.json({ conversation, draft: null, messages: page, nextAfter, nextBefore });
  });
  return asked;
}
const ids = (client: QueryClient) => client.getQueryData<Thread>(key)?.messages?.map((m) => m.id);
const emitter = (client: QueryClient) => {
  const registry = createRegistry([chat]);
  return (type: string, payload: unknown) =>
    registry.handle(client, { payload, type } as Parameters<typeof registry.handle>[1]);
};

afterEach(() => void vi.unstubAllGlobals());

test("a chat opens with one read of its newest page and reads back on demand", async () => {
  const asked = serve();
  const client = new QueryClient();
  await client.fetchQuery(chatQueries.conversation("p1"));
  expect(asked).toEqual(["?before=0"]);
  expect(ids(client)).toEqual([7, 8, 9, 10]);
  // Asked for twice at once, the page is read once.
  await Promise.all([loadOlder(client, "p1"), loadOlder(client, "p1")]);
  expect(asked).toEqual(["?before=0", "?before=7"]);
  expect(ids(client)).toEqual([3, 4, 5, 6, 7, 8, 9, 10]);
  await loadBackTo(client, "p1", 5);
  expect(asked).toHaveLength(2);
  await loadBackTo(client, "p1", 1);
  expect(ids(client)).toEqual(all.map((m) => m.id));
  await loadOlder(client, "p1");
  expect(asked).toHaveLength(3);
});

test("a chat read again goes back as far as it had, and keeps what is being sent", async () => {
  serve();
  const client = new QueryClient();
  await client.fetchQuery(chatQueries.conversation("p1"));
  await loadOlder(client, "p1");
  const sending = { content: "On its way", id: -201, role: "user", turn: "s" };
  const end = markSending("p1", -201);
  client.setQueryData<Thread>(key, (t) => ({ ...t!, messages: [...t!.messages!, sending] }));
  await client.refetchQueries({ queryKey: key });
  expect(ids(client)).toEqual([3, 4, 5, 6, 7, 8, 9, 10, -201]);
  // Once saved, it is the saved message alone, its page reaching at least as far back.
  serve([...all, { ...sending, id: 11 }]);
  await client.refetchQueries({ queryKey: key });
  expect(ids(client)).toEqual([...all.map((m) => m.id), 11]);
  end();
});

test("a message deleted while the page holding it is read stays deleted", async () => {
  let answer = () => {};
  serve(all, new Promise<void>((resolve) => (answer = resolve)));
  const client = new QueryClient();
  const emit = emitter(client);
  await client.fetchQuery(chatQueries.conversation("p1"));
  const older = loadOlder(client, "p1");
  emit("chat.messages.deleted", { conversationId: "p1", ids: [5, 6, 7] });
  // A change to one not read yet comes with its page.
  emit("chat.message", { conversationId: "p1", message: message(2) });
  answer();
  await older;
  expect(ids(client)).toEqual([3, 4, 8, 9, 10]);
});

test("a page that fails leaves the thread, for the next ask", async () => {
  serve();
  const client = new QueryClient();
  await client.fetchQuery(chatQueries.conversation("p1"));
  vi.stubGlobal("fetch", async () => Response.json({ error: "Busy" }, { status: 500 }));
  await expect(loadOlder(client, "p1")).rejects.toThrow("Busy");
  expect(ids(client)).toEqual([7, 8, 9, 10]);
  serve();
  await loadOlder(client, "p1");
  expect(ids(client)).toEqual([3, 4, 5, 6, 7, 8, 9, 10]);
});

test("an export reads the whole chat and leaves the open one as it was", async () => {
  serve();
  const client = new QueryClient();
  await client.fetchQuery(chatQueries.conversation("p1"));
  expect((await readWhole(client, "p1")).messages).toEqual(all);
  expect(ids(client)).toEqual([7, 8, 9, 10]);
});
