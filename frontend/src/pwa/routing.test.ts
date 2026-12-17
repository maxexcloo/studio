import { expect, test } from "vitest";

import { chunkFailed, mayReload } from "./register.ts";
import { strategy } from "./routing.ts";

const origin = "https://studio.example";
const request = (path: string, mode: RequestMode = "cors", method = "GET") => ({
  method,
  mode,
  url: origin + path,
});

test("navigations use the shell, hashed assets the cache and everything else the network", () => {
  expect(strategy(request("/gallery/12", "navigate"), origin)).toBe("navigation");
  expect(strategy(request("/assets/index-0f3c4d2a.js"), origin)).toBe("asset");
  for (const path of ["/api/events", "/api/media/1/file", "/share/abc", "/mcp", "/sw.js"]) {
    expect(
      strategy(request(path, path === "/share/abc" ? "navigate" : "cors"), origin),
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
  expect(chunkFailed(new TypeError("Failed to fetch"))).toBe(false);
  expect(chunkFailed(new Error("Importing a module script failed."))).toBe(false);
});
