import { Dialog } from "@kobalte/core/dialog";
import type { JSX } from "@solidjs/web";
import { ArrowLeft, X } from "lucide";
import { animate } from "motion/mini";
import { createEffect, onSettled, Show } from "solid-js";

import { documentScroller, scrollWithWindow, windowScrolls } from "../lib/document-scroll";
import { Leave } from "../lib/leave";
import { scrollsOnStatusTap } from "../lib/status-tap";
import { tapToTop } from "../lib/taps";
import { desktop } from "../lib/viewport";
import { SLIDE } from "../theme/motion";
import { Button } from "./button";
import { Icon } from "./icon";
import { backdropped, openFocus, useOverlay } from "./overlay";

type LayerProps = {
  title: JSX.Element;
  /** The accessible name when the title is a control, such as Library's section picker. */
  label: string;
  onClose: () => void;
  /** Phones show Back in place of nothing when a drill-in has somewhere to go back to. */
  onBack?: () => void;
  /** Receives the header's slot beside the title, which phones fill with a section's toolbar. */
  bar?: (el: HTMLElement) => void;
  /** The scroller a tap on the header's empty space takes to the top. */
  scroller?: () => HTMLElement | undefined;
  /** Names what it shows, such as a section; scrolling with the window, each keeps its own place. */
  place?: () => string;
  children: JSX.Element;
};

/**
 * Library's and Settings' frame: a large modal on desktop and a full-screen layer on phones, over
 * the current page. Escape and the backdrop close it. It sits below HeroUI's overlay layer, so its
 * menus, sheets and dialogs open above it.
 */
export function Layer(props: LayerProps) {
  let overlay: HTMLElement | undefined, frame: HTMLDivElement | undefined;
  // Its route opens and closes it, so Back already does.
  const backdrop = useOverlay(
    () => false,
    () => props.onClose(),
  );
  // Once closed it plays its entrance backwards.
  const exit = () => [
    animate(overlay!, { opacity: [1, 0] }, SLIDE).finished,
    animate(
      frame!.firstElementChild!,
      { opacity: [1, 0], transform: ["none", "translateY(0.5rem)"] },
      SLIDE,
    ).finished,
  ];
  // A phone scrolls the layer with the window, so iOS's status-bar tap reaches it.
  createEffect(
    () => !desktop(),
    (phone) => (phone ? scrollWithWindow() : undefined),
  );
  const scroller = () => (windowScrolls() ? documentScroller() : props.scroller?.());
  // The window's position for each place, kept as it scrolls and restored once a place shows again.
  const places = new Map<string, number>();
  let place: string | undefined;
  createEffect(
    () => props.place?.(),
    (p) => {
      place = p;
      const to = places.get(p ?? "") ?? 0;
      if (windowScrolls()) requestAnimationFrame(() => scrollTo(0, to));
    },
  );
  onSettled(() => {
    const keep = () => windowScrolls() && place !== undefined && places.set(place, scrollY);
    addEventListener("scroll", keep, { passive: true });
    return () => removeEventListener("scroll", keep);
  });
  onSettled(() => scrollsOnStatusTap(scroller));
  return (
    <Dialog open preventScroll={desktop()} onOpenChange={(open) => !open && props.onClose()}>
      <Dialog.Portal>
        <Leave nodes={() => [overlay, frame]} play={exit} />
        <Dialog.Overlay
          ref={[(el: HTMLElement) => (overlay = el), backdrop]}
          class="modal__backdrop modal__backdrop--opaque z-60! hidden cursor-pointer animate-[fade_var(--duration-sheet)_var(--ease-out)] md:flex"
        />
        <div
          ref={frame}
          class="layer pointer-events-none fixed inset-0 z-60 flex h-(--visual-viewport-height) md:items-center md:justify-center md:p-10"
        >
          <Dialog.Content
            aria-label={props.label}
            {...backdropped}
            onOpenAutoFocus={openFocus()}
            tabindex="-1"
            class="layer-content pointer-events-auto flex h-full w-full animate-[rise_var(--duration-sheet)_var(--ease-out)] flex-col bg-background pt-[env(safe-area-inset-top)] outline-none md:h-[min(50rem,100%)] md:w-[min(64rem,100%)] md:rounded-xl md:bg-overlay md:pt-0 md:shadow-overlay"
          >
            <header
              class="layer-header flex h-14 shrink-0 items-center gap-1 border-b border-separator px-2 md:h-16 md:border-0 md:px-4"
              ref={tapToTop(scroller)}
            >
              <Show when={props.onBack}>
                {(back) => (
                  <Button variant="ghost" label="Back" class="md:hidden" onClick={() => back()()}>
                    <Icon of={ArrowLeft} />
                  </Button>
                )}
              </Show>
              <Dialog.Title as="div" class="flex shrink-0 items-center pr-2 pl-2 page-title">
                {props.title}
              </Dialog.Title>
              <div
                ref={props.bar}
                class="flex min-w-0 flex-1 items-center justify-end overflow-hidden empty:hidden"
              />
              <Button variant="ghost" label="Close" class="ml-auto" onClick={() => props.onClose()}>
                <Icon of={X} />
              </Button>
            </header>
            <div class="flex min-h-0 flex-1">{props.children}</div>
          </Dialog.Content>
        </div>
      </Dialog.Portal>
    </Dialog>
  );
}

/** Desktop's section list beside the content; phones list sections as their own page. */
export const NavItem = (props: {
  label: string;
  icon?: JSX.Element;
  current: boolean;
  onClick: () => void;
  hint?: JSX.Element;
}) => (
  <button
    onClick={() => props.onClick()}
    aria-current={props.current ? "page" : undefined}
    class="flex min-h-12 w-full items-center gap-3 rounded-md px-3 text-left text-base transition-colors hover:bg-default md:min-h-8 md:text-sm aria-[current]:bg-default aria-[current]:font-medium [&_svg]:size-4 [&_svg]:text-muted"
  >
    {props.icon}
    <span class="min-w-0 flex-1 truncate">{props.label}</span>
    {props.hint}
  </button>
);
