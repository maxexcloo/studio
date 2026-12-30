import {
  CircleHelp,
  type IconNode,
  IterationCw,
  Layers,
  MessageSquare,
  Sparkles,
  Wand,
} from "lucide";

import type { DreamCard, StoreMedia } from "../../../api/types.gen";
import { useAskChat } from "../../../app/openers/handover";
import { hasPlugin, useMe } from "../../../queries/account/settings";
import { useIterateRow } from "../../items/send/iterate-row";
import { mediaOf, useSteerDream, useVariations } from "../queries/deck";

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
