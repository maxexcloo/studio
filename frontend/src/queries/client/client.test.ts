import { expect, test } from "vitest";

test("a query going back to a cached key shows that key's data", async () => {
  // Solid Query takes its server path without a window.
  Object.assign(globalThis, { window: globalThis });
  const { createRoot, createSignal, flush } = await import("solid-js");
  const { useQuery } = await import("@tanstack/solid-query");
  const { queryClient } = await import("./client");
  type Counts = { aspects: { value: string; count: number }[] };
  queryClient.setQueryData<Counts>(["counts", "all"], {
    aspects: [{ value: "square", count: 643 }],
  });
  queryClient.setQueryData<Counts>(["counts", "one"], { aspects: [{ value: "square", count: 6 }] });
  const [key, setKey] = createSignal("all");
  const { dispose, square } = createRoot((dispose) => {
    const q = useQuery(
      () => ({ queryKey: ["counts", key()], queryFn: (): Counts => ({ aspects: [] }) }),
      () => queryClient,
    );
    return { dispose, square: () => q.data?.aspects[0]?.count };
  });
  const after = (k: string) => (setKey(k), flush(), square());
  flush();
  expect(square()).toBe(643);
  expect(after("one")).toBe(6);
  expect(after("all")).toBe(643);
  dispose();
});

test("a change to one record shows on it alone after the list gains a row", async () => {
  Object.assign(globalThis, { window: globalThis });
  const { createRoot, flush } = await import("solid-js");
  const { useQuery } = await import("@tanstack/solid-query");
  const { queryClient } = await import("./client");
  type Row = { id: string; features: { chat: boolean } };
  const row = (id: string, chat = true): Row => ({ id, features: { chat } });
  const set = (...rows: Row[]) => (queryClient.setQueryData(["rows"], { rows }), flush());
  set(row("b"), row("c"));
  const { dispose, chats } = createRoot((dispose) => {
    const q = useQuery(
      () => ({ queryKey: ["rows"], queryFn: () => ({ rows: [] as Row[] }) }),
      () => queryClient,
    );
    return { dispose, chats: () => q.data?.rows.map((r) => r.features.chat) };
  });
  flush();
  expect(chats()).toEqual([true, true]);
  set(row("a"), row("b"), row("c"));
  set(row("a", false), row("b"), row("c"));
  expect(chats()).toEqual([false, true, true]);
  set(row("a", false), row("b", false), row("c"));
  expect(chats()).toEqual([false, false, true]);
  dispose();
});

test("a refresh under way holds neither the data shown nor a change made beside it", async () => {
  Object.assign(globalThis, { window: globalThis });
  const { createEffect, createRoot, createSignal, flush } = await import("solid-js");
  const { useQuery } = await import("@tanstack/solid-query");
  const { queryClient } = await import("./client");
  queryClient.setQueryData(["list"], ["a"]);
  let answer!: (list: string[]) => void;
  let shown = "";
  const { dispose, setOn } = createRoot((dispose) => {
    const [on, setOn] = createSignal(false);
    const q = useQuery(
      () => ({ queryKey: ["list"], queryFn: () => new Promise<string[]>((r) => (answer = r)) }),
      () => queryClient,
    );
    createEffect(
      () => `${q.data?.join()} ${on()}`,
      (text) => void (shown = text),
    );
    return { dispose, setOn };
  });
  flush();
  expect(shown).toBe("a false");
  const refreshed = queryClient.invalidateQueries({ queryKey: ["list"] });
  await new Promise((later) => setTimeout(later));
  setOn(true);
  flush();
  expect(shown).toBe("a true");
  answer(["b"]);
  await refreshed;
  await new Promise((later) => setTimeout(later));
  expect(shown).toBe("b true");
  dispose();
});

test("a shared reader is made once, for every caller", async () => {
  const { shared } = await import("./client");
  let made = 0;
  const useReader = shared(() => ({ n: ++made }));
  expect(useReader()).toBe(useReader());
  expect(made).toBe(1);
});

test("a shared reader goes on hearing its query after what first read it is gone", async () => {
  // Solid Query takes its server path without a window.
  Object.assign(globalThis, { window: globalThis });
  const { createRoot, flush } = await import("solid-js");
  const { useQuery } = await import("@tanstack/solid-query");
  const { queryClient, shared } = await import("./client");
  const read = Promise.withResolvers<string>();
  const useReader = shared(() =>
    useQuery(
      () => ({ queryKey: ["outlives"], queryFn: () => read.promise }),
      () => queryClient,
    ),
  );
  const shown = () => {
    flush();
    const reader = useReader();
    return reader.isSuccess ? reader.data : "waiting";
  };
  // Phone width's layout reads first, and goes while the read is still waiting.
  const phone = createRoot((dispose) => (useReader(), { dispose }));
  expect(shown()).toBe("waiting");
  phone.dispose();
  read.resolve("one");
  await expect.poll(shown).toBe("one");
  queryClient.setQueryData(["outlives"], "two");
  await expect.poll(shown).toBe("two");
});

test("defaultQueryOptions keeps select references stable so TanStack memoises select", async () => {
  const { queryClient } = await import("./client");
  const a = queryClient.defaultQueryOptions({ queryKey: ["stable-a"] });
  const b = queryClient.defaultQueryOptions({ queryKey: ["stable-b"] });
  expect(a.select).toBe(b.select);
  const pick = (d: { n: number }) => d.n * 2;
  const c = queryClient.defaultQueryOptions({ queryKey: ["stable-c"], select: pick });
  const d = queryClient.defaultQueryOptions({ queryKey: ["stable-d"], select: pick });
  expect(c.select).toBe(d.select);
  expect(queryClient.defaultQueryOptions(c).select).toBe(c.select);
});

test("a dialog that sends as it closes shows closed while its requests are still out", async () => {
  Object.assign(globalThis, { window: globalThis });
  const { createEffect, createRoot, createSignal, flush } = await import("solid-js");
  const { useMutation } = await import("@tanstack/solid-query");
  const { closeThen, queryClient } = await import("./client");
  const answers: (() => void)[] = [];
  let shown: boolean | undefined;
  const { dispose, send } = createRoot((dispose) => {
    const [open, setOpen] = createSignal(true);
    // As Report's Fix & Run Again does: the report, then the new run.
    const requests = ["report", "run"].map(() =>
      useMutation(
        () => ({ mutationFn: () => new Promise<void>((done) => answers.push(done)) }),
        () => queryClient,
      ),
    );
    createEffect(open, (on) => void (shown = on));
    return {
      dispose,
      send: () =>
        closeThen(
          () => setOpen(false),
          () => requests.forEach((r) => void r.mutate()),
        ),
    };
  });
  flush();
  expect(shown).toBe(true);
  send();
  flush();
  await new Promise((later) => setTimeout(later));
  expect(answers).toHaveLength(2);
  expect(shown).toBe(false);
  for (const answer of answers) answer();
  await new Promise((later) => setTimeout(later));
  expect(shown).toBe(false);
  dispose();
});

test("a save an effect starts holds neither its change nor one made beside it later", async () => {
  Object.assign(globalThis, { window: globalThis });
  const { createEffect, createRoot, createSignal, flush } = await import("solid-js");
  const { useMutation, useQuery } = await import("@tanstack/solid-query");
  const { optimistic, queryClient } = await import("./client");
  queryClient.setQueryData(["visits"], 0);
  const answer = Promise.withResolvers<void>();
  let sent = 0,
    shown = "";
  const { dispose, setPage } = createRoot((dispose) => {
    const [page, setPage] = createSignal("chat");
    const visits = useQuery(
      () => ({ queryKey: ["visits"], queryFn: () => 0 }),
      () => queryClient,
    );
    const save = useMutation(
      () => ({ mutationFn: (_: number) => (sent++, answer.promise) }),
      () => queryClient,
    );
    const mutate = optimistic(save, (n: number) => void queryClient.setQueryData(["visits"], n));
    // As the gallery does: its page showing saves the visit.
    createEffect(
      () => [page(), visits.data] as const,
      ([on, n]) => {
        shown = `${on} ${n}`;
        if (on === "images" && !n) void mutate(1);
      },
    );
    return { dispose, setPage };
  });
  const later = () => new Promise((run) => setTimeout(run));
  flush();
  setPage("images");
  flush();
  await later();
  expect(sent).toBe(1);
  expect(shown).toBe("images 1");
  setPage("chat");
  flush();
  await later();
  expect(shown).toBe("chat 1");
  answer.resolve();
  await later();
  expect(shown).toBe("chat 1");
  dispose();
});
