import type { DreamCard, StoreMedia } from "../../api/types.gen";
import { useMoreLikeThis, useVariations } from "../../queries/dream";
import type { MenuItem } from "../../ui/menu";
import { useItemActions } from "../gallery/actions";
import { askText } from "../gallery/dialogs";
import { openAsk } from "./ask";

export type DeckMenus = { animate?: MenuItem[]; ai: MenuItem[] };

/** The deck's Animate and AI menus for the result shown: the gallery's own, then Dream's questions and steering. */
export function useDeckMenus() {
  const { menus } = useItemActions();
  const more = useMoreLikeThis(),
    variations = useVariations();
  return (card: DreamCard, media: StoreMedia): DeckMenus => ({
    animate: media.kind === "image" ? menus.animate(media) : undefined,
    ai: [
      { label: "Edit", items: menus.edit(media) },
      { label: "Recreate", items: menus.recreate(media) },
      { divider: true, label: "Why This Card?", onSelect: () => openAsk(card, "Why This Card?") },
      {
        label: "What Would Make It Better?",
        onSelect: () => openAsk(card, "What Would Make It Better?"),
      },
      {
        label: "Ask…",
        onSelect: () =>
          askText({
            title: "Ask About This Card",
            label: "Question",
            action: "Ask",
            placeholder: "Ask about this card",
            run: (q) => openAsk(card, q),
          }),
      },
      { label: "More Like This", onSelect: () => more.mutate({ card, mediaId: media.id }) },
      ...(media.kind === "image"
        ? [
            {
              label: "4 Variations",
              onSelect: () => variations.mutate({ card, mediaId: media.id }),
            },
          ]
        : []),
    ],
  });
}
