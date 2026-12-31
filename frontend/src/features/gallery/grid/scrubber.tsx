import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";

import { attached } from "../../../lib/screen/ref";
import { desktop } from "../../../lib/screen/viewport";
import { documentScroller } from "../../../lib/scroll/document-scroll";
import { nextScrollFrame, onScrollFrame } from "../../../lib/scroll/scroll-frame";
import { count, shortDate } from "../../../lib/values/format";
import { ticksOf } from "./scrubber-ticks";

type Day = { period: string; items: number };
/** How long a dragged thumb rests on a day, in milliseconds, before the gallery jumps there. */
const REST = 250;
const label = (period: string) => shortDate(new Date(`${period}T12:00`));

/**
 * The date scrubber: a density track of results per day down the right edge. Dragging moves only
 * the thumb and shows the day and its count; the gallery jumps there once it is let go or rests on
 * a day, as a click does at once on desktop; arrows, Page keys, Home and End
 * step through days. A busy day's mark is longer and stronger than its neighbours'. On a phone only the thumb takes a finger, so the tiles under the rest of the
 * track keep their taps, scrolls and swipes, and the marks show while it holds it.
 */
export function Scrubber(props: {
  days: Day[];
  scroller: () => HTMLElement;
  /** Whether its page shows: a phone's page that has given up the window is hidden. */
  shown: boolean;
  /** The day at a scroll offset and how far through it the view is. */
  place: (top: number) => { day: string; f: number } | undefined;
  jump: (period: string) => void;
  /** Whether a jump's list is still on its way, so the view isn't yet at its day. */
  jumping: () => boolean;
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
  const starts = createMemo(() => {
    let n = 0;
    return props.days.map((d) => {
      const at = n / total();
      n += d.items;
      return at;
    });
  });
  const ticks = createMemo(() => ticksOf(props.days, starts()));
  const max = createMemo(() => Math.max(1, ...ticks().map((t) => t.items)));
  const index = createMemo(() => new Map(props.days.map((d, i) => [d.period, i])));
  const [active, setActive] = createSignal<number>();
  let track!: HTMLDivElement, thumb: HTMLDivElement | undefined;

  // How far the thumb can go, kept as every frame of a scroll moves it and measuring lays out the page.
  let room: number | undefined;
  const range = () => (room ??= Math.max(1, track.clientHeight - (thumb?.offsetHeight ?? 0)));
  const measured = attached((el: HTMLDivElement) => {
    const resize = new ResizeObserver(() => (room = undefined));
    resize.observe((track = el));
    return () => resize.disconnect();
  });
  const moveThumb = (y: number) => thumb && (thumb.style.transform = `translateY(${y}px)`);

  /** The day at a fraction of the track. */
  const dayOf = (f: number) => {
    let i = 0;
    while (i + 1 < starts().length && starts()[i + 1] <= Math.min(0.999, f)) i++;
    return i;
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
  // how much of the list has loaded; scrolling never re-renders. New days, which arrive after their
  // list, move it without a scroll. Measuring in a hidden page would lay the whole page out again.
  createEffect(
    () => ({ s: props.shown && props.scroller(), days: props.days }),
    ({ s }) => {
      if (!s) return;
      // Whether the days are still unread: a scroll in the same frame reads them first.
      let due = true;
      const sync = (top: number) => {
        due = false;
        // The thumb is the finger's until it lets go, and then stays on its day until that shows.
        if (dragging || props.jumping()) return;
        const p = props.place(top),
          i = p && index().get(p.day),
          at = i === undefined ? 0 : starts()[i] + (p!.f * props.days[i].items) / total(),
          y = at * range();
        // Moved once every reader of this frame has read, so none of them forces a restyle.
        queueMicrotask(() => moveThumb(y));
        if (active() === undefined) announce(dayOf(at));
      };
      // Read in the next frame, once the page is laid out, rather than amid the change that showed it.
      nextScrollFrame(s, (top) => due && sync(top));
      const stop = onScrollFrame(s, sync);
      return () => {
        due = false;
        stop();
      };
    },
  );
  const go = (i: number) => {
    const d = props.days[Math.max(0, Math.min(props.days.length - 1, i))];
    if (!d) return;
    const at = props.days.indexOf(d);
    setActive(at);
    announce(at);
    moveThumb(starts()[at] * range());
    props.jump(d.period);
  };
  // A desktop click jumps to its day, as a scrollbar track's does; a touch drag moves immediately
  // along the visible thumb rail without firing on an accidental edge tap. Every jump reads a list
  // and lays the gallery out, which a day only passed must not cost.
  let from: number | undefined,
    grip = 0,
    // The track's place and the thumb's reach along it, measured once per press.
    r: DOMRect,
    reach = 1,
    dragging = false,
    waiting: string | undefined,
    rest = 0;
  const settle = () => {
    clearTimeout(rest);
    if (waiting) props.jump(waiting);
    waiting = undefined;
  };
  const move = (e: PointerEvent) => {
    if (from === undefined || (!dragging && Math.abs(e.clientY - from) < 6)) return;
    dragging = true;
    const y = Math.max(0, Math.min(reach, e.clientY - r.top - grip)),
      i = dayOf(y / reach);
    moveThumb(y);
    if (i === active()) return;
    setActive(i);
    announce(i);
    waiting = props.days[i]?.period;
    clearTimeout(rest);
    rest = window.setTimeout(settle, REST);
  };
  const release = () => {
    settle();
    from = undefined;
    dragging = false;
    setActive();
  };
  onCleanup(() => clearTimeout(rest));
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
      ref={measured}
      role="slider"
      tabindex="0"
      aria-label="Date"
      // Dragged down from the top, the thumb would pull the page to refresh too.
      data-no-pull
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
        r = track.getBoundingClientRect();
        reach = range();
        // The thumb keeps the point it was taken by; taken by the track, it centres on the pointer.
        const held = thumb!.getBoundingClientRect(),
          by = e.clientY - held.top;
        grip = by >= 0 && by <= held.height ? by : held.height / 2;
      }}
      onPointerMove={move}
      onPointerUp={(e) => {
        if (desktop() && from !== undefined && !dragging) go(dayOf((e.clientY - r.top) / r.height));
        release();
      }}
      onPointerCancel={release}
      onBlur={release}
      class="group over-pane top-16 right-0 bottom-28 z-(--layer-raised) w-6 touch-none no-callout outline-none max-md:pointer-events-none md:w-8"
    >
      <Show when={desktop() || active() !== undefined}>
        <For each={ticks()} keyed={false}>
          {(tick) => (
            <span
              class={[
                "absolute right-1 rounded-full",
                tick().busy
                  ? "h-0.5 bg-foreground/60 group-hover:bg-foreground"
                  : "h-px bg-muted/40 group-hover:bg-muted",
              ]}
              // By its square root, so one very busy day doesn't level the rest.
              style={{
                top: `${tick().at * 100}%`,
                width: `${4 + Math.sqrt(tick().items / max()) * 12}px`,
              }}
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
      >
        <Show when={active() !== undefined && props.days[active()!]}>
          {(d) => (
            <span class="pointer-events-none absolute top-1/2 right-7 -translate-y-1/2 rounded-full bg-overlay px-3 py-1.5 text-sm font-medium whitespace-nowrap shadow-overlay tabular-nums md:right-9.5">
              {label(d().period)} · {count(d().items, "Item")}
            </span>
          )}
        </Show>
      </div>
    </div>
  );
}
