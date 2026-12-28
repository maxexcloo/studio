import type { JSX } from "@solidjs/web";
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  onSettled,
  Show,
  untrack,
} from "solid-js";

import type { Fling } from "./deck-release";
import { swipe } from "./deck-swipe";

/** How many cards stay rendered: the top one and three behind it, their media decoded ahead. */
export const DEPTH = 4;

/** How long (ms) the cards rest before the next one's clip loads, clear of the top one's start. */
const REST = 200;

/**
 * A card's place: flying off, on top, next (right behind it, once nothing is flying off), or
 * waiting behind.
 */
export type Role = "leaving" | "top" | "next" | "behind";

export type StackControl = {
  /** Sends the top card off its way; the next takes its place at once. */
  fly: (to: Fling) => void;
  /** Springs a dragged card back. */
  settle: () => void;
};

const PLACE: Record<Role | "hidden", string> = {
  leaving: "z-30 pointer-events-none",
  top: "z-20",
  next: "z-10 pointer-events-none translate-y-2.5 scale-95",
  behind: "z-10 pointer-events-none translate-y-2.5 scale-95",
  hidden: "z-0 pointer-events-none translate-y-2.5 scale-95 opacity-0",
};

/**
 * The deck's cards, each one element for as long as it is near the top, so the next card is
 * already laid out and decoded when the top one leaves and moving up is only a transition. Cards and
 * stamps keep their own layers throughout: WebKit redraws a layer's media when it gains or loses one,
 * which shows as a flash if that happens as a drag starts or a card leaves.
 */
export function Stack<T extends { id: string | number }>(props: {
  cards: T[];
  /** A card's face, made once while it shows; the card may be rebuilt with the same id. */
  face: (
    card: () => T,
    role: () => Role,
    moving: () => boolean,
    /** No card has moved for a moment. */
    rested: () => boolean,
  ) => JSX.Element;
  stamps: Record<Fling, string>;
  /** The deck's bar, whose `data-fling` lights show as their stamp lands. */
  bar?: () => HTMLElement | undefined;
  /** A swipe committed toward `to` on card `id`, the one it grabbed. */
  onFling: (to: Fling, id: T["id"]) => void;
  onDetails: () => void;
  control: (c: StackControl) => void;
  onRested?: (rested: boolean) => void;
  /** Disables swiping the top card (for example while viewing its original). */
  locked?: boolean;
}) {
  const [leaving, setLeaving] = createSignal<T[]>([]);
  const els = new Map<T["id"], HTMLElement>();
  const [dragging, setDragging] = createSignal(false);
  // A card that has flown off is removed a frame before the next clip starts, as WebKit drops frames
  // doing both at once.
  const [clearing, setClearing] = createSignal(false);
  let clearGen = 0;
  /** A card is under the finger, flying off or being removed. */
  const moving = createMemo(() => dragging() || leaving().length > 0 || clearing());
  const [rested, setRested] = createSignal(false);
  createEffect(moving, (on) => {
    setRested(false);
    if (on) return;
    const t = setTimeout(() => setRested(true), REST);
    return () => clearTimeout(t);
  });
  createEffect(rested, (r) => void props.onRested?.(r));
  const gone = (id: T["id"]) => leaving().some((c) => c.id === id);
  const near = createMemo(() => props.cards.slice(0, DEPTH));
  // If Undo puts a mid-flight card back onto the stack, cancel its flight immediately so it becomes interactive.
  createEffect(
    () => leaving().filter((c) => near().some((n) => n.id === c.id)),
    (back) => {
      if (!back.length) return;
      for (const c of back) for (const a of els.get(c.id)?.getAnimations() ?? []) a.cancel();
      setLeaving((l) => l.filter((c) => !back.includes(c)));
    },
  );
  const shown = createMemo(() => [...leaving(), ...near().filter((c) => !gone(c.id))]);
  const depth = (id: T["id"]) => near().findIndex((c) => c.id === id);
  const role = (id: T["id"]): Role => {
    if (gone(id)) return "leaving";
    const at = depth(id);
    return at === 0 ? "top" : at === 1 && !leaving().length ? "next" : "behind";
  };
  const parts = () => {
    const [top, next] = props.cards;
    const card = top && els.get(top.id);
    return card && { id: top.id, card, next: next && els.get(next.id) };
  };
  let stage!: HTMLDivElement;
  onSettled(() => {
    const gesture = swipe<T["id"]>(stage, {
      parts,
      element: (id) => els.get(id),
      commit: props.onFling,
      details: props.onDetails,
      dragging: setDragging,
      bar: () => props.bar?.(),
      locked: () => !!props.locked,
    });
    props.control({
      settle: gesture.settle,
      fly: (to) => {
        const top = props.cards[0];
        if (!top || gone(top.id)) return;
        setLeaving((l) => [...l, top]);
        void gesture.fly(to, top.id).then(() => {
          // Brought back by Undo mid-flight, the card keeps its element, which drops the flight's end.
          if (near().some((c) => c.id === top.id))
            for (const a of els.get(top.id)?.getAnimations() ?? []) a.cancel();
          let remaining = 0;
          setLeaving((l) => {
            const next = l.filter((c) => c !== top);
            remaining = next.length;
            return next;
          });
          if (remaining > 0 || dragging()) return;
          const gen = ++clearGen;
          setClearing(true);
          requestAnimationFrame(() =>
            requestAnimationFrame(() => {
              if (gen === clearGen) setClearing(false);
            }),
          );
        });
      },
    });
  });
  return (
    <div
      ref={stage}
      class={[
        "absolute inset-0 isolate touch-none select-none no-callout",
        { "pointer-events-none": !props.cards.length },
      ]}
    >
      <For each={shown()} keyed={(c) => c.id}>
        {(card) => {
          const id = untrack(() => card().id);
          const r = () => role(id);
          // A card arriving straight on top (the first, or one Undo brings back) eases in.
          const arrives = untrack(() => r() === "top");
          onCleanup(() => els.delete(id));
          return (
            <div
              ref={(el) => els.set(id, el)}
              aria-hidden={r() !== "top" ? "true" : undefined}
              class={[
                "absolute inset-0 grid grid-cols-[minmax(0,1fr)] place-items-center will-change-transform transition-[transform,translate,scale,opacity] duration-(--duration-base) ease-(--ease-spring) motion-reduce:transition-none",
                PLACE[r() === "behind" && depth(id) > 1 ? "hidden" : r()],
                { "motion-safe:animate-[arrive_var(--duration-fast)_var(--ease-out)]": arrives },
              ]}
            >
              {untrack(() => props.face(card, r, moving, rested))}
              <Show when={r() === "top" || r() === "leaving"}>
                <Stamp to="right" class="top-16 left-6 origin-bottom-left -rotate-[9deg]">
                  {props.stamps.right}
                </Stamp>
                <Stamp to="left" class="top-16 right-6 origin-bottom-right rotate-[9deg]">
                  {props.stamps.left}
                </Stamp>
                <Stamp to="down" class="top-28 left-1/2 -translate-x-1/2 -rotate-6">
                  {props.stamps.down}
                </Stamp>
              </Show>
            </div>
          );
        }}
      </For>
    </div>
  );
}

/** A verdict's stamp in its button's colour: green, amber or red. */
const TONE: Record<Fling, string> = {
  down: "bg-success text-background",
  right: "bg-warning text-background",
  left: "bg-danger text-background",
};

/** The verdict a drag is heading for, in heavy display type; the drag lands it. */
const Stamp = (props: { to: Fling; class: string; children: string }) => (
  <span
    data-stamp={props.to}
    class={[
      "pointer-events-none absolute rounded-md px-4 pt-0.5 pb-2 text-5xl leading-none font-black tracking-tight whitespace-nowrap opacity-0 shadow-overlay will-change-transform transition-[opacity,scale] duration-(--duration-fast) ease-(--ease-out) motion-reduce:transition-none md:text-6xl",
      TONE[props.to],
      props.class,
    ]}
  >
    {props.children}
  </span>
);

/**
 * A verdict's light, which a drag toward it shows on its button: in it, under the icon. Only its opacity changes, so lighting it repaints nothing.
 */
export const Light = (props: { to: Fling; class: string }) => (
  <span
    data-fling={props.to}
    aria-hidden="true"
    class={[
      "pointer-events-none absolute rounded-(--field-radius) opacity-0 will-change-transform transition-opacity duration-(--duration-fast)",
      props.class,
    ]}
  />
);
