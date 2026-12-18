import { useNavigate } from "@solidjs/router";
import { createMemo, createSignal, For, Show } from "solid-js";

import { count } from "../../lib/format";
import { persisted } from "../../lib/persisted";
import { byName } from "../../lib/sort";
import { useUsage } from "../../queries/admin";
import { useFleet, useRemoveFleetModel } from "../../queries/fleet";
import { useLibraryItems, useLibraryModels, useRadianceAction } from "../../queries/library";
import { modelName, useModels } from "../../queries/models";
import { useMe } from "../../queries/settings";
import { Chip } from "../../ui/chips";
import { Confirm } from "../../ui/confirm";
import { Empty } from "../../ui/empty";
import { Group, RecordRow } from "../../ui/group";
import type { MenuItem } from "../../ui/menu";
import { SortMenu } from "../../ui/sort-menu";
import { useBrowseItems } from "../browse/entries";
import { CloudModels } from "./cloud-models";
import { useModelInComposer } from "./compose";
import { AddFile, Pending } from "./downloads";
import { blank, openEditor } from "./editor";
import { FleetDialog, type FleetEdit } from "./fleet";
import { openGuide } from "./guide";
import { useImportRecord, useRecordMenu } from "./menu";
import { Duplicates } from "./model-duplicates";
import {
  FACETS,
  kindOf,
  ModelFilterChips,
  ModelFilters,
  output,
  RadianceCard,
  SORTS,
  STATE,
  statusOf,
  type Card,
  type Facet,
  type Facets,
  type Filters,
  type ModelSort,
} from "./model-view";
import { ImportExport, Toolbar } from "./parts";

const [sorting, setSorting] = persisted("library-models-sort", {
  by: "Type" as ModelSort,
  descending: false,
});

/** Models: Radiance's models with their state; administrators load, park and pin them. */
export function Models() {
  const navigate = useNavigate();
  const [q, setQ] = createSignal("");
  const [card, setCard] = createSignal<Card>();
  const [filters, setFilters] = createSignal<Filters>({});
  const browse = useBrowseItems();
  const models = useLibraryModels();
  const names = useModels();
  const act = useRadianceAction();
  const fleet = useFleet();
  const records = useLibraryItems(() => "models");
  const guides = useLibraryItems(() => "guides");
  // A model's guide is filed under its family, or its own ID without one.
  const keyOf = (id: string) => named(id)?.family || id;
  const guideOf = (id: string) => guides.data?.find((g) => g.id === keyOf(id))?.name;
  const [edit, setEdit] = createSignal<FleetEdit>();
  const [removing, setRemoving] = createSignal<string>();
  const removeEntry = useRemoveFleetModel();
  const me = useMe();
  const usage = useUsage(
    () => 30,
    () => String(me.data?.id ?? ""),
  );
  const runs = createMemo(() => {
    const all = new Map<string, { runs: number; failed: number }>();
    for (const u of usage.data ?? []) {
      const r = all.get(u.model) ?? { runs: 0, failed: 0 };
      all.set(u.model, { runs: r.runs + u.completed + u.failed, failed: r.failed + u.failed });
    }
    return all;
  });
  const useOf = (id: string) => (runs().get(id)?.runs ? runs().get(id) : undefined);
  const named = (id: string) => names.data?.find((m) => m.id === id);
  const entryOf = (id: string) => fleet()?.models?.find((e) => e.name === id);
  const usedOf = (id: string) => {
    const u = useOf(id);
    if (!u) return "No Runs";
    const failed = u.failed ? ` · ${Math.round((u.failed / u.runs) * 100)}% Failed` : "";
    return `${count(u.runs, "Run")}${failed}`;
  };
  const facetsOf = (m: Card): Facets => ({
    Family: named(m.id)?.familyName ?? "No Family",
    Guide: guideOf(m.id) ?? "No Guide",
    Status: statusOf(m),
    Type: kindOf(m) ?? "Other",
  });
  const listed = () => (models.data ?? []).map((row) => row.model as unknown as Card);
  const options = createMemo(
    () =>
      Object.fromEntries(
        FACETS.map((f) => [f, [...new Set(listed().map((m) => facetsOf(m)[f]))].sort()]),
      ) as Record<Facet, string[]>,
  );
  const cards = createMemo(() => {
    const by = sorting.by,
      sign = sorting.descending ? -1 : 1,
      search = q().trim().toLowerCase(),
      chosen = filters();
    // Each row's sort keys, worked out once rather than inside the comparator.
    const rows = listed()
      .map((m) => ({ m, name: modelName(names.data, m.id), facets: facetsOf(m) }))
      .filter(
        (r) =>
          [
            r.m.id,
            r.name,
            records.data?.find((e) => e.id === r.m.id)?.description,
            ...Object.values(r.facets),
          ]
            .join(" ")
            .toLowerCase()
            .includes(search) && FACETS.every((f) => !chosen[f] || r.facets[f] === chosen[f]),
      )
      .map((r) => ({ ...r, runs: useOf(r.m.id)?.runs ?? 0 }));
    const byField = (a: (typeof rows)[number], b: (typeof rows)[number]) =>
      by === "Runs"
        ? a.runs - b.runs
        : by === "Name"
          ? 0
          : a.facets[by].localeCompare(b.facets[by]);
    return rows.sort((a, b) => sign * (byField(a, b) || byName(a, b))).map((r) => r.m);
  });
  const onFilter = (f: Facet, v?: string) => void setFilters((all) => ({ ...all, [f]: v }));
  const savedOf = (id: string) => records.data?.find((r) => r.id === id);
  const recordMenu = useRecordMenu();
  const importRecord = useImportRecord("models");
  // The model's own items, A–Z, and its Radiance group in lifecycle order.
  const extras = (m: Card): MenuItem[] => [
    {
      label: "Guide…",
      onSelect: () =>
        openGuide(guides.data, keyOf(m.id), named(m.id)?.familyName ?? modelName(names.data, m.id)),
    },
    {
      label: "Open Source Page",
      disabled: !named(m.id)?.civitai,
      onSelect: () => open(named(m.id)?.civitai, "_blank", "noreferrer"),
    },
    { label: "Radiance Card…", onSelect: () => setCard(m) },
  ];
  const radiance = (m: Card): MenuItem[] => [
    {
      label: "Load",
      disabled: m.state === "resident",
      onSelect: () => act.mutate({ name: m.id, action: "load" }),
    },
    {
      label: "Park",
      disabled: m.state !== "resident",
      onSelect: () => act.mutate({ name: m.id, action: "park" }),
    },
    {
      label: "Unload",
      disabled: m.state !== "resident" && m.state !== "parked",
      onSelect: () => act.mutate({ name: m.id, action: "unload" }),
    },
    {
      label: m.pinned ? "Unpin" : "Pin",
      onSelect: () => act.mutate({ name: m.id, action: m.pinned ? "unpin" : "pin" }),
    },
    ...(entryOf(m.id)
      ? [
          {
            label: "Edit Radiance…",
            onSelect: () => setEdit({ version: fleet()!.version, entry: entryOf(m.id)! }),
          },
          { label: "Remove from Radiance", danger: true, onSelect: () => setRemoving(m.id) },
        ]
      : []),
  ];
  const editModel = (m: Card) => {
    const saved = savedOf(m.id);
    openEditor(
      saved
        ? { entry: saved }
        : {
            entry: {
              ...blank("models"),
              id: m.id,
              name: modelName(names.data, m.id),
              data: { kind: output(m) ?? (m.capabilities?.chat ? "chat" : "image") },
            },
          },
    );
  };
  return (
    <>
      <Toolbar q={q()} onQ={setQ} noun="Models" action={<AddFile folder="models" />}>
        <SortMenu
          groups={SORTS}
          value={sorting.by}
          onChange={(by) => setSorting({ by })}
          descending={sorting.descending}
          onDescending={(descending) => setSorting({ descending })}
        />
        <ModelFilters filters={filters()} onFilter={onFilter} options={options()} />
        <Duplicates />
        <ImportExport
          items={[
            ...browse({ civitai: "model", reddit: false }),
            ...importRecord(),
            {
              section: "Export",
              label: "Export Models",
              onSelect: () => location.assign("/api/plugins/library/export/models"),
            },
          ]}
        />
      </Toolbar>
      <ModelFilterChips filters={filters()} onFilter={onFilter} />
      <Pending directories={["models"]} />
      <Show
        when={cards().length}
        fallback={
          <Empty>
            {q().trim() || FACETS.some((f) => filters()[f]) ? "No models match." : "No models yet."}
          </Empty>
        }
      >
        <Group title={count(cards().length, "Model")}>
          <For each={cards()}>
            {(m) => (
              <RecordRow
                name={modelName(names.data, m.id)}
                flags={[m.pinned && "Pinned"]}
                meta={[kindOf(m), named(m.id)?.familyName, guideOf(m.id), usedOf(m.id)]
                  .filter((v, i, all) => v && all.indexOf(v) === i)
                  .join(" · ")}
                onOpen={() => editModel(m)}
                trailing={
                  <Show when={m.state ? STATE[m.state] : undefined}>
                    {(s) => (
                      <Chip size="sm" tone={s()[1]}>
                        {(m.state === "failed" && entryOf(m.id)?.problem) || s()[0]}
                      </Chip>
                    )}
                  </Show>
                }
                menu={[
                  ...(output(m)
                    ? [
                        {
                          label: "Use in Composer",
                          onSelect: () => {
                            useModelInComposer(output(m)!, m.id);
                            navigate("/create");
                          },
                        },
                      ]
                    : []),
                  ...(savedOf(m.id)
                    ? recordMenu(savedOf(m.id)!, extras(m), radiance(m))
                    : [
                        { label: "Edit", onSelect: () => editModel(m) },
                        ...extras(m),
                        ...radiance(m).map((item, i) => (i ? item : { ...item, divider: true })),
                      ]),
                ]}
              />
            )}
          </For>
        </Group>
      </Show>
      <CloudModels q={q()} filtered={FACETS.some((f) => filters()[f])} />
      <Show when={card()}>
        {(m) => (
          <RadianceCard
            card={m()}
            title={modelName(names.data, m().id)}
            onClose={() => setCard(undefined)}
          />
        )}
      </Show>
      <Show when={edit()} keyed>
        {(e) => <FleetDialog edit={e} onClose={() => setEdit(undefined)} />}
      </Show>
      <Confirm
        open={!!removing()}
        onOpenChange={() => setRemoving(undefined)}
        title="Remove from Radiance"
        action="Remove"
        danger
        onConfirm={() => removeEntry.mutate({ name: removing()!, version: fleet()!.version })}
      >
        <p>Radiance stops serving {removing()}; its file stays in Library › Files.</p>
      </Confirm>
    </>
  );
}
