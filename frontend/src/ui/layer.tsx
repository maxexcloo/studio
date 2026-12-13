import { Dialog } from "@kobalte/core/dialog";
import type { JSX } from "@solidjs/web";
import { ArrowLeft, X } from "lucide";
import { animate } from "motion/mini";
import { Show } from "solid-js";

import { Leave } from "../lib/leave";
import { tapToTop } from "../lib/taps";
import { SLIDE } from "../theme/motion";
import { tapOut } from "./backdrop";
import { Button } from "./button";
import { Icon } from "./icon";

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
  children: JSX.Element;
};

/**
 * Library's and Settings' frame: a large modal on desktop and a full-screen layer on phones, over
 * the current page. Escape and the backdrop close it. It sits below HeroUI's overlay layer, so its
 * menus, sheets and dialogs open above it.
 */
export function Layer(props: LayerProps) {
  let overlay: HTMLElement | undefined, frame: HTMLDivElement | undefined;
  // Once closed it plays its entrance backwards.
  const exit = () => [
    animate(overlay!, { opacity: [1, 0] }, SLIDE).finished,
    animate(
      frame!.firstElementChild!,
      { opacity: [1, 0], transform: ["none", "translateY(0.5rem)"] },
      SLIDE,
    ).finished,
  ];
  return (
    <Dialog open onOpenChange={(open) => !open && props.onClose()}>
      <Dialog.Portal>
        <Leave nodes={() => [overlay, frame]} play={exit} />
        <Dialog.Overlay
          ref={[(el: HTMLElement) => (overlay = el), tapOut(() => props.onClose())]}
          class="modal__backdrop modal__backdrop--opaque z-60! hidden cursor-pointer animate-[fade_var(--duration-sheet)_var(--ease-out)] md:flex"
        />
        <div
          ref={frame}
          class="pointer-events-none fixed inset-0 z-60 flex h-(--visual-viewport-height) md:items-center md:justify-center md:p-10"
        >
          <Dialog.Content
            aria-label={props.label}
            // Focus the layer itself, so opening shows no focus ring and the phone keyboard stays closed;
            // focus already inside, given in the frame Kobalte waits, stays.
            onOpenAutoFocus={(e: Event) => {
              e.preventDefault();
              const layer = e.currentTarget as HTMLElement;
              if (!layer.contains(document.activeElement)) layer.focus();
            }}
            tabindex="-1"
            class="pointer-events-auto flex h-full w-full animate-[rise_var(--duration-sheet)_var(--ease-out)] flex-col bg-background pt-[env(safe-area-inset-top)] outline-none md:h-[min(50rem,100%)] md:w-[min(64rem,100%)] md:rounded-xl md:bg-overlay md:pt-0 md:shadow-overlay"
          >
            <header
              class="flex h-14 shrink-0 items-center gap-1 border-b border-separator px-2 md:h-16 md:border-0 md:px-4"
              ref={tapToTop(() => props.scroller?.())}
            >
              <Show when={props.onBack}>
                {(back) => (
                  <Button variant="ghost" label="Back" class="md:hidden" onClick={() => back()()}>
                    <Icon of={ArrowLeft} />
                  </Button>
                )}
              </Show>
              <Dialog.Title
                as="div"
                class="flex shrink-0 items-center pr-2 pl-2 text-lg font-semibold"
              >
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
