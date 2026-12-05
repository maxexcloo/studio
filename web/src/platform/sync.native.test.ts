// The native platform modules as the iPhone app runs them: sync with the native platform modules in place of
// the web ones Vitest would choose, over a mocked expo/fetch, AppState and expo-network.
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { server } from "../fixtures.ts";
import { createQueryClient, startSync } from "../sync.ts";

const native = vi.hoisted(() => {
  process.env.EXPO_PUBLIC_STUDIO_ORIGIN = "https://studio.test/";
  return {
    app: { listeners: new Set<() => void>(), state: "active" },
    fetch: (() => Promise.reject(new Error("unused"))) as typeof fetch,
    network: { report: (_state: { isConnected: boolean }) => {} },
  };
});

vi.mock("./http.web.ts", () => import("./http.native.ts"));
vi.mock("./lifecycle.web.ts", () => import("./lifecycle.native.ts"));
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
  getItem: () => null,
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

const flush = () => vi.advanceTimersByTimeAsync(0);
const seen = "id: seen\nevent: reset\ndata: {}\n\n";

function setApp(state: string) {
  native.app.state = state;
  for (const change of native.app.listeners) change();
}

/** Starts sync against a fresh server, signed in with `token`. */
function start(token: string | null) {
  setSessionToken(token);
  const studio = server();
  native.fetch = studio.fetch;
  return { studio, sync: startSync(createQueryClient(() => {})) };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(Math, "random").mockReturnValue(1);
  native.network.report({ isConnected: true });
  setApp("active");
});

afterEach(() => vi.useRealTimers());

test("streams from the configured server with the session token and resumes", async () => {
  const { studio, sync } = start("first");
  await flush();
  expect(studio.calls[0]?.url).toBe("https://studio.test/api/events");
  expect(studio.calls[0]?.headers.Authorization).toBe("Bearer first");
  studio.calls[0]?.write(seen);
  await flush();
  studio.calls[0]?.end();
  await vi.advanceTimersByTimeAsync(1000);
  expect(studio.calls[1]?.headers).toMatchObject({
    Authorization: "Bearer first",
    "Last-Event-ID": "seen",
  });
  sync.close();
});

test("closes in the background and offline, and reopens when the app returns", async () => {
  const { studio, sync } = start("first");
  await flush();
  studio.calls[0]?.write(seen);
  await flush();
  setApp("inactive");
  expect(sync.stream.state().status).toBe("open");
  setApp("background");
  expect(studio.calls[0]?.signal.aborted).toBe(true);
  expect(sync.stream.state().status).toBe("paused");
  native.network.report({ isConnected: false });
  setApp("active");
  expect(sync.stream.state().status).toBe("offline");
  expect(vi.getTimerCount()).toBe(0);
  native.network.report({ isConnected: true });
  await flush();
  expect(studio.calls).toHaveLength(2);
  expect(studio.calls[1]?.headers["Last-Event-ID"]).toBe("seen");
  sync.close();
});

test("starts over with the new credential when the session changes", async () => {
  const { studio, sync } = start("first");
  await flush();
  studio.calls[0]?.write(seen);
  await flush();
  setSessionToken("second");
  await flush();
  expect(studio.calls[0]?.signal.aborted).toBe(true);
  expect(studio.calls[1]?.headers.Authorization).toBe("Bearer second");
  expect(studio.calls[1]?.headers["Last-Event-ID"]).toBeUndefined();
  sync.close();
});

test("sends the session token only to Studio", async () => {
  setSessionToken("first");
  const studio = server();
  native.fetch = studio.fetch;
  const { mediaSource, platformFetch } = await import("./http.native.ts");
  await platformFetch("https://civitai.com/image.jpg", { signal: new AbortController().signal });
  expect(studio.calls[0]?.headers.Authorization).toBeUndefined();
  expect(mediaSource("https://i.redd.it/a.jpg").headers).toEqual({});
  expect(mediaSource("/api/media/1/file")).toEqual({
    headers: { Authorization: "Bearer first" },
    uri: "https://studio.test/api/media/1/file",
  });
});
