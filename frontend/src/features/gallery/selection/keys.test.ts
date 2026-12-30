import { flush } from "solid-js";
import { afterAll, beforeEach, expect, test, vi } from "vitest";

vi.mock("../../../queries/events", () => ({ connection: () => "live", onEvent() {} }));

const sent: { path: string; body: { ids: number[] } }[] = [];
const held: (() => void)[] = [];
vi.stubGlobal("fetch", (path: string, init?: RequestInit) => {
  if (!path.includes("ids=true")) {
    sent.push({ path, body: JSON.parse(init!.body as string) });
    return Promise.resolve(Response.json([]));
  }
  // Every listing waits until the test lets it answer.
  return new Promise((answer) => held.push(() => answer(Response.json({ ids: [1, 2, 3] }))));
});
vi.stubGlobal("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {} }));
vi.stubGlobal("window", globalThis);
vi.stubGlobal("addEventListener", () => {});
vi.stubGlobal("document", {
  addEventListener() {},
  documentElement: { toggleAttribute() {} },
});
vi.stubGlobal("history", { state: null });
vi.stubGlobal("location", { pathname: "/images" });
afterAll(() => void vi.unstubAllGlobals());

const load = async () => ({
  ...(await import("../../../app/selected")),
  ...(await import("./keys")),
  ...(await import("./bulk-run")),
  ...(await import("../../../ui/dialogs/dialogs")),
});
beforeEach(async () => {
  held.length = sent.length = 0;
  (await load()).setSelecting("image", false);
  flush();
});
const answer = async (all: Promise<void>) => {
  await vi.waitFor(() => expect(held).toHaveLength(1));
  held[0]!();
  await all;
  flush();
};

test("Select All selects what the filters match", async () => {
  const { selectAll, selecting, selection } = await load();
  await answer(selectAll("image"));
  expect(selecting("image")).toBe(true);
  expect([...selection("image")]).toEqual([1, 2, 3]);
});

test("Select All answering after the filters changed selects nothing", async () => {
  const { clearSelection, selectAll, selection, setSelecting } = await load();
  setSelecting("image", true);
  flush();
  const all = selectAll("image");
  // As the gallery does on any change of search, filters or view.
  clearSelection("image");
  flush();
  await answer(all);
  expect([...selection("image")]).toEqual([]);
});

test("Select All answering after the selection ended doesn't start it again", async () => {
  const { selectAll, selecting, selection, setSelecting } = await load();
  setSelecting("image", true);
  flush();
  const all = selectAll("image");
  setSelecting("image", false);
  flush();
  await answer(all);
  expect(selecting("image")).toBe(false);
  expect([...selection("image")]).toEqual([]);
});

test("Delete removes what it asked about, not what Select All adds before it is confirmed", async () => {
  const { confirm, selectAll, setSelecting, setSelection, useBulkRun } = await load();
  const { createRoot } = await import("solid-js");
  setSelecting("image", true);
  setSelection("image", [1]);
  flush();
  const { bulk, dispose } = createRoot((dispose) => ({ bulk: useBulkRun(() => "image"), dispose }));
  const all = selectAll("image");
  bulk.remove();
  flush();
  expect(confirm()!.title).toBe("Delete Item");
  await answer(all);
  confirm()!.run();
  await vi.waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]!.body.ids).toEqual([1]);
  dispose();
});
