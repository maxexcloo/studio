import { useNavigate } from "@solidjs/router";
import { Copy } from "lucide";
import { createSignal, For, Show } from "solid-js";

import { count } from "../../lib/format";
import { persisted } from "../../lib/persisted";
import { desktop } from "../../lib/viewport";
import { useUsage } from "../../queries/admin";
import { useFleet, useRemoveFleetModel } from "../../queries/fleet";
import { useLibraryItems, useLibraryModels, useRadianceAction } from "../../queries/library";
import { modelName, useModels } from "../../queries/models";
import { useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Chip } from "../../ui/chips";
import { Confirm } from "../../ui/confirm";
import { Empty } from "../../ui/empty";
import { Group, RecordRow } from "../../ui/group";
import { Icon } from "../../ui/icon";
import { SortMenu } from "../../ui/sort-menu";
import { useBrowseItems } from "../browse/entries";
import { useModelInComposer } from "./compose";
import { AddFile, Pending } from "./downloads";
import { blank, openEditor } from "./editor";
import { FleetDialog, type FleetEdit } from "./fleet";
import { GuideDialog } from "./guide-dialog";
import { Duplicates } from "./model-duplicates";
import {
  FACETS,
  kindOf,
  ModelFilterChips,
  ModelFilters,
  output,
  RadianceCard,
  SORTS,
  statusOf,
  type Card,
  type Facet,
  type Facets,
  type Filters,
  type ModelSort,
} from "./model-view";
import { ImportExport, Toolbar } from "./parts";

/** Statuses get colour only when they need attention; loaded ones stay plain. */
const STATE: Record<string, [string, "default" | "warning" | "danger"]> = {
  loading: ["Loading", "warning"],
  failed: ["Failed", "danger"],
  parked: ["Parked", "default"],
};

const [sorting, setSorting] = persisted("library-models-sort", {
  by: "Type" as ModelSort,
  descending: false,
});

/** Models: Radiance's models with their state; administrators load, park and pin them. */
export function Models() {
  const navigate = useNavigate();
  const [q, setQ] = createSignal("");
  const [card, setCard] = createSignal<Card>();
  const [dupes, setDupes] = createSignal(false);
  const [filters, setFilters] = createSignal<Filters>({});
  const browse = useBrowseItems();
  const models = useLibraryModels();
  const names = useModels();
  const act = useRadianceAction();
  const fleet = useFleet();
  const records = useLibraryItems(() => "models");
  const bindings = useLibraryItems(() => "guide-bindings");
  const guides = useLibraryItems(() => "guides");
  const [guiding, setGuiding] = createSignal<string>();
  const bindingOf = (id: string) => bindings.data?.find((b) => b.id === id);
  const guideOf = (id: string) => {
    const g = (bindingOf(id)?.data as { guide?: string } | undefined)?.guide;
    return guides.data?.find((e) => e.id === g)?.name;
  };
  const [edit, setEdit] = createSignal<FleetEdit>();
  const [removing, setRemoving] = createSignal<string>();
  const removeEntry = useRemoveFleetModel();
  const me = useMe();
  const usage = useUsage(
    () => 30,
    () => String(me.data?.id ?? ""),
  );
  const useOf = (id: string) => {
    const mine = (usage.data ?? []).filter((u) => u.model === id);
    const failed = mine.reduce((n, u) => n + u.failed, 0);
    const runs = failed + mine.reduce((n, u) => n + u.completed, 0);
    return runs ? { runs, failed } : undefined;
  };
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
  const options = () =>
    Object.fromEntries(
      FACETS.map((f) => [f, [...new Set(listed().map((m) => facetsOf(m)[f]))].sort()]),
    ) as Record<Facet, string[]>;
  const cards = () => {
    const by = sorting.by,
      search = q().trim().toLowerCase(),
      name = (m: Card) => modelName(names.data, m.id),
      byName = (a: Card, b: Card) => name(a).localeCompare(name(b)),
      byField = (a: Card, b: Card) =>
        by === "Runs"
          ? (useOf(a.id)?.runs ?? 0) - (useOf(b.id)?.runs ?? 0)
          : by === "Name"
            ? 0
            : facetsOf(a)[by].localeCompare(facetsOf(b)[by]);
    return listed()
      .filter(
        (m) =>
          `${m.id} ${name(m)}`.toLowerCase().includes(search) &&
          FACETS.every((f) => !filters()[f] || facetsOf(m)[f] === filters()[f]),
      )
      .sort((a, b) => (sorting.descending ? -1 : 1) * (byField(a, b) || byName(a, b)));
  };
  const onFilter = (f: Facet, v?: string) => void setFilters((all) => ({ ...all, [f]: v }));
  const editModel = (m: Card) => {
    const saved = records.data?.find((r) => r.id === m.id);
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
            isNew: true,
          },
    );
  };
  return (
    <>
      <Toolbar q={q()} onQ={setQ} noun="Models">
        <SortMenu
          groups={SORTS}
          value={sorting.by}
          onChange={(by) => setSorting({ by, descending: by === "Runs" })}
          descending={sorting.descending}
          onDescending={(descending) => setSorting({ descending })}
        />
        <ModelFilters filters={filters()} onFilter={onFilter} options={options()} />
        <Button
          variant="ghost"
          label={desktop() ? undefined : "Duplicates"}
          onClick={() => setDupes(true)}
        >
          <Icon of={Copy} />
          <Show when={desktop()}>Duplicates</Show>
        </Button>
        <ImportExport
          items={[
            ...browse({ civitai: "model", reddit: false }),
            {
              section: "Export",
              label: "Export Models",
              onSelect: () => location.assign("/api/plugins/library/export/models"),
            },
          ]}
        />
        <AddFile folder="models" />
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
                  { label: "Edit", onSelect: () => editModel(m) },
                  { label: "Guide…", onSelect: () => setGuiding(m.id) },
                  {
                    label: "Load",
                    divider: true,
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
                          divider: true,
                          onSelect: () =>
                            setEdit({ version: fleet()!.version, entry: entryOf(m.id)! }),
                        },
                        {
                          label: "Remove from Radiance",
                          danger: true,
                          onSelect: () => setRemoving(m.id),
                        },
                      ]
                    : []),
                  {
                    label: "Civitai Page",
                    disabled: !named(m.id)?.civitai,
                    onSelect: () => open(named(m.id)?.civitai, "_blank"),
                  },
                  { label: "Radiance Card…", divider: !entryOf(m.id), onSelect: () => setCard(m) },
                ]}
              />
            )}
          </For>
        </Group>
      </Show>
      <Show when={card()}>
        {(m) => (
          <RadianceCard
            card={m()}
            title={modelName(names.data, m().id)}
            onClose={() => setCard(undefined)}
          />
        )}
      </Show>
      <Show when={guiding()} keyed>
        {(id) => (
          <GuideDialog model={id} binding={bindingOf(id)} onClose={() => setGuiding(undefined)} />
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
      <Show when={dupes()}>
        <Duplicates onClose={() => setDupes(false)} />
      </Show>
    </>
  );
}
