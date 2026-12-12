import { useNavigate, useParams } from "@solidjs/router";
import { ArrowLeft, ChevronDown } from "lucide";
import { createEffect, createMemo, createSignal, Errored, Loading, Show } from "solid-js";
import { toast } from "solid-sonner";

import type { DreamCard, DreamFeedbackInput } from "../../api/types.gen";
import { useShortcuts } from "../../lib/shortcuts";
import { desktop } from "../../lib/viewport";
import { dreamComparison, useJudge, useWaitingComparisons } from "../../queries/compare";
import { modelName, useModels } from "../../queries/models";
import { Button } from "../../ui/button";
import { Empty, LoadingState } from "../../ui/empty";
import { LIKE, Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { Screen } from "../../ui/screen";
import { Segmented } from "../../ui/segmented";
import { noop } from "../gallery/actions";
import { choose } from "../gallery/state";
import { LAYOUTS, type Layout } from "./compare";
import { type Side, sidesOf } from "./sides";
import { Stage } from "./stage";

const NEITHER = [
  { label: "Neither", reason: undefined },
  { label: "Too Similar", reason: "similar" },
  { label: "Glitch", reason: "glitch" },
];

/** A Dream comparison waiting for a verdict, at /compare/dream/:id; judged ones move on. */
export default function DreamComparison() {
  const params = useParams();
  const navigate = useNavigate();
  const waiting = useWaitingComparisons(() => true);
  const judge = useJudge();
  const toList = () => {
    choose("image", { view: "comparisons" });
    navigate("/images", { replace: true });
  };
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
    void judge.verdict(c.id, body).then(
      () =>
        toast(done, {
          action: {
            label: "Undo",
            onClick: () =>
              void judge.undo(c.id).then(() => navigate(`/compare/dream/${c.id}`), noop),
          },
        }),
      noop,
    );
    if (next) navigate(`/compare/dream/${next.id}`, { replace: true });
    else toList();
  };
  return (
    <Screen label="Comparison" onClose={toList}>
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

/** Pick keeps a side as the winner, Like keeps and likes it, Tie keeps every side, Neither passes them all. */
function Judging(props: {
  card: DreamCard;
  back: () => void;
  send: (body: DreamFeedbackInput, done: string) => void;
}) {
  const models = useModels();
  const sides = createMemo(() =>
    sidesOf(dreamComparison(props.card), (id) =>
      modelName(models.isSuccess ? models.data : undefined, id),
    ),
  );
  const [layout, setLayout] = createSignal<Layout>("sides");
  const [active, setActive] = createSignal(0);
  const pick = (s: Side) =>
    s.media && props.send({ action: "winner", winnerId: s.media.id }, `Picked ${s.label}`);
  const like = () => {
    const s = sides()[active()];
    if (!s?.media) return;
    props.send(
      {
        action: "members",
        members: Object.fromEntries(
          sides().flatMap((o) =>
            o.media ? [[o.media.id, o.media.id === s.media!.id ? "like" : "pass"]] : [],
          ),
        ),
      },
      `Liked ${s.label}`,
    );
  };
  useShortcuts("Compare", [
    ...Array.from({ length: 9 }, (_, i) => ({
      keys: String(i + 1),
      label: i ? `Pick Side ${i + 1}` : "Pick Side 1 (1–9)",
      run: () => {
        const s = sides()[i];
        if (s) pick(s);
      },
    })),
    { keys: "t", label: "Tie", run: () => props.send({ action: "tie" }, "Tie") },
  ]);
  const verdicts = (
    <>
      <Menu
        label="Neither"
        placement="bottom-end"
        items={NEITHER.map((n) => ({
          label: n.label,
          onSelect: () =>
            props.send({ action: "neither", ...(n.reason && { reason: n.reason }) }, n.label),
        }))}
        trigger={(p) => (
          <Button {...p} variant="secondary" size="sm">
            Neither
            <Icon of={ChevronDown} class="size-3.5" />
          </Button>
        )}
      />
      <Button size="sm" variant="secondary" onClick={() => props.send({ action: "tie" }, "Tie")}>
        Tie
      </Button>
      <Button variant="ghost" label="Like" disabled={!sides()[active()]?.media} onClick={like}>
        <Icon of={LIKE} />
      </Button>
    </>
  );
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
          <p class="truncate text-xs text-muted">From Dream · {props.card.prompt}</p>
        </div>
        <Show when={desktop()}>
          <Segmented<Layout>
            label="Layout"
            value={layout()}
            onChange={setLayout}
            options={LAYOUTS}
          />
        </Show>
        {verdicts}
      </header>
      <Show when={!desktop()}>
        <div class="px-2 pb-2">
          <Segmented<Layout>
            label="Layout"
            class="w-full"
            value={layout()}
            onChange={setLayout}
            options={LAYOUTS}
          />
        </div>
      </Show>
      <Stage
        sides={sides()}
        layout={layout()}
        onSelect={(s) => setActive(sides().indexOf(s))}
        onPick={pick}
      />
    </>
  );
}
