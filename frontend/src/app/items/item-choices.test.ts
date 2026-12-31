import { createRoot, flush } from "solid-js";
import { beforeEach, expect, test, vi } from "vitest";

import type { StoreMedia } from "../../api/types.gen";
import { resetAccountState } from "../../lib/saved/account-reset";
import type { MediaModel } from "../../queries/models/models";

const saveMutate = vi.fn();
const toastMock = vi.fn();

const model = (
  id: string,
  name: string,
  kind: "image" | "video" | "audio",
  more: Omit<Partial<MediaModel>, "caps"> & { caps?: Partial<MediaModel["caps"]> } = {},
): MediaModel => ({
  id,
  name,
  family: "Alpha",
  state: "resident",
  cloud: false,
  ...more,
  caps: { kind, ...more.caps },
});

let imageModels: MediaModel[] = [];
let videoModels: MediaModel[] = [];
let audioModels: MediaModel[] = [];
let prefs: Record<string, unknown> = {};
let workData = { videoAutomatic: true, videoModel: "", videoSeconds: 0 };

vi.mock("../../queries/account/settings", () => ({
  useMe: () => ({ data: { access: { features: { loras: true } } } }),
  usePreferences: () => ({ data: prefs }),
  useSavePreferences: () => ({ mutate: saveMutate }),
}));
vi.mock("../../queries/models/models", () => ({
  offered: <T extends { id: string; disabled?: boolean; unreviewed?: boolean }>(
    list: T[],
    ...keep: (string | undefined)[]
  ) => list.filter((m) => (!m.unreviewed && !m.disabled) || keep.includes(m.id)),
  useCloudModels: () => ({ data: [], isSuccess: true }),
  useMediaModels: () => ({
    loaded: (kind: "image" | "video" | "audio") =>
      kind === "image" ? imageModels : kind === "video" ? videoModels : audioModels,
  }),
  useModelName: () => (id: string) =>
    [...imageModels, ...videoModels, ...audioModels].find((m) => m.id === id)?.name ?? "",
  useModels: () => ({
    data: [...imageModels, ...videoModels, ...audioModels].map((m) => ({
      id: m.id,
      familyName: m.family,
    })),
    isSuccess: true,
  }),
  useUpscalers: () => ({ data: [], isSuccess: true }),
}));
vi.mock("../../queries/models/work", () => ({
  useModelClasses: () => ({
    resolve: (_kind: string, id?: string) => (id === "fast" ? "vid-i2v" : id),
    rows: () => [],
  }),
  useWorkDefaults: () => ({ isSuccess: true, data: workData }),
}));
vi.mock("../../ui/notices/toast", () => ({ toast: toastMock }));

const { useItemChoices } = await import("./item-choices");

const item = (id: number, kind: "image" | "video" | "audio", m: string, refs = false): StoreMedia =>
  ({
    id,
    kind,
    model: m,
    prompt: "a lantern",
    settings: refs ? { references: [{ id: 99, role: "reference" }] } : {},
  }) as StoreMedia;

beforeEach(() => {
  resetAccountState();
  saveMutate.mockReset();
  toastMock.mockReset();
  prefs = {};
  workData = { videoAutomatic: true, videoModel: "", videoSeconds: 0 };
  imageModels = [
    model("img-t2i", "Plain Image", "image", { family: "Alpha" }),
    model("img-edit-a", "Edit Alpha", "image", {
      family: "Alpha",
      caps: { edit: true, loras: true },
    }),
    model("img-edit-b", "Edit Beta", "image", {
      family: "Beta",
      caps: { edit: true, loras: true },
    }),
  ];
  videoModels = [
    model("vid-i2v", "Video I2V", "video", {
      caps: { startFrame: true, videoClips: 1, loras: true },
    }),
    model("vid-t2v", "Video T2V", "video", { caps: { loras: true } }),
    model("vid-i2v-2", "Video I2V Two", "video", { caps: { startFrame: true, loras: true } }),
  ];
  audioModels = [
    model("speech-a", "Speech A", "audio", { caps: { audioKind: "speech" } }),
    model("speech-b", "Speech B", "audio", { caps: { audioKind: "speech" } }),
    model("music-a", "Music A", "audio", { caps: { audioKind: "music" } }),
  ];
});

test("picked models carry to the next item for Animate, Edit and Recreate without saving defaults", () => {
  const { c, dispose } = createRoot((dispose) => ({ c: useItemChoices(), dispose }));
  try {
    const img1 = item(1, "image", "img-t2i");
    const img2 = item(2, "image", "img-t2i");

    c.setModel("animate", "vid-i2v-2");
    flush();
    expect(c.videoModel(img1)).toBe("vid-i2v-2");
    expect(c.videoModel(img2)).toBe("vid-i2v-2");

    c.setModel("edit", "img-edit-b");
    flush();
    expect(c.editModel(img1)).toBe("img-edit-b");
    expect(c.editModel(img2)).toBe("img-edit-b");

    c.setModel("recreate", "img-edit-a");
    flush();
    expect(c.recreateModel(img1)).toBe("img-edit-a");
    expect(c.recreateModel(img2)).toBe("img-edit-a");

    expect(saveMutate).not.toHaveBeenCalled();

    c.clearModel("edit");
    flush();
    expect(c.pickedModel("edit")).toBeUndefined();
    expect(c.editModel(img2)).toBe("img-edit-a");
    // Clearing Edit leaves Animate and Recreate intact.
    expect(c.videoModel(img2)).toBe("vid-i2v-2");
    expect(c.recreateModel(img2)).toBe("img-edit-a");
  } finally {
    dispose();
  }
});

test("an item the remembered model cannot take uses its default, says which, and keeps the memory", () => {
  const { c, dispose } = createRoot((dispose) => ({ c: useItemChoices(), dispose }));
  try {
    const clip = item(10, "video", "vid-i2v");
    const img = item(11, "image", "img-t2i");
    const editedImg = item(12, "image", "img-edit-a", true);

    // Animate: T2V model picked on a clip cannot animate an image.
    c.setModel("animate", "vid-t2v");
    flush();
    expect(c.videoModel(clip)).toBe("vid-t2v");
    expect(c.fellBack(clip, "animate")).toBe(false);
    expect(c.videoModel(img)).toBe("vid-i2v");
    expect(c.fellBack(img, "animate")).toBe(true);
    expect(c.fallbackNote(img, "animate")).toBe(
      "Using Video I2V — Video T2V can't take this image.",
    );
    c.noteFallback(img, "animate");
    expect(toastMock).toHaveBeenLastCalledWith(
      "Using Video I2V — Video T2V can't take this image.",
    );
    // Memory stays for the next clip.
    expect(c.pickedModel("animate")).toBe("vid-t2v");
    expect(c.videoModel(item(13, "video", "vid-i2v"))).toBe("vid-t2v");

    // Edit: image editor cannot edit a video clip.
    c.setModel("edit", "img-edit-b");
    flush();
    expect(c.clipModel(clip)).toBe("vid-i2v");
    expect(c.fellBack(clip, "edit")).toBe(true);
    expect(c.fallbackNote(clip, "edit")).toBe("Using Video I2V — Edit Beta can't take this video.");
    expect(c.editModel(img)).toBe("img-edit-b");

    // Recreate: T2I model cannot recreate an image that has references.
    c.setModel("recreate", "img-t2i");
    flush();
    expect(c.recreateModel(img)).toBe("img-t2i");
    expect(c.recreateModel(editedImg)).toBe("img-edit-a");
    expect(c.fellBack(editedImg, "recreate")).toBe(true);
    expect(c.fallbackNote(editedImg, "recreate")).toBe(
      "Using Edit Alpha — Plain Image can't take this image.",
    );
    // Memory stays for the next plain image.
    expect(c.recreateModel(item(14, "image", "img-edit-a"))).toBe("img-t2i");
  } finally {
    dispose();
  }
});

test("picked LoRAs carry to the next item on the same model and not to a different model", () => {
  const { c, dispose } = createRoot((dispose) => ({ c: useItemChoices(), dispose }));
  try {
    const img1 = item(1, "image", "img-t2i");
    const img2 = item(2, "image", "img-t2i");
    const chosen = [{ name: "style-a", strength: 0.8 }];

    c.setModel("animate", "vid-i2v");
    c.setLoras("animate", "vid-i2v", chosen);
    flush();
    expect(c.loras(img2, "animate")).toEqual(chosen);

    // Switching to another model does not carry vid-i2v's LoRAs.
    c.setModel("animate", "vid-i2v-2");
    flush();
    expect(c.loras(img2, "animate")).toEqual([]);

    // Switching back restores them for that model.
    c.setModel("animate", "vid-i2v");
    flush();
    expect(c.loras(img1, "animate")).toEqual(chosen);

    resetAccountState();
    flush();
    expect(c.pickedModel("animate")).toBeUndefined();
    expect(c.loras(img1, "animate")).toEqual([]);
  } finally {
    dispose();
  }
});

test("a session model that is turned off or unreviewed is dropped as the lists do", () => {
  const { c, dispose } = createRoot((dispose) => ({ c: useItemChoices(), dispose }));
  try {
    const img = item(1, "image", "img-t2i");
    const clip = item(2, "video", "vid-i2v");

    // Disabled models are dropped across Animate, Edit (image & clip) and Recreate.
    imageModels = [
      ...imageModels.filter((m) => m.id !== "img-edit-b"),
      model("img-edit-b", "Edit Beta", "image", {
        family: "Beta",
        disabled: true,
        caps: { edit: true, loras: true },
      }),
    ];
    videoModels = [
      ...videoModels.filter((m) => m.id !== "vid-i2v-2"),
      model("vid-i2v-2", "Video I2V Two", "video", {
        unreviewed: true,
        caps: { startFrame: true, videoClips: 1, loras: true },
      }),
    ];

    c.setModel("animate", "vid-i2v-2");
    c.setModel("edit", "img-edit-b");
    c.setModel("recreate", "img-edit-b");
    flush();

    expect(c.videoModel(img)).toBe("vid-i2v");
    expect(c.fellBack(img, "animate")).toBe(true);
    expect(c.editModel(img)).toBe("img-edit-a");
    expect(c.fellBack(img, "edit")).toBe(true);
    expect(c.recreateModel(img)).toBe("img-t2i");
    expect(c.fellBack(img, "recreate")).toBe(true);

    // Clip editors also drop an unreviewed/disabled session pick instead of keeping it.
    c.setModel("edit", "vid-i2v-2");
    flush();
    expect(c.clipEditors().map((m) => m.id)).toEqual(["vid-i2v"]);
    expect(c.clipModel(clip)).toBe("vid-i2v");
    expect(c.fellBack(clip, "edit")).toBe(true);
  } finally {
    dispose();
  }
});
