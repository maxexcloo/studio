import { afterAll, expect, test, vi } from "vitest";

import type { ChatConversation, ChatMessage } from "../../api/types.gen.ts";
import type { Thread } from "./conversation/cache.ts";

// Nothing here follows Studio's events, whose stream would open as the module loads.
vi.mock("../../queries/account/events", () => ({ connection: () => "live", onEvent: () => {} }));
vi.stubGlobal("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
vi.stubGlobal("addEventListener", () => {});
vi.stubGlobal("removeEventListener", () => {});
vi.stubGlobal("document", { addEventListener: () => {}, documentElement: {} });
vi.stubGlobal("matchMedia", () => ({ addEventListener: () => {}, matches: false }));
// Solid Query takes its server path without a window.
Object.assign(globalThis, { window: globalThis });
const none = () => {};

const load = async () => {
  const [solid, query, client, cache, messages, queries, send, events, registry] =
    await Promise.all([
      import("solid-js"),
      import("@tanstack/solid-query"),
      import("../../queries/client/client"),
      import("./conversation/cache.ts"),
      import("./conversation/messages"),
      import("./conversation/queries"),
      import("./conversation/send"),
      import("./events.ts"),
      import("../../data/plugins/registry.ts"),
    ]);
  const handlers = registry.createRegistry([events.default]);
  return {
    ...solid,
    QueryClientProvider: query.QueryClientProvider,
    ...client,
    ...cache,
    ...messages,
    ...queries,
    ...send,
    emit: (type: string, payload: unknown) =>
      handlers.handle(client.queryClient, { payload, type } as Parameters<
        typeof handlers.handle
      >[1]),
  };
};

/** Answers requests by hand, noting each. */
function hold() {
  const asked: { method: string; path: string; body: unknown }[] = [];
  const answers: ((response: Response) => void)[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : undefined;
    const url = new URL(request?.url ?? String(input), "http://studio");
    const text = request ? await request.text() : String(init?.body ?? "");
    asked.push({
      body: text ? JSON.parse(text) : undefined,
      method: request?.method ?? init?.method ?? "GET",
      path: url.pathname.replace("/api/plugins/chat/conversations", ""),
    });
    return new Promise<Response>((resolve) => answers.push(resolve));
  });
  const next = async (response: Response) => {
    await vi.waitFor(() => expect(answers.length).toBeGreaterThan(0));
    answers.shift()!(response);
  };
  return {
    asked,
    ok: (value: unknown = {}) => next(Response.json(value)),
    refuse: (error = "Refused", status = 400) => next(Response.json({ error }, { status })),
  };
}
afterAll(() => void vi.unstubAllGlobals());

const chat = (more: Partial<ChatConversation> = {}): ChatConversation => ({
  id: "c1",
  model: "m",
  status: "idle",
  title: "T",
  turn: "t1",
  updatedAt: 1,
  ...more,
});
const thread = (): Thread => ({
  conversation: chat({ next: ["And then?"] }),
  draft: null,
  messages: [
    { content: "Hi", id: 1, role: "user", turn: "t1" },
    { content: "Hello", id: 2, role: "assistant", turn: "t1" },
    { content: "Kites?", id: 3, role: "user", turn: "t2" },
    { content: "Red ones.", id: 4, role: "assistant", turn: "t2" },
  ],
  nextAfter: 0,
});
const contents = (t: Thread | undefined) => t?.messages?.map((m: ChatMessage) => m.content);

test("a message shows before Studio answers, and its saved copy takes its place", async () => {
  const s = await load();
  const http = hold();
  const now = () => s.queryClient.getQueryData<Thread>(s.chatKeys.conversation("c1"))!;
  s.queryClient.setQueryData(s.chatKeys.conversation("c1"), thread());
  const sending = s.sendMessage("c1", { content: "More" });
  expect(contents(now())?.at(-1)).toBe("More");
  expect(now().conversation).toMatchObject({ next: undefined, status: "running" });
  expect(now().messages!.at(-1)!.id).toBeLessThan(0);
  s.emit("chat.message", {
    conversationId: "c1",
    message: { content: "More", id: 5, role: "user", turn: "t3" },
  });
  expect(now().messages!.map((m) => m.id)).toEqual([1, 2, 3, 4, 5]);
  await http.ok();
  await sending;
  expect(http.asked).toMatchObject([
    { body: { content: "More" }, method: "POST", path: "/c1/messages" },
  ]);
});

test("a refused message goes again, and leaves a reply running since alone", async () => {
  const s = await load();
  const http = hold();
  const now = () => s.queryClient.getQueryData<Thread>(s.chatKeys.conversation("c1"))!;
  s.queryClient.setQueryData(s.chatKeys.conversation("c1"), thread());
  const first = s.sendMessage("c1", { content: "More" });
  // Sent while the first is answered, it waits below it.
  const second = s.sendMessage("c1", { content: "Also", steer: true });
  expect(now().messages!.at(-1)!.queue).toBe("steer");
  await http.refuse();
  await expect(first).rejects.toThrow("Refused");
  await http.refuse();
  await expect(second).rejects.toThrow("Refused");
  expect(now()).toEqual(thread());

  const third = s.sendMessage("c1", { content: "More" });
  s.emit("chat.conversation.changed", chat({ status: "running", turn: "t9" }));
  await http.refuse();
  await expect(third).rejects.toThrow("Refused");
  expect(now().conversation).toMatchObject({ status: "running", turn: "t9" });
});

test("a new chat opens with its message on one request, and changes wait for it", async () => {
  const s = await load();
  const http = hold();
  const { id, made } = s.startChat(
    { model: "m", title: "Kites", variety: "high" },
    { content: "Kites?", files: [{ id: 8, mime: "text/plain", name: "a.txt", size: 1 }] },
  );
  expect(id).toMatch(/^[A-Z2-7]{26}$/);
  const open = s.queryClient.getQueryData<Thread>(s.chatKeys.conversation(id))!;
  expect(open.conversation).toMatchObject({ status: "running", title: "Kites", variety: "high" });
  expect(contents(open)).toEqual(["Kites?"]);
  const change = s.updateChat(id, { title: "Red Kites" });
  await http.ok({ id });
  await made;
  await http.ok({ id });
  await change;
  expect(http.asked).toMatchObject([
    {
      body: { id, message: { content: "Kites?", files: [8] }, model: "m", variety: "high" },
      method: "POST",
      path: "",
    },
    { body: { title: "Red Kites" }, method: "PUT", path: `/${id}` },
  ]);
  s.forgetChat(id);
});

/** Runs a hook's change on the open thread, then has Studio refuse it. */
async function refused<V>(
  use: (s: Awaited<ReturnType<typeof load>>) => { mutate: (v: V) => Promise<unknown> },
  vars: V,
  from: Thread,
  status = 400,
) {
  const s = await load();
  const http = hold();
  s.queryClient.setQueryData(s.chatKeys.conversation("c1"), from);
  const now = () => s.queryClient.getQueryData<Thread>(s.chatKeys.conversation("c1"))!;
  let hook!: ReturnType<typeof use>;
  const dispose = s.createRoot((dispose) => {
    // The hook runs within the app's provider, whose children are built as they are read.
    const children: unknown = s.QueryClientProvider({
      client: s.queryClient,
      get children() {
        hook = use(s);
        return undefined;
      },
    });
    if (typeof children === "function") children();
    return dispose;
  });
  s.flush();
  const change = hook.mutate(vars);
  const shown = now();
  await http.refuse("Refused", status);
  await change.catch(none);
  const after = now();
  dispose();
  return { after, shown };
}

test("a stop shows at once, and comes back only where the reply still runs", async () => {
  const running = { ...thread(), conversation: chat({ status: "running", waiting: "Loading" }) };
  const stop = await refused((s) => s.useStop(), "c1", running);
  expect(stop.shown.conversation.status).toBe("idle");
  expect(stop.after).toEqual(running);
  // Refused as it had already ended.
  const late = await refused((s) => s.useStop(), "c1", running, 409);
  expect(late.after.conversation.status).toBe("idle");
});

test("a delete shows at once and is put back when refused", async () => {
  const { after, shown } = await refused(
    (s) => s.useDeleteMessage(),
    { id: "c1", messageId: 1 },
    thread(),
  );
  expect(contents(shown)).toEqual(["Kites?", "Red ones."]);
  expect(after).toEqual(thread());
});

test("an edit shows its new words at once and gives way to the old when refused", async () => {
  const { after, shown } = await refused(
    (s) => s.useEditMessage(),
    { content: "Hey", id: "c1", message: thread().messages![0]! },
    thread(),
  );
  expect(contents(shown)).toEqual(["Hey"]);
  expect(shown.messages![0]!.versions).toMatchObject({ count: 2, index: 2 });
  expect(shown.conversation.status).toBe("running");
  expect(after).toEqual(thread());
});

test("a version's stepper moves at once and back when refused", async () => {
  const from = thread();
  from.messages![0]!.versions = { count: 2, ids: [9, 1], index: 2 };
  const { after, shown } = await refused(
    (s) => s.useShowVersion(),
    { id: "c1", messageId: 9 },
    from,
  );
  expect(shown.messages![0]!.versions!.index).toBe(1);
  expect(after).toEqual(from);
});
