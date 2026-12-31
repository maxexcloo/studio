import { afterAll, beforeEach, expect, test, vi } from "vitest";

import type { StoreMedia } from "../../../api/types.gen";
import { media } from "../../../data/items/fixtures";

vi.mock("../../../queries/account/events", () => ({ connection: () => "live", onEvent: () => {} }));
// Unit tests compile no JSX, and Animate shows none of these.
vi.mock("./suggestions", () => ({ itemContext: () => undefined }));
vi.mock("../../../ui/dialogs/dialogs", () => ({}));
// What the menus read, as an account whose assistant writes motion has it.
const { assistant } = vi.hoisted(() => ({ assistant: { on: true } }));
const read = vi.hoisted(() => (data: unknown) => () => ({ isSuccess: true, data }));
vi.mock("../../../queries/models/assistant", () => ({ useAssistantModel: () => () => "writer" }));
vi.mock("../../../queries/jobs/jobs", () => ({
  useSubmit: () => ({ mutate: () => new Promise(() => {}) }),
}));
vi.mock("../../../queries/models/models", () => ({
  offered: () => [],
  useCloudModels: read([]),
  useMediaModels: () => ({ loaded: () => [] }),
  useModelName: () => () => "",
  useModels: read([]),
  useUpscalers: read([]),
}));
vi.mock("../../../queries/account/settings", () => ({
  useMe: () => ({
    data: { access: { features: { promptAssistant: assistant.on } } },
  }),
  usePreferences: read({}),
  useSavePreferences: () => ({}),
}));
vi.mock("../../../queries/models/work", () => ({
  useModelClasses: () => ({ resolve: () => undefined }),
  useWorkDefaults: read({}),
}));

/** Requests sent, each held open until the test answers it. */
let sent: { path: string; body: { ids?: number[] }; answer: (r: Response) => void }[] = [];
vi.stubGlobal("fetch", (path: string, init?: RequestInit) => {
  const body = init?.body ? (JSON.parse(init.body as string) as { ids?: number[] }) : {};
  return new Promise<Response>((answer) => sent.push({ path, body, answer }));
});
vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
afterAll(() => void vi.unstubAllGlobals());
beforeEach(() => {
  sent = [];
  assistant.on = true;
});

const settle = () => new Promise((resolve) => setTimeout(resolve));
const to = (path: string) => sent.filter((r) => r.path.endsWith(path));

const load = async (...items: StoreMedia[]) => {
  Object.assign(globalThis, { window: globalThis });
  const { keys } = await import("../../../data/cache/queries");
  const { queryClient } = await import("../../../queries/client/client");
  const { likeSources } = await import("../../../queries/media/media");
  const { useItemJobs } = await import("./item-jobs");
  for (const m of items) queryClient.setQueryData(keys.item(m.id), m);
  const onLike = vi.fn();
  const jobs = useItemJobs({ onLike });
  const verdicts = () =>
    items.map((m) => queryClient.getQueryData<StoreMedia>(keys.item(m.id))?.verdict);
  return { jobs, likeSources, onLike, verdicts };
};

test("Animate likes pictures before the motion writer answers, but no clip or liked picture", async () => {
  const items = [
    media(1),
    media(2, { verdict: "hide" }),
    media(3, { verdict: "star" }),
    media(4, { kind: "video" }),
  ];
  const { jobs, onLike, verdicts } = await load(...items);
  void jobs.animateWith(items, { theme: "animate:action" });
  expect(verdicts()).toEqual(["star", "star", "star", "neutral"]);
  expect(onLike).toHaveBeenCalledWith(items.slice(0, 3));
  await settle();
  expect(to("/assistant/animate")).toHaveLength(1);
  expect(to("/media/bulk").map((r) => r.body)).toEqual([{ action: "star", ids: [1, 2] }]);
});

test("a checked prompt, and a motion without the assistant, like the picture at once", async () => {
  const items = [media(11), media(12)];
  const { jobs, verdicts } = await load(...items);
  void jobs.animatePrompt(items[0]!, "the branches sway").catch(() => {});
  expect(verdicts()).toEqual(["star", "neutral"]);
  assistant.on = false;
  void jobs.motion(items[1]!, "Sway");
  expect(verdicts()).toEqual(["star", "star"]);
});

test("a like Studio refuses is put back", async () => {
  const items = [media(21), media(22, { verdict: "hide" })];
  const { jobs, verdicts } = await load(...items);
  void jobs.animateWith(items, {});
  await settle();
  to("/media/bulk")[0]!.answer(Response.json([{ id: 21 }, { id: 22, error: "Item not found" }]));
  await settle();
  expect(verdicts()).toEqual(["star", "hide"]);
});

test("Composer's videos like the pictures they start from, not end frames, clips or images' references", async () => {
  const items = [media(31), media(32), media(33, { kind: "video" }), media(34)];
  const { likeSources, verdicts } = await load(...items);
  likeSources("image", [{ id: 34, role: "reference" }]);
  likeSources("video", [
    { id: 31, role: "start" },
    { id: 32, role: "end" },
    { id: 33, role: "start" },
  ]);
  expect(verdicts()).toEqual(["star", "neutral", "neutral", "neutral"]);
});
