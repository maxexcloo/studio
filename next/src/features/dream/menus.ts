import type { DreamCard, StoreMedia } from "studio-web/types";

import { useMoreLikeThis, useVariations } from "../../queries/dream";
import type { MenuItem } from "../../ui/menu";
import { useItemActions } from "../gallery/actions";
import { askText } from "../gallery/dialogs";
import { openAsk } from "./ask";

/** The deck's Animate ▾ and AI ▾ for the result shown: the gallery's menus, then Dream's own questions and steering. */
export function useDeckMenus() {
  const { menus } = useItemActions();
  const more = useMoreLikeThis(),
    variations = useVariations();
  return (card: DreamCard, media: StoreMedia) => ({
    animate: media.kind === "image" ? menus.animate(media) : undefined,
    ai: [
      { label: "Edit", items: menus.edit(media) },
      { label: "Recreate", items: menus.recreate(media) },
      ...["Why This Card?", "What Would Make It Better?"].map((q, i) => ({
        label: q,
        divider: !i,
        onSelect: () => openAsk(card, q),
      })),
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
      {
        label: "More Like This",
        onSelect: () => more.mutate({ card, mediaId: media.id }),
      },
      ...(media.kind === "image"
        ? [
            {
              label: "4 Variations",
              onSelect: () => variations.mutate({ card, mediaId: media.id }),
            },
          ]
        : []),
    ] as MenuItem[],
  });
}
