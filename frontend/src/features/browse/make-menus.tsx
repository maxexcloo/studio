// Animate's, Edit's and Recreate's choices for a browsed picture or clip: the gallery's own menus, built for
// the item as Studio would import it, which import it only once a row is chosen.
import type { StoreLoRA, StoreMedia } from "../../api/types.gen";
import { playing } from "../../app/browse/browsing";
import type { MenuItem } from "../../ui/menus/menu";
import { toast } from "../../ui/notices/toast";
import { useItemMenus } from "../items/menus/action-menus";
import { useItemJobs } from "../items/runs/item-jobs";

/** What Studio will hold of a browsed item once imported: its kind, prompt and size, and the model and LoRAs it runs on here. */
type Browsed = {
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
 * Rows that import only once one is chosen: a setting (Length, Count, Check Prompt First…) changes
 * at once, and any other row imports the item, then runs the same row of the imported item's menu.
 * `ran` follows a row that keeps the item's own recipe, so not one the assistant writes.
 */
function chosen(
  rows: MenuItem[],
  real: () => Promise<MenuItem[]>,
  ran?: () => void,
  path: string[] = [],
): MenuItem[] {
  let busy = false;
  return rows.map((row): MenuItem => {
    const at = [...path, row.label];
    const run = () => {
      if (busy) return;
      busy = true;
      const id = toast.loading("Importing…");
      void real()
        .then(
          (own) => {
            toast.dismiss(id);
            const find = (labels: string[]) => {
              let found: MenuItem | undefined;
              for (const label of labels)
                found = (found?.items ?? own).find((r) => r.label === label);
              return found;
            };
            let found = find(at);
            let written = !!at[0]?.endsWith("With AI");
            // If the imported file carried its own prompt (e.g. PNG metadata or an OP comment),
            // Recreate With AI gives way to Recreate in Composer with that prompt ready to run.
            if (
              !found &&
              (at[0] === "Recreate Image With AI" || at[0] === "Recreate Video With AI")
            ) {
              found = find(["Recreate in Composer"]);
              written = false;
            }
            if (found && !found.disabled) {
              found.onSelect?.();
              if (!written) ran?.();
            } else toast("That action isn't available for this item.");
          },
          (e: unknown) => toast.error(e instanceof Error ? e.message : "Couldn't import", { id }),
        )
        .finally(() => {
          busy = false;
        });
    };
    return {
      ...row,
      ...(row.items && { items: chosen(row.items, real, ran, at) }),
      ...(row.onSelect && !row.toggle && !row.keepOpen && { onSelect: run }),
    };
  });
}

/**
 * Animate's, Edit's and Recreate's rows for a browsed item, the gallery's own. `take` imports it (or finds
 * the copy already imported); the imported item runs on the model and LoRAs `item` names, and `ran`
 * then says what it went without.
 */
export function useMakeMenus() {
  // The frame the viewer showed as a row was chosen, as the clip plays on while it imports.
  let frame: number | undefined;
  const { menus } = useItemMenus({ frameAt: () => frame }, useItemJobs({}));
  return (
    use: "animate" | "edit" | "recreate",
    item: Browsed,
    take: () => Promise<StoreMedia>,
    ran?: () => void,
  ) => {
    const real = () => {
      frame = playing()?.currentTime;
      return take().then((m) => {
        const own: StoreMedia = {
          ...m,
          prompt: m.prompt || item.prompt,
          model: item.model ?? m.model,
          settings: { ...m.settings, loras: item.loras ?? m.settings.loras },
        };
        return menus[use](own);
      });
    };
    return chosen(menus[use](asMedia(item)), real, ran);
  };
}
