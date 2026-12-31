import { createRoot, flush } from "solid-js";
import { beforeEach, expect, test, vi } from "vitest";

import type { StoreMedia } from "../../../api/types.gen";
import { resetAccountState } from "../../../lib/saved/account-reset";
import type { MediaModel } from "../../../queries/models/models";

const submitMutate = vi.fn(() => Promise.resolve({}));
const model = (id: string, name: string, caps: Partial<MediaModel["caps"]> = {}): MediaModel => ({
  id,
  name,
  family: "Alpha",
  state: "resident",
  cloud: false,
  caps: { kind: "image", ...caps },
});

let images: MediaModel[] = [];

vi.mock("../../../queries/account/events", () => ({ connection: () => "live", onEvent: () => {} }));
vi.mock("../../../queries/account/settings", () => ({
  useMe: () => ({ data: { access: { features: { loras: true, promptAssistant: false } } } }),
  usePreferences: () => ({ data: {} }),
  useSavePreferences: () => ({ mutate: vi.fn() }),
}));
vi.mock("../../../queries/jobs/jobs", () => ({
  useSubmit: () => ({ mutate: submitMutate }),
}));
vi.mock("../../../queries/media/media", () => ({ likeAnimated: vi.fn() }));
vi.mock("../../../queries/models/assistant", () => ({ useAssistantModel: () => () => "" }));
vi.mock("../../../queries/models/models", () => ({
  offered: <T extends { id: string; disabled?: boolean; unreviewed?: boolean }>(
    list: T[],
    ...keep: (string | undefined)[]
  ) => list.filter((m) => (!m.unreviewed && !m.disabled) || keep.includes(m.id)),
  useCloudModels: () => ({ data: [], isSuccess: true }),
  useMediaModels: () => ({
    loaded: (kind: string) => (kind === "image" ? images : []),
  }),
  useModelName: () => (id: string) => images.find((m) => m.id === id)?.name ?? "",
  useModels: () => ({
    data: images.map((m) => ({ id: m.id, familyName: m.family })),
    isSuccess: true,
  }),
  useUpscalers: () => ({ data: [], isSuccess: true }),
}));
vi.mock("../../../queries/models/work", () => ({
  useModelClasses: () => ({ resolve: (_kind: string, id?: string) => id, rows: () => [] }),
  useWorkDefaults: () => ({ isSuccess: true, data: { videoAutomatic: true, videoSeconds: 0 } }),
}));
vi.mock("../../../ui/dialogs/dialogs", () => ({
  chooseModels: () => ({ label: "Choose…" }),
  chooseRows: () => ({ label: "Choose…" }),
}));
vi.mock("../../../ui/marks/icon", () => ({ Icon: () => "icon" }));
vi.mock("../../../ui/notices/toast", () => ({ toast: vi.fn() }));
vi.mock("../runs/suggestions", () => ({ itemContext: () => undefined }));

const { useItemChoices } = await import("../../../app/items/item-choices");
const { useItemJobs } = await import("../runs/item-jobs");
const { modelMenu, unionModels } = await import("./model-menu");

const item = (id: number, m: string, refs = false): StoreMedia =>
  ({
    id,
    kind: "image",
    model: m,
    prompt: "a lantern",
    settings: refs ? { references: [{ id: 99, role: "reference" }] } : {},
  }) as StoreMedia;

beforeEach(() => {
  resetAccountState();
  submitMutate.mockReset();
  images = [
    model("img-t2i", "Plain Image"),
    model("img-edit-a", "Edit Alpha", { edit: true }),
    model("img-edit-b", "Edit Beta", { edit: true }),
  ];
});

test("modelMenu on several items builds options across all selected items, not just the first", () => {
  // Only Edit Alpha can recreate an edited image (only 1 eligible editor here).
  images = [model("img-t2i", "Plain Image"), model("img-edit-a", "Edit Alpha", { edit: true })];
  const editedImg = item(1, "img-edit-a", true);
  const plainImg = item(2, "img-edit-a", false);

  const { choices, dispose } = createRoot((dispose) => ({ choices: useItemChoices(), dispose }));
  try {
    const modelsOf = (x: StoreMedia) => choices.recreateModels(x);
    // Single edited image has only 1 eligible model, so Model is hidden.
    expect(
      modelMenu(choices, "recreate", editedImg, (list) => unionModels(list, modelsOf)),
    ).toEqual([]);
    // Selection [editedImg, plainImg] has 2 eligible models across the batch, so Model shows both.
    const rows = modelMenu(
      choices,
      "recreate",
      editedImg,
      (list) => unionModels(list, modelsOf),
      undefined,
      [editedImg, plainImg],
    );
    expect(rows).toHaveLength(1);
    const batchRow = rows[0]!.several!({ items: [editedImg, plainImg], done: vi.fn() });
    expect(batchRow.items?.map((r) => r.label)).toEqual(["Edit Alpha", "Plain Image"]);
  } finally {
    dispose();
  }
});

test("Try Model on several items passes the picked model even when it equals an item's own model", () => {
  const itemOnB = item(1, "img-edit-b");
  const itemOnA = item(2, "img-edit-a");

  const { choices, jobs, dispose } = createRoot((dispose) => ({
    choices: useItemChoices(),
    jobs: useItemJobs({}),
    dispose,
  }));
  try {
    // Remember an earlier Recreate session model.
    choices.setModel("recreate", "img-t2i");
    flush();

    const run = (x: StoreMedia, m?: string) => jobs.again(x, {}, m);
    const rows = jobs.others(itemOnB, run, {
      batch: { items: [itemOnB, itemOnA], done: vi.fn() },
    });
    const pickB = rows.find((r) => r.label === "Edit Beta");
    expect(pickB).toBeDefined();
    pickB!.onSelect!();

    // Both items run on Edit Beta — itemOnB does NOT fall back to the old session model img-t2i.
    expect(submitMutate).toHaveBeenCalledTimes(2);
    expect(submitMutate).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ model: "img-edit-b", parentId: 1 }),
    );
    expect(submitMutate).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ model: "img-edit-b", parentId: 2 }),
    );
  } finally {
    dispose();
  }
});
