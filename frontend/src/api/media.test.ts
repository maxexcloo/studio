import { expect, test, vi } from "vitest";

import { PLACEHOLDERS, placeholderUrl, warmedPlaceholderOf, warmPlaceholders } from "./media.ts";

const made = vi.hoisted(() => vi.fn((bytes: Uint8Array) => `data:${bytes.join()}`));
vi.mock("thumbhash", () => ({ thumbHashToDataURL: made }));
const item = (n: number) => ({ thumbhash: btoa(String.fromCharCode(n >> 8, n & 255)) });

test("Placeholders keep to their limit, and the longest unused goes first", async () => {
  vi.useFakeTimers();
  warmPlaceholders(Array.from({ length: PLACEHOLDERS + 500 }, (_, i) => item(i)));
  await vi.runAllTimersAsync();
  expect(made).toHaveBeenCalledTimes(PLACEHOLDERS);
  // Warmed again, as each event does, a longer list makes nothing over.
  warmPlaceholders(Array.from({ length: PLACEHOLDERS + 500 }, (_, i) => item(i)));
  await vi.runAllTimersAsync();
  expect(made).toHaveBeenCalledTimes(PLACEHOLDERS);

  placeholderUrl(item(0));
  // One past the limit is made once its tile asks for it.
  expect(warmedPlaceholderOf(item(PLACEHOLDERS))).toBeUndefined();
  await vi.runAllTimersAsync();
  expect(warmedPlaceholderOf(item(PLACEHOLDERS))).toContain("url(data:");
  made.mockClear();
  placeholderUrl(item(0));
  expect(made).not.toHaveBeenCalled();
  placeholderUrl(item(1));
  expect(made).toHaveBeenCalledTimes(1);
  vi.useRealTimers();
});
