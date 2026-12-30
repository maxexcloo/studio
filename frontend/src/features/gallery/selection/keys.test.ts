import { createRoot, flush } from "solid-js";
import { beforeEach, expect, test, vi } from "vitest";

type Sent = { ids?: number[]; query?: string };
const deletes: Sent[] = [];
const held: ((ids: number[]) => void)[] = [];
const refused = new Set<number>();
// Stubbed below the client, as a mocked module would stay for the files that share this worker.
vi.stubGlobal("fetch", (path: string, init?: RequestInit) => {
  // Select All's listing waits until the test lets it answer.
  if (path.includes("ids=true"))
    return new Promise((answer) => held.push((ids) => answer(Response.json({ ids }))));
  if (!path.endsWith("/bulk")) return new Promise(() => {});
  const body = JSON.parse(init!.body as string) as Sent;
  deletes.push(body);
  return Promise.resolve(
    body.ids?.some((id) => refused.has(id))
      ? Response.json({ error: "Studio is busy" }, { status: 500 })
      : Response.json((body.ids ?? []).map((id) => ({ id }))),
  );
});
vi.stubGlobal("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
vi.stubGlobal("sessionStorage", { getItem: () => null, setItem() {}, removeItem() {} });
vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {} }));
vi.stubGlobal("window", globalThis);
vi.stubGlobal("addEventListener", () => {});
// Hidden, so no event stream opens.
vi.stubGlobal("document", {
  addEventListener() {},
  documentElement: { toggleAttribute() {} },
  visibilityState: "hidden",
});
vi.stubGlobal("history", { state: null });
vi.stubGlobal("location", { pathname: "/images", search: "" });

const { clearSelection, selecting, selection, setEverything, setSelecting, setSelection } =
  await import("../../../app/gallery/selected");
const { selectAll } = await import("./keys");
const { useBulkRun } = await import("./bulk-run");
const { confirm } = await import("../../../ui/dialogs/dialogs");
const { notice } = await import("../../../ui/notices/toast");

beforeEach(() => {
  held.length = deletes.length = 0;
  refused.clear();
  setSelecting("image", false);
  flush();
});
const range = (count: number) => Array.from({ length: count }, (_, i) => i + 1);
const answer = async (all: Promise<void>, ids = [1, 2, 3]) => {
  await vi.waitFor(() => expect(held).toHaveLength(1));
  held[0]!(ids);
  await all;
  flush();
};
/** Asks to delete what is chosen, as the bar and the key do. */
const remove = () => {
  createRoot(() => useBulkRun(() => "image")).remove();
  flush();
};

test("Select All selects what the filters match", async () => {
  await answer(selectAll("image"));
  expect(selecting("image")).toBe(true);
  expect([...selection("image")]).toEqual([1, 2, 3]);
});

test("Select All answering after the filters changed selects nothing", async () => {
  const all = selectAll("image");
  // As the gallery does on any change of search, filters or view.
  clearSelection("image");
  flush();
  await answer(all);
  expect([...selection("image")]).toEqual([]);
});

test("Escape ends a Select All still waiting, though nothing was selected before it", async () => {
  const all = selectAll("image");
  flush();
  // Escape ends a selection, and with none folds a pile.
  if (selecting("image")) setSelecting("image", false);
  flush();
  await answer(all);
  expect(selecting("image")).toBe(false);
  expect([...selection("image")]).toEqual([]);
});

test("Delete removes what it asked about, not what Select All adds before it is confirmed", async () => {
  setSelecting("image", true);
  setSelection("image", [1]);
  flush();
  const all = selectAll("image");
  remove();
  expect(confirm()!.title).toBe("Delete Item");
  await answer(all);
  confirm()!.run();
  await vi.waitFor(() => expect(deletes.map((d) => d.ids)).toEqual([[1]]));
});

test("Delete names the items Select All chose, however many, rather than searching for them again", async () => {
  setSelecting("image", true);
  setEverything("image", "q=pier", range(104));
  flush();
  remove();
  expect(confirm()!.title).toBe("Delete 104 Items");
  confirm()!.run();
  await vi.waitFor(() => (flush(), expect(selecting("image")).toBe(false)));
  expect(deletes.map((d) => d.query)).toEqual([undefined, undefined]);
  expect(deletes.flatMap((d) => d.ids)).toEqual(range(104));
});

test("A Delete too large for one request says how many it couldn't, and keeps them selected", async () => {
  setSelecting("image", true);
  setEverything("image", "q=pier", range(250));
  refused.add(101);
  flush();
  remove();
  confirm()!.run();
  await vi.waitFor(
    () => (
      flush(),
      expect(notice()?.message).toBe("150 items couldn't be deleted: Studio is busy")
    ),
  );
  flush();
  expect([...selection("image")]).toEqual(range(250).slice(100));
});
