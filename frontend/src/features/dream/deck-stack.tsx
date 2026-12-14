import type { JSX } from "@solidjs/web";
import { createMemo, createSignal, For, onCleanup, onSettled, Show, untrack } from "solid-js";

import type { DeckCard } from "./deck";
import { swipe, type Fling } from "./swipe";

/** How many cards stay rendered: the top one and two behind it, their media decoded ahead. */
export const DEPTH = 3;

/** A card's place: flying off, on top, or waiting behind. */
export type Role = "leaving" | "top" | "behind";

export type StackControl = {
  /** Sends the top card off its way; the next takes its place at once. */
  fly: (to: Fling, stamp?: boolean) => void;
  /** Springs a dragged card back. */
  settle: () => void;
};

const PLACE: Record<Role | "hidden", string> = {
  leaving: "z-30 pointer-events-none",
  top: "z-20",
  behind: "z-10 translate-y-3 scale-[0.94] opacity-50",
  hidden: "z-0 translate-y-3 scale-[0.94] opacity-0",
};

/**
 * The deck's cards, each one element for as long as it is near the top, so the next card is
 * already laid out and decoded when the top one leaves and moving up is only a transition.
 */
export function Stack(props: {
  cards: DeckCard[];
  /** A card's face, made once while it shows; the card may be rebuilt with the same id. */
  face: (card: () => DeckCard, role: () => Role) => JSX.Element;
  stamps: Record<Fling, string>;
  /** A swipe committed toward `to`. */
  onFling: (to: Fling) => void;
  onDetails: () => void;
  control: (c: StackControl) => void;
}) {
  const [leaving, setLeaving] = createSignal<DeckCard[]>([], { ownedWrite: true });
  const els = new Map<number, HTMLElement>();
  const gone = (id: number) => leaving().some((c) => c.id === id);
  const near = createMemo(() => props.cards.slice(0, DEPTH));
  const shown = createMemo(() => [...leaving(), ...near().filter((c) => !gone(c.id))]);
  const depth = (id: number) => near().findIndex((c) => c.id === id);
  const role = (id: number): Role => (gone(id) ? "leaving" : depth(id) === 0 ? "top" : "behind");
  const parts = () => {
    const [top, next] = props.cards;
    const card = top && els.get(top.id);
    return card && { card, next: next && els.get(next.id) };
  };
  let stage!: HTMLDivElement;
  onSettled(() => {
    const gesture = swipe(stage, { parts, commit: props.onFling, details: props.onDetails });
    props.control({
      settle: gesture.settle,
      fly: (to, stamp) => {
        const top = props.cards[0];
        if (!top) return;
        setLeaving((l) => [...l, top]);
        void gesture.fly(to, stamp).then(() => {
          // Brought back by Undo mid-flight, the card keeps its element, which drops the flight's end.
          if (near().some((c) => c.id === top.id))
            for (const a of els.get(top.id)?.getAnimations() ?? []) a.cancel();
          setLeaving((l) => l.filter((c) => c !== top));
        });
      },
    });
  });
  return (
    <div
      ref={stage}
      class={[
        "absolute inset-0 touch-none select-none [-webkit-touch-callout:none]",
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
              inert={r() !== "top"}
              class={[
                "absolute inset-0 grid grid-cols-[minmax(0,1fr)] place-items-center transition-[transform,translate,scale,opacity] duration-(--duration-base) ease-(--ease-spring) motion-reduce:transition-none",
                PLACE[r() === "behind" && depth(id) > 1 ? "hidden" : r()],
                { "motion-safe:animate-[arrive_var(--duration-fast)_var(--ease-out)]": arrives },
              ]}
            >
              {untrack(() => props.face(card, r))}
              <Show when={r() !== "behind"}>
                <Stamp to="right" class="top-16 left-6 -rotate-12">
                  {props.stamps.right}
                </Stamp>
                <Stamp to="left" class="top-16 right-6 rotate-12">
                  {props.stamps.left}
                </Stamp>
                <Stamp to="up" class="bottom-28 left-1/2 -translate-x-1/2">
                  {props.stamps.up}
                </Stamp>
              </Show>
            </div>
          );
        }}
      </For>
    </div>
  );
}

const Stamp = (props: { to: Fling; class: string; children: string }) => (
  <span
    data-stamp={props.to}
    class={[
      "pointer-events-none absolute rounded-md border-2 border-white bg-veil px-3 py-1 text-lg font-medium text-white opacity-0",
      props.class,
    ]}
  >
    {props.children}
  </span>
);
