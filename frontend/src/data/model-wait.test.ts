import { flush } from "solid-js";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { modelWait, modelWaitShort, noteModelWait } from "./model-wait";

const note = (waiting: string, model = "qwen") => {
  noteModelWait({ model, waiting });
  flush();
};
beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  note("");
  vi.useRealTimers();
});

test("text being written says what its model waits on until it begins", () => {
  note("Loading Qwen · 40% Read");
  expect([modelWait(), modelWaitShort()]).toEqual(["Loading Qwen · 40% Read", "Loading Model…"]);
  note("Restoring Qwen · Usually 3 s");
  expect([modelWait(), modelWaitShort()]).toEqual([
    "Restoring Qwen · Usually 3 s",
    "Restoring Model…",
  ]);
  note("Waiting for a Graphics Card");
  expect([modelWait(), modelWaitShort()]).toEqual(["Waiting for a Graphics Card", ""]);
  note("");
  expect(modelWait()).toBe("");
});

test("a wait whose end never came goes once the server stops repeating it", () => {
  note("Loading Qwen");
  vi.advanceTimersByTime(8_000);
  note("Loading Qwen");
  vi.advanceTimersByTime(8_000);
  flush();
  expect(modelWait()).toBe("Loading Qwen");
  vi.advanceTimersByTime(3_000);
  flush();
  expect(modelWait()).toBe("");
});
