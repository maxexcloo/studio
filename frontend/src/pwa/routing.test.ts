import { expect, test } from "vitest";

import { mayReload } from "./register.ts";
import { networkFirst, strategy } from "./routing.ts";

const origin = "https://studio.example";
const request = (path: string, mode: RequestMode = "cors", method = "GET") => ({
  method,
  mode,
  url: origin + path,
});

test("navigations use the shell, hashed assets the cache and everything else the network", () => {
  expect(strategy(request("/gallery/12", "navigate"), origin)).toBe("navigation");
  expect(strategy(request("/assets/index-0f3c4d2a.js"), origin)).toBe("asset");
  for (const path of [
    "/api/events",
    "/api/media/1/file",
    "/share/abc",
    "/mcp",
    "/next/images",
    "/sw.js",
  ]) {
    expect(
      strategy(
        request(path, path === "/share/abc" || path === "/next/images" ? "navigate" : "cors"),
        origin,
      ),
    ).toBeUndefined();
  }
  expect(strategy(request("/assets/index.js", "cors", "POST"), origin)).toBeUndefined();
  expect(
    strategy({ method: "GET", mode: "cors", url: "https://cdn.example/assets/a.js" }, origin),
  ).toBeUndefined();
});

const shell = new Response("cached shell");
const never = new Promise<void>(() => {});
const later = <T>(value: T) => new Promise<T>((resolve) => setTimeout(() => resolve(value), 5));

test("the network wins when it answers before the timeout", async () => {
  const fresh = new Response("fresh");
  expect(await networkFirst(Promise.resolve(fresh), async () => shell, never)).toBe(fresh);
});

test("the cached shell answers when the network is slow, failing or offline", async () => {
  const slow = later(new Response("slow"));
  expect(await networkFirst(slow, async () => shell, Promise.resolve())).toBe(shell);
  expect(
    await networkFirst(
      Promise.resolve(new Response("", { status: 502 })),
      async () => shell,
      never,
    ),
  ).toBe(shell);
  expect(
    await networkFirst(Promise.reject(new TypeError("offline")), async () => shell, never),
  ).toBe(shell);
});

test("a slow network still answers when nothing is cached", async () => {
  const slow = new Response("slow");
  expect(await networkFirst(later(slow), async () => undefined, Promise.resolve())).toBe(slow);
});

test("missing chunks reload the page at most once a minute", () => {
  expect(mayReload(100_000, undefined)).toBe(true);
  expect(mayReload(100_000, 50_000)).toBe(false);
  expect(mayReload(100_000, 40_000)).toBe(true);
});
