import { afterEach, expect, test, vi } from "vitest";

import { api, createClient, ProxySignedOut, retryWindow, StudioError } from "./client.ts";

afterEach(() => {
  vi.useRealTimers();
});

const gateway = () => new Response("Bad Gateway", { status: 502, statusText: "Bad Gateway" });
const ok = () => Response.json({ id: 1 });

test("a read rides out a restart and then succeeds", async () => {
  vi.useFakeTimers();
  const fetcher = vi
    .fn<typeof fetch>()
    .mockRejectedValueOnce(new TypeError("Failed to fetch"))
    .mockResolvedValueOnce(gateway())
    .mockResolvedValueOnce(new Response(null, { status: 504 }))
    .mockResolvedValueOnce(ok());
  const result = createClient(fetcher).request("GET /api/me");
  await vi.runAllTimersAsync();
  await expect(result).resolves.toEqual({ id: 1 });
  expect(fetcher).toHaveBeenCalledTimes(4);
  expect(vi.getTimerCount()).toBe(0);
});

test("a read stops at Studio's own 502", async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValue(Response.json({ error: "Redlib didn't answer." }, { status: 502 }));
  await expect(createClient(fetcher).request("GET /api/me")).rejects.toThrow(
    "Redlib didn't answer.",
  );
  expect(fetcher).toHaveBeenCalledTimes(1);
});

test("a read gives up after the retry window with the restart message", async () => {
  vi.useFakeTimers();
  const started = Date.now();
  const fetcher = vi.fn<typeof fetch>(() => Promise.resolve(gateway()));
  const result = createClient(fetcher).request("GET /api/me");
  const settled = expect(result).rejects.toThrow("Studio is restarting. Try again in a moment.");
  await vi.runAllTimersAsync();
  await settled;
  expect(fetcher.mock.calls.length).toBeGreaterThan(3);
  expect(Date.now() - started).toBeLessThanOrEqual(retryWindow);
  expect(vi.getTimerCount()).toBe(0);
});

test("a request the unit tests leave unanswered sets no timer for a later file", async () => {
  vi.useFakeTimers();
  void api.request("GET /api/me").catch(() => {});
  await vi.advanceTimersByTimeAsync(0);
  expect(vi.getTimerCount()).toBe(0);
});

test("a write without an idempotency key is never sent twice", async () => {
  const fetcher = vi.fn<typeof fetch>(() => Promise.resolve(gateway()));
  const error = await createClient(fetcher)
    .request("POST /api/jobs", { body: { kind: "image", model: "m", request: {} } })
    .catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(StudioError);
  expect((error as StudioError).status).toBe(502);
  expect(fetcher).toHaveBeenCalledTimes(1);
});

test("aborting a retrying read stops it without leaving a timer", async () => {
  vi.useFakeTimers();
  const controller = new AbortController();
  const fetcher = vi.fn<typeof fetch>((_, init) =>
    init?.signal?.aborted
      ? Promise.reject(new DOMException("Aborted", "AbortError"))
      : Promise.resolve(gateway()),
  );
  const result = createClient(fetcher).request("GET /api/me", { signal: controller.signal });
  const settled = expect(result).rejects.toThrow("Aborted");
  await vi.advanceTimersByTimeAsync(0);
  controller.abort();
  await settled;
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(0);
});

test("a write rides out the gateway's 503 but not Studio's own", async () => {
  vi.useFakeTimers();
  const unavailable = () => new Response("no available server", { status: 503 });
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(unavailable())
    .mockResolvedValueOnce(ok())
    .mockResolvedValueOnce(Response.json({ error: "Radiance is busy." }, { status: 503 }));
  const client = createClient(fetcher);
  const body = { kind: "image", model: "m", request: {} };
  const first = client.request("POST /api/jobs", { body });
  await vi.runAllTimersAsync();
  await expect(first).resolves.toEqual({ id: 1 });
  await expect(client.request("POST /api/jobs", { body })).rejects.toThrow("Radiance is busy.");
  expect(fetcher).toHaveBeenCalledTimes(3);
});

test("a write that can't reach Studio says so", async () => {
  const fetcher = vi.fn<typeof fetch>(() => Promise.reject(new TypeError("Failed to fetch")));
  await expect(
    createClient(fetcher).request("POST /api/jobs", {
      body: { kind: "image", model: "m", request: {} },
    }),
  ).rejects.toThrow("Can't reach Studio. Try again in a moment.");
  expect(fetcher).toHaveBeenCalledTimes(1);
});

test("a read that gets no answer says Studio can't be reached, not the browser's text", async () => {
  vi.useFakeTimers();
  const fetcher = vi.fn<typeof fetch>(() => Promise.reject(new TypeError("Failed to fetch")));
  const result = createClient(fetcher).request("GET /api/me");
  const settled = expect(result).rejects.toThrow("Can't reach Studio.");
  await vi.runAllTimersAsync();
  await settled;
});

test("a read whose body is cut off mid-read tries again, then says Studio can't be reached", async () => {
  vi.useFakeTimers();
  const cut = () =>
    new Response(
      new ReadableStream({
        start: (controller) => {
          controller.enqueue(new TextEncoder().encode('{"id":'));
          controller.error(new TypeError("Load failed"));
        },
      }),
      { headers: { "Content-Type": "application/json" } },
    );
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(cut()).mockResolvedValueOnce(ok());
  const result = createClient(fetcher).request("GET /api/me");
  await vi.runAllTimersAsync();
  await expect(result).resolves.toEqual({ id: 1 });

  fetcher.mockImplementation(() => Promise.resolve(cut()));
  const failed = createClient(fetcher).request("GET /api/me");
  const settled = expect(failed).rejects.toThrow(
    new StudioError("GET /api/me", 0, "Can't reach Studio. Try again in a moment."),
  );
  await vi.runAllTimersAsync();
  await settled;
});

test("offline, a read fails at once without trying", async () => {
  vi.stubGlobal("navigator", { onLine: false });
  try {
    const fetcher = vi.fn<typeof fetch>(() => Promise.resolve(Response.json({ id: 1 })));
    await expect(createClient(fetcher).request("GET /api/me")).rejects.toThrow("You're offline.");
    expect(fetcher).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

/** What `redirect: "manual"` gives for any redirect, which a test can't construct. */
const redirected = () =>
  Object.defineProperties(new Response(), {
    ok: { value: false },
    status: { value: 0 },
    type: { value: "opaqueredirect" },
  });

test("a proxy's sign-in ends a request at once, as signed out rather than out of reach", async () => {
  const fetcher = vi.fn<typeof fetch>(() => Promise.resolve(redirected()));
  const { request } = createClient(fetcher);
  for (const call of [request("GET /api/me"), request("DELETE /api/sessions")]) {
    const error = await call.catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ProxySignedOut);
    expect((error as StudioError).status).toBe(401);
  }
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(fetcher.mock.calls[0]![1]).toMatchObject({ redirect: "manual" });
});
