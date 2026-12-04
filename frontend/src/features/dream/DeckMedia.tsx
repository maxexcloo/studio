import { useCallback, useContext, useEffect, useRef, useState } from "react";

import type { MediaItem } from "../../../../shared/media";
import { videoDuration } from "../gallery/mediaLabels";
import { mediaSource } from "../gallery/mediaSource";
import { VideoDurationBadge } from "../gallery/VideoDurationBadge";
import { DreamVideoSlots } from "./DreamVideo";

import classes from "./DreamPage.module.css";

/** A blurred, dimmed copy of media shown whole, so no flat bars frame it. */
function MediaBackdrop({ src }: { src?: string }) {
  if (!src) return null;
  return <img className={classes.backdrop} src={src} alt="" aria-hidden draggable={false} />;
}

/** A card's whole picture or the slot for its playing video. */
export function DeckMedia({
  item,
  hostVideo = false,
  alignTop,
  onDisplayed,
}: {
  item: MediaItem;
  hostVideo?: boolean;
  alignTop?: boolean;
  onDisplayed?: (item: MediaItem) => void;
}) {
  const source = mediaSource(item);
  const slots = useContext(DreamVideoSlots);
  const hostsVideo = item.type === "video" && hostVideo;
  const attach = useCallback(
    (node: HTMLDivElement | null) => {
      if (hostsVideo) slots?.target(item.id, node);
    },
    [slots, item.id, hostsVideo],
  );
  const [failedImage, setFailedImage] = useState<string>();
  const image = item.type === "video" ? source.thumbnailUrl : source.displayUrl;
  const still = image && failedImage !== image ? image : undefined;
  const picture = useRef<HTMLImageElement>(null);
  useEffect(() => {
    if (picture.current?.complete && picture.current.naturalWidth) onDisplayed?.(item);
  }, [item, onDisplayed, still]);
  return (
    <div ref={attach} className={classes.fit} data-align-top={alignTop || undefined}>
      <MediaBackdrop src={still} />
      {still && (
        <img
          ref={picture}
          src={still}
          alt={
            hostsVideo ? "" : item.prompt || (item.type === "video" ? "Dream video" : "Dream image")
          }
          aria-hidden={hostsVideo || undefined}
          draggable={false}
          decoding="async"
          onLoad={() => onDisplayed?.(item)}
          onError={() => setFailedImage(still)}
        />
      )}
      <VideoDurationBadge duration={videoDuration(item)} />
    </div>
  );
}
