import { useNavigate } from "@solidjs/router";
import { Copy, Download, Globe } from "lucide";
import { createSignal, For, Show } from "solid-js";

import { count } from "../../lib/format";
import { desktop } from "../../lib/viewport";
import { useUsage } from "../../queries/admin";
import { useFleet, useRemoveFleetModel } from "../../queries/fleet";
import { useLibraryItems, useLibraryModels, useRadianceAction } from "../../queries/library";
import { modelName, useModels } from "../../queries/models";
import { hasPlugin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Confirm } from "../../ui/confirm";
import { Empty } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { DialogFooter, Modal } from "../../ui/modal";
import { openCivitai } from "../browse/open";
import { useModelInComposer } from "./compose";
import { Pending } from "./downloads";
import { blank, openEditor } from "./editor";
import { FleetDialog, type FleetEdit } from "./fleet";
import { GuideDialog } from "./guide-dialog";
import { Duplicates } from "./model-duplicates";
import {
  FACETS,
  kindOf,
  ModelControls,
  output,
  statusOf,
  type Card,
  type Facet,
  type Facets,
  type Filters,
} from "./model-view";
import { Heading, RecordRow, Rows, Toolbar } from "./parts";

/** Statuses get colour only when they need attention; loaded ones stay plain. */
const STATE: Record<string, [string, string]> = {
  loading: ["Loading", "chip--warning"],
  failed: ["Failed", "chip--danger"],
  parked: ["Parked", "chip--default"],
};

/** Models: Radiance's models with their state; administrators load, park and pin them. */
export function Models() {
  const navigate = useNavigate();
  const [q, setQ] = createSignal("");
  const [card, setCard] = createSignal<Card>();
  const [dupes, setDupes] = createSignal(false);
  const [filters, setFilters] = createSignal<Filters>({});
  const [sort, setSort] = createSignal("Type");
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
    let runs = 0;
    let failed = 0;
    for (const u of usage.data ?? [])
      if (u.model === id) {
        runs += u.completed + u.failed;
        failed += u.failed;
      }
    return runs ? { runs, failed } : undefined;
  };
  const familyOf = (id: string) => names.data?.find((m) => m.id === id)?.familyName;
  const civitaiOf = (id: string) => names.data?.find((m) => m.id === id)?.civitai;
  const entryOf = (id: string) => fleet()?.models?.find((e) => e.name === id);
  const usedOf = (id: string) => {
    const u = useOf(id);
    if (!u) return "No Runs";
    const failed = u.failed ? ` · ${Math.round((u.failed / u.runs) * 100)}% Failed` : "";
    return `${count(u.runs, "Run")}${failed}`;
  };
  const facetsOf = (m: Card): Facets => ({
    Family: familyOf(m.id) ?? "No Family",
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
    const by = sort(),
      search = q().trim().toLowerCase(),
      name = (m: Card) => modelName(names.data, m.id),
      byName = (a: Card, b: Card) => name(a).localeCompare(name(b)) * (by === "Name Z–A" ? -1 : 1),
      byFacet = (a: Card, b: Card) =>
        by === "Most Runs"
          ? (useOf(b.id)?.runs ?? 0) - (useOf(a.id)?.runs ?? 0)
          : by.startsWith("Name")
            ? 0
            : facetsOf(a)[by as Facet].localeCompare(facetsOf(b)[by as Facet]);
    return listed()
      .filter(
        (m) =>
          `${m.id} ${name(m)}`.toLowerCase().includes(search) &&
          FACETS.every((f) => !filters()[f] || facetsOf(m)[f] === filters()[f]),
      )
      .sort((a, b) => byFacet(a, b) || byName(a, b));
  };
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
      <Toolbar q={q()} onQ={setQ} noun="Models" stacked={hasPlugin(me, "civitai")}>
        <ModelControls
          filters={filters()}
          onFilter={(f, v) => setFilters((all) => ({ ...all, [f]: v }))}
          onSort={setSort}
          options={options()}
          sort={sort()}
        />
        <Button
          variant={desktop() ? "secondary" : "ghost"}
          label={desktop() ? undefined : "Duplicates"}
          onClick={() => setDupes(true)}
        >
          <Icon of={Copy} />
          <Show when={desktop()}>Duplicates</Show>
        </Button>
        <Button
          variant="ghost"
          label="Download All"
          onClick={() => location.assign("/api/plugins/library/export/models")}
        >
          <Icon of={Download} />
        </Button>
        <Show when={hasPlugin(me, "civitai")}>
          <Button variant="ghost" label="Civitai" onClick={() => openCivitai("model")}>
            <Icon of={Globe} />
          </Button>
        </Show>
      </Toolbar>
      <Pending directories={["models"]} />
      <Show when={cards().length}>
        <Heading>{count(cards().length, "Model")}</Heading>
      </Show>
      <Show
        when={cards().length}
        fallback={
          <Empty>
            {q().trim() || FACETS.some((f) => filters()[f]) ? "No models match." : "No models yet."}
          </Empty>
        }
      >
        <Rows>
          <For each={cards()}>
            {(m) => (
              <RecordRow
                name={modelName(names.data, m.id)}
                flags={m.pinned ? ["Pinned"] : []}
                meta={[kindOf(m), familyOf(m.id), guideOf(m.id), usedOf(m.id)]
                  .filter(Boolean)
                  .join(" · ")}
                onOpen={() => editModel(m)}
                trailing={
                  <Show when={m.state && STATE[m.state]}>
                    {(s) => <span class={["chip chip--sm shrink-0", s()[1]]}>{s()[0]}</span>}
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
                  ...(civitaiOf(m.id)
                    ? [
                        {
                          label: "Open Civitai Page",
                          onSelect: () => open(civitaiOf(m.id), "_blank"),
                        },
                      ]
                    : []),
                  { label: "Radiance Card…", divider: !entryOf(m.id), onSelect: () => setCard(m) },
                ]}
              />
            )}
          </For>
        </Rows>
      </Show>
      <Show when={card()}>
        {(m) => (
          <Modal
            open
            onOpenChange={() => setCard(undefined)}
            title={modelName(names.data, m().id)}
            size="lg"
          >
            <div class="space-y-3 px-6 pb-5 text-sm">
              <p class="text-muted">Radiance owns this card; Studio shows it as it is.</p>
              <pre class="max-h-72 overflow-auto rounded-md bg-default p-3 text-xs">
                {JSON.stringify(m(), null, 2)}
              </pre>
              <DialogFooter>
                <Button onClick={() => setCard(undefined)}>Done</Button>
              </DialogFooter>
            </div>
          </Modal>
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
