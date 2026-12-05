// The web viewer's parts: PhotoSwipe slides, the icon actions, the zoom menu and the strip.
import type PhotoSwipe from "photoswipe";
import type { RefObject } from "react";

import { Icon } from "../Icon";
import { Menu } from "../Menu";
import { Segmented } from "../Segmented";
import type { Action, SegmentedProps, ViewerItem, ZoomLevel } from "../types";
import { Button } from "./button";

/** Videos play in the browser's own player, inset like images to clear the chrome. */
export const slide = (each: ViewerItem, muted: boolean) =>
  each.kind === "video"
    ? {
        html: `<div class="absolute inset-x-0 sm:inset-x-[72px] top-[72px] bottom-(--viewer-dock)"><video class="size-full object-contain" src="${each.src}" poster="${each.thumb}" controls autoplay loop playsinline${muted ? " muted" : ""}></video></div>`,
      }
    : {
        alt: each.title,
        element: document.querySelector<HTMLElement>(`[data-zoom="${each.id}"]`) ?? undefined,
        height: each.height,
        msrc: each.thumb,
        src: each.src,
        width: each.width,
      };

/** Zooms the shown image: Fit, Fill, Actual (one image pixel per screen pixel), in or out. */
export function zoomTo(pswp: PhotoSwipe | null, level: ZoomLevel) {
  const current = pswp?.currSlide;
  if (!current?.isZoomable()) return;
  const { fit, max } = current.zoomLevels;
  // PhotoSwipe's own fill never enlarges past actual size; Fill here covers the whole stage.
  const fill = Math.max(
    current.panAreaSize.x / current.width,
    current.panAreaSize.y / current.height,
  );
  const step = 1.5;
  const target =
    level === "fit"
      ? fit
      : level === "fill"
        ? fill
        : level === "actual"
          ? 1
          : level === "in"
            ? current.currZoomLevel * step
            : current.currZoomLevel / step;
  // PhotoSwipe clamps to its own maximum, which can sit below Fill; the bounds are set here.
  current.zoomTo(Math.min(Math.max(target, fit), Math.max(max, fill, 1)), undefined, 160, true);
}

export function IconAction({ action }: { action: Action }) {
  return (
    <Button
      aria-label={action.title}
      aria-pressed={action.selected}
      className={action.destructive ? "text-destructive" : undefined}
      onClick={action.onPress}
      size="icon"
      title={action.title}
      variant="ghost"
    >
      <Icon color="currentColor" name={action.icon ?? "more"} size={18} />
    </Button>
  );
}

export function ZoomMenu({ pswp }: { pswp: RefObject<PhotoSwipe | null> }) {
  const levels: [ZoomLevel, string][] = [
    ["fit", "Fit"],
    ["fill", "Fill"],
    ["actual", "Actual Size"],
  ];
  return (
    <Menu
      actions={levels.map(([level, title]) => ({
        key: level,
        onPress: () => zoomTo(pswp.current, level),
        title,
      }))}
      icon="zoom"
      iconOnly
      label="Zoom"
      variant="icon"
    />
  );
}

/** The strip's thumbnails, with the source picker over them when there is a choice. */
export function Strip({
  current,
  items,
  onPick,
  source,
  strip,
}: {
  current: number;
  items: ViewerItem[];
  onPick: (at: number) => void;
  source?: SegmentedProps;
  strip: RefObject<HTMLDivElement | null>;
}) {
  return (
    <>
      {source && <Segmented {...source} />}
      {items.length > 1 && (
        <div
          ref={strip}
          className="flex max-w-full gap-1.5 overflow-x-auto px-2 py-1 [scrollbar-width:none]"
        >
          {items.map((each, at) => (
            <button
              key={each.id}
              aria-current={at === current}
              aria-label={each.title}
              className="size-12 shrink-0 overflow-hidden rounded-lg opacity-70 transition-opacity duration-160 hover:opacity-100 aria-[current=true]:opacity-100 aria-[current=true]:ring-2 aria-[current=true]:ring-primary"
              onClick={() => onPick(at)}
              type="button"
            >
              <img alt="" className="size-full object-cover" src={each.thumb} />
            </button>
          ))}
        </div>
      )}
    </>
  );
}
