import { Copy, Download, ExternalLink, FlaskConical, RefreshCw } from "lucide";
import { createMemo, createSignal, For, Show } from "solid-js";

import type { LibraryEntry } from "../../api/types.gen";
import { copy } from "../../lib/clipboard";
import { ago, count } from "../../lib/format";
import { persisted } from "../../lib/persisted";
import { useRevealed } from "../../lib/reveal";
import { matches } from "../../lib/search";
import { byName, collate } from "../../lib/sort";
import { useCivitaiInstall } from "../../queries/browse";
import { useCheckUpdates, useLibraryItems } from "../../queries/library";
import { useFamilyName } from "../../queries/models";
import { hasPlugin, useMe } from "../../queries/settings";
import { useLoraRatings } from "../../queries/taste";
import { ActiveFilters, FilterChip } from "../../ui/active-filters";
import { Empty } from "../../ui/empty";
import { FilterFacets, FilterPopup, RATING_OPTIONS, RATINGS } from "../../ui/filter-popup";
import { Group, RecordRow } from "../../ui/group";
import { Icon } from "../../ui/icon";
import { SortMenu, type SortChoice } from "../../ui/sort-menu";
import { Toolbar } from "../../ui/toolbar";
import { useInstalls } from "../browse/civitai-actions";
import { useBrowseItems } from "../browse/entries";
import { openEditor } from "./editor";
import { ROLES } from "./fields";
import { useLoraRatingItems } from "./lora-rating";
import { LoraTest } from "./lora-test";
import { useImportRecord, useRecordMenu } from "./menu";
import { dataOf, ImportExport, loraLine, savedLine } from "./parts";

const STATUSES = { installed: "Installed", available: "Available", outdated: "Outdated" } as const;
type Status = keyof typeof STATUSES;
type Sort = "family" | "name" | "updated" | "version";
const SORTS: SortChoice<Sort>[][] = [
  [{ value: "family", label: "Family" }],
  [{ value: "name", label: "Name", order: ["A–Z", "Z–A"] }],
  [{ value: "updated", label: "Updated", order: ["Newest First", "Oldest First"] }],
  [{ value: "version", label: "Version", order: ["Highest First", "Lowest First"] }],
];
const [sorting, setSorting] = persisted("library-loras-sort", {
  by: "name" as Sort,
  descending: false,
});
const [filter, setFilter] = persisted("library-loras-filter", {
  family: "",
  role: "",
  uncensored: "",
});

/** LoRAs: those installed, those on Civitai not yet downloaded, and those with a newer version. */
export function Loras() {
  const [q, setQ] = createSignal("");
  const [status, setStatus] = createSignal<Status | "">("");
  const [rating, setRating] = createSignal("");
  const [testing, setTesting] = createSignal<LibraryEntry>();
  // Kept while its dialog closes.
  const tested = createMemo((prev?: LibraryEntry) => testing() ?? prev);
  const loras = useLibraryItems(() => "loras");
  const ratings = useLoraRatings();
  const me = useMe();
  const check = useCheckUpdates();
  const install = useCivitaiInstall();
  const installs = useInstalls();
  const menu = useRecordMenu();
  const importRecord = useImportRecord("loras");
  const browse = useBrowseItems();
  const ratingItems = useLoraRatingItems();
  const familyName = useFamilyName();
  const familyOf = (l: LibraryEntry) => {
    const family = dataOf(l).family;
    return family && familyName(family);
  };
  const families = createMemo(() =>
    [...new Set((loras.data ?? []).map((l) => dataOf(l).family))]
      .filter((f): f is string => !!f)
      .map((value) => ({ value, label: familyName(value) }))
      .sort((a, b) => collate(a.label, b.label)),
  );
  // A family no LoRA is for any longer filters nothing.
  const family = () => (families().some((f) => f.value === filter.family) ? filter.family : "");
  const roles = createMemo(() =>
    ROLES.filter((r) => (loras.data ?? []).some((l) => dataOf(l).role === r.value)),
  );
  const role = () => (roles().some((r) => r.value === filter.role) ? filter.role : "");
  const anyUncensored = () => (loras.data ?? []).some((l) => l.uncensored);
  const uncensored = () => (anyUncensored() ? filter.uncensored : "");
  // Updated and Version list the newest first, as their menu offers that direction first; names break ties A–Z either way.
  const order = (by: Sort, sign: number) => (a: LibraryEntry, b: LibraryEntry) =>
    sign *
      (by === "updated"
        ? (b.savedAt ?? 0) - (a.savedAt ?? 0)
        : by === "version"
          ? b.version - a.version
          : by === "family"
            ? collate(familyOf(a) || "", familyOf(b) || "")
            : byName(a, b)) || byName(a, b);
  const shown = createMemo(() =>
    (loras.data ?? [])
      .filter(
        (l) =>
          matches(
            [
              l.name,
              l.id,
              l.description,
              familyOf(l),
              ...(dataOf(l).triggers ?? []),
              ...(dataOf(l).tags ?? []),
            ].join(" "),
            q(),
          ) &&
          (!rating() || (ratings.data?.get(l.id) ?? "neutral") === rating()) &&
          (!family() || dataOf(l).family === family()) &&
          (!role() || dataOf(l).role === role()) &&
          (!uncensored() || l.uncensored) &&
          (!status() ||
            (status() === "available"
              ? !l.installed
              : l.installed && (status() === "installed" || l.outdated))),
      )
      .sort(order(sorting.by, sorting.descending ? -1 : 1)),
  );
  const groups = createMemo(() => (shown().length ? [shown()] : []));
  const revealed = useRevealed(groups, (rows) => rows, 12);
  const menuFor = (l: LibraryEntry) =>
    menu(
      l,
      [
        ...(dataOf(l).triggers?.length
          ? [
              {
                label: "Copy Trigger Words",
                icon: <Icon of={Copy} />,
                onSelect: () => void copy(dataOf(l).triggers!.join(", ")),
              },
            ]
          : []),
        // The version the last check found: the record's own while it isn't installed, else a newer one.
        ...(installs() && l.latest && (l.outdated || !l.installed)
          ? [
              {
                label: l.outdated ? "Update" : "Install",
                hint: l.outdated ? l.latest.name : undefined,
                icon: <Icon of={Download} />,
                onSelect: () =>
                  void install
                    .mutate(
                      l.outdated
                        ? { id: l.latest!.versionId, replaces: l.id }
                        : l.latest!.versionId,
                    )
                    .catch(() => {}),
              },
            ]
          : []),
        ...(hasPlugin(me, "compare")
          ? [
              {
                label: "Test…",
                description: "Sets up a comparison of its strengths in the composer.",
                icon: <Icon of={FlaskConical} />,
                disabled: !l.installed,
                onSelect: () => setTesting(l),
              },
            ]
          : []),
        ...(dataOf(l).source
          ? [
              {
                label: "Open Source Page",
                icon: <Icon of={ExternalLink} />,
                onSelect: () => open(dataOf(l).source, "_blank", "noreferrer"),
              },
            ]
          : []),
      ],
      [],
      l.installed ? ratingItems(l.id) : [],
    );
  const checked = () => Math.max(0, ...(loras.data ?? []).map((l) => l.latest?.checkedAt ?? 0));
  const meta = (l: LibraryEntry) => {
    const d = dataOf(l);
    return [
      familyOf(l),
      l.outdated && l.latest && `${l.latest.name} available`,
      savedLine(l),
      loraLine({ description: l.description, triggers: d.triggers }),
    ]
      .filter(Boolean)
      .join(" · ");
  };
  return (
    <>
      <Toolbar
        q={q()}
        onQ={setQ}
        noun="LoRAs"
        imports={
          <ImportExport
            items={[
              ...browse({ civitai: "lora", reddit: false }),
              ...importRecord(),
              {
                section: "Export",
                label: "Export LoRAs",
                icon: <Icon of={Download} />,
                onSelect: () => location.assign("/api/plugins/library/export/loras"),
              },
              ...(hasPlugin(me, "civitai")
                ? [
                    {
                      section: "Updates",
                      label: "Check for Updates",
                      description: "Looks for newer versions on Civitai.",
                      icon: <Icon of={RefreshCw} />,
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
        }
        sort={
          <SortMenu
            groups={SORTS}
            value={sorting.by}
            onChange={(by) => setSorting({ by })}
            descending={sorting.descending}
            onDescending={(descending) => setSorting({ descending })}
            fallback="name"
          />
        }
        filters={
          <FilterPopup
            active={+!!status() + +!!rating() + +!!family() + +!!role() + +!!uncensored()}
            onReset={() => {
              setStatus("");
              setRating("");
              setFilter({ family: "", role: "", uncensored: "" });
            }}
          >
            <FilterFacets
              facets={[
                {
                  title: "Status",
                  value: status(),
                  options: Object.entries(STATUSES).map(([value, label]) => ({ value, label })),
                  onChange: (v) => setStatus(v as Status | ""),
                },
                ...(families().length > 1
                  ? [
                      {
                        title: "Family",
                        value: family(),
                        options: families(),
                        onChange: (family: string) => setFilter({ family }),
                      },
                    ]
                  : []),
                ...(roles().length
                  ? [
                      {
                        title: "Role",
                        value: role(),
                        options: roles(),
                        onChange: (role: string) => setFilter({ role }),
                      },
                    ]
                  : []),
                ...(anyUncensored()
                  ? [
                      {
                        title: "Content",
                        value: uncensored(),
                        options: [{ value: "yes", label: "Uncensored" }],
                        onChange: (uncensored: string) => setFilter({ uncensored }),
                      },
                    ]
                  : []),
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
        }
      />
      <ActiveFilters active={status() || rating() || family() || role() || uncensored()}>
        <Show when={status()}>
          {(s) => <FilterChip label={STATUSES[s() as Status]} onRemove={() => setStatus("")} />}
        </Show>
        <Show when={family()}>
          {(f) => <FilterChip label={familyName(f())} onRemove={() => setFilter({ family: "" })} />}
        </Show>
        <Show when={role()}>
          {(r) => (
            <FilterChip
              label={ROLES.find((o) => o.value === r())!.label}
              onRemove={() => setFilter({ role: "" })}
            />
          )}
        </Show>
        <Show when={uncensored()}>
          <FilterChip label="Uncensored" onRemove={() => setFilter({ uncensored: "" })} />
        </Show>
        <Show when={rating()}>
          <FilterChip
            label={RATINGS[rating() as keyof typeof RATINGS]}
            onRemove={() => setRating("")}
          />
        </Show>
      </ActiveFilters>
      <Show
        when={shown().length}
        fallback={
          <Empty>
            {q().trim() || rating() || status() || family() || role() || uncensored()
              ? "No LoRAs match."
              : "No LoRAs yet."}
          </Empty>
        }
      >
        <Group title={count(shown().length, "LoRA")}>
          <For each={revealed.rows(shown())} keyed={(l) => l.id}>
            {(l) => (
              <RecordRow
                name={l().name}
                flags={[l().installed === false && "Available", l().uncensored && "Uncensored"]}
                cover={dataOf(l()).cover}
                meta={meta(l())}
                onOpen={() => openEditor({ entry: l() })}
                menu={menuFor(l())}
              />
            )}
          </For>
        </Group>
      </Show>
      <Show when={tested()} keyed>
        {(l) => <LoraTest open={!!testing()} lora={l} onClose={() => setTesting(undefined)} />}
      </Show>
    </>
  );
}
