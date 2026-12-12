import type { JSX } from "@solidjs/web";

import type { StoreMedia } from "../../api/types.gen";
import { CardFace } from "./card";
import type { DeckCard } from "./deck";
import type { Mark } from "./verdict";

const fit = (m?: StoreMedia) => (m ? m.width / m.height || 1 : 3 / 4);

/** The top card, sized to its shown take so nothing letterboxes; a video card follows each take's own shape. */
export function Front(props: {
  kind: string;
  prompt: string;
  caption: string;
  media: StoreMedia[];
  focus: number;
  marks: Record<number, Mark>;
  bare: boolean;
  onTake: (i: number) => void;
  onScrub: (i: number) => void;
  onImageTap: (e: MouseEvent) => void;
  onWhy: () => void;
  children?: JSX.Element;
}) {
  const ratio = () =>
    fit(
      props.kind === "video"
        ? props.media[Math.min(props.focus, props.media.length - 1)]
        : props.media[0],
    );
  return (
    <div class="size-full motion-safe:animate-[arrive_var(--duration-fast)_var(--ease-out)]">
      <CardFace
        front
        ratio={ratio()}
        prompt={props.prompt}
        caption={props.caption}
        media={props.media}
        focus={props.focus}
        marks={props.marks}
        bare={props.bare}
        onTake={props.onTake}
        onScrub={props.onScrub}
        onImageTap={props.onImageTap}
        onWhy={props.onWhy}
      >
        {props.children}
      </CardFace>
    </div>
  );
}

export function Behind(props: { card: DeckCard }) {
  const first = () => props.card.media[0];
  return (
    <div class="size-full">
      <CardFace
        ratio={fit(first())}
        prompt={props.card.prompt}
        caption={props.card.caption}
        media={props.card.media.slice(0, 1)}
        bare
      />
    </div>
  );
}
