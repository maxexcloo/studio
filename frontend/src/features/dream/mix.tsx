import { Columns2, Images, Lightbulb, type IconNode } from "lucide";

import { Icon, LIKE } from "../../ui/icon";

type Mix = { label: string; icon: IconNode };
const GALLERY: Mix = { label: "From Your Gallery", icon: Images };
/** The sources outside New Ideas, grouped as Dream's Mix settings do; a Like's follow-up is its own. */
const MIXES: Record<string, Mix> = {
  animate: GALLERY,
  change: GALLERY,
  comparison: { label: "Comparison", icon: Columns2 },
  extend: GALLERY,
  love: { label: "From a Like", icon: LIKE },
  remaster: GALLERY,
  revisit: GALLERY,
  series: GALLERY,
};

/** A card's mix group at its media's top left: an icon, which a comparison names too. Taps and swipes pass through. */
export function MixBadge(props: { source: string }) {
  const mix = () => MIXES[props.source] ?? { label: "New Ideas", icon: Lightbulb };
  return (
    <span
      role="img"
      aria-label={mix().label}
      class="pointer-events-none absolute top-3 left-3 z-(--layer-raised) flex h-8 min-w-8 items-center justify-center gap-1.5 rounded-full bg-scrim px-2 text-sm text-on-media"
    >
      <Icon of={mix().icon} class="size-4 shrink-0" />
      {props.source === "comparison" && <span class="pr-1">{mix().label}</span>}
    </span>
  );
}
