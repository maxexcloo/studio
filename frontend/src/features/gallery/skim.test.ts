import { createRoot, flush } from "solid-js";
import { expect, test, vi } from "vitest";

// It listens for scrolls as it loads.
const window = new EventTarget();
vi.stubGlobal("addEventListener", window.addEventListener.bind(window));
const { useSkim } = await import("./skim.ts");
vi.unstubAllGlobals();

/** A tile 100 px square whose place is counted as it is read, and the events over it. */
function tile() {
  const measured = vi.fn(() => ({ bottom: 100, height: 100, left: 0, width: 100 }));
  const event = (clientX: number, clientY: number, over: object = {}) =>
    ({
      clientX,
      clientY,
      currentTarget: { getBoundingClientRect: measured },
      pointerType: "mouse",
      target: { closest: () => null },
      ...over,
    }) as unknown as PointerEvent;
  return { event, measured };
}

test("A skim measures its tile once however far the mouse moves over it", () => {
  const { event, measured } = tile(),
    [skim, dispose] = createRoot((dispose) => [useSkim(() => true), dispose]);
  skim.enter(event(0, 90));
  for (let x = 0; x < 50; x++) skim.move(event(x, 90));
  flush();
  expect(skim.at()).toBe(0.49);
  expect(measured).toHaveBeenCalledTimes(1);
  // A scroll may have moved the tile, so it is measured afresh.
  window.dispatchEvent(new Event("scroll"));
  skim.move(event(49, 90));
  skim.move(event(48, 90));
  expect(measured).toHaveBeenCalledTimes(2);
  // The upper part of the tile, and its buttons, take the pointer for themselves.
  skim.move(event(50, 10));
  flush();
  expect(skim.at()).toBeUndefined();
  skim.move(event(50, 90, { target: { closest: () => ({}) } }));
  flush();
  expect(skim.at()).toBeUndefined();
  dispose();
});

test("A lone tile, and a finger on a pile, are never measured", () => {
  const { event, measured } = tile(),
    [lone, pile, dispose] = createRoot((dispose) => [
      useSkim(() => false),
      useSkim(() => true),
      dispose,
    ]);
  lone.enter(event(10, 90));
  lone.move(event(10, 90));
  pile.enter(event(10, 90, { pointerType: "touch" }));
  pile.move(event(10, 90, { pointerType: "touch" }));
  flush();
  expect(measured).not.toHaveBeenCalled();
  expect(lone.at()).toBeUndefined();
  expect(pile.at()).toBeUndefined();
  dispose();
});
