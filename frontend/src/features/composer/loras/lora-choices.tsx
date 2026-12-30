import type { JSX } from "@solidjs/web";
import { createMemo, createSignal, For, Show } from "solid-js";

import { loraLine } from "../../../app/library/library-data";
import { byName, collate } from "../../../lib/lists/sort";
import { persisted } from "../../../lib/saved/persisted";
import { useLoraTitle, type Lora as LibraryLora } from "../../../queries/library/library";
import { useFamilyNameAmong } from "../../../queries/models/models";
import { Controls } from "../../../ui/bars/toolbar";
import { SearchField } from "../../../ui/fields/text-field";
import { FilterFacets } from "../../../ui/filters/filter-facets";
import { FilterPopup } from "../../../ui/filters/filter-popup";
import { Empty, LoadingState } from "../../../ui/marks/empty";
import { type SortChoice, SortMenu } from "../../../ui/menus/sort-menu";
import { pickerKeys } from "../../../ui/pickers/grouped-picker";
import { SCROLLS } from "../../../ui/pickers/picker-columns";
import { CheckInLibrary } from "../../models/unreviewed";
import { editing, useCurrent } from "../draft/current";
import { draft } from "../draft/draft";
import { LoraChoice } from "./lora-choice";

const sort = (value: string): SortChoice<string> => ({ value, label: value });
const SORTS = [
  [sort("Liked First"), sort("Disliked First")],
  [sort("Most Used"), sort("Least Used")],
  [
    { value: "Name", label: "Name A–Z" },
    { value: "Name Z–A", label: "Name Z–A" },
  ],
];
/** Liked, then unrated, then disliked. */
const liked = (l: LibraryLora) => Number(l.rating === "star") - Number(l.rating === "hide");
const sorters = (
  titleOf: (name: string) => string,
): Record<string, (a: LibraryLora, b: LibraryLora) => number> => {
  const byTitle = (a: LibraryLora, b: LibraryLora) =>
    byName({ name: titleOf(a.name) }, { name: titleOf(b.name) });
  return {
    "Liked First": (a, b) => liked(b) - liked(a) || byTitle(a, b),
    "Disliked First": (a, b) => liked(a) - liked(b) || byTitle(a, b),
    "Most Used": (a, b) => b.uses - a.uses || byTitle(a, b),
    "Least Used": (a, b) => a.uses - b.uses || byTitle(a, b),
    Name: byTitle,
    "Name Z–A": (a, b) => byTitle(b, a),
  };
};
/** The list's choices, kept between openings and shared by every picker of LoRAs. */
const [browse, setBrowse] = persisted("lora-picker", {
  scope: "fits" as "fits" | "all",
  sort: "Liked First",
  family: "",
});

/**
 * The LoRAs to choose from, in every picker of them (the LoRAs chip, Compare's LoRA axis): search,
 * Sort and Filters on one line under `head`, with an `action` of the picker's own, then the list.
 */
export function LoraChoices(props: {
  all: LibraryLora[];
  loading: boolean;
  /** Whether the model takes the LoRA; the rest show greyed under All LoRAs. */
  usable: (name: string) => boolean;
  chosen: (name: string) => boolean;
  onPick: (lora: LibraryLora) => void;
  head?: JSX.Element;
  action?: JSX.Element;
}) {
  const { current } = useCurrent();
  const titleOf = useLoraTitle();
  const [q, setQ] = createSignal("");
  // A LoRA the Library hides, or a speed one, isn't offered, nor one for edits outside an edit.
  const offered = createMemo(() =>
    props.all.filter(
      (l) =>
        !l.hidden &&
        l.role !== "speed" &&
        (browse.scope === "all" || props.usable(l.name)) &&
        (l.role !== "edit" || props.chosen(l.name) || editing(draft(), current())),
    ),
  );
  const listed = createMemo(() => [...new Set(offered().map((l) => l.family))].filter(Boolean));
  const familyOf = useFamilyNameAmong(listed);
  const families = createMemo(() =>
    listed()
      .map((value) => ({ value, label: familyOf(value) }))
      .sort((a, b) => collate(a.label, b.label)),
  );
  // A family kept from another model's LoRAs filters nothing here.
  const family = () => (families().some((f) => f.value === browse.family) ? browse.family : "");
  const list = createMemo(() => {
    const needle = q().trim().toLowerCase();
    return offered()
      .filter(
        (l) =>
          (!family() || l.family === family()) &&
          [titleOf(l.name), l.name, l.description, ...l.triggers]
            .join(" ")
            .toLowerCase()
            .includes(needle),
      )
      .sort(sorters(titleOf)[browse.sort]);
  });
  /** Those no administrator has reviewed come last, under a heading of their own. */
  const reviewed = createMemo(() => list().filter((l) => !l.unreviewed));
  const unreviewed = createMemo(() => list().filter((l) => l.unreviewed));
  const hasUnusable = createMemo(() =>
    props.all.some(
      (l) =>
        !l.hidden &&
        l.role !== "speed" &&
        !props.usable(l.name) &&
        (l.role !== "edit" || props.chosen(l.name) || editing(draft(), current())),
    ),
  );
  const filterFacets = () => [
    ...(families().length > 1
      ? [
          {
            title: "Family",
            value: family(),
            options: families(),
            onChange: (family: string) => setBrowse({ family }),
          },
        ]
      : []),
    ...(hasUnusable() || browse.scope === "all"
      ? [
          {
            title: "Show",
            value: browse.scope,
            options: [
              { value: "fits", label: "Fits This Model" },
              { value: "all", label: "All LoRAs" },
            ],
            onChange: (scope: string) => setBrowse({ scope: scope as "fits" | "all" }),
            required: true,
          },
        ]
      : []),
  ];
  const activeFilters = () => Number(browse.scope === "all") + Number(!!family());
  const Row = (row: { lora: LibraryLora }) => (
    <LoraChoice
      lora={row.lora}
      title={titleOf(row.lora.name)}
      detail={[
        row.lora.family && familyOf(row.lora.family),
        loraLine(row.lora),
        row.lora.liked !== null && `${row.lora.liked}% Liked`,
      ]
        .filter(Boolean)
        .join(" · ")}
      on={props.chosen(row.lora.name)}
      disabled={!props.usable(row.lora.name) && !props.chosen(row.lora.name)}
      onClick={() => props.onPick(row.lora)}
    />
  );
  return (
    <div class="contents" {...pickerKeys}>
      {props.head}
      <div class="flex items-center gap-1">
        <Controls
          search={
            <SearchField label="Search LoRAs" value={q()} onChange={setQ} class="min-w-0 flex-1" />
          }
          sort={
            <SortMenu
              groups={SORTS}
              value={browse.sort}
              onChange={(sort) => setBrowse({ sort })}
              fallback="Liked First"
            />
          }
          filters={
            <FilterPopup
              active={activeFilters()}
              disabled={!filterFacets().length && !activeFilters()}
              onReset={() => setBrowse({ scope: "fits", family: "" })}
            >
              <FilterFacets facets={filterFacets()} />
            </FilterPopup>
          }
        />
        {props.action}
      </div>
      <Show
        when={list().length}
        fallback={
          <Show when={!props.loading} fallback={<LoadingState label="Loading LoRAs" />}>
            <Empty compact>{q().trim() || family() ? "No Matches" : "No LoRAs"}</Empty>
          </Show>
        }
      >
        <div class={SCROLLS}>
          <Show when={reviewed().length}>
            <ul aria-label="LoRA Choices" class="space-y-0.5 max-md:-mx-2">
              <For each={reviewed()} keyed={(l) => l.name}>
                {(l) => <Row lora={l()} />}
              </For>
            </ul>
          </Show>
          <Show when={unreviewed().length}>
            <div class="flex min-h-9 items-center justify-between gap-2">
              <h4 class="text-xs text-muted">Not Reviewed</h4>
              <CheckInLibrary section="loras" />
            </div>
            <ul aria-label="LoRAs Not Reviewed" class="space-y-0.5 max-md:-mx-2">
              <For each={unreviewed()} keyed={(l) => l.name}>
                {(l) => <Row lora={l()} />}
              </For>
            </ul>
          </Show>
        </div>
      </Show>
    </div>
  );
}
