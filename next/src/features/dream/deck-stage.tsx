import type { DreamCard } from "studio-web/types";

import type { Media } from "../../api/media";
import { takeIds, useCardMedia } from "../../queries/dream";
import { CardFace } from "./card";
import type { Mark } from "./verdict";

const fit = (m?: Media) => (m ? m.width / m.height : 3 / 4);

/** The top card, sized to its shown take so nothing letterboxes; a video card follows each take's own shape. */
export function Front(props: {
  card: DreamCard;
  media: Media[];
  focus: number;
  marks: Record<number, Mark>;
  bare: boolean;
  project?: string;
  onTake: (i: number) => void;
  onScrub: (i: number) => void;
  onImageTap: (e: MouseEvent) => void;
  onWhy: () => void;
}) {
  const ratio = () =>
    fit(
      props.card.kind === "video"
        ? props.media[Math.min(props.focus, props.media.length - 1)]
        : props.media[0],
    );
  return (
    <div
      class="max-h-full"
      style={{ width: `min(100cqw, 100cqh * ${ratio()})`, "aspect-ratio": String(ratio()) }}
    >
      <CardFace
        front
        card={props.card}
        media={props.media}
        focus={props.focus}
        marks={props.marks}
        bare={props.bare}
        project={props.project}
        onTake={props.onTake}
        onScrub={props.onScrub}
        onImageTap={props.onImageTap}
        onWhy={props.onWhy}
      />
    </div>
  );
}

export function Behind(props: { card: DreamCard }) {
  const media = useCardMedia(() => takeIds(props.card));
  return (
    <div
      class="max-h-full"
      style={{
        width: `min(100cqw, 100cqh * ${fit(media.data[0])})`,
        "aspect-ratio": String(fit(media.data[0])),
      }}
    >
      <CardFace card={props.card} media={media.data.slice(0, 1)} bare />
    </div>
  );
}
