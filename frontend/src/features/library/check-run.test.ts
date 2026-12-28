import { expect, test } from "vitest";

import { checkEach, stopRun } from "./check-run";

type Shown = { id: string; step?: { title: string; next: () => Promise<void> } };

/** An editor and records whose reading ends when told to. */
function setup() {
  let shown: Shown | undefined;
  const waiting = new Map<string, () => void>();
  return {
    shown: () => shown,
    show: (r?: Shown) => void (shown = r),
    finish: (id: string) => waiting.get(id)!(),
    start: (ids: string[], gone: string[] = []) =>
      checkEach<Shown>(ids, {
        read: (id) =>
          gone.includes(id)
            ? undefined
            : new Promise((done) => waiting.set(id, () => done({ id }))),
        shown: () => shown,
        open: (r) => void (shown = r),
      }),
  };
}

test("each record opens in turn, passing one that no longer waits, and the last closes the editor", async () => {
  const e = setup();
  const first = e.start(["ink", "gone", "wash"], ["gone"]);
  e.finish("ink");
  await first;
  expect(e.shown()).toMatchObject({ id: "ink", step: { title: "Check LoRA 1 of 3" } });
  const second = e.shown()!.step!.next();
  e.finish("wash");
  await second;
  expect(e.shown()).toMatchObject({ id: "wash", step: { title: "Check LoRA 3 of 3" } });
  await e.shown()!.step!.next();
  expect(e.shown()).toBeUndefined();
});

test("the next record never opens once the editor closed or shows another", async () => {
  for (const now of [undefined, { id: "other" }]) {
    const e = setup();
    const first = e.start(["ink", "wash"]);
    e.finish("ink");
    await first;
    const { next } = e.shown()!.step!;
    const second = next();
    e.show(now);
    e.finish("wash");
    await second;
    expect(e.shown()).toBe(now);
    // Closed while its save was still under way, which moves on once it ends.
    await next();
    expect(e.shown()).toBe(now);
  }
});

test("a second run, or leaving the page, ends the one before", async () => {
  const e = setup();
  const early = e.start(["ink"]);
  const late = e.start(["wash"]);
  e.finish("ink");
  await early;
  expect(e.shown()).toBeUndefined();
  e.finish("wash");
  await late;
  expect(e.shown()).toMatchObject({ id: "wash" });
  e.show(undefined);
  const left = e.start(["ink"]);
  stopRun();
  e.finish("ink");
  await left;
  expect(e.shown()).toBeUndefined();
});
