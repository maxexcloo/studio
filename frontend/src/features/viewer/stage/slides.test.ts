import type PhotoSwipe from "photoswipe";
import { afterAll, beforeEach, expect, test, vi } from "vitest";

import { media } from "../../../data/items/fixtures";

vi.mock("../../../queries/account/events", () => ({ onEvent: () => {} }));
// It watches the page as it loads, which these have none of.
vi.mock("../../../lib/playback/seen", () => ({ watchSeen: () => () => {} }));
vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {} }));
vi.stubGlobal("document", {
  documentElement: { clientWidth: 390, toggleAttribute() {} },
  addEventListener() {},
  visibilityState: "visible",
});
vi.stubGlobal("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
vi.stubGlobal("addEventListener", () => {});
vi.stubGlobal("innerHeight", 844);
vi.stubGlobal("window", globalThis);
vi.stubGlobal("HTMLVideoElement", class {});
afterAll(() => void vi.unstubAllGlobals());

const { slideContent } = await import("./slides");

/** PhotoSwipe as `slideContent` hears it: what it listens for, told by the test. */
function viewer() {
  const heard = new Map<string, ((e: object) => void)[]>();
  const pswp = {
    on: (name: string, on: (e: object) => void) =>
      heard.set(name, [...(heard.get(name) ?? []), on]),
    addFilter() {},
  };
  slideContent(
    pswp as unknown as PhotoSwipe,
    () => [media(1)],
    () => {},
  );
  return (name: string, content: object) => heard.get(name)?.forEach((on) => on({ content }));
}
const failing = () => ({ index: 0, isImageContent: () => true, load: vi.fn(), data: {} });

beforeEach(() => {
  vi.useFakeTimers();
  return () => vi.useRealTimers();
});

test("a slide that failed loads again while the viewer keeps it", () => {
  const tell = viewer(),
    content = failing();
  tell("loadError", content);
  vi.advanceTimersByTime(5000);
  expect(content.load).toHaveBeenCalledTimes(1);
});

test("a slide that failed is left alone once the viewer has dropped it", () => {
  const tell = viewer(),
    content = failing();
  tell("loadError", content);
  tell("contentDestroy", content);
  vi.advanceTimersByTime(60_000);
  expect(content.load).not.toHaveBeenCalled();
});
