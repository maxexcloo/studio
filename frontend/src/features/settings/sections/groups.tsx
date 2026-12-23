import { Check, Pencil, Trash2 } from "lucide";
import {
  createMemo,
  createSignal,
  createStore,
  createUniqueId,
  For,
  Show,
  snapshot,
  untrack,
} from "solid-js";

import { MAX_GROUP_NAME, type StoreFeature, type StoreGroup } from "../../../api/types.gen";
import { count } from "../../../lib/format";
import { sortedBy } from "../../../lib/sort";
import { useAdmin, useAdminChange } from "../../../queries/admin";
import { useModelNameOrId, useModels } from "../../../queries/models";
import { hasPlugin, useMe } from "../../../queries/settings";
import { Button } from "../../../ui/button";
import { Chips } from "../../../ui/chips";
import { Confirm } from "../../../ui/confirm";
import { Group, ListFooter, RecordRow } from "../../../ui/group";
import { Icon } from "../../../ui/icon";
import { DialogFooter, Modal } from "../../../ui/modal";
import { SwitchRow } from "../../../ui/switch";
import { TextField } from "../../../ui/text-field";

/** The features a group can grant here: none whose plugin is off. */
function useOffered() {
  const admin = useAdmin();
  const me = useMe();
  return () => (admin.data?.features ?? []).filter((f) => !f.needs || hasPlugin(me, f.needs));
}

/** Groups: which features and local models each group of people may use. */
export default function Groups() {
  const admin = useAdmin();
  const offered = useOffered();
  const change = useAdminChange();
  const [editing, setEditing] = createSignal<StoreGroup | "new">();
  const [deleting, setDeleting] = createSignal<StoreGroup>();
  // Kept while its dialog closes.
  const edited = createMemo((prev?: StoreGroup | "new") => editing() ?? prev);
  const people = (id: string) => admin.data?.accounts?.filter((a) => a.groupId === id).length ?? 0;
  return (
    <>
      <Group title="Groups" hint="New people join the default group.">
        <For each={sortedBy(admin.data?.groups, (g) => g.name)}>
          {(g) => (
            <RecordRow
              name={g.name}
              flags={[admin.data?.defaultGroup === g.id && "Default"]}
              meta={`${count(people(g.id), "person", "people")} · ${
                g.allModels ? "All models" : count(g.models?.length ?? 0, "model")
              } · ${count(offered().filter((f) => g.features?.[f.key]).length, "feature")}`}
              onOpen={() => setEditing(g)}
              menu={[
                { label: "Edit", icon: <Icon of={Pencil} />, onSelect: () => setEditing(g) },
                {
                  label: "Make Default",
                  description: "New accounts join this group.",
                  icon: <Icon of={Check} />,
                  disabled: admin.data?.defaultGroup === g.id,
                  onSelect: () => change.mutate({ op: "defaultGroup", group: g.id }),
                },
                {
                  label: "Delete",
                  icon: <Icon of={Trash2} />,
                  danger: true,
                  divider: true,
                  // Studio keeps the default group and any group with people in it.
                  disabled: admin.data?.defaultGroup === g.id || people(g.id) > 0,
                  onSelect: () => setDeleting(g),
                },
              ]}
            />
          )}
        </For>
        <ListFooter
          action={
            <Button size="sm" variant="secondary" onClick={() => setEditing("new")}>
              New Group
            </Button>
          }
        />
      </Group>
      <Confirm
        open={!!deleting()}
        onOpenChange={(open) => !open && setDeleting(undefined)}
        title="Delete Group"
        action="Delete"
        danger
        onConfirm={() => change.mutate({ op: "deleteGroup", group: deleting()!.id })}
      >
        {deleting()?.name} is deleted. This can't be undone.
      </Confirm>
      <Show when={edited()} keyed>
        {(g) => (
          <GroupEditor
            open={!!editing()}
            group={g === "new" ? undefined : g}
            onDone={() => setEditing(undefined)}
          />
        )}
      </Show>
    </>
  );
}

const blank = (features?: StoreFeature[] | null): StoreGroup => ({
  id: "",
  name: "",
  allModels: true,
  features: Object.fromEntries((features ?? []).map((f) => [f.key, true])),
  models: [],
});

function GroupEditor(props: { open: boolean; group?: StoreGroup; onDone: () => void }) {
  const admin = useAdmin();
  const offered = useOffered();
  const change = useAdminChange();
  const models = useModels(),
    modelName = useModelNameOrId();
  // A copy taken once: a refresh while the form is open leaves its changes be.
  const [group, setGroup] = createStore<StoreGroup>(
    untrack(() => structuredClone(snapshot(props.group)) ?? blank(admin.data?.features)),
  );
  const form = createUniqueId();
  const names = () => (models.data ?? []).map((m) => m.name).toSorted((a, b) => a.localeCompare(b));
  const save = async (e: SubmitEvent) => {
    e.preventDefault();
    const id = group.id || group.name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
    try {
      await change.mutate({ op: "group", isNew: !props.group, group: { ...snapshot(group), id } });
    } catch {
      return; // The failure shows as a notice; the dialog stays for another try.
    }
    props.onDone();
  };
  return (
    <Modal
      open={props.open}
      onOpenChange={() => props.onDone()}
      title={props.group ? "Edit Group" : "New Group"}
      size="lg"
      footer={
        <DialogFooter>
          <Button variant="tertiary" onClick={() => props.onDone()}>
            Cancel
          </Button>
          <Button type="submit" form={form} disabled={!group.name.trim() || change.isPending}>
            {props.group ? "Save" : "Create Group"}
          </Button>
        </DialogFooter>
      }
    >
      <form id={form} class="space-y-4" onSubmit={save}>
        <TextField
          label="Name"
          maxLength={MAX_GROUP_NAME}
          value={group.name}
          onChange={(name) =>
            setGroup((g) => {
              g.name = name;
            })
          }
        />
        <div class="divide-y divide-separator rounded-lg bg-(--card-surface) px-4">
          <For each={sortedBy(offered(), (f) => f.label)}>
            {(f) => (
              <SwitchRow
                label={f.label}
                hint={f.description}
                checked={!!group.features?.[f.key]}
                onChange={(on) =>
                  setGroup((g) => {
                    g.features = { ...g.features, [f.key]: on };
                  })
                }
              />
            )}
          </For>
        </div>
        <div
          class={["space-y-3 rounded-lg bg-(--card-surface) px-4", { "pb-4": !group.allModels }]}
        >
          <SwitchRow
            label="All Local Models"
            hint="Off, the group uses only the models picked below."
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
              value={(group.models ?? []).map(modelName)}
              onChange={(picked) =>
                setGroup((g) => {
                  g.models = (models.data ?? [])
                    .filter((m) => picked.includes(m.name))
                    .map((m) => m.id);
                })
              }
            />
          </Show>
        </div>
      </form>
    </Modal>
  );
}
