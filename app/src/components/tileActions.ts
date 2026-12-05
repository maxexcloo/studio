// A gallery tile's ⋯ and context menu: the viewer's iterate menus (Animate, Edit, Recreate and
// Discover), Favourite and Report beside Share, the ratings and Delete, in the viewer's order.
import { useMediaActions } from "@/actions";
import type { MediaItem } from "@/data/media";
import type { Action } from "@/ui/types";

import { useViewerItem } from "./viewerItem";
import { useViewerIterate } from "./viewerIterate";

const none = () => undefined;

export function useTileActions() {
  const { mediaActions } = useMediaActions();
  const iterate = useViewerIterate();
  const { favourite, report } = useViewerItem(none);
  return (item: MediaItem): Action[] => {
    const base = mediaActions(item);
    if (item.deletedAt) return base;
    const risky = base.filter((action) => action.destructive);
    return [
      ...base.filter((action) => !action.destructive),
      favourite(item),
      ...iterate.actions(item, item.prompt),
      { icon: "flag", key: "report", onPress: () => void report(item), title: "Report…" },
      ...risky,
    ];
  };
}
