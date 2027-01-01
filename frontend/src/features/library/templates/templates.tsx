import { Plus, RotateCcw } from "lucide";
import { createMemo, createSignal, For, Show } from "solid-js";

import type { JSONValue, LibraryEntry } from "../../../api/types.gen";
import { dataOf } from "../../../app/library/library-data";
import { firstLine, recordLine } from "../../../app/library/record-line";
import { openEditor } from "../../../app/openers/record-editor";
import { kept } from "../../../lib/history/entry";
import { matches } from "../../../lib/lists/search";
import { byName } from "../../../lib/lists/sort";
import { persisted } from "../../../lib/saved/persisted";
import { useRevealed } from "../../../lib/screen/reveal";
import { desktop } from "../../../lib/screen/viewport";
import { count } from "../../../lib/values/format";
import { closeThen, optimistic } from "../../../queries/client/client";
import { useLibraryItems } from "../../../queries/library/library";
import { ShowMenu, Toolbar } from "../../../ui/bars/toolbar";
import { Button } from "../../../ui/buttons/button";
import { confirmAction } from "../../../ui/dialogs/dialogs";
import { Switch } from "../../../ui/fields/switch";
import { FacetChips } from "../../../ui/filters/active-filters";
import { type FilterFacet, FilterFacets } from "../../../ui/filters/filter-facets";
import { FilterPopup } from "../../../ui/filters/filter-popup";
import { Empty } from "../../../ui/marks/empty";
import { Icon } from "../../../ui/marks/icon";
import { ItemButtons } from "../../../ui/menus/menu";
import { SortMenu, type SortChoice } from "../../../ui/menus/sort-menu";
import { Group, RecordRow } from "../../../ui/rows/group";
import { MarkReviewed, reviewFacet, reviewMark, reviewMatches } from "../list/review";
import { BulkButton, selectable, SelectButton, Selected, useSelection } from "../list/selection";
import { blank } from "../record/editor";
import { TYPES } from "../record/fields";
import { useImportRecord, useRecordMenu } from "../record/menu";
import { useDeleteItem, useSaveItem } from "../record/queries";
import { useRestoreStyle } from "./queries";

const MENUS = [
  { value: "animate", label: "Animate" },
  { value: "edit", label: "Edit" },
  { value: "improve", label: "Improve Prompt" },
  { value: "recreate", label: "Recreate" },
];
const STATUSES = [
  { value: "enabled", label: "Enabled" },
  { value: "disabled", label: "Disabled" },
];
/** Where a template shows: a change template's actions (both by default), else its type. */
const usedIn = (e: LibraryEntry) => {
  const d = dataOf(e);
  if (d.kind !== "change") return [d.kind ?? "improve"];
  return d.actions?.length ? d.actions : ["edit", "recreate"];
};
type Sort = "name" | "updated";
const SORTS: SortChoice<Sort>[][] = [
  [{ value: "name", label: "Name" }],
  [{ value: "updated", label: "Updated", order: ["Recently Updated", "Least Recently Updated"] }],
];
const [sorting, setSorting] = persisted("library-templates-sort", {
  by: "name" as Sort,
  descending: false,
});

/** Templates: the instructions behind Animate, Edit, Recreate and Improve Prompt, the built-ins among them. */
export function Templates() {
  const [q, setQ] = kept("templates:q", "");
  const [filter, setFilter] = kept("templates:filter", { modifier: "", uncensored: "" });
  const [menuOf, setMenuOf] = kept("templates:menu", "");
  const [status, setStatus] = kept("templates:status", "");
  const [reviewed, setReviewed] = kept("templates:reviewed", "");
  // A switch shows its new value at once; it lapses when the saved version arrives or the save fails.
  const [flipped, setFlipped] = createSignal<Record<string, { version: number; on: boolean }>>({});
  const items = useLibraryItems(() => "styles");
  const save = useSaveItem();
  const restore = useRestoreStyle();
  const menu = useRecordMenu();
  const enabled = (e: LibraryEntry) => {
    const f = flipped()[e.id];
    return f && f.version === e.version ? f.on : dataOf(e).enabled !== false;
  };
  const anyModifier = () => (items.data ?? []).some((e) => dataOf(e).modifier);
  const modifier = () => (anyModifier() ? filter().modifier : "");
  const anyUncensored = () => (items.data ?? []).some((e) => e.uncensored);
  const uncensored = () => (anyUncensored() ? filter().uncensored : "");
  // Modifiers and add-ons lead either way. Updated lists the newest first, as its menu offers that
  // direction first; names break ties A–Z either way.
  const order = (by: Sort, sign: number) => (a: LibraryEntry, b: LibraryEntry) =>
    +!!dataOf(b).modifier - +!!dataOf(a).modifier ||
    sign * (by === "updated" ? (b.savedAt ?? 0) - (a.savedAt ?? 0) : byName(a, b)) ||
    byName(a, b);
  const shown = createMemo(() =>
    (items.data ?? [])
      .filter(
        (e) =>
          matches(`${e.name} ${e.id} ${e.description} ${dataOf(e).instruction ?? ""}`, q()) &&
          (!shownMenu() || usedIn(e).includes(shownMenu())) &&
          (!status() || enabled(e) === (status() === "enabled")) &&
          (!modifier() || dataOf(e).modifier === true) &&
          (!uncensored() || !!e.uncensored === (uncensored() === "yes")) &&
          reviewMatches(e, reviewed()),
      )
      .sort(order(sorting.by, sorting.descending ? -1 : 1)),
  );
  // A menu no longer offered narrows nothing.
  const shownMenu = () => (MENUS.some((m) => m.value === menuOf()) ? menuOf() : "");
  const groups = createMemo(() =>
    TYPES.map((k) => ({
      title: k.label,
      rows: shown().filter((e) => (dataOf(e).kind ?? "improve") === k.value),
    })).filter((g) => g.rows.length),
  );
  const revealed = useRevealed(groups, (g) => g.rows);
  /** Its menus, only where the heading doesn't say. */
  const narrower = (e: LibraryEntry, heading: string) => {
    const used = MENUS.filter((m) => usedIn(e).includes(m.value))
      .map((m) => m.label)
      .join(" & ");
    return used !== heading && used;
  };
  /** Its name, with its folder's where another of its type has the same, as every folder has a Pick for Me. */
  const titled = (e: LibraryEntry) => {
    const { group, kind } = dataOf(e);
    return group &&
      items.data?.some((o) => o.id !== e.id && o.name === e.name && dataOf(o).kind === kind)
      ? `${e.name} (${group})`
      : e.name;
  };
  const toggle = (e: LibraryEntry, on: boolean) =>
    void optimistic(save, () => {
      setFlipped((f) => ({ ...f, [e.id]: { version: e.version, on } }));
      return () =>
        setFlipped((f) => Object.fromEntries(Object.entries(f).filter(([id]) => id !== e.id)));
    })({
      ...e,
      data: { ...(e.data as object), enabled: on ? undefined : false } as JSONValue,
    }).catch(() => {});
  const importRecord = useImportRecord("styles");
  const remove = useDeleteItem();
  const selection = useSelection(() => shown().map((e) => e.id));
  const picked = () => shown().filter((e) => selection.has(e.id));
  const deleteSelected = () => {
    const entries = picked();
    confirmAction({
      title: "Delete Templates",
      action: "Delete",
      danger: true,
      body:
        entries.length === 1
          ? `${entries[0]!.name} is deleted.`
          : `${count(entries.length, "Template")} are deleted.`,
      run: () =>
        closeThen(selection.exit, () => {
          for (const e of entries) void remove.mutate(e).catch(() => {});
        }),
    });
  };
  const reset = () => {
    setStatus("");
    setReviewed("");
    setFilter({ modifier: "", uncensored: "" });
  };
  const facets = (): FilterFacet[] => {
    const all = items.data ?? [];
    const contentOptions = [
      ...(all.some((e) => !e.uncensored) || uncensored() === "no"
        ? [{ value: "no", label: "Censored" }]
        : []),
      ...(all.some((e) => e.uncensored) || uncensored() === "yes"
        ? [{ value: "yes", label: "Uncensored" }]
        : []),
    ];
    const hasMod = all.some((e) => dataOf(e).modifier);
    const hasPlain = all.some((e) => !dataOf(e).modifier);
    const rv = reviewFacet(all, reviewed(), setReviewed);
    const statusOptions = STATUSES.filter(
      (s) => status() === s.value || all.some((e) => enabled(e) === (s.value === "enabled")),
    );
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
      ...((hasMod && hasPlain) || modifier()
        ? [
            {
              title: "Modifier",
              value: modifier(),
              options: [{ value: "yes", label: "Modifiers" }],
              onChange: (modifier: string) => setFilter((f) => ({ ...f, modifier })),
            },
          ]
        : []),
      ...(rv ? [rv] : []),
      ...(statusOptions.length > 1 || status()
        ? [{ title: "Status", value: status(), options: statusOptions, onChange: setStatus }]
        : []),
    ];
  };
  return (
    <>
      <Toolbar
        q={q()}
        onQ={setQ}
        noun="Templates"
        start={
          <ShowMenu
            value={shownMenu()}
            options={[{ value: "", label: "All" }, ...MENUS]}
            onChange={setMenuOf}
          />
        }
        count={shown().length ? count(shown().length, "Template") : undefined}
        imports={<ItemButtons items={[importRecord]} />}
        select={<SelectButton selection={selection} disabled={!shown().length} />}
        primary={
          <Button
            variant="secondary"
            // An icon beside a desktop's search, which its name would leave too little room.
            label={desktop() ? "New Template" : undefined}
            onClick={() =>
              openEditor({
                entry: {
                  ...blank("styles"),
                  data: { kind: "improve", instruction: "" },
                },
                isNew: true,
              })
            }
          >
            <Icon of={Plus} />
            {!desktop() && "New Template"}
          </Button>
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
            active={+!!status() + +!!modifier() + +!!uncensored() + +!!reviewed()}
            disabled={!facets().length && !status() && !modifier() && !uncensored() && !reviewed()}
            onReset={reset}
          >
            <FilterFacets facets={facets()} />
          </FilterPopup>
        }
      />
      <FacetChips facets={facets()} onReset={reset} />
      <For
        each={revealed.groups()}
        keyed={(g) => g.title}
        fallback={
          <Empty>
            {q().trim() || shownMenu() || status() || modifier() || uncensored() || reviewed()
              ? "No Matches"
              : "No Templates"}
          </Empty>
        }
      >
        {(g) => (
          <Group collapsible title={g().title} note={g().rows.length}>
            <For each={revealed.rows(g())} keyed={(e) => e.id}>
              {(e) => (
                <RecordRow
                  name={titled(e())}
                  // With its folder it would take a phone two lines, where the rest take one.
                  oneLine={titled(e()) !== e().name}
                  flags={[
                    !enabled(e()) && "Disabled",
                    narrower(e(), g().title),
                    dataOf(e()).modifier &&
                      (dataOf(e()).kind === "improve" ? "Add-On" : "Modifier"),
                    e().uncensored &&
                      e().name.trim().toLowerCase() !== "uncensored" &&
                      "Uncensored",
                    reviewMark(e()),
                  ]}
                  meta={recordLine(e().description, firstLine(dataOf(e()).instruction))}
                  trailing={
                    <Switch
                      label={`Enable ${titled(e())}`}
                      checked={enabled(e())}
                      onChange={(on) => toggle(e(), on)}
                    />
                  }
                  menu={menu(e(), {
                    own: e().customised
                      ? [
                          {
                            label: "Restore Built-In Wording",
                            icon: <Icon of={RotateCcw} />,
                            onSelect: () => void restore.mutate(e()).catch(() => {}),
                          },
                        ]
                      : [],
                  })}
                  {...selectable(selection, e().id, () => openEditor({ entry: e() }))}
                />
              )}
            </For>
          </Group>
        )}
      </For>
      <Selected selection={selection} total={shown().length}>
        <MarkReviewed records={picked()} onDone={selection.exit} />
        <Show when={picked().some((e) => !enabled(e))}>
          <BulkButton onClick={() => picked().forEach((e) => toggle(e, true))}>Enable</BulkButton>
        </Show>
        <Show when={picked().some(enabled)}>
          <BulkButton onClick={() => picked().forEach((e) => toggle(e, false))}>Disable</BulkButton>
        </Show>
        <BulkButton danger onClick={deleteSelected}>
          Delete
        </BulkButton>
      </Selected>
    </>
  );
}
