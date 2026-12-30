import { ArrowDown } from "lucide";
import { createEffect, createSignal, Show } from "solid-js";

import { pullDown } from "../../lib/gestures/drag";
import { documentScroller } from "../../lib/scroll/document-scroll";
import { Spinner } from "../marks/empty";
import { Icon } from "../marks/icon";

const THRESHOLD = 64;
const MAX_PULL = 96;

/**
 * Touch pull-to-refresh bound to a scrollable pane or the document scroller. Only fires when every
 * scroller under the finger is at its top (`scrollTop === 0`), and only from inside `within` where
 * it is given, so a sheet open over a page that scrolls with the window doesn't pull the page.
 */
export function usePullToRefresh(
  scroller: () => HTMLElement | undefined,
  onRefresh: () => unknown | Promise<unknown>,
  disabled: () => boolean = () => false,
  within?: () => HTMLElement | undefined,
) {
  const [distance, setDistance] = createSignal(0);
  const [refreshing, setRefreshing] = createSignal(false);
  const ready = () => distance() >= THRESHOLD;

  createEffect(
    () => (disabled() ? undefined : scroller()),
    (el) => {
      if (!el) return;
      const target = el === documentScroller() ? document.documentElement : el;
      const ac = new AbortController();
      pullDown(
        target,
        {
          from: (on) => !within || !!within()?.contains(on),
          start: () => {
            if (disabled() || refreshing()) return;
            setDistance(0);
          },
          move: (d) => {
            if (disabled() || refreshing()) return;
            setDistance(Math.min(MAX_PULL, Math.max(0, d.y * 0.45)));
          },
          end: (d) => {
            const pulled = Math.min(MAX_PULL, Math.max(0, d.y * 0.45));
            if (disabled() || refreshing() || pulled < THRESHOLD) {
              setDistance(0);
              return;
            }
            setRefreshing(true);
            setDistance(44);
            const wait = new Promise((r) => setTimeout(r, 350));
            void Promise.allSettled([Promise.resolve(onRefresh()), wait]).finally(() => {
              setRefreshing(false);
              setDistance(0);
            });
          },
          cancel: () => setDistance(0),
        },
        ac.signal,
      );
      return () => ac.abort();
    },
  );

  return { distance, ready, refreshing };
}

/** Pull-to-refresh status indicator shown at the top of a scrollable area while pulling or refreshing. */
export function PullIndicator(props: { distance: number; ready: boolean; refreshing: boolean }) {
  return (
    <Show when={props.distance > 4 || props.refreshing}>
      <div
        role="status"
        aria-live="polite"
        class="pointer-events-none flex shrink-0 items-center justify-center overflow-hidden transition-[height] duration-150 ease-out"
        style={{ height: `${Math.round(props.refreshing ? 44 : props.distance)}px` }}
      >
        <div class="flex items-center gap-1.5 rounded-full border border-border bg-surface/95 px-3 py-1 text-xs text-muted shadow-raised">
          <Show
            when={props.refreshing}
            fallback={
              <Icon
                of={ArrowDown}
                class={[
                  "size-3.5 transition-transform duration-150",
                  { "rotate-180 text-accent": props.ready },
                ]}
              />
            }
          >
            <Spinner class="size-3.5" />
          </Show>
          <span>
            {props.refreshing
              ? "Refreshing…"
              : props.ready
                ? "Release to Refresh"
                : "Pull to Refresh"}
          </span>
        </div>
      </div>
    </Show>
  );
}
