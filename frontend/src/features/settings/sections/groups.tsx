import { Ellipsis } from "lucide";
import { createSignal, createStore, For, Show, snapshot } from "solid-js";

import type { StoreGroup } from "../../../api/types.gen";
import { useAdmin, useAdminChange } from "../../../queries/admin";
import { modelName, useModels } from "../../../queries/models";
import { Button } from "../../../ui/button";
import { Chips } from "../../../ui/chips";
import { Icon } from "../../../ui/icon";
import { Menu } from "../../../ui/menu";
import { DialogFooter, Modal } from "../../../ui/modal";
import { SwitchRow } from "../../../ui/switch";
import { TextField } from "../../../ui/text-field";
import { Group } from "../form";

const FEATURES: [string, string][] = [
  ["chat", "Chat"],
  ["civitai", "Civitai"],
  ["cloud", "Cloud Models"],
  ["compare", "Compare"],
  ["dream", "Dream"],
  ["library", "Library"],
  ["mcp", "MCP"],
  ["reddit", "Reddit"],
  ["taste", "Taste"],
];

const blank = (): StoreGroup => ({
  id: "",
  name: "",
  allModels: true,
  features: Object.fromEntries(FEATURES.map(([f]) => [f, true])),
  models: [],
});

/** Groups: which features and local models each group of people may use. */
export default function Groups() {
  const admin = useAdmin();
  const change = useAdminChange();
  const [editing, setEditing] = createSignal<StoreGroup | "new">();
  const people = (id: string) => admin.data?.accounts?.filter((a) => a.groupId === id).length ?? 0;
  return (
    <>
      <Group
        title="Groups"
        hint="New people join the default group."
        action={
          <Button size="sm" variant="tertiary" onClick={() => setEditing("new")}>
            New Group
          </Button>
        }
      >
        <For each={admin.data?.groups}>
          {(g) => (
            <div class="flex min-h-14 items-center gap-3 py-2">
              <div class="min-w-0 flex-1">
                <p class="truncate text-base md:text-sm">
                  {g.name}
                  <Show when={admin.data?.defaultGroup === g.id}>
                    <span class="chip chip--sm chip--default ml-2">Default</span>
                  </Show>
                </p>
                <p class="truncate text-xs text-muted">
                  {people(g.id)} {people(g.id) === 1 ? "person" : "people"} ·{" "}
                  {g.allModels ? "All models" : `${g.models?.length ?? 0} models`} ·{" "}
                  {Object.values(g.features ?? {}).filter(Boolean).length} features
                </p>
              </div>
              <Menu
                label={`${g.name}'s actions`}
                trigger={(p) => (
                  <Button {...p} variant="ghost" label={`More for ${g.name}`}>
                    <Icon of={Ellipsis} />
                  </Button>
                )}
                items={[
                  { label: "Edit", onSelect: () => setEditing(g) },
                  {
                    label: "Make Default",
                    disabled: admin.data?.defaultGroup === g.id,
                    onSelect: () => change.mutate({ op: "defaultGroup", group: g.id }),
                  },
                  {
                    label: "Delete",
                    danger: true,
                    divider: true,
                    onSelect: () => change.mutate({ op: "deleteGroup", group: g.id }),
                  },
                ]}
              />
            </div>
          )}
        </For>
      </Group>
      <Show when={editing()}>
        {(g) => (
          <Modal
            open
            onOpenChange={() => setEditing(undefined)}
            title={g() === "new" ? "New Group" : "Edit Group"}
            class="w-[min(32rem,calc(100vw-2rem))]"
          >
            <GroupEditor
              group={g() === "new" ? undefined : (g() as StoreGroup)}
              onDone={() => setEditing(undefined)}
            />
          </Modal>
        )}
      </Show>
    </>
  );
}

function GroupEditor(props: { group?: StoreGroup; onDone: () => void }) {
  const change = useAdminChange();
  const models = useModels();
  const [group, setGroup] = createStore<StoreGroup>((draft) => {
    Object.assign(draft, structuredClone(snapshot(props.group)) ?? blank());
  }, blank());
  const names = () => (models.data ?? []).map((m) => modelName(models.data, m.id));
  const save = (e: SubmitEvent) => {
    e.preventDefault();
    const id = group.id || group.name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
    change.mutate({ op: "group", isNew: !props.group, group: { ...snapshot(group), id } });
    props.onDone();
  };
  return (
    <form class="space-y-4 px-6 pb-5" onSubmit={save}>
      <TextField
        label="Name"
        value={group.name}
        onChange={(name) =>
          setGroup((g) => {
            g.name = name;
          })
        }
      />
      <div class="divide-y divide-separator rounded-lg bg-surface px-4">
        <For each={FEATURES}>
          {([f, label]) => (
            <SwitchRow
              label={label}
              checked={!!group.features?.[f]}
              onChange={(on) =>
                setGroup((g) => {
                  g.features = { ...g.features, [f]: on };
                })
              }
            />
          )}
        </For>
      </div>
      <div class="space-y-3 rounded-lg bg-surface px-4 pb-4">
        <SwitchRow
          label="All Local Models"
          checked={group.allModels}
          onChange={(on) =>
            setGroup((g) => {
              g.allModels = on;
            })
          }
        />
        <Show when={!group.allModels}>
          <Chips
            label="Local Models"
            options={names()}
            value={(group.models ?? []).map((id) => modelName(models.data, id))}
            onChange={(picked) =>
              setGroup((g) => {
                g.models = (models.data ?? [])
                  .filter((m) => picked.includes(modelName(models.data, m.id)))
                  .map((m) => m.id);
              })
            }
          />
        </Show>
      </div>
      <DialogFooter>
        <Button variant="tertiary" onClick={() => props.onDone()}>
          Cancel
        </Button>
        <Button type="submit" disabled={!group.name.trim()}>
          {props.group ? "Save" : "Create Group"}
        </Button>
      </DialogFooter>
    </form>
  );
}
