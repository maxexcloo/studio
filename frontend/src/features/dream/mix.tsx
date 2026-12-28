import { Columns2, Images, Lightbulb, UserRound, type IconNode } from "lucide";

import { Icon, LIKE } from "../../ui/icon";
import { MEDIA_CONTROL } from "../../ui/video-controls";

type Mix = { label: string; icon: IconNode };
const GALLERY: Mix = { label: "From Your Gallery", icon: Images };
/** The sources outside New Ideas, grouped as Dream's Mix settings do; a Like's follow-up is its own. */
const MIXES: Record<string, Mix> = {
  change: GALLERY,
  character: { label: "Character", icon: UserRound },
  comparison: { label: "Comparison", icon: Columns2 },
  extend: GALLERY,
  love: { label: "From a Like", icon: LIKE },
  remaster: GALLERY,
  revisit: GALLERY,
  series: GALLERY,
};

/** A card's mix group at its media's top left: an icon, which a comparison and a character name too. It opens how and why the card was made. */
export function MixBadge(props: { source: string; onOpen: () => void }) {
  const mix = () => MIXES[props.source] ?? { label: "New Ideas", icon: Lightbulb };
  return (
    <button
      type="button"
      data-no-swipe
      aria-label={mix().label}
      title={mix().label}
      onClick={(e) => {
        e.stopPropagation();
        props.onOpen();
      }}
      class={[MEDIA_CONTROL, "absolute top-3 left-3 z-(--layer-raised) gap-1.5 px-3 text-sm"]}
    >
      <Icon of={mix().icon} class="size-5 shrink-0" />
      {["character", "comparison"].includes(props.source) && (
        <span class="pr-1">{mix().label}</span>
      )}
    </button>
  );
}
