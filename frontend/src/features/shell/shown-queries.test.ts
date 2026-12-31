import { expect, test } from "vitest";

import { keys } from "../../data/cache/queries";
import { dreamKeys } from "../../data/plugin-cache/dream";
import { readBy } from "./shown-queries";

test("Dream's projects refresh behind every page, as their menus list them", () => {
  expect(readBy(dreamKeys.projects, "images", "/images")).toBe(true);
  expect(readBy(dreamKeys.projects, "chat", "/chat")).toBe(true);
});

test("Dream's own reads wait until Dream or its settings show", () => {
  const state = ["plugin", "dream", "state"];
  expect(readBy(state, "images", "/images")).toBe(false);
  expect(readBy(state, "dream", "/dream")).toBe(true);
  expect(readBy(state, "images", "/dream-settings/projects")).toBe(true);
});

test("audio's counts and lists are read by Videos, which holds it", () => {
  for (const key of [keys.pageCounts("audio"), keys.media({ kind: "video,audio" })]) {
    expect(readBy(key, "videos", "/videos")).toBe(true);
    expect(readBy(key, "chat", "/chat")).toBe(false);
  }
  expect(readBy(keys.pageCounts("video"), "chat", "/chat")).toBe(false);
});

test("a gallery's list waits until its own page shows, and one of no single page never does", () => {
  const images = keys.media({ kind: "image" });
  expect(readBy(images, "images", "/images")).toBe(true);
  expect(readBy(images, "chat", "/chat")).toBe(false);
  expect(readBy(keys.media({}), "chat", "/chat")).toBe(true);
});

test("a chat's or a session's items refresh on its own page", () => {
  const chat = keys.media({ origin: "chat" });
  expect(readBy(chat, "chat", "/chat")).toBe(true);
  expect(readBy(chat, "images", "/images")).toBe(false);
  const session = keys.media({ "origin-ref-prefix": "trail:4" });
  expect(readBy(session, "iterate", "/iterate")).toBe(true);
  expect(readBy(session, "videos", "/videos")).toBe(false);
});

test("Chat's own reads wait until Chat shows, but for the presets Settings lists", () => {
  expect(readBy(["plugin", "chat", "conversations"], "images", "/images")).toBe(false);
  expect(readBy(["plugin", "chat", "conversations"], "chat", "/chat")).toBe(true);
  expect(readBy(["plugin", "chat", "presets"], "images", "/images")).toBe(true);
});
