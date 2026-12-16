import { createMemo, createSignal, For, Show } from "solid-js";

import type { LibraryEntry } from "../../api/types.gen";
import { copy } from "../../lib/clipboard";
import { ago, count } from "../../lib/format";
import { persisted } from "../../lib/persisted";
import { useCheckUpdates, useLibraryItems } from "../../queries/library";
import { useModels } from "../../queries/models";
import { hasPlugin, useMe } from "../../queries/settings";
import { useLoraRatings } from "../../queries/taste";
import { ActiveFilters, FilterChip } from "../../ui/active-filters";
import { Empty } from "../../ui/empty";
import { FilterFacets, FilterPopup } from "../../ui/filter-popup";
import { Group, RecordRow } from "../../ui/group";
import { SortMenu, type SortChoice } from "../../ui/sort-menu";
import { useBrowseItems } from "../browse/entries";
import { RATING_OPTIONS, RATINGS } from "../gallery/state";
import { AddFile, Pending } from "./downloads";
import { openEditor } from "./editor";
import { LoraRating } from "./lora-rating";
import { LoraTest } from "./lora-test";
import { useImportRecord, useRecordMenu } from "./menu";
import { dataOf, ImportExport, Toolbar } from "./parts";

const STATUSES = { installed: "Installed", available: "Available", outdated: "Outdated" } as const;
type Status = keyof typeof STATUSES;
type Sort = "added" | "family" | "name";
const SORTS: SortChoice<Sort>[][] = [
  [
    { value: "added", label: "Added", order: ["Oldest First", "Newest First"] },
    { value: "family", label: "Family" },
    { value: "name", label: "Name", order: ["A–Z", "Z–A"] },
  ],
];
const [sorting, setSorting] = persisted("library-loras-sort", {
  by: "name" as Sort,
  descending: false,
});
const byName = (a: LibraryEntry, b: LibraryEntry) => a.name.localeCompare(b.name);
const compare = (by: Sort) => (a: LibraryEntry, b: LibraryEntry) =>
  (by === "added"
    ? (a.savedAt ?? 0) - (b.savedAt ?? 0)
    : by === "family"
      ? (dataOf(a).family ?? "").localeCompare(dataOf(b).family ?? "")
      : 0) || byName(a, b);

/** LoRAs: those installed, those on Civitai not yet downloaded, and those with a newer version. */
export function Loras() {
  const [q, setQ] = createSignal("");
  const [status, setStatus] = createSignal<Status | "">("");
  const [rating, setRating] = createSignal("");
  const [testing, setTesting] = createSignal<LibraryEntry>();
  const loras = useLibraryItems(() => "loras");
  const ratings = useLoraRatings();
  const me = useMe();
  const check = useCheckUpdates();
  const menu = useRecordMenu();
  const importRecord = useImportRecord("loras");
  const browse = useBrowseItems();
  const models = useModels();
  const familyOf = (l: LibraryEntry) => {
    const family = dataOf(l).family;
    return family && (models.data?.find((m) => m.family === family)?.familyName ?? family);
  };
  const shown = createMemo(() =>
    (loras.data ?? [])
      .filter(
        (l) =>
          [
            l.name,
            l.id,
            l.description,
            familyOf(l),
            ...(dataOf(l).triggers ?? []),
            ...(dataOf(l).tags ?? []),
          ]
            .join(" ")
            .toLowerCase()
            .includes(q().trim().toLowerCase()) &&
          (!rating() || (ratings.data?.get(l.id) ?? "neutral") === rating()) &&
          (!status() ||
            (status() === "available"
              ? !l.installed
              : l.installed && (status() === "installed" || l.outdated))),
      )
      .sort((a, b) => (sorting.descending ? -1 : 1) * compare(sorting.by)(a, b)),
  );
  const checked = () => Math.max(0, ...(loras.data ?? []).map((l) => l.latest?.checkedAt ?? 0));
  const meta = (l: LibraryEntry) => {
    const d = dataOf(l);
    return [
      familyOf(l),
      l.outdated && l.latest && `${l.latest.name} available`,
      d.triggers?.[0] && `“${d.triggers[0]}”`,
    ]
      .filter(Boolean)
      .join(" · ");
  };
  return (
    <>
      <Toolbar q={q()} onQ={setQ} noun="LoRAs" action={<AddFile folder="loras" />}>
        <SortMenu
          groups={SORTS}
          value={sorting.by}
          onChange={(by) => setSorting({ by })}
          descending={sorting.descending}
          onDescending={(descending) => setSorting({ descending })}
        />
        <FilterPopup active={+!!status() + +!!rating()}>
          <FilterFacets
            facets={[
              {
                title: "Status",
                value: status(),
                options: Object.entries(STATUSES).map(([value, label]) => ({ value, label })),
                onChange: (v) => setStatus(v as Status | ""),
              },
              ...(hasPlugin(me, "taste")
                ? [
                    {
                      title: "Rating",
                      value: rating(),
                      options: RATING_OPTIONS,
                      onChange: setRating,
                    },
                  ]
                : []),
            ]}
          />
        </FilterPopup>
        <ImportExport
          items={[
            ...browse({ civitai: "lora", reddit: false }),
            ...importRecord(),
            {
              section: "Export",
              label: "Export LoRAs",
              onSelect: () => location.assign("/api/plugins/library/export/loras"),
            },
            ...(hasPlugin(me, "civitai")
              ? [
                  {
                    section: "Updates",
                    label: "Check for Updates",
                    hint: checked()
                      ? `Checked ${ago(checked()) === "now" ? "now" : `${ago(checked())} ago`}`
                      : undefined,
                    disabled: check.isPending,
                    onSelect: () => check.mutate(),
                  },
                ]
              : []),
          ]}
        />
      </Toolbar>
      <ActiveFilters
        active={status() || rating()}
        onClear={() => {
          setStatus("");
          setRating("");
        }}
      >
        <Show when={status()}>
          {(s) => <FilterChip label={STATUSES[s() as Status]} onRemove={() => setStatus("")} />}
        </Show>
        <Show when={rating()}>
          <FilterChip
            label={RATINGS[rating() as keyof typeof RATINGS]}
            onRemove={() => setRating("")}
          />
        </Show>
      </ActiveFilters>
      <Pending directories={["loras"]} />
      <Show
        when={shown().length}
        fallback={
          <Empty>
            {q().trim() || rating()
              ? "No LoRAs match."
              : {
                  "": "No LoRAs yet.",
                  installed: "No LoRAs installed yet.",
                  available: "No LoRAs available.",
                  outdated: "Every LoRA is up to date.",
                }[status()]}
          </Empty>
        }
      >
        <Group title={count(shown().length, "LoRA")}>
          <For each={shown()}>
            {(l) => (
              <RecordRow
                name={l.name}
                flags={[l.uncensored && "Uncensored", dataOf(l).hidden && "Hidden"]}
                cover={dataOf(l).cover}
                meta={meta(l)}
                onOpen={() => openEditor({ entry: l })}
                trailing={l.installed ? <LoraRating name={l.id} /> : undefined}
                menu={menu(l, [
                  ...(dataOf(l).triggers?.length
                    ? [
                        {
                          label: "Copy Trigger Words",
                          onSelect: () => void copy(dataOf(l).triggers!.join(", ")),
                        },
                      ]
                    : []),
                  { label: "Test…", disabled: !l.installed, onSelect: () => setTesting(l) },
                  ...(dataOf(l).source
                    ? [
                        {
                          label: "Open Source Page",
                          onSelect: () => open(dataOf(l).source, "_blank", "noreferrer"),
                        },
                      ]
                    : []),
                ])}
              />
            )}
          </For>
        </Group>
      </Show>
      <Show when={testing()}>
        {(l) => <LoraTest lora={l()} onClose={() => setTesting(undefined)} />}
      </Show>
    </>
  );
}
