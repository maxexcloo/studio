import { useMergedRef } from "@mantine/hooks";
import { useCallback, useContext, useEffect, useRef, useState } from "react";

import type { MediaItem } from "../../types";
import { mediaSource } from "../gallery/mediaSource";
import { DreamVideoSlots, type VideoSlot } from "./DreamVideo";
import { covers, useBoxShape } from "./mediaFit";

import classes from "./DreamPage.module.css";

/** A blurred, dimmed copy of media shown whole, so no flat bars frame it. */
function MediaBackdrop({ src }: { src?: string }) {
  if (!src) return null;
  return <img className={classes.backdrop} src={src} alt="" aria-hidden draggable={false} />;
}

/**
 * A card's picture or the slot for its playing video. It fills
 * its box where little is cropped (`covers`), and otherwise shows whole over its `MediaBackdrop`;
 * the choice follows the recorded size alone, so it holds while the media loads.
 */
export function DeckMedia({
  item,
  videoSlot,
  alignTop,
  onDisplayed,
}: {
  item: MediaItem;
  videoSlot?: VideoSlot;
  alignTop?: boolean;
  onDisplayed?: (item: MediaItem) => void;
}) {
  const source = mediaSource(item);
  const { ref, box } = useBoxShape<HTMLDivElement>();
  const slots = useContext(DreamVideoSlots);
  const slot = item.type === "video" ? videoSlot : undefined;
  const attach = useCallback(
    (node: HTMLDivElement | null) => {
      if (slot) slots?.slot(item.id, slot, node);
    },
    [slots, item.id, slot],
  );
  const fit = useMergedRef(ref, attach);
  const [failedImage, setFailedImage] = useState<string>();
  const cover = !!source.width && !!source.height && covers(source.width / source.height, box);
  const image = item.type === "video" ? source.thumbnailUrl : source.displayUrl;
  const still = image && failedImage !== image ? image : undefined;
  const picture = useRef<HTMLImageElement>(null);
  useEffect(() => {
    if (picture.current?.complete && picture.current.naturalWidth) onDisplayed?.(item);
  }, [item, onDisplayed, still]);
  return (
    <div
      ref={fit}
      className={classes.fit}
      data-cover={cover || undefined}
      data-align-top={alignTop || undefined}
    >
      {!cover && <MediaBackdrop src={still} />}
      {still && (
        <img
          ref={picture}
          src={still}
          alt={slot ? "" : item.prompt || (item.type === "video" ? "Dream video" : "Dream image")}
          aria-hidden={Boolean(slot) || undefined}
          draggable={false}
          decoding="async"
          onLoad={() => onDisplayed?.(item)}
          onError={() => setFailedImage(still)}
        />
      )}
    </div>
  );
}
