import {
  CircleHelp,
  type IconNode,
  IterationCw,
  Layers,
  MessageSquare,
  Sparkles,
  Wand,
} from "lucide";

import type { DreamCard, StoreMedia } from "../../api/types.gen";
import { useItemChoices } from "../../app/item-choices";
import { useAskChat } from "../../lib/handover";
import { mediaOf, useSteerDream, useVariations } from "../../queries/dream";
import { hasPlugin, useMe } from "../../queries/settings";
import type { MenuItem } from "../../ui/menu";
import { useItemActions } from "../items/menus/actions";
import type { Mode } from "../items/runs/suggestions";
import { useIterateRow } from "../items/send/iterate-row";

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

/** What Chat learns of a card, attached as a text file; its field names describe it to the model. */
const details = (card: DreamCard) =>
  JSON.stringify({
    dreamCard: card.id,
    kind: card.kind,
    format: card.format,
    ideaSource: card.source,
    comparisonQuestion: card.question,
    prompt: card.prompt,
    whyShown: card.reason,
    howItWasMade: card.inputs,
    dreamProject: card.projectId,
    personVerdict: card.verdict,
    personPassReason: card.passReason,
    results: (card.jobs ?? []).flatMap((j) =>
      (j.media ?? []).map((m) => {
        const c = card.choices?.find((x) => x.mediaId === m.id);
        return {
          mediaId: m.id,
          kind: m.kind,
          model: j.model,
          personChoice: c?.choice,
          dreamReviewScore: c?.aiScore,
          dreamReviewNote: c?.aiNote,
        };
      }),
    ),
  });

type Ask = { label: string; icon: IconNode; divider?: boolean; run: () => unknown };
/** Dream's questions and steering for a card's result, in Details. */
export function useCardAsks() {
  const more = useSteerDream(),
    variations = useVariations(),
    askChat = useAskChat(),
    toIterate = useIterateRow(),
    me = useMe();
  // Opens a new chat with the card's details and up to four image results, the one shown first; a question sends.
  const chat = (card: DreamCard, media: StoreMedia, question = "") => {
    const others = mediaOf(card).filter((m) => m.id !== media.id);
    askChat({
      text: question,
      images: [media, ...others]
        .filter((m) => m.kind === "image")
        .slice(0, 4)
        .map((m) => m.id),
      files: [{ name: `Dream card ${card.id}`, text: details(card) }],
      send: !!question,
    });
  };
  const iterate = (media: StoreMedia) => {
    if (media.kind !== "image") return [];
    const { label, onSelect } = toIterate(() => media.id);
    return [{ label, icon: IterationCw, run: onSelect }];
  };
  // Where it goes on and questions, then what it makes, each A–Z.
  return (card: DreamCard, media: StoreMedia): Ask[] => [
    ...(hasPlugin(me, "chat")
      ? [{ label: "Chat About This", icon: MessageSquare, run: () => chat(card, media) }]
      : []),
    ...iterate(media),
    ...(hasPlugin(me, "chat")
      ? [
          {
            label: "What Would Make It Better?",
            icon: Wand,
            run: () => chat(card, media, "What would make this card better?"),
          },
          {
            label: "Why This Card?",
            icon: CircleHelp,
            run: () => chat(card, media, "Why did Dream show me this card?"),
          },
        ]
      : []),
    ...(media.kind === "image" && !card.character
      ? [
          {
            label: "4 Variations",
            icon: Layers,
            divider: true,
            run: () => variations.mutate({ card, mediaId: media.id }),
          },
        ]
      : []),
    // Dream's own, which steers its next ideas rather than making anything now.
    ...(card.character
      ? []
      : [
          {
            label: "Steer Dream Toward This",
            icon: Sparkles,
            divider: media.kind !== "image",
            run: () => more.mutate({ card, mediaId: media.id }),
          },
        ]),
  ];
}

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
