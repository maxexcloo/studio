// Animate's, Edit's and Recreate's choices for a browsed picture or clip: the gallery's own menus, built for
// the item as Studio would import it, which import it only once a row is chosen.
import type { StoreLoRA, StoreMedia } from "../../api/types.gen";
import type { MenuItem } from "../../ui/menu";
import { toast } from "../../ui/toast";
import { useItemMenus } from "../gallery/action-menus";
import { useItemJobs } from "../gallery/item-jobs";
import { playing } from "./open";

/** What Studio will hold of a browsed item once imported: its kind, prompt and size, and the model and LoRAs it runs on here. */
export type Browsed = {
  kind: "image" | "video";
  prompt: string;
  width?: number;
  height?: number;
  model?: string;
  loras?: StoreLoRA[];
};

/** The browsed item as the gallery's menus read one, before it is imported. */
const asMedia = (b: Browsed): StoreMedia => ({
  caption: "",
  createdAt: 0,
  duration: 0,
  height: b.height ?? 0,
  id: 0,
  kind: b.kind,
  loraNames: null,
  mime: "",
  model: b.model ?? "",
  modelName: "",
  notes: "",
  origin: "",
  prompt: b.prompt,
  review: "",
  settings: { loras: b.loras },
  tags: null,
  title: "",
  verdict: "",
  width: b.width ?? 0,
});

/**
 * Rows that import only once one is chosen: a setting (Length, Count, Review Prompt First…) changes
 * at once, and any other row imports the item, then runs the same row of the imported item's menu.
 */
function chosen(
  rows: MenuItem[],
  real: () => Promise<MenuItem[]>,
  path: string[] = [],
): MenuItem[] {
  return rows.map((row): MenuItem => {
    const at = [...path, row.label];
    const run = () =>
      void real().then(
        (own) => {
          let found: MenuItem | undefined;
          for (const label of at) found = (found?.items ?? own).find((r) => r.label === label);
          if (found && !found.disabled) found.onSelect?.();
        },
        (e: unknown) => toast.error(e instanceof Error ? e.message : "Couldn't import"),
      );
    return {
      ...row,
      ...(row.items && { items: chosen(row.items, real, at) }),
      ...(row.onSelect && !row.toggle && !row.keepOpen && { onSelect: run }),
    };
  });
}

/**
 * Animate's, Edit's and Recreate's rows for a browsed item, the gallery's own. `take` imports it (or finds
 * the copy already imported); the imported item runs on the model and LoRAs `item` names.
 */
export function useMakeMenus() {
  // The frame the viewer showed as a row was chosen, as the clip plays on while it imports.
  let frame: number | undefined;
  const { menus } = useItemMenus({ frameAt: () => frame }, useItemJobs({}));
  return (use: "animate" | "edit" | "recreate", item: Browsed, take: () => Promise<StoreMedia>) => {
    const real = () => {
      frame = playing()?.currentTime;
      return take().then((m) => {
        const own: StoreMedia = {
          ...m,
          prompt: m.prompt || item.prompt,
          model: item.model ?? m.model,
          settings: { ...m.settings, loras: item.loras ?? m.settings.loras },
        };
        return menus[use](own, false);
      });
    };
    return chosen(menus[use](asMedia(item), false), real);
  };
}
