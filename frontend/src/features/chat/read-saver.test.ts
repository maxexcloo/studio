import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { isUnread, readSaver } from "./read-saver.ts";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

test("a chat's reads save once, after its last message", () => {
  const save = vi.fn();
  const saver = readSaver(save, 1000);
  saver.note("a", { at: 1, message: 1 }, false);
  vi.advanceTimersByTime(900);
  saver.note("a", { at: 2, message: 2 }, false);
  vi.advanceTimersByTime(900);
  expect(save).not.toHaveBeenCalled();
  vi.advanceTimersByTime(100);
  expect(save.mock.calls).toEqual([[{ a: { at: 2, message: 2 } }]]);
});

test("reads wait for a running reply, and leaving saves them at once", () => {
  const save = vi.fn();
  const saver = readSaver(save, 1000);
  saver.note("a", { at: 1, message: 1 }, true);
  vi.advanceTimersByTime(60_000);
  expect(save).not.toHaveBeenCalled();
  saver.flush();
  expect(save).toHaveBeenCalledExactlyOnceWith({ a: { at: 1, message: 1 } });
  saver.flush();
  vi.advanceTimersByTime(60_000);
  expect(save).toHaveBeenCalledOnce();
});

test("a chat is unread for what changed since it was read, or since tracking began", () => {
  expect(isUnread(5, { at: 4, message: 1 }, 9)).toBe(true);
  expect(isUnread(5, { at: 5, message: 1 }, 1)).toBe(false);
  expect(isUnread(5, undefined, 4)).toBe(true);
  expect(isUnread(5, undefined, 5)).toBe(false);
  expect(isUnread(5)).toBe(false);
});
