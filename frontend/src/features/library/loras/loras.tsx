import { useNavigate, useSearchParams } from "@solidjs/router";
import { Download, ExternalLink, FileSearch, FlaskConical, Images, Plus, RefreshCw } from "lucide";
import { createEffect, createMemo, createSignal, Show, untrack } from "solid-js";

import { coverUrl } from "../../../api/media";
import type { LibraryEntry } from "../../../api/types.gen";
import { useBrowseItems, usePageHere } from "../../../app/browse/browse-entries";
import { showFacet } from "../../../app/gallery/gallery-state";
import { ROLES } from "../../../app/library/library-data";
import { dataOf, loraLine, savedFacts } from "../../../app/library/library-data";
import { editing, openEditor, request } from "../../../app/openers/record-editor";
import { kept } from "../../../lib/history/entry";
import { matches } from "../../../lib/lists/search";
import { byName, collate } from "../../../lib/lists/sort";
import { persisted } from "../../../lib/saved/persisted";
import { ago, count } from "../../../lib/values/format";
import { hasPlugin, useMe } from "../../../queries/account/settings";
import { useLibraryItems, wordsOf } from "../../../queries/library/library";
import { KINDS, useDistinctFamilyName, useFamilyName } from "../../../queries/models/models";
import { useLoraRatings } from "../../../queries/plugins/taste";
import { ShowMenu, Toolbar } from "../../../ui/bars/toolbar";
import { Button } from "../../../ui/buttons/button";
import { FacetChips } from "../../../ui/filters/active-filters";
import { type FilterFacet, FilterFacets } from "../../../ui/filters/filter-facets";
import { FilterPopup, RATING_OPTIONS } from "../../../ui/filters/filter-popup";
import { EachOpening } from "../../../ui/layers/opening";
import { Empty } from "../../../ui/marks/empty";
import { Icon } from "../../../ui/marks/icon";
import { Menu, MoreButton } from "../../../ui/menus/menu";
import { SortMenu, type SortChoice } from "../../../ui/menus/sort-menu";
import { RecordRow } from "../../../ui/rows/group";
import { type Stat, Stats } from "../../../ui/rows/stat-table";
import { useInstalls } from "../../civitai/civitai-actions";
import { useCivitaiInstall } from "../../civitai/queries";
import { useLoraKind } from "../../composer/draft/library-record";
import { useLoraRatingItems } from "../../composer/loras/lora-rating";
import { AddFile } from "../files/downloads";
import { reviewFacet, reviewMark, reviewMatches, useReviewedLink } from "../list/review";
import { selectable, SelectButton, Selected, useSelection } from "../list/selection";
import { TypeGroups, typeOrder, typeTitle } from "../list/type-groups";
import { browseRow, useImportRecord, useRecordMenu } from "../record/menu";
import { CheckLoras } from "./check-loras";
import { FillDetails, FillProgress } from "./fill-details";
import { LoraBulk } from "./lora-bulk";
import { LoraTest } from "./lora-test";
import { useCheckingUpdates, useCheckUpdates, useFillLora } from "./queries";

const STATUSES = { installed: "Installed", available: "Available", outdated: "Outdated" } as const;
type Status = keyof typeof STATUSES;
type Sort = "name" | "updated";
const SORTS: SortChoice<Sort>[][] = [
  [{ value: "name", label: "Name" }],
  [{ value: "updated", label: "Updated", order: ["Recently Updated", "Least Recently Updated"] }],
];
const [sorting, setSorting] = persisted("library-loras-sort", {
  by: "name" as Sort,
  descending: false,
});

/** LoRAs: those installed, those on Civitai not yet downloaded, and those with a newer version. */
export function Loras() {
  const [q, setQ] = kept("loras:q", "");
  const [filter, setFilter] = kept("loras:filter", { family: "", role: "", uncensored: "" });
  const [type, setType] = kept("loras:type", "");
  const [status, setStatus] = kept<Status | "">("loras:status", "");
  const [rating, setRating] = kept("loras:rating", "");
  // A chooser's "Not Reviewed" opens here on them.
  const [search, setSearch] = useSearchParams<{ lora?: string; reviewed?: string }>();
  const [reviewed, setReviewed] = kept("loras:reviewed", untrack(() => search.reviewed) ?? "");
  useReviewedLink(() => search.reviewed, setReviewed);
  const [testing, setTesting] = createSignal<LibraryEntry>();
  const loras = useLibraryItems(() => "loras");
  // An item's Details open a LoRA's record here, once: closed, it stays closed as the list refreshes.
  let linked: string | undefined;
  createEffect(
    () => [search.lora, loras.data?.find((l) => l.id === search.lora)] as const,
    ([id, entry]) => {
      if (id && (!entry || id === linked)) return;
      linked = id;
      if (entry) openEditor({ entry });
    },
  );
  // Closed, it leaves the address, so its link opens it again.
  createEffect(editing, (open, was) => {
    if (was && !open && untrack(() => search.lora))
      setSearch({ lora: undefined }, { replace: true });
  });
  const ratings = useLoraRatings();
  const me = useMe();
  const [adding, setAdding] = createSignal(false);
  const [added, setAdded] = createSignal(0);
  const check = useCheckUpdates(),
    checking = useCheckingUpdates();
  const install = useCivitaiInstall();
  const installs = useInstalls();
  const pageHere = usePageHere();
  const menu = useRecordMenu();
  const kindOf = useLoraKind();
  const typeOf = (l: LibraryEntry) => KINDS[kindOf(l) ?? "other"]!;
  const types = createMemo(() => [...new Set((loras.data ?? []).map(typeOf))].sort(typeOrder));
  // A type no LoRA is of any longer shows them all.
  const shownType = () => (types().includes(type()) ? type() : "");
  const importRecord = useImportRecord("loras");
  const browse = useBrowseItems();
  const ratingItems = useLoraRatingItems();
  // The boxes say a family's type beside it; the filter, which lists both types, says it only where names clash.
  const familyName = useFamilyName(),
    distinctName = useDistinctFamilyName();
  const familyOf = (l: LibraryEntry) => {
    const family = dataOf(l).family;
    return family && familyName(family);
  };
  const families = createMemo(() =>
    [...new Set((loras.data ?? []).map((l) => dataOf(l).family))]
      .filter((f): f is string => !!f)
      .map((value) => ({ value, label: distinctName(value) }))
      .sort((a, b) => collate(a.label, b.label)),
  );
  // A family no LoRA is for any longer filters nothing.
  const family = () => (families().some((f) => f.value === filter().family) ? filter().family : "");
  const roles = createMemo(() =>
    ROLES.filter((r) => (loras.data ?? []).some((l) => dataOf(l).role === r.value)),
  );
  const role = () => (roles().some((r) => r.value === filter().role) ? filter().role : "");
  const anyUncensored = () => (loras.data ?? []).some((l) => l.uncensored);
  const uncensored = () => (anyUncensored() ? filter().uncensored : "");
  // Updated lists the newest first, as its menu offers that direction first; names break ties A–Z either way.
  const order = (by: Sort, sign: number) => (a: LibraryEntry, b: LibraryEntry) =>
    sign * (by === "updated" ? (b.savedAt ?? 0) - (a.savedAt ?? 0) : byName(a, b)) || byName(a, b);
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
              ...wordsOf(dataOf(l)),
              ...(dataOf(l).tags ?? []),
            ].join(" "),
            q(),
          ) &&
          (!shownType() || typeOf(l) === shownType()) &&
          (!rating() || (ratings.data?.get(l.id) ?? "neutral") === rating()) &&
          (!family() || dataOf(l).family === family()) &&
          (!role() || dataOf(l).role === role()) &&
          (!uncensored() || !!l.uncensored === (uncensored() === "yes")) &&
          reviewMatches(l, reviewed()) &&
          (!status() ||
            (status() === "available"
              ? !l.installed
              : l.installed && (status() === "installed" || l.outdated))),
      )
      .sort(order(sorting.by, sorting.descending ? -1 : 1)),
  );
  const selection = useSelection(() => shown().map((l) => l.id));
  const fill = useFillLora();
  const filling = (l: LibraryEntry) => fill.isPending && fill.variables === l.id;
  const navigate = useNavigate();
  const menuFor = (l: LibraryEntry) =>
    menu(l, {
      settings: l.installed ? ratingItems(l.id) : [],
      actions: [
        ...(installs() && l.installed
          ? [
              {
                label: filling(l) ? "Filling Details…" : "Fill Details…",
                description: "Reads its source and file.",
                icon: <Icon of={FileSearch} />,
                disabled: filling(l),
                onSelect: () => {
                  // Another record opened meanwhile keeps the editor, and what is typed in it.
                  const was = request();
                  void fill
                    .mutate(l.id)
                    .then((f) => request() === was && openEditor({ entry: f.entry, filled: f }))
                    .catch(() => {});
                },
              },
            ]
          : []),
        // The version the last check found: the record's own while it isn't installed, else a newer one.
        ...(installs() && l.latest && (l.outdated || !l.installed)
          ? [
              {
                label: l.outdated ? "Update" : "Install",
                description: l.outdated ? l.latest.name : undefined,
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
        ...(hasPlugin(me, "compare") && kindOf(l) === "image"
          ? [
              {
                label: "Test…",
                description: "Compares its strengths.",
                icon: <Icon of={FlaskConical} />,
                disabled: !l.installed,
                onSelect: () => setTesting(l),
              },
            ]
          : []),
      ],
      places: [
        {
          label: "Show in Gallery",
          icon: <Icon of={Images} />,
          onSelect: () => showFacet(navigate, kindOf(l) ?? "image", "lora", l.id),
        },
        ...(dataOf(l).source
          ? [
              {
                label: "Open Source Page",
                icon: <Icon of={ExternalLink} />,
                onSelect:
                  pageHere(dataOf(l).source) ??
                  (() => open(dataOf(l).source, "_blank", "noreferrer")),
              },
            ]
          : []),
      ],
    });
  const checked = () => Math.max(0, ...(loras.data ?? []).map((l) => l.latest?.checkedAt ?? 0));
  const meta = (l: LibraryEntry) => {
    const d = dataOf(l);
    return [
      l.unloadable && "No model can load it.",
      loraLine({ description: l.description, triggers: wordsOf(d) }),
    ]
      .filter(Boolean)
      .join(" ");
  };
  const facts = (l: LibraryEntry): Stat[] => [
    ...savedFacts(l),
    ["Update Available", l.outdated ? l.latest?.name : undefined],
  ];
  const reset = () => {
    setStatus("");
    setReviewed("");
    setRating("");
    setFilter({ family: "", role: "", uncensored: "" });
  };
  const facets = (): FilterFacet[] => {
    const all = loras.data ?? [];
    const contentOptions = [
      ...(all.some((l) => !l.uncensored) || uncensored() === "no"
        ? [{ value: "no", label: "Censored" }]
        : []),
      ...(all.some((l) => l.uncensored) || uncensored() === "yes"
        ? [{ value: "yes", label: "Uncensored" }]
        : []),
    ];
    const ratingOptions = hasPlugin(me, "taste")
      ? RATING_OPTIONS.filter(
          (o) =>
            rating() === o.value ||
            all.some((l) => (ratings.data?.get(l.id) ?? "neutral") === o.value),
        )
      : [];
    const showRole =
      roles().length > 1 || (roles().length === 1 && all.some((l) => !dataOf(l).role)) || !!role();
    const rv = reviewFacet(all, reviewed(), setReviewed);
    const statusOptions = (Object.entries(STATUSES) as [Status, string][])
      .filter(
        ([value]) =>
          status() === value ||
          all.some((l) =>
            value === "available"
              ? !l.installed
              : l.installed && (value === "installed" || l.outdated),
          ),
      )
      .map(([value, label]) => ({ value, label }));
    return [
      ...(contentOptions.length > 1 || uncensored()
        ? [
            {
              title: "Content",
              value: uncensored(),
              options: contentOptions,
              onChange: (uncensored: string) => setFilter((f) => ({ ...f, uncensored })),
            },
          ]
        : []),
      ...(families().length > 1 || family()
        ? [
            {
              title: "Family",
              value: family(),
              options: families(),
              onChange: (family: string) => setFilter((f) => ({ ...f, family })),
            },
          ]
        : []),
      ...(ratingOptions.length > 1 || rating()
        ? [
            {
              title: "Rating",
              value: rating(),
              options: ratingOptions,
              onChange: setRating,
            },
          ]
        : []),
      ...(showRole
        ? [
            {
              title: "Role",
              value: role(),
              options: roles(),
              onChange: (role: string) => setFilter((f) => ({ ...f, role })),
            },
          ]
        : []),
      ...(rv ? [rv] : []),
      ...(statusOptions.length > 1 || status()
        ? [
            {
              title: "Status",
              value: status(),
              options: statusOptions,
              onChange: (v: string) => setStatus(v as Status | ""),
            },
          ]
        : []),
    ];
  };
  return (
    <>
      <Toolbar
        q={q()}
        onQ={setQ}
        noun="LoRAs"
        start={
          <Show when={types().length > 1}>
            <ShowMenu
              value={shownType()}
              options={[
                { value: "", label: "All" },
                ...types().map((value) => ({ value, label: typeTitle(value) })),
              ]}
              onChange={setType}
            />
          </Show>
        }
        count={shown().length ? count(shown().length, "LoRA") : undefined}
        select={<SelectButton selection={selection} disabled={!shown().length} />}
        primary={
          <Show when={installs()}>
            <Button
              variant="secondary"
              onClick={() => {
                setAdded((n) => n + 1);
                setAdding(true);
              }}
            >
              <Icon of={Plus} />
              New LoRA
            </Button>
          </Show>
        }
        imports={
          <Menu
            label="More"
            placement="bottom-end"
            items={[
              ...(hasPlugin(me, "civitai")
                ? [
                    {
                      label: "Check for Updates",
                      icon: <Icon of={RefreshCw} />,
                      description: checking()
                        ? "Checking…"
                        : checked()
                          ? `Checked ${ago(checked()) === "now" ? "now" : `${ago(checked())} ago`}`
                          : undefined,
                      disabled: check.isPending || checking(),
                      onSelect: () => check.mutate(),
                    },
                  ]
                : []),
              // Civitai alone, so it follows the row above.
              ...browse({ civitai: "lora", reddit: false }).map((item) => ({
                ...browseRow(item),
                divider: true,
              })),
              {
                label: "Export LoRAs",
                icon: <Icon of={Download} />,
                onSelect: () => location.assign("/api/library/export/loras"),
              },
              importRecord,
            ]}
            trigger={(p) => <MoreButton {...p} />}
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
            active={
              +!!status() + +!!rating() + +!!family() + +!!role() + +!!uncensored() + +!!reviewed()
            }
            disabled={
              !facets().length &&
              !status() &&
              !rating() &&
              !family() &&
              !role() &&
              !uncensored() &&
              !reviewed()
            }
            onReset={reset}
          >
            <FilterFacets facets={facets()} />
          </FilterPopup>
        }
      />
      <FacetChips facets={facets()} onReset={reset} />
      <FillProgress />
      <CheckLoras loras={loras.data ?? []} />
      <Show
        when={shown().length}
        fallback={
          <Empty>
            {q().trim() ||
            shownType() ||
            rating() ||
            status() ||
            family() ||
            role() ||
            uncensored() ||
            reviewed()
              ? "No Matches"
              : "No LoRAs"}
          </Empty>
        }
      >
        <TypeGroups rows={shown()} typeOf={typeOf} familyOf={familyOf}>
          {(l) => (
            <RecordRow
              name={l().name}
              flags={[
                l().installed === false && "Available",
                l().uncensored && "Uncensored",
                reviewMark(l()),
              ]}
              cover={coverUrl(dataOf(l()).cover)}
              meta={meta(l())}
              facts={<Stats layout="row" stats={facts(l())} />}
              menu={() => menuFor(l())}
              {...selectable(selection, l().id, () => openEditor({ entry: l() }))}
            />
          )}
        </TypeGroups>
      </Show>
      <Selected selection={selection} total={shown().length}>
        <LoraBulk loras={shown().filter((l) => selection.has(l.id))} onDone={selection.exit} />
      </Selected>
      <FillDetails />
      <EachOpening of={testing()} onClose={() => setTesting(undefined)}>
        {(lora, opening) => <LoraTest {...opening} lora={lora} />}
      </EachOpening>
      {/* Each opening starts afresh; it stays mounted while closing. */}
      <Show when={added()} keyed>
        {(_run) => <AddFile kind="lora" open={adding()} onClose={() => setAdding(false)} />}
      </Show>
    </>
  );
}
