import { beforeEach, expect, test, vi } from "vitest";

import type { StoreMedia } from "../../../api/types.gen";

let making: number | undefined;
let linked = false;
let posts = false;
const downloadGif = vi.fn(),
  download = vi.fn();
vi.mock("../../../app/openers/report", () => ({ openReport: () => {} }));
vi.mock("../../../app/pages/slots", () => ({
  usePostRows: () => () => (posts ? [{ label: "Post to Civitai…" }] : []),
}));
vi.mock("../../../app/openers/handover", () => ({ useAskChat: () => () => {} }));
vi.mock("../../../lib/keys/shortcut-keys", () => ({ SHORTCUTS: {} }));
vi.mock("../../../lib/keys/shortcuts", () => ({ RATING_KEYS: {} }));
vi.mock("../../../queries/client/client", () => ({}));
vi.mock("../../../queries/media/media", () => ({
  useDelete: () => ({}),
  useRating: () => ({ held: () => false }),
}));
vi.mock("../../../queries/account/settings", () => ({ hasPlugin: () => false, useMe: () => ({}) }));
vi.mock("../../../ui/marks/empty", () => ({ Spinner: () => "spinner" }));
vi.mock("../../../ui/marks/icon", () => ({ DISLIKE: [], icon: () => "icon", LIKE: [] }));
vi.mock("../../../ui/menus/menu", () => ({ newTab: () => [] }));
vi.mock("../../composer/characters/character-row", () => ({
  useCharacterRow: () => () => ({ label: "Character" }),
}));
vi.mock("./action-menus", () => {
  const menu = Object.assign(() => [], {
    available: () => true,
    canCompose: () => false,
    defaultRun: () => undefined,
    grows: () => false,
  });
  const menus = { animate: menu, edit: menu, recreate: menu, upscale: menu, discover: () => [] };
  return { useItemMenus: () => ({ menus }) };
});
vi.mock("../send/add-to-project", () => ({
  galleryToAdd: () => ({}),
  useAddToProject: () => () => [],
}));
vi.mock("../dialogs/dialogs", () => ({}));
vi.mock("../runs/item-jobs", () => ({ useItemJobs: () => ({}), writingLabel: () => undefined }));
vi.mock("../send/iterate-row", () => ({
  useIterateRow: () => () => ({ label: "Continue in Iterate" }),
}));
vi.mock("./selection-menus", () => ({
  useCollectionItems: () => () => ({ label: "Add to Collection" }),
}));
vi.mock("../send/share", () => ({
  copyActions: () => () => ({
    copies: [{ label: "Link" }, { label: "Prompt" }],
    revoke: linked ? { id: "revoke-links", label: "Revoke Links", danger: true } : undefined,
  }),
  download,
  downloadGif,
  makingGif: () => making,
  shareItem: () => [],
}));

const { useItemActions } = await import("./actions");
const { sectionsOf } = await import("../../../ui/menus/menu-rows.fixture");

const item = (kind: string, id = 1) => ({ id, kind, verdict: "" }) as StoreMedia;
const rowOf = (m: StoreMedia, id: string) =>
  useItemActions()
    .context(m)
    .find((a) => a.id === id)!;

beforeEach(() => {
  making = undefined;
  linked = false;
  posts = false;
  vi.clearAllMocks();
});

test("Revoke Links is red beside Delete at the foot of an item's menu, once it has a link", () => {
  for (const kind of ["image", "video", "audio"]) {
    linked = false;
    expect(sectionsOf(useItemActions().context(item(kind))).at(-1)).toEqual(["Delete"]);
    linked = true;
    const sections = sectionsOf(useItemActions().context(item(kind)));
    expect(sections.at(-1)).toEqual(["Revoke Links", "Delete"]);
    expect(sections.at(-2)).toEqual(["Report…", "Title & Notes…"]);
    expect(sections.at(-3)![0]).toBe("Copy: Link, Prompt");
  }
  expect(rowOf(item("image"), "revoke-links").danger).toBe(true);
});

test("a result still to be accepted has no Revoke Links", () => {
  linked = true;
  const { context } = useItemActions({ accept: () => () => {} });
  expect(sectionsOf(context(item("image"))).at(-1)).toEqual(["Delete"]);
});

test("Download opens GIF and Video on a video and is one row on the rest", () => {
  const clip = item("video");
  const row = rowOf(clip, "download");
  expect([row.label, row.items!.map((m) => m.label)]).toEqual(["Download", ["GIF", "Video"]]);
  row.items![1]!.onSelect!();
  expect(download).toHaveBeenCalledWith(clip);
  row.items![0]!.onSelect!();
  expect(downloadGif).toHaveBeenCalledWith(clip);
  for (const kind of ["image", "audio"]) {
    const lone = rowOf(item(kind), "download");
    expect([lone.label, "items" in lone]).toEqual(["Download", false]);
    lone.onSelect!();
    expect(download).toHaveBeenLastCalledWith(item(kind));
  }
});

test("a GIF being made says so on its video, and another video's waits", () => {
  making = 1;
  const [own, other] = [rowOf(item("video"), "download"), rowOf(item("video", 2), "download")];
  const gif = (row: typeof own) => {
    const { label, icon, disabled } = row.items![0]!;
    return { label, icon, disabled };
  };
  expect(own.icon).toBe("spinner");
  expect(gif(own)).toEqual({ label: "Making GIF…", icon: "spinner", disabled: true });
  expect(other.icon).toBe("icon");
  expect(gif(other)).toEqual({ label: "GIF", icon: "icon", disabled: true });
});

test("a screen's own rows join their groups A–Z, under Select", () => {
  const sections = sectionsOf(
    useItemActions().context(item("image"), {
      select: () => {},
      open: [{ label: "Open Comparison" }, { label: "Details" }],
      record: [{ label: "Run Title & Notes…" }],
    }),
  );
  expect(sections[0]).toEqual(["Select", "Details", "Open Comparison"]);
  expect(sections.at(-2)).toEqual(["Report…", "Run Title & Notes…", "Title & Notes…"]);
  expect(sections[2]).toEqual(["Like", "Dislike"]);
});

test("Post to Civitai sits with Download, where it is offered and not for a result still to be accepted", () => {
  const rows = (options = {}) =>
    useItemActions(options)
      .context(item("image"))
      .map((a) => a.label);
  expect(rows()).not.toContain("Post to Civitai…");
  posts = true;
  expect(rowOf(item("image"), "post").group).toBe("share");
  expect(rows({ accept: () => () => {} })).not.toContain("Post to Civitai…");
});
