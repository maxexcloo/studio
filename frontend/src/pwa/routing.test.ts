import { expect, test, vi } from "vitest";

import { chunkFailed, mayReload, mustReset } from "./register.ts";
import { isShellClient, strategy } from "./routing.ts";

const origin = "https://studio.example";
const request = (path: string, mode: RequestMode = "cors", method = "GET") => ({
  method,
  mode,
  url: origin + path,
});

vi.mock("../lib/saved/account.ts", () => ({ reload: () => {} }));

test("navigations use the shell, hashed assets the cache and everything else the network", () => {
  expect(strategy(request("/gallery/12", "navigate"), origin)).toBe("navigation");
  expect(strategy(request("/assets/index-0f3c4d2a.js"), origin)).toBe("asset");
  for (const path of [
    "/admin/radiance",
    "/admin/radiance/",
    "/admin/radiance/history",
    "/api/auth/return?to=%2Fchat",
    "/api/events",
    "/api/media/1/file",
    "/share/abc",
    "/mcp",
    "/sw.js",
  ]) {
    expect(
      strategy(
        request(path, /^\/(share|admin\/radiance|api\/auth)/.test(path) ? "navigate" : "cors"),
        origin,
      ),
    ).toBeUndefined();
  }
  expect(strategy(request("/assets/index.js", "cors", "POST"), origin)).toBeUndefined();
  expect(
    strategy({ method: "GET", mode: "cors", url: "https://cdn.example/assets/a.js" }, origin),
  ).toBeUndefined();
});

test("missing chunks reload the page at most once a minute", () => {
  expect(mayReload(100_000, undefined)).toBe(true);
  expect(mayReload(100_000, 50_000)).toBe(false);
  expect(mayReload(100_000, 40_000)).toBe(true);
});

test("a chunk a newer deploy removed is told from other failures, in each engine's words", () => {
  for (const message of [
    "Failed to fetch dynamically imported module: https://studio.example/assets/a.js",
    "Importing a module script failed.",
    "error loading dynamically imported module: https://studio.example/assets/a.js",
  ])
    expect(chunkFailed(new TypeError(message))).toBe(true);
  expect(chunkFailed(new Error("Unable to preload CSS for /assets/a.css"))).toBe(true);
  expect(chunkFailed(new TypeError("Failed to fetch"))).toBe(false);
  expect(chunkFailed(new Error("Importing a module script failed."))).toBe(false);
});

test("an update that lands on the bundle it left clears the worker once, never in a loop", () => {
  const a = "/assets/index-a.js";
  expect(mustReset(a, a, null, false)).toBe(true);
  // After the reset the same bundle again means Studio still serves it: no second reset.
  expect(mustReset(a, a, a, false)).toBe(false);
  // A later stuck update from another bundle gets its own reset.
  expect(mustReset("/assets/index-b.js", "/assets/index-b.js", a, false)).toBe(true);
  expect(mustReset(a, "/assets/index-c.js", null, false)).toBe(false);
  expect(mustReset(null, a, null, false)).toBe(false);
  // Studio still serves this bundle, or can't be reached: nothing newer to reach.
  expect(mustReset(a, a, null, true)).toBe(false);
});

test("notification routing picks only open Studio shell windows", () => {
  expect(isShellClient(`${origin}/images`, origin)).toBe(true);
  expect(isShellClient(`${origin}/chat/abc`, origin)).toBe(true);
  expect(isShellClient(`${origin}/admin/radiance/`, origin)).toBe(false);
  expect(isShellClient(`${origin}/sign-in`, origin)).toBe(false);
  expect(isShellClient(`${origin}/share/tok`, origin)).toBe(false);
  expect(isShellClient(`${origin}/mcp/upload`, origin)).toBe(false);
  expect(isShellClient("https://other.example/images", origin)).toBe(false);
});
