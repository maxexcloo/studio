import { Check } from "lucide-react";
import { useRef } from "react";

import { icons } from "../../ui/icons";
import { VideoDurationBadge } from "../gallery/VideoDurationBadge";
import type { Picture } from "../gallery/ViewerPicture";

import classes from "./CardThumbnails.module.css";

/**
 * A comparison or set's sides as thumbnails: tap one to show it, the shown one again to pick it,
 * or scrub across.
 */
export function CardThumbnails({
  members,
  marks,
  side,
  picked,
  liked,
  names,
  setSide,
  togglePick,
  label,
}: {
  members: Picture[];
  /** The short mark over each thumbnail: a side's letter or a member's number. */
  marks?: string[];
  side: number;
  picked?: number[];
  liked?: number[];
  names: string[];
  setSide: (side: number) => void;
  togglePick?: (side: number) => void;
  label: string;
}) {
  const scrub = useRef<{ x: number; moved: boolean } | null>(null);
  return (
    <div
      className={classes.thumbs}
      role="tablist"
      aria-label={label}
      data-no-swipe
      onPointerDown={(event) => {
        scrub.current = { x: event.clientX, moved: false };
      }}
      onPointerMove={(event) => {
        const start = scrub.current;
        if (!start || !event.buttons) return;
        if (!start.moved && Math.abs(event.clientX - start.x) < 8) return;
        start.moved = true;
        const thumb = document
          .elementFromPoint(event.clientX, event.clientY)
          ?.closest<HTMLElement>("[data-thumb]");
        if (thumb && event.currentTarget.contains(thumb)) setSide(Number(thumb.dataset.thumb));
      }}
      onPointerUp={() => {
        // The click that follows a scrub only ends it.
        setTimeout(() => (scrub.current = null));
      }}
    >
      {members.map((item, index) => {
        const isPicked = picked?.includes(index) ?? false;
        const isLiked = liked?.includes(index) ?? false;
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            className={classes.thumb}
            data-duration={!!item.duration || undefined}
            data-thumb={index}
            data-picked={isPicked || undefined}
            aria-selected={index === side}
            aria-label={`${names[index]}${isPicked ? ", Picked" : ""}${isLiked ? ", Liked" : ""}`}
            onClick={() => {
              if (scrub.current?.moved) return;
              if (index === side && togglePick) togglePick(index);
              else setSide(index);
            }}
          >
            <img src={item.thumbnailUrl} alt="" draggable={false} />
            <VideoDurationBadge duration={item.duration ?? ""} compact />
            <span className={classes.thumbName} aria-hidden>
              {marks?.[index]}
            </span>
            {isPicked && (
              <span className={classes.thumbTick} aria-hidden>
                <Check size={11} strokeWidth={3.5} />
              </span>
            )}
            {isLiked && (
              <span className={classes.thumbLike} aria-hidden>
                <icons.like size={10} />
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
