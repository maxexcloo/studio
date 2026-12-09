import { createEffect, createSignal, createStore, flush, Loading, Show } from "solid-js";

import { burst, doubleTapper } from "../../lib/taps";
import { desktop } from "../../lib/viewport";
import {
  prefetchCards,
  takeIds,
  useCardMedia,
  useCards,
  useDreamState,
  useParent,
  useUndoVerdict,
  useVerdict,
} from "../../queries/dream";
import { useProjects } from "../../queries/dream-projects";
import { page } from "../shell/pages";
import { openReport } from "../viewer/report";
import { AskSheet } from "./ask";
import { captionOf } from "./card";
import { DeckBar } from "./deck-bar";
import { DeckEmpty } from "./deck-empty";
import { DeckHead } from "./deck-head";
import { DeckKeys } from "./deck-keys";
import { Behind, Front } from "./deck-stage";
import { Details } from "./details";
import { lastJudged, popJudged, prefs, pushJudged } from "./state";
import { flyOut, swipe } from "./swipe";
import { feedback, type Mark, type Reason, type Verdict } from "./verdict";

const STATUS: Record<string, string> = {
  exploring: "Exploring",
  learning: "Making something",
  offline: "Waiting for models",
  quota_reached: "Limit reached",
  waiting: "Waiting for the queue",
};

/** The deck: judge the top card with Dislike, Like or Accept; on a set, pick the takes to keep. */
export function Deck() {
  const state = useDreamState();
  const cards = useCards(() => prefs.kind);
  const projects = useProjects();
  const verdict = useVerdict();
  const undo = useUndoVerdict();
  // Handlers and the media query read the settled deck; JSX reads `cards.data` and waits for it.
  const card = () => (cards.isSuccess ? cards.data[0] : undefined);
  const [focus, setFocus] = createSignal(0);
  const [marks, setMarks] = createStore<Record<number, Mark>>({});
  const [bare, setBare] = createSignal(false);
  const [details, setDetails] = createSignal(false);
  const ids = () => {
    const c = card();
    return c ? takeIds(c) : [];
  };
  const media = useCardMedia(ids);
  const [original, setOriginal] = createSignal(false);
  const parentQuery = useParent(() => (media.isSuccess ? media.data[0]?.parentId : undefined));
  const parent = () => (parentQuery.isSuccess ? parentQuery.data : undefined);
  createEffect(() => cards.data.slice(1, 7), prefetchCards);
  const status = () =>
    !state.data.settings.enabled
      ? "Off"
      : state.data.paused
        ? "Paused"
        : (STATUS[state.data.status] ?? STATUS.waiting);
  const projectOf = (id?: number) => projects.data.find((p) => p.id === id);
  const project = (id?: number) => projectOf(id)?.name;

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
    const body = feedback(ids(), action, focus(), marks, reason);
    if (front) await flyOut(front, action === "dislike" ? -1 : 1);
    verdict.mutate({ card: c, verdict: body });
    pushJudged(c);
    reset();
    flush();
    front?.getAnimations().forEach((a) => a.cancel());
    for (const el of [front, back, stamps.accept, stamps.dislike])
      el?.style.removeProperty("transform");
    for (const el of [front, stamps.accept, stamps.dislike]) el?.style.removeProperty("opacity");
    leaving = false;
  };
  const undoLast = () => {
    const c = lastJudged(prefs.kind);
    if (!c) return;
    popJudged(prefs.kind);
    undo.mutate(c);
    reset();
  };
  const report = () => {
    const m = media.data?.[focus()];
    if (m) openReport(m);
  };

  return (
    <div class="mx-auto flex min-h-0 w-full max-w-5xl flex-1 flex-col px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:px-6">
      <DeckHead onUndo={undoLast} onKind={reset} />
      <div class="relative min-h-0 flex-1" style={{ "container-type": "size" }}>
        <Show when={cards.data[0]} fallback={<DeckEmpty />}>
          {(c) => (
            <>
              <Show when={cards.data[1]}>
                {(n) => (
                  <div
                    ref={back}
                    inert
                    class="absolute inset-0 grid translate-y-3 scale-[0.94] place-items-center opacity-50"
                  >
                    <Loading fallback={null}>
                      <Behind card={n()} />
                    </Loading>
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
                    (up) => (up ? setDetails(true) : setBare((b) => !b)),
                  );
                }}
                class="absolute inset-0 grid touch-none place-items-center"
              >
                <Loading fallback={<div class="size-full animate-pulse rounded-lg bg-surface" />}>
                  <Front
                    kind={c().kind}
                    prompt={c().prompt}
                    caption={captionOf(c(), project(c().projectId))}
                    media={original() && parent() ? [parent()!] : media.data}
                    focus={focus()}
                    marks={marks}
                    bare={bare()}
                    onTake={tapTake}
                    onScrub={setFocus}
                    onImageTap={tapImage}
                    onWhy={() => setDetails(true)}
                  />
                </Loading>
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
                <Stamp ref={(el) => (stamps.accept = el)} class="left-6 -rotate-12">
                  Accept
                </Stamp>
                <Stamp ref={(el) => (stamps.dislike = el)} class="right-6 rotate-12">
                  Dislike
                </Stamp>
              </div>
              <Loading fallback={null}>
                <Details
                  open={details()}
                  onOpenChange={setDetails}
                  card={c()}
                  media={media.data[focus()]}
                  project={projectOf(c().projectId)}
                  onReport={report}
                />
              </Loading>
            </>
          )}
        </Show>
      </div>
      <p class="truncate pt-2 text-center text-xs text-muted tabular-nums">
        <Show
          when={picked() > 0 && picked() < ids().length}
          fallback={`${status()} · ${state.data.image.used}/${state.data.image.limit} images · ${state.data.video.used}/${state.data.video.limit} videos today`}
        >
          {desktop() ? `1–${ids().length} to pick · ` : ""}Accept discards the other{" "}
          {ids().length - picked()}
        </Show>
      </p>
      <div class="flex shrink-0 justify-center pt-2">
        <DeckBar
          disabled={!card()}
          liked={!!marks[ids()[focus()]]?.liked}
          dislike={(r) => void judge("dislike", r)}
          like={() => void judge("like")}
          accept={() => void judge("accept")}
          report={report}
        />
      </div>
      <AskSheet />
      <Show when={page() === "dream"}>
        <DeckKeys
          accept={() => void judge("accept")}
          like={() => void judge("like")}
          dislike={() => void judge("dislike")}
          undo={undoLast}
          pick={pick}
          chrome={() => setBare((b) => !b)}
          details={() => setDetails(true)}
        />
      </Show>
    </div>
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
