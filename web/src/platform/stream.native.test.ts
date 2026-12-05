import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { openStream } from "../events/stream.ts";
import { server } from "../fixtures.ts";

const native = vi.hoisted(() => {
  process.env.EXPO_PUBLIC_STUDIO_ORIGIN = "https://studio.test/";
  return {
    app: { listeners: new Set<() => void>(), state: "active" },
    fetch: (() => Promise.reject(new Error("unused"))) as typeof fetch,
    network: { report: (_state: { isConnected: boolean }) => {} },
  };
});

vi.mock("expo/fetch", () => ({
  fetch: (...args: Parameters<typeof fetch>) => native.fetch(...args),
}));
vi.mock("expo-network", () => ({
  addNetworkStateListener: (report: typeof native.network.report) => {
    native.network.report = report;
  },
  getNetworkStateAsync: async () => ({ isConnected: true }),
}));
vi.mock("expo-secure-store", () => ({
  deleteItemAsync: async () => {},
  getItem: () => "first",
  setItem: () => {},
}));
vi.mock("react-native", () => ({
  AppState: {
    addEventListener: (_type: string, change: () => void) => native.app.listeners.add(change),
    get currentState() {
      return native.app.state;
    },
  },
}));

const { setSessionToken } = await import("./credentials.native.ts");
const { origin, platformFetch } = await import("./http.native.ts");
const { lifecycle } = await import("./lifecycle.native.ts");

const flush = () => vi.advanceTimersByTimeAsync(0);

function setApp(state: string) {
  native.app.state = state;
  for (const change of native.app.listeners) change();
}

function open() {
  return openStream({
    fetch: platformFetch,
    lifecycle,
    receive: () => {},
    url: `${origin}/api/events`,
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(Math, "random").mockReturnValue(1);
});

afterEach(() => vi.useRealTimers());

test("streams from the configured server with the session token and resumes", async () => {
  const studio = server();
  native.fetch = studio.fetch;
  const stream = open();
  await flush();
  expect(studio.calls[0]?.url).toBe("https://studio.test/api/events");
  expect(studio.calls[0]?.headers.Authorization).toBe("Bearer first");
  studio.calls[0]?.write("id: seen\nevent: reset\ndata: {}\n\n");
  await flush();
  studio.calls[0]?.end();
  await vi.advanceTimersByTimeAsync(1000);
  expect(studio.calls[1]?.headers).toMatchObject({
    Authorization: "Bearer first",
    "Last-Event-ID": "seen",
  });
  stream.close();
});

test("closes in the background and offline, and reopens when the app returns", async () => {
  const studio = server();
  native.fetch = studio.fetch;
  const stream = open();
  await flush();
  studio.calls[0]?.write("id: seen\nevent: reset\ndata: {}\n\n");
  await flush();
  setApp("inactive");
  expect(stream.state().status).toBe("open");
  setApp("background");
  expect(studio.calls[0]?.signal.aborted).toBe(true);
  expect(stream.state().status).toBe("paused");
  native.network.report({ isConnected: false });
  setApp("active");
  expect(stream.state().status).toBe("offline");
  expect(vi.getTimerCount()).toBe(0);
  native.network.report({ isConnected: true });
  await flush();
  expect(studio.calls).toHaveLength(2);
  expect(studio.calls[1]?.headers["Last-Event-ID"]).toBe("seen");
  stream.close();
});

test("reopens a signed-out stream once the user signs in", async () => {
  const studio = server();
  native.fetch = (input, init) =>
    new Headers(init?.headers).has("Authorization")
      ? studio.fetch(input, init)
      : Promise.resolve(new Response(null, { status: 401 }));
  setSessionToken(null);
  const stream = open();
  await flush();
  expect(stream.state().status).toBe("signed-out");
  setSessionToken("second");
  await flush();
  expect(stream.state().status).toBe("open");
  expect(studio.calls[0]?.headers.Authorization).toBe("Bearer second");
  stream.close();
});
