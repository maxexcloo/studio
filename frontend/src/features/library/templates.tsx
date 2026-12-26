import { Plus, RotateCcw } from "lucide";
import { createMemo, createSignal, For, Show } from "solid-js";

import type { JSONValue, LibraryEntry } from "../../api/types.gen";
import { kept } from "../../lib/entry";
import { count } from "../../lib/format";
import { persisted } from "../../lib/persisted";
import { firstLine, recordLine } from "../../lib/record-line";
import { useRevealed } from "../../lib/reveal";
import { matches } from "../../lib/search";
import { byName } from "../../lib/sort";
import { desktop } from "../../lib/viewport";
import { optimistic } from "../../queries/client";
import {
  useDeleteItem,
  useLibraryItems,
  useRestoreStyle,
  useSaveItem,
} from "../../queries/library";
import { hasPlugin, isAdmin, useMe } from "../../queries/settings";
import { FacetChips } from "../../ui/active-filters";
import { Button } from "../../ui/button";
import { confirmAction } from "../../ui/dialogs";
import { Empty } from "../../ui/empty";
import { type FilterFacet, FilterFacets, FilterPopup } from "../../ui/filter-popup";
import { Group, RecordRow } from "../../ui/group";
import { Icon } from "../../ui/icon";
import { ItemButtons } from "../../ui/menu";
import { ShowMenu } from "../../ui/show-menu";
import { SortMenu, type SortChoice } from "../../ui/sort-menu";
import { Switch } from "../../ui/switch";
import { Toolbar } from "../../ui/toolbar";
import { blank, openEditor } from "./editor";
import { typesFor } from "./fields";
import { useImportRecord, useRecordMenu } from "./menu";
import { dataOf, savedLine } from "./parts";
import { MarkReviewed, reviewFacet, reviewMark, reviewMatches } from "./review";
import { BulkButton, selectable, SelectButton, Selected, useSelection } from "./selection";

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
  const me = useMe();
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
          (!isAdmin(me) || reviewMatches(e, reviewed())),
      )
      .sort(order(sorting.by, sorting.descending ? -1 : 1)),
  );
  const types = () => typesFor((id) => hasPlugin(me, id));
  const has = (kind: string) => types().some((t) => t.value === kind);
  const menus = () =>
    MENUS.filter((m) => has(m.value === "edit" || m.value === "recreate" ? "change" : m.value));
  // A menu no longer offered narrows nothing.
  const shownMenu = () =>
    menus().length > 1 && menus().some((m) => m.value === menuOf()) ? menuOf() : "";
  const groups = createMemo(() =>
    types()
      .map((k) => ({
        title: k.label,
        rows: shown().filter((e) => (dataOf(e).kind ?? "improve") === k.value),
      }))
      .filter((g) => g.rows.length),
  );
  const revealed = useRevealed(groups, (g) => g.rows);
  /** What it does first, as models and LoRAs lead; its menus only where the heading doesn't say. */
  const meta = (e: LibraryEntry, heading: string) => {
    const used = MENUS.filter((m) => usedIn(e).includes(m.value))
      .map((m) => m.label)
      .join(" & ");
    const lead = [
      isAdmin(me) && reviewMark(e),
      recordLine(e.description, firstLine(dataOf(e).instruction)),
      used !== heading && used,
    ]
      .filter(Boolean)
      .join(" · ");
    const saved = savedLine(e);
    if (!lead) return saved;
    if (!saved) return lead;
    return (
      <>
        <span class="block">{lead}</span>
        <span class="block">{saved}</span>
      </>
    );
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
      run: () => {
        for (const e of entries) void remove.mutate(e).catch(() => {});
        selection.exit();
      },
    });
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
    const rv = isAdmin(me) ? reviewFacet(all, reviewed(), setReviewed) : undefined;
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
          // One menu leaves nothing to narrow to.
          <Show when={menus().length > 1}>
            <ShowMenu
              value={shownMenu()}
              options={[{ value: "", label: "All" }, ...menus()]}
              onChange={setMenuOf}
            />
          </Show>
        }
        count={shown().length ? count(shown().length, "Template") : undefined}
        imports={<ItemButtons items={importRecord()} />}
        select={
          <Show when={isAdmin(me)}>
            <SelectButton selection={selection} disabled={!shown().length} />
          </Show>
        }
        primary={
          <Show when={isAdmin(me)}>
            <Button
              variant="secondary"
              label={desktop() ? undefined : "New Template"}
              onClick={() =>
                openEditor({
                  entry: {
                    ...blank("styles"),
                    data: { kind: has("improve") ? "improve" : "animate", instruction: "" },
                  },
                  isNew: true,
                })
              }
            >
              <Icon of={Plus} />
              {/* A phone's row, the only one with an import too, has no room for words. */}
              <Show when={desktop()}>New Template</Show>
            </Button>
          </Show>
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
            onReset={() => {
              setStatus("");
              setReviewed("");
              setFilter({ modifier: "", uncensored: "" });
            }}
          >
            <FilterFacets facets={facets()} />
          </FilterPopup>
        }
      />
      <FacetChips facets={facets()} />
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
        {(g, i) => (
          <div class={i() ? "pt-5" : undefined}>
            <Group collapsible title={g().title} note={g().rows.length}>
              <For each={revealed.rows(g())} keyed={(e) => e.id}>
                {(e) => (
                  <RecordRow
                    name={e().name}
                    flags={[
                      !enabled(e()) && "Disabled",
                      dataOf(e()).modifier &&
                        (dataOf(e()).kind === "improve" ? "Add-On" : "Modifier"),
                      e().uncensored &&
                        e().name.trim().toLowerCase() !== "uncensored" &&
                        "Uncensored",
                    ]}
                    meta={meta(e(), g().title)}
                    wrapMeta
                    trailing={
                      <Show when={isAdmin(me)}>
                        <Switch
                          label={`Enable ${e().name}`}
                          checked={enabled(e())}
                          onChange={(on) => toggle(e(), on)}
                        />
                      </Show>
                    }
                    menu={menu(
                      e(),
                      [],
                      e().customised && isAdmin(me)
                        ? [
                            {
                              label: "Restore Built-In Wording",
                              icon: <Icon of={RotateCcw} />,
                              onSelect: () => void restore.mutate(e()).catch(() => {}),
                            },
                          ]
                        : [],
                    )}
                    {...selectable(selection, e().id, () => openEditor({ entry: e() }))}
                  />
                )}
              </For>
            </Group>
          </div>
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
