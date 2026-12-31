import { afterEach, expect, test, vi } from "vitest";

vi.stubGlobal("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
Object.assign(globalThis, { window: globalThis });
const { sent } = await import("../../../queries/client/sent.fixture");
const { useSaveFrame, useVideoEdit } = await import("./queries");

afterEach(() => vi.unstubAllGlobals());

test("a video's edit and a saved frame are made of that video", async () => {
  expect(await sent(useVideoEdit, { edit: "reverse", id: 7 })).toEqual([
    ["POST /api/media/7/video-edit", { edit: "reverse" }],
  ]);
  expect(await sent(useSaveFrame, { at: 1.5, id: 7 })).toEqual([
    ["POST /api/media/7/frames", { at: 1.5 }],
  ]);
});
