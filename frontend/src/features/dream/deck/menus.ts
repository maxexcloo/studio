import type { StoreMedia } from "../../../api/types.gen";
import { useItemChoices } from "../../../app/items/item-choices";
import type { MenuItem } from "../../../ui/menus/menu";
import { useItemActions } from "../../items/menus/actions";
import type { Mode } from "../../items/runs/suggestions";

export type DeckMenus = {
  animate?: () => MenuItem[];
  /** The result is a clip, which Animate continues, so it is named Extend. */
  video: boolean;
  edit?: () => MenuItem[];
  recreate: () => MenuItem[];
  /** None for a clip already as large as it gets. */
  upscale?: () => MenuItem[];
  /** U: upscales the result with the remembered settings. */
  upscaleNow?: () => void;
  /** Asks for the result's suggestions as its Animate, Edit or Recreate menu is about to open. */
  want: (mode: Mode) => void;
  /** Asks ahead for every menu's suggestions while the result shows. */
  prepare: () => void;
};

/** The deck's create menus for the result shown: the gallery's own, which Studio gives the card's context. */
export function useDeckMenus(
  options: { onCompose?: () => void; onLike?: (items: StoreMedia[]) => void } = {},
) {
  const { menus, prepare, upscale, want } = useItemActions(options);
  const choices = useItemChoices();
  return (media: StoreMedia): DeckMenus => ({
    animate: media.kind === "audio" ? undefined : () => menus.animate(media),
    video: media.kind === "video",
    edit: media.kind === "audio" ? undefined : () => menus.edit(media),
    recreate: () => menus.recreate(media),
    upscale: menus.upscale.available(media) ? () => menus.upscale(media) : undefined,
    upscaleNow: menus.upscale.grows(media)
      ? () => void upscale(media, choices.sizeRequest())
      : undefined,
    want: (mode) => want(mode, media),
    prepare: () => prepare(media),
  });
}
