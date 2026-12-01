import { useCallback, useContext, useState } from "react";

import type { MediaItem } from "../../types";
import { mediaSource } from "../gallery/mediaSource";
import { DreamVideoSlots, type VideoSlot } from "./DreamVideo";

import classes from "./DreamPage.module.css";

/** A blurred, dimmed copy of media shown whole, so no flat bars frame it. */
function MediaBackdrop({ src }: { src?: string }) {
  if (!src) return null;
  return <img className={classes.backdrop} src={src} alt="" aria-hidden draggable={false} />;
}

/** A card's whole picture or the slot for its playing video. */
export function DeckMedia({
  item,
  videoSlot,
  alignTop,
}: {
  item: MediaItem;
  videoSlot?: VideoSlot;
  alignTop?: boolean;
}) {
  const source = mediaSource(item);
  const slots = useContext(DreamVideoSlots);
  const slot = item.type === "video" ? videoSlot : undefined;
  const attach = useCallback(
    (node: HTMLDivElement | null) => {
      if (slot) slots?.slot(item.id, slot, node);
    },
    [slots, item.id, slot],
  );
  const [failedImage, setFailedImage] = useState<string>();
  const image = item.type === "video" ? source.thumbnailUrl : source.displayUrl;
  const still = image && failedImage !== image ? image : undefined;
  return (
    <div ref={attach} className={classes.fit} data-align-top={alignTop || undefined}>
      <MediaBackdrop src={still} />
      {still && (
        <img
          src={still}
          alt={slot ? "" : item.prompt || (item.type === "video" ? "Dream video" : "Dream image")}
          aria-hidden={Boolean(slot) || undefined}
          draggable={false}
          decoding="async"
          onError={() => setFailedImage(still)}
        />
      )}
    </div>
  );
}
