import type { JSX } from "@solidjs/web";
import { For } from "solid-js";

import { elapsed } from "../../lib/format";
import { collate } from "../../lib/sort";
import { ready } from "../../queries/client";
import { type MediaModel, offered, useModelName, useModelTimes } from "../../queries/models";
import { GroupedPicker } from "../../ui/grouped-picker";
import { familyOrder } from "../../ui/menu-items";
import { Choice } from "../../ui/picker-chip";
import { NotReviewed } from "../library/review";
import { modelLabel, stateOf } from "./profile";

export const Dot = (props: { state: string }) => (
  <span class={["size-2 shrink-0 rounded-full", stateOf(props.state).dot]} />
);

/**
 * Models to pick from, as every model picker lists them: a search, families A–Z then Other and Cloud,
 * a ready dot and abilities.
 */
export function ModelList(props: {
  list: MediaModel[];
  current?: string;
  /** Several chosen at once, where the list toggles. */
  chosen?: string[];
  onPick: (p: MediaModel) => void;
  /** What sits beside the search. */
  beside?: JSX.Element;
}) {
  const modelName = useModelName(),
    times = useModelTimes();
  const name = (p: MediaModel, all: MediaModel[]) =>
    modelLabel({ ...p, name: p.name || modelName(p.id) }, all);
  // A model no administrator has reviewed lists only while it is the one chosen.
  const shown = () => offered(props.list, props.current, ...(props.chosen ?? []));
  const groups = (q: string) => {
    const all = shown();
    const find = q.trim().toLowerCase();
    const out = new Map<string, MediaModel[]>();
    for (const p of all)
      if (`${p.name} ${p.family}`.toLowerCase().includes(find))
        out.set(p.family, [...(out.get(p.family) ?? []), p]);
    return [...out]
      .sort(([a], [b]) => familyOrder(a, b))
      .map(([f, items]) => [f, items.sort((a, b) => collate(name(a, all), name(b, all)))] as const);
  };
  /** How long it usually takes here; what it can do shows as the controls it brings. */
  const details = (p: MediaModel) => {
    const ms = ready(times)?.[p.id];
    return ms ? `Usually ${elapsed(ms)}` : "";
  };
  const status = (p: MediaModel) =>
    // The dot shows readiness; only a state that blocks a run is named.
    stateOf(p.state).blocked ? stateOf(p.state).label : "";
  return (
    <>
      <GroupedPicker
        label="Search Models"
        beside={props.beside}
        groups={groups}
        id={(p) => p.id}
        empty={shown().length ? "No Matches" : "No Models"}
      >
        {(p) => (
          <Choice
            toggle={!!props.chosen}
            on={props.current === p().id || !!props.chosen?.includes(p().id)}
            onClick={() => props.onPick(p())}
          >
            <span class="flex items-center gap-2">
              <Dot state={p().state} />
              <span class="truncate">{name(p(), props.list)}</span>
            </span>
            <For each={[details(p()), status(p())].filter(Boolean)}>
              {(line) => <span class="block truncate pl-4 text-xs text-muted">{line}</span>}
            </For>
          </Choice>
        )}
      </GroupedPicker>
      <NotReviewed count={props.list.length - shown().length} section="models" />
    </>
  );
}
