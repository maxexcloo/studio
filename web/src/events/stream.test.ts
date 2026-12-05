import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { StudioEvent } from "../api/types.gen.ts";
import { createParser, type Message } from "./parse.ts";
import { openStream, retryDelay, type Lifecycle } from "./stream.ts";

function lifecycle() {
  const listeners = new Set<() => void>();
  const page = { online: true, visible: true };
  const value: Lifecycle = {
    online: () => page.online,
    subscribe(change) {
      listeners.add(change);
      return () => listeners.delete(change);
    },
    visible: () => page.visible,
  };
  const set = (next: Partial<typeof page>) => {
    Object.assign(page, next);
    for (const listener of listeners) listener();
  };
  return { set, value };
}

/** A fetch whose every call returns a stream the test writes to and ends. */
function server() {
  const calls: {
    headers: Record<string, string>;
    signal: AbortSignal;
    write: (text: string) => void;
    end: () => void;
  }[] = [];
  const fetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({ start: (c) => void (controller = c) });
    const signal = init?.signal as AbortSignal;
    signal.addEventListener("abort", () =>
      controller.error(new DOMException("Aborted", "AbortError")),
    );
    calls.push({
      end: () => controller.close(),
      headers: init?.headers as Record<string, string>,
      signal,
      write: (text) => controller.enqueue(new TextEncoder().encode(text)),
    });
    return new Response(body, { status: 200 });
  });
  return { calls, fetch: fetch as unknown as typeof globalThis.fetch };
}

const flush = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(Math, "random").mockReturnValue(1);
});

afterEach(() => vi.useRealTimers());

test("parses events split across chunks and skips heartbeats", () => {
  const messages: Message[] = [];
  const parse = createParser((message) => messages.push(message));
  parse(": heartbeat\n\nid: a\nevent: job.queued\nda");
  parse('ta: {"id":1}\r\n\nevent: reset\ndata: {}\n\n');
  expect(messages).toEqual([
    { data: '{"id":1}', event: "job.queued", id: "a" },
    { data: "{}", event: "reset", id: undefined },
  ]);
});

test("resumes from the last event ID after the server closes the stream", async () => {
  const { calls, fetch } = server();
  const received: StudioEvent[] = [];
  const stream = openStream({
    fetch,
    lifecycle: lifecycle().value,
    receive: (e) => received.push(e),
    url: "/api/events",
  });
  await flush();
  expect(calls[0]?.headers["Last-Event-ID"]).toBeUndefined();
  calls[0]?.write(
    'id: one\nevent: media.purged\ndata: {"id":4}\n\nid: two\nevent: media.purged\ndata: {"id":5}\n\n',
  );
  await flush();
  calls[0]?.end();
  await flush();
  expect(stream.state().status).toBe("waiting");
  await vi.advanceTimersByTimeAsync(retryDelay(0, 1));
  expect(calls[1]?.headers["Last-Event-ID"]).toBe("two");
  expect(received.map((e) => e.payload)).toEqual([{ id: 4 }, { id: 5 }]);
  stream.close();
});

test("closes while hidden or offline and reopens at once without polling", async () => {
  const { calls, fetch } = server();
  const page = lifecycle();
  const stream = openStream({
    fetch,
    lifecycle: page.value,
    receive: () => {},
    url: "/api/events",
  });
  await flush();
  calls[0]?.write("id: seen\nevent: reset\ndata: {}\n\n");
  await flush();
  page.set({ visible: false });
  expect(calls[0]?.signal.aborted).toBe(true);
  expect(stream.state().status).toBe("paused");
  expect(vi.getTimerCount()).toBe(0);
  page.set({ online: false, visible: true });
  expect(stream.state().status).toBe("offline");
  expect(vi.getTimerCount()).toBe(0);
  page.set({ online: true });
  await flush();
  expect(calls).toHaveLength(2);
  expect(calls[1]?.headers["Last-Event-ID"]).toBe("seen");
  expect(stream.state().status).toBe("open");
  stream.close();
});

test("backs off exponentially while the server is down and stops when signed out", async () => {
  let failures = 2;
  const fetch = vi.fn(async () =>
    failures-- > 0 ? new Response(null, { status: 503 }) : new Response(null, { status: 401 }),
  );
  const stream = openStream({
    fetch,
    lifecycle: lifecycle().value,
    receive: () => {},
    url: "/api/events",
  });
  await flush();
  expect(fetch).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(retryDelay(0, 1) - 1);
  expect(fetch).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(fetch).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(retryDelay(1, 1));
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(stream.state().status).toBe("signed-out");
  expect(vi.getTimerCount()).toBe(0);
  stream.close();
});

test("reconnects when heartbeats stop", async () => {
  const { calls, fetch } = server();
  const stream = openStream({
    fetch,
    lifecycle: lifecycle().value,
    receive: () => {},
    url: "/api/events",
  });
  await flush();
  calls[0]?.write(": heartbeat\n\n");
  await vi.advanceTimersByTimeAsync(45_000);
  expect(calls[0]?.signal.aborted).toBe(true);
  await vi.advanceTimersByTimeAsync(retryDelay(0, 1));
  expect(calls).toHaveLength(2);
  stream.close();
});
