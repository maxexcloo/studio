import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { servePage } from "../../api/client.ts";
import type { StudioEvent } from "../../api/types.gen.ts";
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

/** EventSource as the stream uses it: opens, sends named events, drops or is refused. */
class FakeSource extends EventTarget {
  static CLOSED = 2;
  static opened: FakeSource[] = [];
  onerror: (() => void) | null = null;
  onopen: (() => void) | null = null;
  readyState = 0;
  constructor(readonly url: string) {
    super();
    FakeSource.opened.push(this);
  }
  close() {
    this.readyState = FakeSource.CLOSED;
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  send(type: string, data: object, lastEventId = "") {
    this.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(data), lastEventId }));
  }
  /** A refused stream closes; a dropped one keeps reconnecting by itself. */
  error(refused: boolean) {
    this.readyState = refused ? FakeSource.CLOSED : 0;
    this.onerror?.();
  }
}
const opened = () => FakeSource.opened;
const flush = () => vi.advanceTimersByTimeAsync(0);
const session = (status: number) => vi.fn(async () => new Response(null, { status }));

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(Math, "random").mockReturnValue(1);
  FakeSource.opened = [];
  vi.stubGlobal("EventSource", FakeSource);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("resumes from the last event ID after the stream is refused", async () => {
  vi.setSystemTime(performance.timeOrigin + 1500);
  const received: StudioEvent[] = [];
  const stream = openStream({
    fetch: session(503),
    lifecycle: lifecycle().value,
    receive: (e) => received.push(e),
    session: "/api/me",
    url: "/api/events",
  });
  opened()[0]!.open();
  opened()[0]!.send("media.deleted", { id: 4 }, "one");
  opened()[0]!.send("media.deleted", { id: 5 }, "two");
  opened()[0]!.send("reset", {});
  opened()[0]!.error(true);
  await flush();
  expect(stream.state().status).toBe("waiting");
  await vi.advanceTimersByTimeAsync(retryDelay(0, 1));
  // The first says how long ago the page began reading, so Studio can reset it if that missed a change.
  expect(opened()[0]!.url).toBe("/api/events?age=1500");
  expect(opened()[1]!.url).toBe("/api/events?since=two");
  expect(received.map((e) => e.payload)).toEqual([{ id: 4 }, { id: 5 }, {}]);
  stream.close();
});

test("shows a dropped stream as reconnecting while EventSource reopens it", () => {
  const stream = openStream({
    fetch: session(200),
    lifecycle: lifecycle().value,
    receive: () => {},
    session: "/api/me",
    url: "/api/events",
  });
  opened()[0]!.open();
  opened()[0]!.error(false);
  expect(stream.state()).toEqual({ retrying: true, status: "connecting" });
  opened()[0]!.open();
  expect(stream.state().status).toBe("open");
  expect(opened()).toHaveLength(1);
  stream.close();
});

test("closes while hidden or offline and reopens at once without polling", async () => {
  const page = lifecycle();
  const stream = openStream({
    fetch: session(200),
    lifecycle: page.value,
    receive: () => {},
    session: "/api/me",
    url: "/api/events",
  });
  opened()[0]!.open();
  opened()[0]!.send("job.queued", {}, "seen");
  page.set({ visible: false });
  expect(opened()[0]!.readyState).toBe(FakeSource.CLOSED);
  expect(stream.state().status).toBe("paused");
  expect(vi.getTimerCount()).toBe(0);
  page.set({ online: false, visible: true });
  expect(stream.state().status).toBe("offline");
  expect(vi.getTimerCount()).toBe(0);
  page.set({ online: true });
  expect(opened()).toHaveLength(2);
  expect(opened()[1]!.url).toBe("/api/events?since=seen");
  stream.close();
});

test("backs off exponentially while refused and stops when signed out", async () => {
  let failures = 2;
  const fetch = vi.fn(async () => new Response(null, { status: failures-- > 0 ? 503 : 401 }));
  const stream = openStream({
    fetch,
    lifecycle: lifecycle().value,
    receive: () => {},
    session: "/api/me",
    url: "/api/events",
  });
  opened()[0]!.error(true);
  await flush();
  await vi.advanceTimersByTimeAsync(retryDelay(0, 1) - 1);
  expect(opened()).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(opened()).toHaveLength(2);
  opened()[1]!.error(true);
  await flush();
  await vi.advanceTimersByTimeAsync(retryDelay(1, 1));
  expect(opened()).toHaveLength(3);
  opened()[2]!.error(true);
  await flush();
  expect(stream.state().status).toBe("signed-out");
  expect(vi.getTimerCount()).toBe(0);
  stream.close();
});

test("reconnects when heartbeats stop", async () => {
  const stream = openStream({
    fetch: session(200),
    lifecycle: lifecycle().value,
    receive: () => {},
    session: "/api/me",
    url: "/api/events",
  });
  opened()[0]!.open();
  opened()[0]!.send("heartbeat", {});
  await vi.advanceTimersByTimeAsync(45_000);
  expect(opened()[0]!.readyState).toBe(FakeSource.CLOSED);
  await vi.advanceTimersByTimeAsync(retryDelay(0, 1));
  expect(opened()).toHaveLength(2);
  stream.close();
});

test("a proxy's sign-in stops the stream, and an outage doesn't", async () => {
  const redirected = Object.defineProperty(new Response(), "type", { value: "opaqueredirect" });
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockRejectedValueOnce(new TypeError("Failed to fetch"))
    .mockResolvedValueOnce(redirected);
  const stream = openStream({
    fetch,
    lifecycle: lifecycle().value,
    receive: () => {},
    session: "/api/me",
    url: "/api/events",
  });
  opened()[0]!.error(true);
  await flush();
  expect(stream.state().status).toBe("waiting");
  await vi.advanceTimersByTimeAsync(retryDelay(0, 1));
  opened()[1]!.error(true);
  await flush();
  expect(stream.state()).toEqual({ proxy: true, status: "signed-out" });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(opened()).toHaveLength(2);
  stream.close();
});

test("a stream opened before the page's account was known is opened again, naming it, once it drops", async () => {
  const stream = openStream({
    fetch: session(200),
    lifecycle: lifecycle().value,
    receive: () => {},
    session: "/api/me",
    url: "/api/events",
  });
  try {
    opened()[0]!.open();
    opened()[0]!.send("heartbeat", {}, "4");
    servePage(
      () => "7",
      () => {},
    );
    opened()[0]!.error(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(opened().map((s) => s.url)).toEqual([
      expect.not.stringContaining("studio-account"),
      "/api/events?since=4&studio-account=7",
    ]);
    // Named, it goes on reconnecting by itself.
    opened()[1]!.error(false);
    await vi.advanceTimersByTimeAsync(5000);
    expect(opened()).toHaveLength(2);
  } finally {
    servePage(
      () => "",
      () => {},
    );
    stream.close();
  }
});
