import { Dialog } from "@kobalte/core/dialog";
import { Dynamic, type JSX } from "@solidjs/web";
import { type IconNode, X } from "lucide";
import { createEffect, Loading, onSettled, Show } from "solid-js";

import { tapToTop } from "../../lib/gestures/taps";
import { returning } from "../../lib/history/back";
import { recall, remember } from "../../lib/history/entry";
import { leftAt, onLeave } from "../../lib/history/left";
import { follow } from "../../lib/history/link";
import { fadeOut } from "../../lib/screen/motion";
import { desktop, inApp } from "../../lib/screen/viewport";
import { documentScroller, scrollWithWindow } from "../../lib/scroll/document-scroll";
import { onScrollFrame } from "../../lib/scroll/scroll-frame";
import { scrollsOnStatusTap } from "../../lib/scroll/status-tap";
import { Button } from "../buttons/button";
import { backdropped, closeFocus, openFocus, topOnly, useOverlay } from "../layers/overlay";
import { Icon } from "../marks/icon";
import { Menu } from "../menus/menu";
import { NoticeSlot } from "../notices/notice-slot";

type LayerProps = {
  title: JSX.Element;
  /** The accessible name when the title is a control, such as Settings' section picker. */
  label: string;
  onClose: () => void;
  /** The scroller a tap on the header's empty space takes to the top. */
  scroller?: () => HTMLElement | undefined;
  /** Names what it shows, such as a section; scrolling with the window, each keeps its own place. */
  place?: () => string;
  /** Set while a page such as Browse lies over it, which then takes the presses, keys and focus. */
  covered?: boolean;
  /** A bar under the header, such as a phone's notice. */
  notice?: JSX.Element;
  children: JSX.Element;
};

/**
 * Lifts what a layer shows, which starts with its title or toolbar, onto the header's row on a wide
 * screen, left of Close. The native app's layer has no such row.
 */
export const HEADER_ROW =
  !inApp &&
  "lg:-mt-12 lg:rounded-tr-xl lg:[--toolbar-end:--spacing(12)] lg:[--toolbar-height:--spacing(12)]";

/**
 * Settings' and Administration's frame: a large modal on desktop and a full-screen layer on phones, over
 * the current page. Escape and the backdrop close it. It sits below the modal and sheet overlay
 * layer, so its menus, sheets and dialogs open above it. Inside the native app it fills the page, and
 * the app's own bar names and closes it.
 */
export function Layer(props: LayerProps) {
  let frame: HTMLDivElement | undefined, overlay: HTMLElement | undefined;
  let closing = false;
  const enters = !returning();
  // Its own Close, Escape and the backdrop fade it out before its route unmounts it; Back unmounts it at once.
  const close = () => {
    if (closing) return;
    closing = true;
    fadeOut([frame, overlay], props.onClose);
  };
  // A close that leaves it mounted, as a step back onto another of its places, shows it again
  // rather than leaving it faded out over the hidden app.
  createEffect(
    () => props.place?.(),
    () => {
      if (!closing) return;
      closing = false;
      for (const el of [frame, overlay]) {
        if (!el) continue;
        el.inert = false;
        el.style.opacity = "";
      }
    },
  );
  // Its route opens and closes it, so Back already does.
  const backdrop = useOverlay(() => false, close);
  // A phone scrolls the layer with the window, so iOS's status-bar tap reaches it; each place its own.
  createEffect(
    () => (desktop() ? undefined : `${props.label}:${props.place?.() ?? ""}`),
    (key) => (key ? scrollWithWindow("layer", key) : undefined),
  );
  const scroller = () => (desktop() ? props.scroller?.() : documentScroller());
  // Each place's scroll rides the history entry (`lib/history/entry.ts`), so one left for another page is
  // found where it was: restored as its scroller and content arrive, until a touch or the wheel
  // takes over.
  createEffect(
    () => props.place?.() ?? "",
    (place) => {
      const key = `scroll:${props.label}:${place}`;
      const target = recall<number>(key) ?? leftAt<number>(key) ?? 0;
      const forget = onLeave(key, () => scroller()?.scrollTop || undefined);
      let frame = 0,
        tries = 90,
        stop = () => {};
      const settle = () => {
        const el = scroller();
        if (el && target) el.scrollTo({ top: target });
        const there = el && Math.abs(el.scrollTop - target) <= 1;
        if (!there && --tries > 0) return void (frame = requestAnimationFrame(settle));
        tries = 0;
        if (el) stop = onScrollFrame(el, (top) => remember(key, top));
      };
      const taken = () => (tries = Math.min(tries, 1));
      frame = requestAnimationFrame(settle);
      for (const type of ["touchstart", "wheel"]) addEventListener(type, taken, { passive: true });
      return () => {
        cancelAnimationFrame(frame);
        stop();
        forget();
        for (const type of ["touchstart", "wheel"]) removeEventListener(type, taken);
      };
    },
  );
  onSettled(() => scrollsOnStatusTap(scroller));
  return (
    <Dialog
      open
      modal={!props.covered}
      preventScroll={desktop()}
      onOpenChange={(open) => !open && close()}
    >
      <Dialog.Portal>
        <Dialog.Overlay
          ref={[(el: HTMLElement) => (overlay = el), backdrop]}
          class={[
            "fixed inset-0 z-(--layer-overlay) hidden h-(--visual-viewport-height) w-full cursor-pointer items-center justify-center bg-backdrop",
            enters && "motion-safe:animate-[fade_var(--duration-open)_var(--ease-out)]",
            !inApp && "md:flex",
          ]}
        />
        <div
          ref={frame}
          class={[
            "layer pointer-events-none fixed inset-0 z-(--layer-overlay) flex h-(--visual-viewport-height)",
            !inApp && "md:items-center md:justify-center md:p-4 lg:p-10",
          ]}
        >
          <Dialog.Content
            aria-label={props.label}
            {...backdropped}
            onInteractOutside={(e: CustomEvent<{ originalEvent: Event }>) =>
              props.covered ? e.preventDefault() : topOnly(() => frame)(e)
            }
            onCloseAutoFocus={closeFocus}
            onOpenAutoFocus={openFocus()}
            tabindex="-1"
            class={[
              "layer-content pointer-events-auto flex h-full w-full flex-col bg-background pt-[env(safe-area-inset-top)] outline-none",
              !inApp && enters && "motion-safe:animate-[rise_var(--duration-open)_var(--ease-out)]",
              !inApp &&
                "md:h-[min(50rem,100%)] md:w-[min(64rem,100%)] md:rounded-xl md:bg-overlay md:pt-0 md:shadow-overlay",
            ]}
          >
            <header
              class={[
                "layer-header flex h-14 shrink-0 items-center gap-1 border-b border-separator px-2 md:h-12 md:border-0 md:px-4",
                // Over the title or toolbar beneath, whose presses it lets through.
                !inApp &&
                  "lg:pointer-events-none lg:relative lg:z-(--layer-dock) lg:[&_button]:pointer-events-auto",
                // Its notices still show here, over a page already named by the app's bar.
                inApp && "md:pointer-events-none md:absolute md:inset-x-0 md:top-0 md:z-1",
              ]}
              ref={tapToTop(scroller)}
            >
              <NoticeSlot class="flex-1 px-2">
                <Dialog.Title
                  as="div"
                  class={["flex shrink-0 items-center pr-2 pl-2 page-title", inApp && "md:sr-only"]}
                >
                  {props.title}
                </Dialog.Title>
              </NoticeSlot>
              <Show when={!inApp}>
                <Button variant="ghost" label="Close" class="ml-auto" onClick={close}>
                  <Icon of={X} />
                </Button>
              </Show>
            </header>
            <div class="pt-1 empty:hidden">{props.notice}</div>
            <div class={["flex min-h-0 flex-1 md:pb-3", inApp && "md:pt-4"]}>{props.children}</div>
          </Dialog.Content>
        </div>
      </Dialog.Portal>
    </Dialog>
  );
}

/**
 * A row of desktop's section list beside the content. With `href` the section is a page, and its row
 * a link (`follow`).
 */
export const NavItem = (props: {
  label: string;
  icon?: JSX.Element;
  current: boolean;
  onClick: () => void;
  href?: string;
  hint?: JSX.Element;
}) => (
  <Dynamic
    component={props.href ? "a" : "button"}
    type={props.href ? undefined : "button"}
    href={props.href}
    onClick={(e: MouseEvent) => follow(e, props.onClick, !props.href)}
    aria-current={props.current ? "page" : undefined}
    class="flex min-h-12 w-full cursor-pointer items-center gap-3 rounded-md px-3 text-left text-base outline-none transition-colors motion-reduce:transition-none hover:bg-default focus-visible:status-focused md:text-sm md:pointer-fine:min-h-8 md:pointer-coarse:min-h-11 aria-[current]:bg-default aria-[current]:font-medium [&_svg]:text-muted"
  >
    {props.icon}
    <span class="min-w-0 flex-1 truncate">{props.label}</span>
    {props.hint}
  </Dynamic>
);

/** Phones' layer title: the current section, opening a menu of all of them in their groups. */
export function SectionMenu(props: {
  /** The layer's name, shown while its sections load. */
  name: string;
  sections: { id: string; title: string; icon: IconNode; group: string; apart?: boolean }[];
  current?: string;
  onSelect: (id: string) => void;
}) {
  const current = () => props.sections.find((s) => s.id === props.current);
  return (
    <Loading fallback={<span>{props.name}</span>}>
      <Menu
        label={`${props.name} Section`}
        placement="bottom-start"
        items={props.sections.map((s, i, all) => {
          const before = all[i - 1];
          return {
            section: s.group && s.group !== before?.group ? s.group : undefined,
            divider: !!s.apart && !before?.apart,
            label: s.title,
            icon: <Icon of={s.icon} />,
            checked: s.id === props.current,
            onSelect: () => props.onSelect(s.id),
          };
        })}
        trigger={(p) => (
          <Button {...p} variant="ghost" menu class="-ml-2 px-2 [font:inherit]">
            {current()?.title ?? props.name}
          </Button>
        )}
      />
    </Loading>
  );
}
