import { afterEach, expect, test, vi } from "vitest";

import {
  api,
  createClient,
  ProxySignedOut,
  retryWindow,
  servePage,
  studioEvents,
  studioFetch,
  StudioError,
  upload,
} from "./client.ts";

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

test("a request the unit tests leave unanswered sets no timer for a later one", async () => {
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

/** Runs `check` with the page as account 7's, hearing which account it was handed to. */
async function asAccount7(check: (other: ReturnType<typeof vi.fn>) => Promise<void>) {
  const other = vi.fn();
  servePage(() => "7", other);
  try {
    await check(other);
  } finally {
    servePage(
      () => "",
      () => {},
    );
    vi.unstubAllGlobals();
  }
}
const refusal = { error: "Studio is signed in as someone else", code: "other-account", account: 8 };
/** An upload answered with `status` and `response`, noting the headers it set. */
const stubUpload = (status: number, response: unknown) => {
  const headers: Record<string, string> = {};
  vi.stubGlobal(
    "XMLHttpRequest",
    class {
      upload = {};
      status = status;
      response = response;
      onload = () => {};
      open() {}
      setRequestHeader(name: string, value: string) {
        headers[name] = value;
      }
      send() {
        queueMicrotask(() => this.onload());
      }
    },
  );
  return headers;
};
const send = () => upload("POST /api/media/import", "/api/media/import", new Blob(), () => {});

test("every kind of request names the page's account once it is known", async () => {
  const fetched = vi.fn<typeof fetch>(async () => Response.json({}));
  const opened: string[] = [];
  const Source = class {
    constructor(url: string) {
      opened.push(url);
    }
  };
  const stub = () => {
    vi.stubGlobal("fetch", fetched);
    vi.stubGlobal("EventSource", Source);
    return stubUpload(200, []);
  };
  const ask = async () => {
    await api.request("PATCH /api/preferences", { body: { chatDraft: "Hello" } });
    await studioFetch("/api/media/1/file", { priority: "low" });
    studioEvents("/api/events?age=1");
    await send();
  };
  const named = () =>
    fetched.mock.calls.map(([, init]) => new Headers(init?.headers).get("Studio-Account"));
  const before = stub();
  await ask();
  expect([named(), before, opened]).toEqual([[null, null], {}, ["/api/events?age=1"]]);
  fetched.mockClear();
  await asAccount7(async () => {
    const headers = stub();
    await ask();
    expect(named()).toEqual(["7", "7"]);
    expect(new Headers(fetched.mock.calls[0]![1]!.headers).get("Content-Type")).toBe(
      "application/json",
    );
    expect(headers).toEqual({ "Studio-Account": "7" });
    expect(opened.at(-1)).toBe("/api/events?age=1&studio-account=7");
  });
});

test("a request refused as another account's hands the page over, and is never answered or sent again", async () => {
  vi.useFakeTimers();
  await asAccount7(async (other) => {
    const fetched = vi.fn<typeof fetch>(async () => Response.json(refusal, { status: 409 }));
    vi.stubGlobal("fetch", fetched);
    stubUpload(409, refusal);
    const settled = vi.fn();
    // A PUT is one the client would send again.
    void api
      .request("PUT /api/media/{id}/verdict", { params: { id: "1" }, body: { verdict: "star" } })
      .then(settled, settled);
    void send().then(settled, settled);
    await vi.advanceTimersByTimeAsync(retryWindow * 2);
    expect(fetched).toHaveBeenCalledOnce();
    expect(other.mock.calls).toEqual([[8], [8]]);
    expect(settled).not.toHaveBeenCalled();
  });
});

test("any other conflict is told as it was", async () => {
  await asAccount7(async (other) => {
    vi.stubGlobal("fetch", async () => Response.json({ error: "Name taken" }, { status: 409 }));
    stubUpload(409, { error: "Name taken" });
    await expect(api.request("GET /api/me")).rejects.toMatchObject({
      message: "Name taken",
      status: 409,
    });
    await expect(send()).rejects.toMatchObject({ message: "Name taken", status: 409 });
    expect(other).not.toHaveBeenCalled();
  });
});
