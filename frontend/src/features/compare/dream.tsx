import { useNavigate, useParams } from "@solidjs/router";
import { ArrowLeft } from "lucide";
import { createEffect, Errored, Loading, Show } from "solid-js";

import type { DreamCard, DreamFeedbackInput } from "../../api/types.gen";
import { undoable } from "../../lib/undo";
import { useJudge, useWaitingComparisons } from "../../queries/compare";
import { Button } from "../../ui/button";
import { Empty, LoadingState } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Screen } from "../../ui/screen";
import { ComparisonDeck } from "../dream/comparison-deck";
import { noop } from "../gallery/actions";

/** A Dream comparison waiting for a verdict, at /compare/dream/:id; judged ones move on. */
export default function DreamComparison() {
  const params = useParams();
  const navigate = useNavigate();
  const waiting = useWaitingComparisons(() => true);
  const judge = useJudge();
  const toList = () => navigate("/dream/comparisons", { replace: true });
  const card = () => waiting.data?.find((c) => c.id === Number(params.id));
  // A judged or vanished comparison moves on to the next waiting one.
  createEffect(
    () => (waiting.isSuccess && !card() ? (waiting.data?.[0]?.id ?? 0) : undefined),
    (next) => {
      if (next === undefined) return;
      if (next) navigate(`/compare/dream/${next}`, { replace: true });
      else toList();
    },
  );
  const send = (c: DreamCard, body: DreamFeedbackInput, done: string) => {
    const next = waiting.data?.find((o) => o.id !== c.id);
    void judge
      .verdict(c.id, body)
      .then(
        () =>
          undoable(
            done,
            () => void judge.undo(c.id).then(() => navigate(`/compare/dream/${c.id}`), noop),
          ),
        noop,
      );
    if (next) navigate(`/compare/dream/${next.id}`, { replace: true });
    else toList();
  };
  return (
    <Screen label="Comparison" routed onClose={toList}>
      <Errored fallback={<Empty>Couldn't load the comparison.</Empty>}>
        <Loading fallback={<LoadingState label="Loading Comparison" />}>
          <Show when={card()} keyed>
            {(c) => <Judging card={c} back={toList} send={(b, d) => send(c, b, d)} />}
          </Show>
        </Loading>
      </Errored>
    </Screen>
  );
}

/** The comparison's question over its results, judged one at a time as Dream's deck is. */
function Judging(props: {
  card: DreamCard;
  back: () => void;
  send: (body: DreamFeedbackInput, done: string) => void;
}) {
  return (
    <>
      <header class="flex shrink-0 items-center gap-2 px-2 py-2 md:px-4">
        <Button variant="ghost" label="Back" onClick={() => props.back()}>
          <Icon of={ArrowLeft} />
        </Button>
        <div class="min-w-0 flex-1">
          <h1 class="truncate text-base font-medium">
            {props.card.question || "Which Is Better?"}
          </h1>
          <p class="truncate text-xs text-muted">From Dream</p>
        </div>
      </header>
      <ComparisonDeck card={props.card} send={props.send} />
    </>
  );
}
