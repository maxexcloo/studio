import { createEffect, createMemo, createSignal, For, Show } from "solid-js";

import { documentScroller } from "../../lib/document-scroll";
import { count, shortDate } from "../../lib/format";
import { nextScrollFrame, onScrollFrame } from "../../lib/scroll-frame";
import { desktop } from "../../lib/viewport";

type Day = { period: string; items: number };
const label = (period: string) => shortDate(new Date(`${period}T12:00`));

/**
 * The date scrubber: a density track of results per day down the right edge. Dragging shows the
 * day and its count and jumps there, as a click does on desktop; arrows, Page keys, Home and End
 * step through days. On a phone only the thumb takes a finger, so the tiles under the rest of the
 * track keep their taps, scrolls and swipes.
 */
export function Scrubber(props: {
  days: Day[];
  scroller: () => HTMLElement;
  /** Whether its page shows: a phone's page that has given up the window is hidden. */
  shown: boolean;
  /** The day at a scroll offset and how far through it the view is. */
  place: (top: number) => { day: string; f: number } | undefined;
  jump: (period: string) => void;
}) {
  // Its scroller drops its own scroll bar for it, by a class rather than `:has()`, which would
  // test every change anywhere in the page.
  createEffect(
    () => props.scroller(),
    (s) => {
      s?.classList.add("scrubbed");
      return () => s?.classList.remove("scrubbed");
    },
  );
  const total = createMemo(() =>
    Math.max(
      1,
      props.days.reduce((n, d) => n + d.items, 0),
    ),
  );
  const max = createMemo(() => Math.max(1, ...props.days.map((d) => d.items)));
  const starts = createMemo(() => {
    let n = 0;
    return props.days.map((d) => {
      const at = n / total();
      n += d.items;
      return at;
    });
  });
  const index = createMemo(() => new Map(props.days.map((d, i) => [d.period, i])));
  const [active, setActive] = createSignal<number>();
  let track!: HTMLDivElement, thumb: HTMLDivElement | undefined;

  /** The day at a fraction of the track. */
  const dayOf = (f: number) => {
    let i = 0;
    while (i + 1 < starts().length && starts()[i + 1] <= Math.min(0.999, f)) i++;
    return i;
  };
  // The track measured once per press, not on every move.
  let r: DOMRect | undefined;
  const dayAt = (y: number) => {
    r ??= track.getBoundingClientRect();
    return dayOf(Math.max(0, (y - r.top) / r.height));
  };
  // Scrolling announces every frame; only another day changes the slider's value.
  let announced = "",
    now = 0;
  const announce = (i: number) => {
    const d = props.days[i];
    if (!d || announced === `${i} ${d.period}`) return;
    announced = `${i} ${d.period}`;
    now = i;
    track.setAttribute("aria-valuenow", String(i));
    track.setAttribute("aria-valuetext", label(d.period));
  };
  // The thumb and the slider's value follow the day in view, as the track lays days out, rather than
  // how much of the list has loaded; scrolling never re-renders. Measuring in a hidden page
  // would lay the whole page out again.
  createEffect(
    () => props.shown && props.scroller(),
    (s) => {
      if (!s) return;
      const sync = (top: number) => {
        const p = props.place(top),
          i = p && index().get(p.day),
          at = i === undefined ? 0 : starts()[i] + (p!.f * props.days[i].items) / total(),
          y = thumb && at * (track.clientHeight - thumb.offsetHeight);
        // Moved once every reader of this frame has read, so none of them forces a restyle.
        queueMicrotask(() => thumb && (thumb.style.transform = `translateY(${y}px)`));
        if (active() === undefined) announce(dayOf(at));
      };
      // Read in the next frame, once the page is laid out, rather than amid the change that showed it.
      nextScrollFrame(s, sync);
      return onScrollFrame(s, sync);
    },
  );
  const go = (i: number) => {
    const d = props.days[Math.max(0, Math.min(props.days.length - 1, i))];
    if (!d) return;
    const at = props.days.indexOf(d);
    setActive(at);
    announce(at);
    if (thumb && track) {
      const y = starts()[at] * Math.max(0, track.clientHeight - thumb.offsetHeight);
      thumb.style.transform = `translateY(${y}px)`;
    }
    props.jump(d.period);
  };
  // A desktop click jumps to its day, as a scrollbar track's does; a touch drag moves immediately
  // along the visible thumb rail without firing on an accidental edge tap.
  let from: number | undefined;
  const move = (e: PointerEvent) => {
    if (from === undefined || !track.hasPointerCapture(e.pointerId)) return;
    if (active() === undefined && Math.abs(e.clientY - from) < 6) return;
    const i = dayAt(e.clientY);
    if (i !== active()) go(i);
  };
  const release = () => {
    from = undefined;
    setActive();
  };
  const keys = (e: KeyboardEvent) => {
    const i = active() ?? now,
      step = { ArrowDown: 1, ArrowUp: -1, PageDown: 7, PageUp: -7, Home: -Infinity, End: Infinity }[
        e.key
      ];
    if (step === undefined) return;
    e.preventDefault();
    go(Number.isFinite(step) ? i + step : step > 0 ? props.days.length - 1 : 0);
  };

  return (
    <div
      ref={track}
      role="slider"
      tabindex="0"
      aria-label="Date"
      aria-valuemin={0}
      aria-valuemax={props.days.length - 1}
      onKeyDown={keys}
      // Over a pane, which isn't the track's container, the wheel would scroll nothing.
      onWheel={(e) => {
        if (props.scroller() !== documentScroller()) props.scroller().scrollBy(0, e.deltaY);
      }}
      onPointerDown={(e) => {
        track.setPointerCapture(e.pointerId);
        from = e.clientY;
        r = undefined;
      }}
      onPointerMove={move}
      onPointerUp={(e) => {
        if (desktop() && from !== undefined && active() === undefined) go(dayAt(e.clientY));
        release();
      }}
      onPointerCancel={release}
      onBlur={release}
      class="group over-pane top-16 right-0 bottom-28 z-(--layer-raised) w-6 touch-none no-callout outline-none max-md:pointer-events-none md:w-8"
    >
      <Show when={desktop()}>
        <For each={props.days} keyed={(d) => d.period}>
          {(d, i) => (
            <span
              class="absolute right-1 h-px rounded-full bg-muted/40 group-hover:bg-muted"
              style={{ top: `${starts()[i()] * 100}%`, width: `${4 + (d().items / max()) * 12}px` }}
            />
          )}
        </For>
      </Show>
      <div
        ref={thumb}
        class={[
          "absolute top-0 right-1 h-10 w-1.5 rounded-full transition-colors max-md:pointer-events-auto max-md:touch-none max-md:after:absolute max-md:after:-inset-y-0.5 max-md:after:-right-1 max-md:after:-left-3.5 md:right-0.5 md:w-1",
          active() !== undefined ? "bg-foreground" : "bg-foreground/45 group-hover:bg-foreground",
        ]}
      />
      <Show when={active() !== undefined && props.days[active()!]}>
        {(d) => (
          <span
            class="pointer-events-none absolute right-8 rounded-full bg-overlay px-3 py-1.5 text-sm font-medium whitespace-nowrap shadow-overlay tabular-nums md:right-10"
            style={{ top: `calc(${starts()[active()!] * 100}% - 1rem)` }}
          >
            {label(d().period)} · {count(d().items, "Item")}
          </span>
        )}
      </Show>
    </div>
  );
}
