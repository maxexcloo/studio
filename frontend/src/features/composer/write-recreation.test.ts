import { expect, test, vi } from "vitest";

const seen = vi.hoisted(() => ({ asked: 0, staged: [] as unknown[] }));
vi.mock("../../queries/client", async () => {
  const { QueryClient } = await import("@tanstack/query-core");
  return {
    queryClient: new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } }),
  };
});
vi.mock("../../api/client", () => ({
  api: {
    request: async () => (seen.asked++, { mediaId: 4, model: "krea", prompt: "a leaf" }),
  },
}));
vi.mock("../../queries/models", () => ({ useMediaModels: () => ({ list: () => [] }) }));
vi.mock("../../queries/settings", () => ({
  hasPlugin: () => true,
  useMe: () => ({ data: {} }),
  useWorkDefaults: () => ({ data: {} }),
}));
vi.mock("../../ui/toast", () => ({ toast: { dismiss() {}, error() {}, loading: () => 1 } }));
vi.mock("./draft", () => ({
  composer: { image: { model: "krea" }, video: { model: "" } },
  referenceOf: async () => 4,
  stageRecreation: (...args: unknown[]) => seen.staged.push(args[2]),
}));
vi.mock("./over", () => ({ useOpenComposer: () => () => {} }));

const { useRecreateWithAI } = await import("./write-recreation");

test("a prompt already written opens the composer again", async () => {
  const ai = useRecreateWithAI();
  const picture = { id: 4, kind: "image" } as never;
  ai.run(picture, true, undefined, "image");
  await vi.waitFor(() => expect(seen.staged).toEqual([4]));
  ai.run(picture, false, undefined, "image");
  await vi.waitFor(() => expect(seen.staged).toEqual([4, undefined]));
  expect(seen.asked).toBe(1);
});
