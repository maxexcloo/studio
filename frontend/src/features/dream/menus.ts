import type { StoreMedia } from "../../api/types.gen";
import type { MenuItem } from "../../ui/menu";
import { useItemActions } from "../gallery/actions";

export type DeckMenus = {
  animate?: MenuItem[];
  edit: MenuItem[];
  recreate: MenuItem[];
};

/** The deck's create menus for the result shown: the gallery's own; Details holds Dream's questions and steering. */
export function useDeckMenus() {
  const { menus } = useItemActions();
  return (media: StoreMedia): DeckMenus => ({
    animate: media.kind === "image" ? menus.animate(media) : undefined,
    edit: menus.edit(media),
    recreate: menus.recreate(media),
  });
}
