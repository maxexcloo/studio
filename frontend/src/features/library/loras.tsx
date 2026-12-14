import { RefreshCw } from "lucide";
import { createMemo, createSignal, For, Show } from "solid-js";

import type { LibraryEntry } from "../../api/types.gen";
import { copy } from "../../lib/clipboard";
import { ago, count } from "../../lib/format";
import { persisted } from "../../lib/persisted";
import { desktop } from "../../lib/viewport";
import {
  useCheckUpdates,
  useLibraryItems,
  useLoraRatings,
  useRateLora,
} from "../../queries/library";
import { hasPlugin, useMe } from "../../queries/settings";
import { ActiveFilters, FilterChip } from "../../ui/active-filters";
import { Button } from "../../ui/button";
import { Empty } from "../../ui/empty";
import { FilterPopup } from "../../ui/filter-popup";
import { Group, Heading, RecordRow } from "../../ui/group";
import { DISLIKE, LIKE, Icon } from "../../ui/icon";
import { Segmented } from "../../ui/segmented";
import { SortMenu, type SortChoice } from "../../ui/sort-menu";
import { useBrowseItems } from "../browse/entries";
import { Pending } from "./downloads";
import { openEditor } from "./editor";
import { LoraTest } from "./lora-test";
import { useRecordMenu } from "./menu";
import { dataOf, ImportExport, Toolbar } from "./parts";

type View = "installed" | "available" | "outdated";
const RATINGS = [
  { value: "", label: "Any" },
  { value: "star", label: "Liked" },
  { value: "hide", label: "Disliked" },
  { value: "none", label: "Unrated" },
];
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
  const [view, setView] = createSignal<View>("installed");
  const [rating, setRating] = createSignal("");
  const [testing, setTesting] = createSignal<LibraryEntry>();
  const loras = useLibraryItems(() => "loras");
  const ratings = useLoraRatings();
  const me = useMe();
  const check = useCheckUpdates();
  const menu = useRecordMenu();
  const browse = useBrowseItems();
  const of = (v: View) =>
    (loras.data ?? []).filter(
      (l) =>
        `${l.name} ${l.id}`.toLowerCase().includes(q().trim().toLowerCase()) &&
        (!rating() || (ratings.data?.get(l.id) ?? "none") === rating()) &&
        (v === "available" ? !l.installed : l.installed && (v === "installed" || l.outdated)),
    );
  const shown = createMemo(() =>
    of(view()).sort((a, b) => (sorting.descending ? -1 : 1) * compare(sorting.by)(a, b)),
  );
  const checked = () => Math.max(0, ...(loras.data ?? []).map((l) => l.latest?.checkedAt ?? 0));
  const meta = (l: LibraryEntry) => {
    const d = dataOf(l);
    return [
      d.family,
      l.outdated && l.latest && `${l.latest.name} available`,
      d.triggers?.[0] && `“${d.triggers[0]}”`,
    ]
      .filter(Boolean)
      .join(" · ");
  };
  return (
    <>
      <Toolbar q={q()} onQ={setQ} noun="LoRAs">
        <SortMenu
          groups={SORTS}
          value={sorting.by}
          onChange={(by) => setSorting({ by, descending: by === "added" })}
          descending={sorting.descending}
          onDescending={(descending) => setSorting({ descending })}
        />
        <Segmented
          label="Show"
          value={view()}
          onChange={setView}
          options={[
            {
              value: "installed",
              label: <span class="whitespace-nowrap">Installed {of("installed").length}</span>,
            },
            {
              value: "available",
              label: <span class="whitespace-nowrap">Available {of("available").length}</span>,
            },
            {
              value: "outdated",
              label: <span class="whitespace-nowrap">Outdated {of("outdated").length}</span>,
            },
          ]}
        />
        <FilterPopup active={+!!rating()}>
          <Segmented
            label="Rating"
            class="w-full"
            value={rating()}
            onChange={setRating}
            options={RATINGS}
          />
        </FilterPopup>
        <Show when={hasPlugin(me, "civitai")}>
          <Button
            variant="ghost"
            label={desktop() ? undefined : "Check for Updates"}
            disabled={check.isPending}
            onClick={() => check.mutate()}
          >
            <Icon of={RefreshCw} />
            <Show when={desktop()}>Check for Updates</Show>
          </Button>
        </Show>
        <ImportExport
          items={[
            ...browse({ civitai: "lora", reddit: false }),
            {
              section: "Export",
              label: "Export LoRAs",
              onSelect: () => location.assign("/api/plugins/library/export/loras"),
            },
          ]}
        />
      </Toolbar>
      <ActiveFilters active={rating()} onClear={() => setRating("")}>
        <FilterChip
          label={RATINGS.find((r) => r.value === rating())?.label ?? ""}
          onRemove={() => setRating("")}
        />
      </ActiveFilters>
      <Pending directories={["loras"]} />
      <Heading
        action={
          <div class="flex items-center gap-3">
            <Show when={checked()}>
              <span class="text-xs text-muted">
                Checked Civitai {ago(checked()) === "now" ? "now" : `${ago(checked())} ago`}
              </span>
            </Show>
          </div>
        }
      >
        {shown().length ? count(shown().length, "LoRA") : ""}
      </Heading>
      <Show
        when={shown().length}
        fallback={
          <Empty>
            {q().trim()
              ? "No LoRAs match."
              : {
                  installed: "No LoRAs installed yet.",
                  available: "No LoRAs available.",
                  outdated: "Every LoRA is up to date.",
                }[view()]}
          </Empty>
        }
      >
        <Group>
          <For each={shown()}>
            {(l) => (
              <RecordRow
                name={l.name}
                flags={[l.uncensored && "Uncensored", dataOf(l).hidden && "Hidden"]}
                cover={dataOf(l).cover}
                meta={meta(l)}
                onOpen={() => openEditor({ entry: l })}
                trailing={l.installed ? <Rating name={l.id} /> : undefined}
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

/** Like or dislike a LoRA; tapping the same one again clears it. */
function Rating(props: { name: string }) {
  const ratings = useLoraRatings();
  const rate = useRateLora();
  const r = () => ratings.data?.get(props.name) ?? null;
  const set = (v: string) => rate.mutate({ name: props.name, rating: r() === v ? null : v });
  return (
    <div class="flex shrink-0">
      <Button
        variant="ghost"
        label="Like"
        aria-pressed={String(r() === "star")}
        onClick={() => set("star")}
      >
        <Show when={r() === "star"} fallback={<Icon of={LIKE} />}>
          <Icon of={LIKE} class="pop fill-star text-star" />
        </Show>
      </Button>
      <Button
        variant="ghost"
        label="Dislike"
        aria-pressed={String(r() === "hide")}
        onClick={() => set("hide")}
      >
        <Icon of={DISLIKE} class={r() === "hide" ? "text-foreground" : "text-muted"} />
      </Button>
    </div>
  );
}
