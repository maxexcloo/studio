// PhotoSwipe draws the stage (zoom out of the thumbnail, pinch and double-tap zoom, swipe down to
// dismiss, keys); Studio draws the chrome in shared parts: a glass title pill, glass circles for
// Info, Close and the side arrows, a thumbnail strip and a glass dock with the prompt and actions.
// A tap hides the chrome. Desktop blurs the page behind; phones darken it.
import "photoswipe/style.css";
import { cn } from "cn";
import PhotoSwipe from "photoswipe";
import { useEffect, useRef, useState } from "react";

import { Icon } from "./Icon";
import { Menu } from "./Menu";
import { Panel } from "./Sheet";
import type { Action, ViewerItem, ViewerProps } from "./types";
import { usePhone } from "./useWide";
import { Button } from "./web/button";
import { PromptField, PromptSend } from "./web/prompt";

/** Room PhotoSwipe leaves around the media: the title above, the measured dock below. */
const TOP = 72;

/** Videos play in the browser's own player, inset like images to clear the chrome. */
const slide = (each: ViewerItem) =>
  each.kind === "video"
    ? {
        html: `<div class="absolute inset-x-0 sm:inset-x-[72px] top-[72px] bottom-(--viewer-dock)"><video class="size-full object-contain" src="${each.src}" poster="${each.thumb}" controls autoplay loop playsinline></video></div>`,
      }
    : {
        alt: each.title,
        element: document.querySelector<HTMLElement>(`[data-zoom="${each.id}"]`) ?? undefined,
        height: each.height,
        msrc: each.thumb,
        src: each.src,
        width: each.width,
      };

/** The viewer has its own page, shown over the screen it was opened from. */
function IconAction({ action }: { action: Action }) {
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

export function Viewer({
  actions,
  details,
  detailsOpen,
  index,
  items,
  iterate,
  onClose,
  onDetailsOpenChange,
  onIndexChange,
  onPrompt,
  onPromptChange,
  prompt,
  promptFocusRequest,
  tools,
}: ViewerProps) {
  const phone = usePhone();
  const stage = useRef<HTMLDivElement>(null);
  const dock = useRef<HTMLDivElement>(null);
  const gallery = useRef<PhotoSwipe>(null);
  const strip = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (promptFocusRequest) field.current?.focus();
  }, [promptFocusRequest]);
  const callbacks = useRef({ onClose, onIndexChange });
  useEffect(() => {
    callbacks.current = { onClose, onIndexChange };
  });
  const item = items[index];
  // PhotoSwipe owns the slides once open, built from the items it opened on.
  const [opening] = useState({ index, items });
  const submit = () => prompt.trim() && onPrompt(prompt.trim());

  useEffect(() => {
    const pswp = new PhotoSwipe({
      appendToEl: stage.current ?? undefined,
      arrowNext: false,
      arrowPrev: false,
      bgOpacity: 0,
      close: false,
      counter: false,
      dataSource: opening.items.map(slide),
      index: opening.index,
      paddingFn: (viewport) => {
        const bottom = (dock.current?.offsetHeight ?? 0) + 12;
        const side = viewport.x < 640 ? 0 : TOP;
        return { bottom, left: side, right: side, top: TOP };
      },
      showHideAnimationType: "zoom",
      tapAction: "toggle-controls",
      // The prompt dock and its menus sit beside PhotoSwipe's own element, so focus must reach them.
      trapFocus: false,
      wheelToZoom: true,
      zoom: false,
    });
    let leaving = false;
    // Keys typed in the prompt or pressed in a menu belong to them: Escape closes the menu, not
    // the viewer, and arrows move the caret or the highlighted item.
    pswp.on("keydown", (event) => {
      const target = event.originalEvent.target;
      if (target instanceof Element && target.closest('[role="menu"], input, textarea'))
        event.preventDefault();
    });
    pswp.on("change", () => callbacks.current.onIndexChange(pswp.currIndex));
    pswp.on("destroy", () => !leaving && callbacks.current.onClose());
    pswp.init();
    gallery.current = pswp;
    // The dock grows with the prompt and the strip; the media keeps clear of it.
    const resized = new ResizeObserver(() => {
      stage.current?.style.setProperty(
        "--viewer-dock",
        `${(dock.current?.offsetHeight ?? 0) + 12}px`,
      );
      pswp.updateSize(true);
    });
    if (dock.current) resized.observe(dock.current);
    return () => {
      leaving = true;
      resized.disconnect();
      pswp.destroy();
    };
  }, [opening]);

  useEffect(() => {
    strip.current
      ?.querySelector("[aria-current=true]")
      ?.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });
  }, [index]);

  return (
    <div
      className={cn(
        "fixed inset-0 z-40 text-foreground",
        phone ? "dark bg-black/90" : "bg-black/30 backdrop-blur-sm",
      )}
    >
      <div ref={stage} className="studio-stage absolute inset-0">
        <div className="studio-chrome absolute inset-x-0 top-0 z-10 flex items-start gap-2 p-3 pt-[max(0.75rem,env(safe-area-inset-top))]">
          <div className="glass min-w-0 rounded-xl px-3 py-1.5 shadow-md ring-1 ring-border">
            <p className="truncate text-sm font-semibold">{item?.title}</p>
            <p className="truncate text-xs text-muted-foreground tabular-nums">{item?.subtitle}</p>
          </div>
          <div className="flex-1" />
          <Button
            aria-label="Info"
            aria-pressed={detailsOpen}
            onClick={() => onDetailsOpenChange(!detailsOpen)}
            size="icon"
            variant="glass"
          >
            <Icon color="currentColor" name="details" size={18} />
          </Button>
          <Button
            aria-label="Close"
            onClick={() => gallery.current?.close()}
            size="icon"
            variant="glass"
          >
            <Icon color="currentColor" name="close" size={18} />
          </Button>
        </div>
        {!phone && items.length > 1 && (
          <>
            <Button
              aria-label="Previous"
              className="studio-chrome absolute top-1/2 left-3 z-10 -translate-y-1/2"
              disabled={index === 0}
              onClick={() => gallery.current?.prev()}
              size="icon"
              variant="glass"
            >
              <Icon color="currentColor" name="previous" size={18} />
            </Button>
            <Button
              aria-label="Next"
              className="studio-chrome absolute top-1/2 right-3 z-10 -translate-y-1/2"
              disabled={index === items.length - 1}
              onClick={() => gallery.current?.next()}
              size="icon"
              variant="glass"
            >
              <Icon color="currentColor" name="next" size={18} />
            </Button>
          </>
        )}
        <div
          ref={dock}
          className="studio-chrome absolute inset-x-0 bottom-0 z-10 flex flex-col items-center gap-3 px-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] sm:pb-4"
        >
          {items.length > 1 && (
            <div
              ref={strip}
              className="flex max-w-full gap-1.5 overflow-x-auto px-2 py-1 [scrollbar-width:none]"
            >
              {items.map((each, at) => (
                <button
                  key={each.id}
                  aria-current={at === index}
                  aria-label={each.title}
                  className="size-12 shrink-0 overflow-hidden rounded-lg opacity-70 transition-opacity duration-160 hover:opacity-100 aria-[current=true]:opacity-100 aria-[current=true]:ring-2 aria-[current=true]:ring-primary"
                  onClick={() => gallery.current?.goTo(at)}
                  type="button"
                >
                  <img alt="" className="size-full object-cover" src={each.thumb} />
                </button>
              ))}
            </div>
          )}
          <form
            className="glass w-full max-w-3xl rounded-2xl p-2 shadow-xl ring-1 ring-border"
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            <div className="flex items-end gap-1">
              <PromptField
                ref={field}
                onChange={onPromptChange}
                onSubmit={submit}
                placeholder="Prompt…"
                value={prompt}
              />
              {tools && <Menu {...tools} variant="icon" />}
              <PromptSend disabled={!prompt.trim()} />
            </div>
            <div className="flex items-center gap-0.5 overflow-x-auto px-1 pt-1 [scrollbar-width:none]">
              {iterate.map((action) =>
                action.menu ? (
                  <Menu
                    key={action.key}
                    actions={action.menu}
                    icon={action.icon}
                    label={action.title}
                    variant={phone ? "icon" : "plain"}
                  />
                ) : phone ? (
                  <IconAction key={action.key} action={action} />
                ) : (
                  <Button key={action.key} onClick={action.onPress} size="sm" variant="ghost">
                    {action.icon && <Icon color="currentColor" name={action.icon} size={16} />}
                    {action.title}
                  </Button>
                ),
              )}
              <div className="min-w-2 flex-1" />
              {actions.map((action) =>
                action.menu ? (
                  <Menu
                    key={action.key}
                    actions={action.menu}
                    icon={action.icon}
                    label={action.title}
                  />
                ) : (
                  <IconAction key={action.key} action={action} />
                ),
              )}
            </div>
          </form>
        </div>
      </div>
      <Panel onClose={() => onDetailsOpenChange(false)} open={detailsOpen} title="Details">
        {details}
      </Panel>
    </div>
  );
}
