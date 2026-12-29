import type { JSX } from "@solidjs/web";
import { Ban, Check, Trash2 } from "lucide";
import { createMemo, Show } from "solid-js";

import type { StudioResponse, TasteProfile, TasteRef } from "../../api/types.gen";
import { ThumbStrip } from "../../app/strip-row";
import { useDismissAsk } from "../../queries/taste";
import { Group, Preview } from "../../ui/group";
import { DISLIKE, Icon, LIKE } from "../../ui/icon";
import { Menu, MoreButton } from "../../ui/menu";
import { Row } from "../../ui/row";
import { type Entry, learntOf } from "./leanings";
import { KIND, useRefName } from "./names";

type Add = (side: "likes" | "dislikes", ref: TasteRef) => void;
type LikeRatesData = StudioResponse<"GET /api/plugins/dream/like-rates">;

/** An entry's menu: like it, dislike it or make it a rule, whichever way Studio read it, or remove what was learnt from requests. */
function EntryMenu(props: { entry: Entry; label: string; onAdd: Add }) {
  const dismiss = useDismissAsk();
  // A theme becomes the person's own words, which last however their work is grouped later.
  const ref = () => ({
    kind: props.entry.kind === "themes" ? "words" : props.entry.kind,
    id: props.entry.id,
  });
  // Only a word or tag can be in every prompt.
  const word = () => ["words", "tags"].includes(ref().kind);
  return (
    <Menu
      label={`${props.label} Actions`}
      trigger={(p) => <MoreButton {...p} for={props.label} />}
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
        ...(props.entry.ask
          ? [
              {
                label: "Remove",
                icon: <Icon of={Trash2} />,
                divider: true,
                onSelect: () => void dismiss(props.entry.ask!),
              },
            ]
          : []),
      ]}
    />
  );
}

function List(props: {
  title: string;
  entries: Entry[];
  /** Why the entries are words rather than themes, or what of the themes fell back. */
  lost?: string;
  action?: JSX.Element;
  onAdd: Add;
}) {
  const name = useRefName();
  const action = createMemo(() => props.action);
  const label = (e: Entry) => e.name ?? name(e.kind, e.id);
  return (
    <Group title={props.title} empty={!props.entries.length && !action() && "Nothing Yet"}>
      <Show when={props.lost}>
        <Row label="Themes" hint={props.lost} />
      </Show>
      <Preview items={props.entries} empty="Nothing Yet" action={action()}>
        {(e) => (
          <Row label={label(e)} hint={[KIND[e.kind], ...e.from].join(" · ")}>
            <EntryMenu entry={e} label={label(e)} onAdd={props.onAdd} />
          </Row>
        )}
      </Preview>
    </Group>
  );
}

/** What Studio learnt for and against, each entry with where it came from and its menu. */
export function Learnt(props: {
  profile: TasteProfile;
  /** Dream's like rates, where it runs. */
  rates?: LikeRatesData;
  /** An action on all that was learnt. */
  action: JSX.Element;
  onAdd: Add;
}) {
  const learnt = createMemo(() => learntOf(props.profile, props.rates));
  return (
    <>
      <List
        title="Leans Towards"
        entries={learnt().towards}
        lost={props.profile.learnt.lost}
        action={props.action}
        onAdd={props.onAdd}
      />
      <List title="Leans Away From" entries={learnt().away} onAdd={props.onAdd} />
    </>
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
