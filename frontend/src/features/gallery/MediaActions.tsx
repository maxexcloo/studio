import type { StoreMedia } from "studio-web/types";

import { ActionMenuItems } from "../../ui/ActionMenu";
import type { ActionGroups } from "../../ui/actions";
import { icons } from "../../ui/icons";
import { useAnimateAction } from "./animateMenu";
import { itemAction, itemActionGroups } from "./itemActions";
import { type ActionOptions, useItemContext } from "./MediaActionsContext";
import { useEditAction } from "./MediaActionsEdit";
import { useDiscoverAction, useRating, useReportAction, useShareAction } from "./MediaActionsMore";
import { useRecreateAction } from "./MediaActionsRecreate";
import { type UpscaleView, useUpscaleAction } from "./upscale";

export type MediaActionOptions = ActionOptions & {
  /** Offers Title & Notes, which the viewer keeps in Details instead. */
  titleNotes?: boolean;
  /** The viewer's Show Upscale and Compare Upscale. */
  upscale?: UpscaleView;
};

/**
 * One item's actions for the viewer bar, tile menus and context menus, in their shared groups and
 * order (itemActions.ts). An item in Trash offers Restore and Delete Permanently alone.
 */
export function useMediaActions(item: StoreMedia, options: MediaActionOptions): ActionGroups {
  const context = useItemContext(options);
  const { dialogs } = options;
  const animate = useAnimateAction(item, context);
  const edit = useEditAction(item, context);
  const recreate = useRecreateAction(item, context);
  const discover = useDiscoverAction(item, context);
  const report = useReportAction(item, context);
  const share = useShareAction(item, context);
  const rating = useRating(item);
  const upscale = useUpscaleAction(item, options.upscale);
  const remove = itemAction("delete", {
    label: item.deletedAt ? "Delete Permanently" : "Delete",
    onClick: () => dialogs.open({ kind: "delete" }),
  });
  if (item.deletedAt)
    return itemActionGroups([itemAction("restore", { onClick: dialogs.restore }), remove]);
  return itemActionGroups([
    animate,
    edit,
    recreate,
    upscale,
    discover,
    share,
    options.titleNotes &&
      itemAction("titleNotes", {
        onClick: () => dialogs.open({ kind: "notes" }),
      }),
    rating.favourite,
    rating.like,
    rating.dislike,
    report,
    remove,
  ]);
}

/**
 * The shared actions as menu items, mounted while a menu is open; a gallery tile's menu starts
 * with Select, alone. Discover's and Share's options show in unlabelled sections of their own.
 */
export function MediaActionMenu({
  item,
  onSelect,
  ...options
}: MediaActionOptions & { item: StoreMedia; onSelect?: () => void }) {
  const groups = useMediaActions(item, options).flatMap((group) =>
    group.some(({ id }) => id === "discover" || id === "share")
      ? group.flatMap((action) =>
          action.id === "discover" ? (action.menu ?? []) : [action.menu?.flat() ?? [action]],
        )
      : [group],
  );
  return (
    <ActionMenuItems
      groups={
        onSelect
          ? [
              [
                {
                  id: "select",
                  label: "Select",
                  icon: icons.select,
                  onClick: onSelect,
                },
              ],
              ...groups,
            ]
          : groups
      }
    />
  );
}
