import type { JSX } from "@solidjs/web";
import {
  createEffect,
  createSignal,
  createStore,
  flush,
  Show,
  type ComponentProps,
} from "solid-js";
import type { StoreMedia } from "studio-web/types";

import { burst, doubleTapper } from "../../lib/taps";
import { desktop } from "../../lib/viewport";
import { markViewed } from "../../queries/dream";
import { Page } from "../../ui/page";
import { openReport } from "../viewer/report";
import { DeckBar } from "./deck-bar";
import { DeckKeys } from "./deck-keys";
import { Behind, Front } from "./deck-stage";
import { flyOut, swipe } from "./swipe";
import type { Mark, Reason, Verdict } from "./verdict";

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

/** The shown result's menus for the bar. */
export type DeckMenus = (
  card: DeckCard,
  media: StoreMedia,
) => ComponentProps<typeof DeckBar>["menus"];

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
 * The deck shared by Dream and gallery Review: judge the top card with Hide, Star or Accept; on a
 * set, pick the takes to keep. The caller turns each verdict into its own change.
 */
export function Deck(props: {
  cards: DeckCard[];
  empty: JSX.Element;
  /** Whether the deck's page is showing, which its keys wait for. */
  active: boolean;
  canUndo: boolean;
  onUndo: () => void;
  onJudge: (card: DeckCard, verdict: Verdict, judged: Judged) => void;
  /** Review: Skip in place of Accept, and no reasons for Hide. */
  review?: boolean;
  details?: DeckDetails;
  menus?: DeckMenus;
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

  let front: HTMLDivElement | undefined,
    back: HTMLDivElement | undefined,
    leaving = false;
  const stamps = {} as { accept: HTMLElement; dislike: HTMLElement };
  const reset = () => {
    setMarks((m) => {
      for (const id of Object.keys(m)) delete m[Number(id)];
    });
    setFocus(0);
    setBare(false);
    setOriginal(false);
  };
  const judge = async (action: Verdict, reason?: Reason) => {
    const c = card();
    if (!c || leaving) return;
    leaving = true;
    const judged = {
      focus: focus(),
      marks: Object.fromEntries(ids().map((id) => [id, { ...marks[id] }])),
      reason,
    };
    if (front) await flyOut(front, action === "dislike" ? -1 : 1);
    props.onJudge(c, action, judged);
    reset();
    flush();
    front?.getAnimations().forEach((a) => a.cancel());
    for (const el of [front, back, stamps.accept, stamps.dislike])
      el?.style.removeProperty("transform");
    for (const el of [front, stamps.accept, stamps.dislike]) el?.style.removeProperty("opacity");
    leaving = false;
  };
  createEffect(() => card()?.id, reset);
  createEffect(
    () => props.active && media()[focus()],
    (m) => {
      if (m) markViewed(m);
    },
  );
  const report = () => {
    const m = media()[focus()];
    if (m) openReport(m);
  };

  return (
    <Page class="flex min-h-0 max-w-5xl flex-1 flex-col pb-(--safe-bottom)">
      <div class="relative flex min-h-0 flex-1 flex-col" style={{ "container-type": "size" }}>
        <Show when={card()} fallback={props.empty}>
          {(c) => (
            <>
              <Show when={props.cards[1]}>
                {(n) => (
                  <div
                    ref={back}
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
                    (dir) => void judge(dir > 0 ? "accept" : "dislike"),
                    (up) => (up ? props.details && setDetails(true) : setBare((b) => !b)),
                  );
                }}
                class="absolute inset-0 grid touch-none grid-cols-[minmax(0,1fr)] place-items-center"
              >
                <Front
                  kind={c().kind}
                  prompt={c().prompt}
                  caption={c().caption}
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
                        "absolute bottom-3 left-3 min-h-11 rounded-full bg-black/60 px-4 text-sm text-white transition-opacity duration-(--duration-base)",
                        { "pointer-events-none opacity-0": bare() },
                      ]}
                    >
                      {original() ? "Original" : "Current"}
                    </button>
                  </Show>
                </Front>
                <Stamp ref={(el) => (stamps.accept = el)} class="left-6 -rotate-12">
                  Accept
                </Stamp>
                <Stamp ref={(el) => (stamps.dislike = el)} class="right-6 rotate-12">
                  Hide
                </Stamp>
              </div>
              <Show when={props.details}>
                {(render) =>
                  render()({
                    get card() {
                      return c();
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
          )}
        </Show>
      </div>
      <Show when={picked() > 0 && picked() < ids().length}>
        <p class="truncate pt-2 text-center text-xs text-muted tabular-nums">
          {desktop() ? `1–${ids().length} to pick · ` : ""}Accept discards the other{" "}
          {ids().length - picked()}
        </p>
      </Show>
      <div class="flex shrink-0 justify-center pt-2">
        <DeckBar
          review={props.review}
          menus={card() && media()[focus()] ? props.menus?.(card()!, media()[focus()]) : undefined}
          canUndo={props.canUndo}
          undo={props.onUndo}
          disabled={!card()}
          liked={!!marks[ids()[focus()]]?.liked}
          dislike={(r) => void judge("dislike", r)}
          like={() => void judge("like")}
          accept={() => void judge("accept")}
          report={report}
        />
      </div>
      {props.children}
      <Show when={props.active}>
        <DeckKeys
          accept={() => void judge("accept")}
          like={() => void judge("like")}
          dislike={() => void judge("dislike")}
          undo={props.onUndo}
          pick={pick}
          pickAll={pickAll}
          review={props.review}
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
      "pointer-events-none absolute top-16 rounded-md border-2 border-white bg-black/40 px-3 py-1 text-lg font-medium text-white opacity-0",
      props.class,
    ]}
  >
    {props.children}
  </span>
);
