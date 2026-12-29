// The thread's rows that give up what they show while far out of view, so a long chat scrolled through
// holds no more than one just opened.
import type { JSX } from "@solidjs/web";
import { createEffect, createSignal, onCleanup, Show, untrack } from "solid-js";

/** How far beyond the pane a row keeps its content, in pixels. */
const NEAR = 2500;
/** What a row not yet drawn is taken to measure. */
export const estimated = 320;
/** How long a row drawn again keeps at least its height, for its tiles and pictures to arrive. */
const SETTLE = 1000;

type Heard = (near: boolean, height: number) => void;

/** One observer for every row of a thread, each told as it comes near the pane or goes far from it. */
export function useNearRows(pane: () => HTMLElement | undefined) {
  const rows = new Map<Element, Heard>();
  let watch: IntersectionObserver | undefined;
  createEffect(pane, (root) => {
    if (!root) return;
    watch = new IntersectionObserver(
      (entries) => {
        for (const { boundingClientRect: at, isIntersecting, rootBounds, target } of entries)
          // A thread behind another page has no size, and keeps what it shows.
          if (at.width && rootBounds?.width) rows.get(target)?.(isIntersecting, at.height);
      },
      { root, rootMargin: `${NEAR}px 0px` },
    );
    for (const el of rows.keys()) watch.observe(el);
    return () => {
      watch?.disconnect();
      watch = undefined;
    };
  });
  return (el: Element, heard: Heard) => {
    rows.set(el, heard);
    watch?.observe(el);
    return () => {
      rows.delete(el);
      watch?.unobserve(el);
    };
  };
}

/** Whether a row has something of the reader's in it: focus, a selection, words unfolded or an editor. */
const inUse = (el: HTMLElement) => {
  const selection = getSelection();
  return (
    el.contains(document.activeElement) ||
    !!el.querySelector('details[open], textarea, [aria-expanded="true"]') ||
    (!!selection && !selection.isCollapsed && selection.containsNode(el, true))
  );
};

/** A message's place in the thread, whose content goes while it is far out of view, leaving its height. */
export function Row(props: {
  message: number;
  watch: ReturnType<typeof useNearRows>;
  arriving: boolean;
  /** Starts empty at this height. */
  height?: number;
  /** Whether it may rest off screen: neither one of the newest, which the thread follows, nor a tool's result, which draws nothing. */
  rests: boolean;
  children: JSX.Element;
}) {
  let el!: HTMLDivElement;
  const [drawn, setDrawn] = createSignal(false);
  const [arriving, setArriving] = createSignal(untrack(() => props.arriving));
  // The height it holds while empty, then for a moment once drawn again.
  // Kept beside the signal too: one batch can say a row went far and came near again, before the
  // first of them can be read back.
  let held = untrack(() => props.height);
  const [empty, showEmpty] = createSignal(held);
  const setEmpty = (height?: number) => {
    held = height;
    showEmpty(height);
  };
  const [least, setLeast] = createSignal<number>();
  let settle: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(settle));
  let guessed = held !== undefined;
  createEffect(
    () => props.rests || empty() !== undefined,
    (on) => {
      if (!on) return;
      // oxlint-disable-next-line solid/reactivity -- the observer calls it, as a handler would
      return props.watch(el, (near, height) => {
        if (near && held !== undefined) {
          if (!guessed) setLeast(held);
          guessed = false;
          setEmpty(undefined);
          clearTimeout(settle);
          settle = setTimeout(() => setLeast(undefined), SETTLE);
        } else if (!near && held === undefined && height && drawn() && !inUse(el)) {
          clearTimeout(settle);
          setLeast(undefined);
          setEmpty(height);
        }
      });
    },
  );
  return (
    <div
      ref={(row) => {
        el = row;
        requestAnimationFrame(() => requestAnimationFrame(() => setDrawn(true)));
      }}
      data-message={props.message}
      class={[
        "below-bars [contain-intrinsic-size:auto_20rem]",
        {
          "animate-step-in": arriving(),
          "[content-visibility:auto]": drawn() && props.rests && empty() === undefined,
        },
      ]}
      style={{
        height: empty() === undefined ? undefined : `${empty()}px`,
        "min-height": least() === undefined ? undefined : `${least()}px`,
      }}
      onAnimationEnd={(e) => e.target === el && setArriving(false)}
    >
      <Show when={empty() === undefined}>{props.children}</Show>
    </div>
  );
}
