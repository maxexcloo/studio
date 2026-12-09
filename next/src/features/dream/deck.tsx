import { CheckCheck, EyeOff, Pause, Play, Star, Undo2 } from "lucide";
import { createEffect, createSignal, createStore, flush, Loading, Show } from "solid-js";
import type { DreamCard } from "studio-web/types";

import type { Media } from "../../api/media";
import { burst, doubleTapper } from "../../lib/taps";
import { desktop } from "../../lib/viewport";
import {
  prefetchCards,
  takeIds,
  useCardMedia,
  useCards,
  useDreamCount,
  useDreamState,
  usePause,
  useProjects,
  useUndoVerdict,
  useVerdict,
} from "../../queries/dream";
import { ActionBar, ActionButton } from "../../ui/action-bar";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Segmented } from "../../ui/segmented";
import { page } from "../shell/pages";
import { openReport } from "../viewer/report";
import { CardFace, type Mark } from "./card";
import { DeckEmpty } from "./deck-empty";
import { DeckKeys } from "./deck-keys";
import { Details } from "./details";
import { lastJudged, popJudged, prefs, pushJudged, savePrefs } from "./state";
import { flyOut, swipe } from "./swipe";

const STATUS: Record<string, string> = { exploring: "Exploring", paused: "Paused", off: "Off" };
const fit = (m?: Media) => (m ? m.width / m.height : 3 / 4);

/** The deck: judge the top card's takes with Star and Hide, then Accept moves on. */
export function Deck() {
  const state = useDreamState();
  const count = useDreamCount();
  const cards = useCards(() => prefs.kind);
  const projects = useProjects();
  const verdict = useVerdict();
  const undo = useUndoVerdict();
  const pause = usePause();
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
  createEffect(() => cards.data.slice(1, 7), prefetchCards);

  const targets = () => {
    const picked = ids().filter((id) => marks[id]?.selected);
    return picked.length ? picked : ids().slice(focus(), focus() + 1);
  };
  const toggle = (key: "star" | "hide") => {
    const picked = targets(),
      on = !picked.every((id) => marks[id]?.[key]);
    setMarks((m) =>
      picked.forEach((id) => {
        m[id] = {
          ...m[id],
          [key]: on,
          ...(on ? { [key === "star" ? "hide" : "star"]: false } : {}),
        };
      }),
    );
  };
  const pick = (i: number) => {
    const id = ids()[i];
    if (id === undefined) return;
    setFocus(i);
    setMarks((m) => {
      m[id] = { ...m[id], selected: !m[id]?.selected };
    });
  };
  const all = () => {
    const on = !ids().every((id) => marks[id]?.selected);
    setMarks((m) =>
      ids().forEach((id) => {
        m[id] = { ...m[id], selected: on };
      }),
    );
  };
  const isDoubleTake = doubleTapper();
  const tapTake = (i: number) => (isDoubleTake(i) ? (pick(i), all()) : pick(i));
  const isDoubleImage = doubleTapper();
  const tapImage = (e: MouseEvent) => {
    setBare((b) => !b);
    if (!isDoubleImage()) return;
    const id = ids()[focus()],
      on = !marks[id]?.star;
    setMarks((m) => {
      m[id] = { ...m[id], star: on, hide: false };
    });
    burst(e.clientX, e.clientY, on);
  };

  const tally = () => {
    const star = ids().filter((id) => marks[id]?.star).length,
      hide = ids().filter((id) => marks[id]?.hide).length;
    return { star, hide, read: ids().length - star - hide };
  };
  const outcome = () => {
    const t = tally();
    return [t.star && `Star ${t.star}`, t.hide && `Hide ${t.hide}`, t.read && `Read ${t.read}`]
      .filter(Boolean)
      .join(" · ");
  };

  let front: HTMLDivElement | undefined,
    back: HTMLDivElement | undefined,
    leaving = false;
  const stamps = {} as { accept: HTMLElement; hide: HTMLElement };
  const reset = () => {
    setMarks((m) => {
      for (const id of Object.keys(m)) delete m[Number(id)];
    });
    setFocus(0);
    setBare(false);
  };
  const judge = async (action: "accept" | "hide") => {
    const c = card();
    if (!c || leaving) return;
    leaving = true;
    const members = Object.fromEntries(
      takeIds(c).map((id) => [
        id,
        action === "hide" || marks[id]?.hide ? "dislike" : marks[id]?.star ? "like" : "read",
      ]),
    );
    if (front) await flyOut(front, action === "accept" ? 1 : -1);
    verdict.mutate({ card: c, verdict: { action, members } });
    pushJudged(c);
    reset();
    flush();
    front?.getAnimations().forEach((a) => a.cancel());
    for (const el of [front, back, stamps.accept, stamps.hide])
      el?.style.removeProperty("transform");
    for (const el of [front, stamps.accept, stamps.hide]) el?.style.removeProperty("opacity");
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
      <div class="flex h-12 shrink-0 items-center gap-1">
        <Segmented
          label="Kind"
          value={prefs.kind}
          onChange={(kind) => {
            reset();
            savePrefs({ kind });
          }}
          options={[
            {
              value: "image",
              label: (
                <>
                  Images{" "}
                  <span class="text-xs text-muted tabular-nums">{count.data.image.ready}</span>
                </>
              ),
            },
            {
              value: "video",
              label: (
                <>
                  Videos{" "}
                  <span class="text-xs text-muted tabular-nums">{count.data.video.ready}</span>
                </>
              ),
            },
          ]}
        />
        <span class="flex-1" />
        <Button
          variant="ghost"
          label="Undo"
          isDisabled={!lastJudged(prefs.kind)}
          onClick={undoLast}
        >
          <Icon of={Undo2} />
        </Button>
        <Button
          variant="ghost"
          label={state.data.paused ? "Resume Dream" : "Pause Dream"}
          onClick={() => pause.mutate(!state.data.paused)}
        >
          <Icon of={state.data.paused ? Play : Pause} />
        </Button>
      </div>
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
                  swipe(el, stamps, (dir) => void judge(dir > 0 ? "accept" : "hide"));
                }}
                class="absolute inset-0 grid touch-pan-y place-items-center"
              >
                <Loading fallback={<div class="size-full animate-pulse rounded-lg bg-surface" />}>
                  <Front
                    card={c()}
                    media={media.data}
                    focus={focus()}
                    marks={marks}
                    bare={bare()}
                    project={projects.data.find((p) => p.id === c().projectId)?.name}
                    onTake={tapTake}
                    onScrub={setFocus}
                    onImageTap={tapImage}
                    onWhy={() => setDetails(true)}
                  />
                </Loading>
                <span
                  ref={(el) => (stamps.accept = el)}
                  class="pointer-events-none absolute top-16 left-6 -rotate-12 rounded-md border-2 border-white bg-black/40 px-3 py-1 text-lg font-medium text-white opacity-0"
                >
                  Accept
                </span>
                <span
                  ref={(el) => (stamps.hide = el)}
                  class="pointer-events-none absolute top-16 right-6 rotate-12 rounded-md border-2 border-white bg-black/40 px-3 py-1 text-lg font-medium text-white opacity-0"
                >
                  Hide All
                </span>
              </div>
              <Loading fallback={null}>
                <Details
                  open={details()}
                  onOpenChange={setDetails}
                  card={c()}
                  media={media.data[focus()]}
                  project={projects.data.find((p) => p.id === c().projectId)?.name}
                  onReport={report}
                />
              </Loading>
            </>
          )}
        </Show>
      </div>
      <p class="truncate pt-2 text-center text-xs text-muted tabular-nums">
        <Show
          when={card() && tally().read < ids().length && tally().read > 0}
          fallback={`${STATUS[state.data.status] ?? state.data.status} · ${state.data.image.used}/${state.data.image.limit} images · ${state.data.video.used}/${state.data.video.limit} videos today`}
        >
          {desktop() && ids().length > 1 ? `1–${ids().length} to pick · ` : ""}Accept discards the
          other {tally().read}
        </Show>
      </p>
      <div class="flex shrink-0 justify-center pt-2">
        <ActionBar>
          <ActionButton
            label="Star"
            isDisabled={!card()}
            on={targets().length > 0 && targets().every((id) => marks[id]?.star)}
            onClick={() => toggle("star")}
          >
            <Icon
              of={Star}
              class={{
                "fill-star text-star":
                  targets().length > 0 && targets().every((id) => marks[id]?.star),
              }}
            />
          </ActionButton>
          <ActionButton
            label="Hide"
            isDisabled={!card()}
            on={targets().length > 0 && targets().every((id) => marks[id]?.hide)}
            onClick={() => toggle("hide")}
            onContextMenu={(e: MouseEvent) => {
              e.preventDefault();
              report();
            }}
          >
            <Icon of={EyeOff} />
          </ActionButton>
          <ActionButton
            label={card() ? `Accept · ${outcome()}` : "Accept"}
            isDisabled={!card()}
            class="bg-white! text-black! hover:bg-white/90!"
            onClick={() => void judge("accept")}
          >
            <Icon of={CheckCheck} />
          </ActionButton>
        </ActionBar>
      </div>
      <Show when={page() === "dream"}>
        <DeckKeys
          accept={() => void judge("accept")}
          star={() => toggle("star")}
          hide={() => toggle("hide")}
          undo={undoLast}
          pick={pick}
          all={all}
          chrome={() => setBare((b) => !b)}
          details={() => setDetails(true)}
        />
      </Show>
    </div>
  );
}

/** The top card, sized to its shown take so nothing letterboxes; a video card follows each take's own shape. */
function Front(props: {
  card: DreamCard;
  media: Media[];
  focus: number;
  marks: Record<number, Mark>;
  bare: boolean;
  project?: string;
  onTake: (i: number) => void;
  onScrub: (i: number) => void;
  onImageTap: (e: MouseEvent) => void;
  onWhy: () => void;
}) {
  const ratio = () =>
    fit(
      props.card.kind === "video"
        ? props.media[Math.min(props.focus, props.media.length - 1)]
        : props.media[0],
    );
  return (
    <div
      class="max-h-full"
      style={{ width: `min(100cqw, 100cqh * ${ratio()})`, "aspect-ratio": String(ratio()) }}
    >
      <CardFace
        front
        card={props.card}
        media={props.media}
        focus={props.focus}
        marks={props.marks}
        bare={props.bare}
        project={props.project}
        onTake={props.onTake}
        onScrub={props.onScrub}
        onImageTap={props.onImageTap}
        onWhy={props.onWhy}
      />
    </div>
  );
}

function Behind(props: { card: DreamCard }) {
  const media = useCardMedia(() => takeIds(props.card));
  return (
    <div
      class="max-h-full"
      style={{
        width: `min(100cqw, 100cqh * ${fit(media.data[0])})`,
        "aspect-ratio": String(fit(media.data[0])),
      }}
    >
      <CardFace card={props.card} media={media.data.slice(0, 1)} bare />
    </div>
  );
}
