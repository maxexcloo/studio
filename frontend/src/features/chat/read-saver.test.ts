import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { readSaver } from "./read-saver.ts";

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
