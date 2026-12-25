import type { JSX } from "@solidjs/web";
import { Ban, Check } from "lucide";
import { createMemo, Show } from "solid-js";

import type { DreamLikeRate, StudioResponse, TasteRef, TasteTrait } from "../../api/types.gen";
import { likeRateMinimum } from "../../data/plugins/dream/queries";
import { sortedBy } from "../../lib/sort";
import { Group, Preview } from "../../ui/group";
import { DISLIKE, Icon, LIKE } from "../../ui/icon";
import { Menu, MoreButton } from "../../ui/menu";
import { Row } from "../../ui/row";
import { ThumbStrip } from "../viewer/thumb-strip";
import { KIND, useRefName } from "./names";

type Add = (side: "likes" | "dislikes", ref: TasteRef) => void;

/** A learnt value's menu: like it, dislike it or make it a rule, whichever way Studio read it. */
function RefMenu(props: { kind: string; id: string; label: string; onAdd: Add }) {
  const label = () => props.label;
  const ref = () => ({ kind: props.kind, id: props.id });
  // Only a word or tag can be in every prompt.
  const word = () => ["words", "tags"].includes(props.kind);
  return (
    <Menu
      label={`${label()} Actions`}
      trigger={(p) => <MoreButton {...p} for={label()} />}
      items={[
        {
          label: "Add to Likes",
          icon: <Icon of={LIKE} />,
          onSelect: () => props.onAdd("likes", ref()),
        },
        {
          label: "Add to Dislikes",
          icon: <Icon of={DISLIKE} />,
          onSelect: () => props.onAdd("dislikes", ref()),
        },
        ...(word()
          ? [
              {
                label: "Add to Always",
                icon: <Icon of={Check} />,
                divider: true,
                onSelect: () => props.onAdd("likes", { ...ref(), always: true }),
              },
            ]
          : []),
        {
          label: "Add to Never",
          icon: <Icon of={Ban} />,
          divider: !word(),
          onSelect: () => props.onAdd("dislikes", { ...ref(), never: true }),
        },
      ]}
    />
  );
}

/** What Taste learnt from ratings, each value with its menu. */
export function Learnt(props: {
  title: string;
  traits: TasteTrait[];
  /** An action on the whole list; the list then keeps its card while empty, as Notes does. */
  action?: JSX.Element;
  onAdd: Add;
}) {
  const name = useRefName();
  const action = createMemo(() => props.action);
  return (
    <Group title={props.title} empty={!props.traits.length && !action() && "Nothing Yet"}>
      <Preview items={props.traits} empty="Nothing Yet" action={action()}>
        {(t) => (
          <Row label={t.modelName ?? name(t.kind, t.name)} hint={KIND[t.kind]}>
            <RefMenu
              kind={t.kind}
              id={t.name}
              label={t.modelName ?? name(t.kind, t.name)}
              onAdd={props.onAdd}
            />
          </Row>
        )}
      </Preview>
    </Group>
  );
}

function Rates(props: { title: string; kind: string; rates: DreamLikeRate[] }) {
  const name = useRefName();
  // A–Z by the names shown, not the IDs behind them.
  const sorted = createMemo(() => {
    const kind = props.kind;
    const label = (r: DreamLikeRate) => r.modelName ?? name(kind, r.name);
    return sortedBy(props.rates, label);
  });
  return (
    <Show when={props.rates.length}>
      <Group title={props.title}>
        <Preview items={sorted()}>
          {(r) => (
            <Row label={r.modelName ?? name(props.kind, r.name)}>
              <span class="text-sm text-muted tabular-nums">
                {r.strength ? `Best at ${r.strength} · ` : ""}
                {r.decided >= likeRateMinimum
                  ? `${Math.round((100 * r.liked) / r.decided)}% of ${r.decided}`
                  : "Too few verdicts"}
              </span>
            </Row>
          )}
        </Preview>
      </Group>
    </Show>
  );
}

/** The most repeated of the latest likes or results, shown once they come to look alike. */
const Alike = (props: { label: string; ids: number[] }) => (
  <Show when={props.ids.length}>
    <Row stack label={props.label}>
      <ThumbStrip ids={props.ids} size="sm" />
    </Row>
  </Show>
);

type LikeRatesData = StudioResponse<"GET /api/plugins/dream/like-rates">;

/** How often Dream's liked and discarded results with each LoRA, model and tag were liked. */
export function DreamRates(props: { rates: LikeRatesData }) {
  return (
    <>
      <Rates title="Dream LoRAs" kind="loras" rates={props.rates.loras ?? []} />
      <Rates title="Dream Models" kind="models" rates={props.rates.profiles ?? []} />
      <Rates title="Dream Tags" kind="tags" rates={props.rates.tags ?? []} />
    </>
  );
}

/** Whether recent likes and results look alike. */
export function Variety(props: { alike: LikeRatesData["alike"] }) {
  return (
    <Show when={props.alike.likes?.length || props.alike.results?.length}>
      <Group title="Variety">
        <Alike label="Recent Likes Look Alike" ids={props.alike.likes ?? []} />
        <Alike label="Recent Results Look Alike" ids={props.alike.results ?? []} />
      </Group>
    </Show>
  );
}
