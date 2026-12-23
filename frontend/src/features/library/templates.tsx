import { Plus, RotateCcw } from "lucide";
import { createMemo, createSignal, For, Show } from "solid-js";

import type { JSONValue, LibraryEntry } from "../../api/types.gen";
import { kept } from "../../lib/entry";
import { persisted } from "../../lib/persisted";
import { firstLine, recordLine } from "../../lib/record-line";
import { useRevealed } from "../../lib/reveal";
import { matches } from "../../lib/search";
import { byName } from "../../lib/sort";
import { optimistic } from "../../queries/client";
import { useLibraryItems, useRestoreStyle, useSaveItem } from "../../queries/library";
import { hasPlugin, isAdmin, useMe } from "../../queries/settings";
import { ActiveFilters, FilterChip } from "../../ui/active-filters";
import { Button } from "../../ui/button";
import { Empty } from "../../ui/empty";
import { FilterFacets, FilterPopup } from "../../ui/filter-popup";
import { Group, RecordRow } from "../../ui/group";
import { Icon } from "../../ui/icon";
import { ItemButtons } from "../../ui/menu";
import { SortMenu, type SortChoice } from "../../ui/sort-menu";
import { Switch } from "../../ui/switch";
import { Toolbar } from "../../ui/toolbar";
import { blank, openEditor } from "./editor";
import { typesFor } from "./fields";
import { useImportRecord, useRecordMenu } from "./menu";
import { dataOf, savedLine } from "./parts";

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
  [{ value: "name", label: "Name", order: ["A–Z", "Z–A"] }],
  [{ value: "updated", label: "Updated", order: ["Newest First", "Oldest First"] }],
];
const [sorting, setSorting] = persisted("library-templates-sort", {
  by: "name" as Sort,
  descending: false,
});
const [filter, setFilter] = persisted("library-templates-filter", { modifier: "", uncensored: "" });
const labelOf = (list: { value: string; label: string }[], value: string) =>
  list.find((o) => o.value === value)?.label ?? "";

/** Templates: the instructions behind Animate, Edit, Recreate and Improve Prompt, the built-ins among them. */
export function Templates() {
  const [q, setQ] = kept("templates:q", "");
  const [menuOf, setMenuOf] = createSignal("");
  const [status, setStatus] = createSignal("");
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
  const modifier = () => (anyModifier() ? filter.modifier : "");
  const anyUncensored = () => (items.data ?? []).some((e) => e.uncensored);
  const uncensored = () => (anyUncensored() ? filter.uncensored : "");
  // Updated lists the newest first, as its menu offers that direction first; names break ties A–Z either way.
  const order = (by: Sort, sign: number) => (a: LibraryEntry, b: LibraryEntry) =>
    sign * (by === "updated" ? (b.savedAt ?? 0) - (a.savedAt ?? 0) : byName(a, b)) || byName(a, b);
  const shown = createMemo(() =>
    (items.data ?? [])
      .filter(
        (e) =>
          matches(`${e.name} ${e.id} ${e.description} ${dataOf(e).instruction ?? ""}`, q()) &&
          (!menuOf() || usedIn(e).includes(menuOf())) &&
          (!status() || enabled(e) === (status() === "enabled")) &&
          (!modifier() || dataOf(e).modifier === true) &&
          (!uncensored() || e.uncensored),
      )
      .sort(order(sorting.by, sorting.descending ? -1 : 1)),
  );
  const types = () => typesFor((id) => hasPlugin(me, id));
  const has = (kind: string) => types().some((t) => t.value === kind);
  const menus = () =>
    MENUS.filter((m) => has(m.value === "edit" || m.value === "recreate" ? "change" : m.value));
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
    return [
      recordLine(e.description, firstLine(dataOf(e).instruction)),
      used !== heading && used,
      dataOf(e).modifier && "Modifier",
      savedLine(e),
    ]
      .filter(Boolean)
      .join(" · ");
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
  return (
    <>
      <Toolbar
        q={q()}
        onQ={setQ}
        noun="Templates"
        imports={<ItemButtons items={importRecord()} />}
        primary={
          <Show when={isAdmin(me)}>
            <Button
              variant="secondary"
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
              New Template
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
            active={+!!menuOf() + +!!status() + +!!modifier() + +!!uncensored()}
            onReset={() => {
              setMenuOf("");
              setStatus("");
              setFilter({ modifier: "", uncensored: "" });
            }}
          >
            <FilterFacets
              facets={[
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
                ...(anyModifier()
                  ? [
                      {
                        title: "Modifier",
                        value: modifier(),
                        options: [{ value: "yes", label: "Modifiers" }],
                        onChange: (modifier: string) => setFilter({ modifier }),
                      },
                    ]
                  : []),
                { title: "Status", value: status(), options: STATUSES, onChange: setStatus },
                // One menu leaves nothing to narrow to.
                ...(menus().length > 1
                  ? [{ title: "Used In", value: menuOf(), options: menus(), onChange: setMenuOf }]
                  : []),
              ]}
            />
          </FilterPopup>
        }
      />
      <ActiveFilters active={menuOf() || status() || modifier() || uncensored()}>
        <Show when={menuOf()}>
          {(m) => <FilterChip label={labelOf(MENUS, m())} onRemove={() => setMenuOf("")} />}
        </Show>
        <Show when={status()}>
          {(s) => <FilterChip label={labelOf(STATUSES, s())} onRemove={() => setStatus("")} />}
        </Show>
        <Show when={modifier()}>
          <FilterChip label="Modifiers" onRemove={() => setFilter({ modifier: "" })} />
        </Show>
        <Show when={uncensored()}>
          <FilterChip label="Uncensored" onRemove={() => setFilter({ uncensored: "" })} />
        </Show>
      </ActiveFilters>
      <For
        each={revealed.groups()}
        keyed={(g) => g.title}
        fallback={
          <Empty>
            {q().trim() || menuOf() || status() || modifier() || uncensored()
              ? "No templates match."
              : "No templates yet."}
          </Empty>
        }
      >
        {(g) => (
          <Group title={g().title}>
            <For each={revealed.rows(g())} keyed={(e) => e.id}>
              {(e) => (
                <RecordRow
                  name={e().name}
                  flags={[
                    !enabled(e()) && "Disabled",
                    e().uncensored &&
                      e().name.trim().toLowerCase() !== "uncensored" &&
                      "Uncensored",
                  ]}
                  meta={meta(e(), g().title)}
                  onOpen={() => openEditor({ entry: e() })}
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
                            description: "Saves Studio's own wording as its next version.",
                            icon: <Icon of={RotateCcw} />,
                            onSelect: () => void restore.mutate(e()).catch(() => {}),
                          },
                        ]
                      : [],
                  )}
                />
              )}
            </For>
          </Group>
        )}
      </For>
    </>
  );
}
