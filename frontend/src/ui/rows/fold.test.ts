import { afterAll, expect, test, vi } from "vitest";

vi.resetModules();
vi.useFakeTimers();
// Test files share their modules, so the next one must not load this mock.
afterAll(() => {
  vi.resetModules();
  vi.useRealTimers();
});
vi.mock("../../lib/screen/motion", () => ({
  FOLDING: 160,
  motionScale: () => 1,
  reducedMotion: { matches: false },
}));
const { createEffect, createProjection, createRoot, createSignal, flush } =
  await import("solid-js");
const { useFolding } = await import("./fold");

test("a fold shuts over a chat's suggestions as New Chat, whose data never comes, opens", () => {
  const [id, setId] = createSignal("chat");
  const seen: { id: string; lines?: string[] }[] = [];
  const dispose = createRoot((dispose) => {
    const chat = createProjection<{ next?: string[] }>(
      () => (id() === "new" ? new Promise<never>(() => {}) : { next: ["Warmer", "Animate it"] }),
      {},
    );
    const next = useFolding(() => id() !== "new" && chat.next);
    createEffect(
      () => ({ id: id(), lines: next()?.map((line) => line) }),
      (now) => void seen.push(now),
    );
    return dispose;
  });
  flush();
  expect(seen.at(-1)).toEqual({ id: "chat", lines: ["Warmer", "Animate it"] });
  setId("new");
  flush();
  expect(seen.at(-1)).toEqual({ id: "new", lines: ["Warmer", "Animate it"] });
  vi.advanceTimersByTime(160);
  flush();
  expect(seen.at(-1)).toEqual({ id: "new", lines: undefined });
  dispose();
});

test("a fold follows lines changed in place while it is open", () => {
  const [line, setLine] = createSignal("Warmer");
  const { dispose, next } = createRoot((dispose) => {
    const chat = createProjection<{ next: string[] }>(() => ({ next: [line()] }), { next: [] });
    return { dispose, next: useFolding(() => chat.next) };
  });
  flush();
  expect(next()).toEqual(["Warmer"]);
  setLine("Cooler");
  flush();
  expect(next()).toEqual(["Cooler"]);
  dispose();
});
