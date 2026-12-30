import type { JSX } from "@solidjs/web";
import { For } from "solid-js";

import { NotReviewed } from "../../app/unreviewed";
import { collate } from "../../lib/lists/sort";
import { elapsed } from "../../lib/values/format";
import { ready } from "../../queries/client/client";
import { type MediaModel, offered, useModelName, useModelTimes } from "../../queries/models/models";
import { familyOrder, headingOf } from "../../ui/menus/menu-items";
import { GroupedPicker } from "../../ui/pickers/grouped-picker";
import { Choice } from "../../ui/pickers/picker-chip";
import { modelLabel, stateOf } from "./profile";

export const Dot = (props: { state: string }) => (
  <span class={["size-2 shrink-0 rounded-full", stateOf(props.state).dot]} />
);

/**
 * Models to pick from, as every model picker lists them: a search, Fast's families, Quality's, the
 * families of those with no class, then Other and Cloud, with a ready dot and usual time.
 */
export function ModelList(props: {
  list: MediaModel[];
  /** Fast and Quality as choices of their own, first and under no heading (`useModelClasses`). */
  classes?: MediaModel[];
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
  // A model no administrator has reviewed, or one turned off, lists only while it is the one chosen.
  const shown = () => offered(props.list, props.current, ...(props.chosen ?? []));
  const groups = (q: string) => {
    const all = shown();
    const find = q.trim().toLowerCase();
    const found = (p: MediaModel) =>
      `${p.name} ${p.family} ${headingOf(p)}`.toLowerCase().includes(find);
    const out = new Map<string, MediaModel[]>();
    for (const p of all) if (found(p)) out.set(headingOf(p), [...(out.get(headingOf(p)) ?? []), p]);
    const classes = (props.classes ?? []).filter(found);
    return [
      ...(classes.length ? [["", classes] as const] : []),
      ...[...out]
        .sort(([a], [b]) => familyOrder(a, b))
        .map(
          ([heading, items]) =>
            [heading, items.sort((a, b) => collate(name(a, all), name(b, all)))] as const,
        ),
    ];
  };
  /** How long it usually takes here; what it can do shows as the controls it brings. */
  const details = (p: MediaModel) => {
    const ms = ready(times)?.[p.comesTo ?? p.id];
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
      <NotReviewed
        count={
          props.list.filter((m) => m.unreviewed).length - shown().filter((m) => m.unreviewed).length
        }
        section="models"
      />
    </>
  );
}
