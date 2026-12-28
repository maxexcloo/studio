import type { JSX } from "@solidjs/web";
import { createMemo, createSignal, For, Show } from "solid-js";

import { persisted } from "../../lib/persisted";
import { byName, collate } from "../../lib/sort";
import { useLoraTitle, type Lora as LibraryLora } from "../../queries/library";
import { useFamilyName } from "../../queries/models";
import { Empty, LoadingState } from "../../ui/empty";
import { FilterFacets } from "../../ui/filter-facets";
import { FilterPopup } from "../../ui/filter-popup";
import { pickerKeys } from "../../ui/picker-keys";
import { type SortChoice, SortMenu } from "../../ui/sort-menu";
import { SearchField } from "../../ui/text-field";
import { Controls } from "../../ui/toolbar";
import { loraLine } from "../library/parts";
import { NotReviewed } from "../library/review";
import { draft } from "./draft";
import { LoraChoice } from "./lora-choice";
import { SCROLLS } from "./picker";
import { editing, useCurrent } from "./submit";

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
  const familyOf = useFamilyName();
  const [q, setQ] = createSignal("");
  // A LoRA the Library hides, or a speed one, isn't offered, nor one for edits outside an edit, nor
  // one no administrator has reviewed unless it is chosen.
  const candidates = createMemo(() =>
    props.all.filter(
      (l) =>
        !l.hidden &&
        l.role !== "speed" &&
        (browse.scope === "all" || props.usable(l.name)) &&
        (l.role !== "edit" || props.chosen(l.name) || editing(draft(), current())),
    ),
  );
  const offered = createMemo(() =>
    candidates().filter((l) => !l.unreviewed || props.chosen(l.name)),
  );
  const families = createMemo(() =>
    [...new Set(offered().map((l) => l.family))]
      .filter(Boolean)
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
          <ul aria-label="LoRA Choices" class="space-y-0.5 max-md:-mx-2">
            <For each={list()} keyed={(l) => l.name}>
              {(l) => (
                <LoraChoice
                  lora={l()}
                  title={titleOf(l().name)}
                  detail={[
                    l().family && familyOf(l().family),
                    loraLine(l()),
                    l().liked !== null && `${l().liked}% Liked`,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                  on={props.chosen(l().name)}
                  disabled={!props.usable(l().name) && !props.chosen(l().name)}
                  onClick={() => props.onPick(l())}
                />
              )}
            </For>
          </ul>
        </div>
      </Show>
      <NotReviewed count={candidates().length - offered().length} section="loras" />
    </div>
  );
}
