import { CircleHelp, Layers, MessageCircleQuestion, Sparkles, Wand } from "lucide";

import type { DreamCard, StoreMedia } from "../../api/types.gen";
import { useMoreLikeThis, useVariations } from "../../queries/dream";
import type { MenuItem } from "../../ui/menu";
import { useItemActions } from "../gallery/actions";
import { askText } from "../gallery/dialogs";
import type { Mode } from "../gallery/suggestions";
import { openAsk } from "./ask";

export type DeckMenus = {
  animate?: MenuItem[];
  edit: MenuItem[];
  /** Dream's questions and steering for the card, when it has any. */
  more?: MenuItem[];
  recreate: MenuItem[];
  upscale: MenuItem[];
  /** Asks for the result's suggestions as its Animate, Edit or Recreate menu is about to open. */
  want: (mode: Mode) => void;
};

/** Dream's questions and steering for a card's result, which Details and the deck's More menu share. */
export function useCardAsks() {
  const more = useMoreLikeThis(),
    variations = useVariations();
  return (card: DreamCard, media: StoreMedia) => [
    { label: "Why This Card?", icon: CircleHelp, run: () => openAsk(card, "Why This Card?") },
    {
      label: "What Would Make It Better?",
      icon: Wand,
      run: () => openAsk(card, "What Would Make It Better?"),
    },
    {
      label: "Ask…",
      icon: MessageCircleQuestion,
      run: () =>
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
      icon: Sparkles,
      run: () => more.mutate({ card, mediaId: media.id }),
    },
    ...(media.kind === "image"
      ? [
          {
            label: "4 Variations",
            icon: Layers,
            run: () => variations.mutate({ card, mediaId: media.id }),
          },
        ]
      : []),
  ];
}

/** The deck's create menus for the result shown: the gallery's own, then Dream's questions. */
export function useDeckMenus() {
  const { menus, want } = useItemActions();
  const asks = useCardAsks();
  return (card: DreamCard, media: StoreMedia): DeckMenus => ({
    animate: media.kind === "image" ? menus.animate(media) : undefined,
    edit: menus.edit(media),
    more: asks(card, media).map((a) => ({ label: a.label, onSelect: a.run })),
    recreate: menus.recreate(media),
    upscale: menus.upscale(media),
    want: (mode) => want(mode, media),
  });
}
