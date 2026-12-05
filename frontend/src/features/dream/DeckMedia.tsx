import { useCallback, useContext, useEffect, useRef, useState } from "react";

import type { Picture } from "../gallery/ViewerPicture";
import { DreamVideoSlots } from "./DreamVideo";

import classes from "./Deck.module.css";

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
  item: Picture;
  hostVideo?: boolean;
  alignTop?: boolean;
  onDisplayed?: () => void;
}) {
  const slots = useContext(DreamVideoSlots);
  const hostsVideo = item.type === "video" && hostVideo;
  const attach = useCallback(
    (node: HTMLDivElement | null) => {
      if (hostsVideo) slots?.target(item.id, node);
    },
    [slots, item.id, hostsVideo],
  );
  const [failedImage, setFailedImage] = useState<string>();
  const image = item.type === "video" ? item.thumbnailUrl : item.url;
  const still = image && failedImage !== image ? image : undefined;
  const picture = useRef<HTMLImageElement>(null);
  useEffect(() => {
    if (picture.current?.complete && picture.current.naturalWidth) onDisplayed?.();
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
          onLoad={() => onDisplayed?.()}
          onError={() => setFailedImage(still)}
        />
      )}
    </div>
  );
}
