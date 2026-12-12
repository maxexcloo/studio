import type { JSX } from "@solidjs/web";
import { createEffect, createSignal, createStore, Show } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { burst, doubleTapper } from "../../lib/taps";
import { desktop } from "../../lib/viewport";
import { Page } from "../../ui/page";
import { openReport } from "../viewer/report";
import { DeckBar } from "./deck-bar";
import { DeckKeys } from "./deck-keys";
import { Behind, Front } from "./deck-stage";
import type { DeckMenus } from "./menus";
import { flyOff, swipe, type Fling, type Stamps } from "./swipe";
import type { Mark, Reason, Verdict } from "./verdict";

const VERDICTS: Record<Fling, Verdict> = { right: "accept", left: "dislike", up: "like" };
const FLINGS: Record<Verdict, Fling> = { accept: "right", dislike: "left", like: "up" };

/** A card in the deck: Dream's cards and Review's gallery items both reduce to this. */
export type DeckCard = {
  id: number;
  kind: string;
  prompt: string;
  caption: string;
  media: StoreMedia[];
  /** The item this one was made from, for the Original toggle. */
  parent?: StoreMedia;
};

export type DeckDetails = (p: {
  card: DeckCard;
  media?: StoreMedia;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onReport: () => void;
}) => JSX.Element;

/** What the deck knew when a card was judged. */
export type Judged = {
  focus: number;
  marks: Record<number, Mark>;
  reason?: Reason;
};

/**
 * The deck shared by Dream and gallery Review: judge the top card with Dislike, Like or Accept; on a
 * set, pick the takes to keep. The caller turns each verdict into its own change.
 */
export function Deck(props: {
  cards: DeckCard[];
  empty: JSX.Element;
  /** Whether the deck's page is showing, which its keys wait for. */
  active: boolean;
  canUndo: boolean;
  onUndo: () => void;
  /** The view a card was judged in, when Undo puts it back. */
  revive?: (id: number) => Pick<Judged, "focus" | "marks"> | undefined;
  onJudge: (card: DeckCard, verdict: Verdict, judged: Judged) => void;
  /** Review: Skip in place of Accept, and no reasons for Dislike. */
  review?: boolean;
  details?: DeckDetails;
  menus?: (card: DeckCard, media: StoreMedia) => DeckMenus | undefined;
  /** Called with each result as it shows. */
  onShown?: (media: StoreMedia) => void;
  /** Verdicts wait, as while a new version of the card is being made. */
  hold?: boolean;
  children?: JSX.Element;
}) {
  const card = () => props.cards[0];
  const [focus, setFocus] = createSignal(0);
  const [marks, setMarks] = createStore<Record<number, Mark>>({});
  const [bare, setBare] = createSignal(false);
  const [details, setDetails] = createSignal(false);
  const media = () => card()?.media ?? [];
  const ids = () => media().map((m) => m.id);
  const [original, setOriginal] = createSignal(false);
  const parent = () => card()?.parent;

  const mark = (id: number, patch: Mark) =>
    setMarks((m) => {
      m[id] = { ...m[id], ...patch };
    });
  const picked = () => ids().filter((id) => marks[id]?.selected).length;
  const pick = (i: number) => {
    const id = ids()[i];
    if (id === undefined) return;
    setFocus(i);
    mark(id, { selected: !marks[id]?.selected });
  };
  const pickAll = () => {
    const on = !ids().every((id) => marks[id]?.selected);
    ids().forEach((id) => mark(id, { selected: on }));
  };
  const isDoubleTake = doubleTapper();
  const tapTake = (i: number) => (isDoubleTake(i) ? (pick(i), pickAll()) : pick(i));
  const isDoubleImage = doubleTapper();
  const tapImage = (e: MouseEvent) => {
    setBare((b) => !b);
    if (!isDoubleImage()) return;
    const id = ids()[focus()],
      on = !marks[id]?.liked;
    mark(id, { liked: on });
    burst(e.clientX, e.clientY, on);
  };

  let front: HTMLDivElement | undefined, flight!: HTMLDivElement;
  const stamps = {} as Stamps;
  const reset = () => {
    setMarks((m) => {
      for (const id of Object.keys(m)) delete m[Number(id)];
    });
    setFocus(0);
    setBare(false);
    setOriginal(false);
  };
  const unfling = () => {
    if (!front) return;
    for (const el of [front, ...Object.values(stamps)]) el.style.removeProperty("opacity");
    front.style.removeProperty("transform");
  };
  const judge = (action: Verdict, reason?: Reason) => {
    const c = card();
    if (!c) return;
    if (props.hold) return unfling();
    const judged = {
      focus: focus(),
      marks: Object.fromEntries(ids().map((id) => [id, { ...marks[id] }])),
      reason,
    };
    if (front) {
      flyOff(front, FLINGS[action], flight);
      unfling();
    }
    reset();
    props.onJudge(c, action, judged);
  };
  createEffect(
    () => card()?.id,
    (id) => {
      reset();
      const back = id === undefined ? undefined : props.revive?.(id);
      if (!back) return;
      setFocus(back.focus);
      for (const [mid, m] of Object.entries(back.marks)) mark(Number(mid), m);
    },
  );
  createEffect(
    () => (props.active ? media()[focus()] : undefined),
    (m) => {
      if (m) props.onShown?.(m);
    },
  );
  const step = (by: number) => setFocus((f) => Math.max(0, Math.min(ids().length - 1, f + by)));
  const report = () => {
    const m = media()[focus()];
    if (m) openReport(m);
  };

  return (
    // The gallery's own page already gives Review the inset and width.
    <Page
      class={`flex min-h-0 flex-1 flex-col pb-(--safe-bottom) ${props.review ? "max-w-none! px-0!" : "max-w-5xl"}`}
    >
      <div class="relative flex min-h-0 flex-1 flex-col" style={{ "container-type": "size" }}>
        <Show when={card()?.id} keyed fallback={props.empty}>
          <>
            <Show when={props.cards[1]}>
              {(n) => (
                <div
                  inert
                  class="absolute inset-0 grid grid-cols-[minmax(0,1fr)] translate-y-3 scale-[0.94] place-items-center opacity-50"
                >
                  <Behind card={n()} />
                </div>
              )}
            </Show>
            <div
              ref={(el) => {
                front = el;
                swipe(
                  el,
                  stamps,
                  (to) => judge(VERDICTS[to]),
                  () => props.details && setDetails(true),
                );
              }}
              class="absolute inset-0 grid touch-none grid-cols-[minmax(0,1fr)] place-items-center will-change-transform select-none [-webkit-touch-callout:none]"
            >
              <Front
                kind={card()!.kind}
                prompt={card()!.prompt}
                caption={card()!.caption}
                media={original() && parent() ? [parent()!] : media()}
                focus={focus()}
                marks={marks}
                bare={bare()}
                onTake={tapTake}
                onScrub={setFocus}
                onImageTap={tapImage}
                onWhy={() => setDetails(true)}
              >
                <Show when={parent() && ids().length === 1}>
                  <button
                    type="button"
                    aria-pressed={original() ? "true" : "false"}
                    onClick={() => setOriginal((o) => !o)}
                    class={[
                      "absolute bottom-3 left-3 min-h-11 rounded-full bg-scrim px-4 text-sm text-white transition-opacity duration-(--duration-base)",
                      { "pointer-events-none opacity-0": bare() },
                    ]}
                  >
                    {original() ? "Original" : "Current"}
                  </button>
                </Show>
              </Front>
              <Stamp ref={(el) => (stamps.right = el)} class="top-16 left-6 -rotate-12">
                {props.review ? "Skip" : "Accept"}
              </Stamp>
              <Stamp ref={(el) => (stamps.left = el)} class="top-16 right-6 rotate-12">
                Dislike
              </Stamp>
              <Stamp ref={(el) => (stamps.up = el)} class="bottom-28 left-1/2 -translate-x-1/2">
                Like
              </Stamp>
            </div>
            <Show when={props.details}>
              {(render) =>
                render()({
                  get card() {
                    return card()!;
                  },
                  get media() {
                    return media()[focus()];
                  },
                  get open() {
                    return details();
                  },
                  onOpenChange: setDetails,
                  onReport: report,
                })
              }
            </Show>
          </>
        </Show>
        <div ref={flight} inert class="pointer-events-none absolute inset-0" />
      </div>
      <Show when={picked() > 0 && picked() < ids().length}>
        <p class="truncate pt-2 text-center text-xs text-muted tabular-nums">
          {desktop() ? `1–${ids().length} to pick · ` : ""}Accept discards the other{" "}
          {ids().length - picked()}
        </p>
      </Show>
      <div class={["flex shrink-0 justify-center pt-2", { hidden: !card() && !props.canUndo }]}>
        <DeckBar
          review={props.review}
          canUndo={props.canUndo}
          undo={props.onUndo}
          disabled={!card() || !!props.hold}
          menus={card() && media()[focus()] ? props.menus?.(card()!, media()[focus()]) : undefined}
          liked={!!marks[ids()[focus()]]?.liked}
          dislike={(r) => judge("dislike", r)}
          like={() => judge("like")}
          accept={() => judge("accept")}
          report={report}
        />
      </div>
      {props.children}
      <Show when={props.active}>
        <DeckKeys
          accept={() => judge("accept")}
          like={() => judge("like")}
          dislike={() => judge("dislike")}
          undo={props.onUndo}
          pick={pick}
          pickShown={() => pick(focus())}
          pickAll={pickAll}
          step={step}
          review={props.review}
          back={() => setBare(false)}
          chrome={() => setBare((b) => !b)}
          details={() => props.details && setDetails(true)}
        />
      </Show>
    </Page>
  );
}

const Stamp = (props: { ref: (el: HTMLElement) => void; class: string; children: string }) => (
  <span
    ref={props.ref}
    class={[
      "pointer-events-none absolute rounded-md border-2 border-white bg-black/40 px-3 py-1 text-lg font-medium text-white opacity-0",
      props.class,
    ]}
  >
    {props.children}
  </span>
);
