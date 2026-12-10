import type { JSX } from "@solidjs/web";
import { Undo2 } from "lucide";
import { createSignal, flush, Loading, Show } from "solid-js";
import type { StoreMedia } from "studio-web/types";

import { useReviewJudge, type ReviewAction } from "../../queries/dream";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { openReport } from "../viewer/report";
import { DeckBar } from "./deck-bar";
import { DeckKeys } from "./deck-keys";
import { Front } from "./deck-stage";
import { flyOut, swipe } from "./swipe";

/**
 * Gallery Review: the gallery's unrated, unreviewed results dealt through the deck. Like and
 * Dislike rate an item as the gallery does; Skip leaves it unrated, marked reviewed.
 */
export function ReviewDeck(props: { items: StoreMedia[]; empty: JSX.Element; onLow?: () => void }) {
  const judge = useReviewJudge();
  const [done, setDone] = createSignal<{ id: number; action: ReviewAction }[]>([]);
  const left = () => props.items.filter((m) => !done().some((d) => d.id === m.id));
  const top = () => left()[0];
  let front: HTMLDivElement | undefined,
    leaving = false;
  const stamps = {} as { accept: HTMLElement; dislike: HTMLElement };
  const act = async (action: ReviewAction) => {
    const m = top();
    if (!m || leaving) return;
    leaving = true;
    if (front) await flyOut(front, action === "dislike" ? -1 : 1);
    judge.mutate({ id: m.id, action });
    setDone((d) => [...d, { id: m.id, action }]);
    flush();
    if (left().length < 6) props.onLow?.();
    for (const el of [front, stamps.accept, stamps.dislike]) {
      el?.getAnimations().forEach((a) => a.cancel());
      el?.style.removeProperty("transform");
      el?.style.removeProperty("opacity");
    }
    leaving = false;
  };
  const undo = () => {
    const last = done().at(-1);
    if (!last) return;
    judge.mutate({ ...last, undo: true });
    setDone((d) => d.slice(0, -1));
  };
  const report = () => top() && openReport(top()!);
  return (
    <div class="mx-auto flex min-h-0 w-full max-w-5xl flex-1 flex-col px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:px-6">
      <div class="relative min-h-0 flex-1" style={{ "container-type": "size" }}>
        <Show when={top()} keyed fallback={props.empty}>
          {(m) => (
            <div
              ref={(el) => {
                front = el;
                swipe(el, stamps, (dir) => void act(dir > 0 ? "skip" : "dislike"));
              }}
              class="absolute inset-0 grid touch-none place-items-center"
            >
              <Loading fallback={null}>
                <Front
                  kind={m.kind}
                  prompt={m.prompt}
                  caption={m.model}
                  media={[m]}
                  focus={0}
                  marks={{}}
                  bare={false}
                  onTake={() => {}}
                  onScrub={() => {}}
                  onImageTap={() => {}}
                  onWhy={() => {}}
                />
              </Loading>
            </div>
          )}
        </Show>
      </div>
      <div class="flex shrink-0 items-center justify-center gap-2 pt-3">
        <Button variant="ghost" label="Undo" isDisabled={!done().length} onClick={undo}>
          <Icon of={Undo2} />
        </Button>
        <DeckBar
          review
          disabled={!top()}
          liked={false}
          dislike={() => void act("dislike")}
          like={() => void act("like")}
          accept={() => void act("skip")}
          report={report}
        />
      </div>
      <DeckKeys
        accept={() => void act("skip")}
        like={() => void act("like")}
        dislike={() => void act("dislike")}
        undo={undo}
        pick={() => {}}
        chrome={() => {}}
        details={() => {}}
      />
    </div>
  );
}
