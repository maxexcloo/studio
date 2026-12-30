import { Check, Pencil, Plus, Trash2 } from "lucide";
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
import { matches } from "../../../lib/lists/search";
import { sortedBy } from "../../../lib/lists/sort";
import { count } from "../../../lib/values/format";
import { useAdmin } from "../../../queries/account/admin";
import { hasPlugin, useMe } from "../../../queries/account/settings";
import { localModel, useModels } from "../../../queries/models/models";
import { Toolbar } from "../../../ui/bars/toolbar";
import { Button } from "../../../ui/buttons/button";
import { Confirm } from "../../../ui/dialogs/confirm";
import { SwitchRow } from "../../../ui/fields/switch";
import { TextField } from "../../../ui/fields/text-field";
import { DialogFooter, Modal } from "../../../ui/layers/modal";
import { Empty } from "../../../ui/marks/empty";
import { Icon } from "../../../ui/marks/icon";
import { ManyPicker } from "../../../ui/pickers/many-picker";
import { Group, RecordRow, Reveal } from "../../../ui/rows/group";
import { Stats } from "../../../ui/rows/stat-table";
import { Dot } from "../../models/model-list";
import { modelGroups } from "./model-groups";
import { useAdminChange } from "./queries";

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
  const [q, setQ] = createSignal("");
  const groups = () =>
    sortedBy(admin.data?.groups, (g) => g.name).filter((g) => matches(g.name, q()));
  // Kept while its dialog closes.
  const edited = createMemo((prev?: StoreGroup | "new") => editing() ?? prev);
  const people = (id: string) => admin.data?.accounts?.filter((a) => a.groupId === id).length ?? 0;
  return (
    <>
      <Toolbar
        noun="Groups"
        q={q()}
        onQ={setQ}
        count={groups().length ? count(groups().length, "Group") : undefined}
        primary={
          <Button variant="secondary" onClick={() => setEditing("new")}>
            <Icon of={Plus} />
            New Group
          </Button>
        }
      />
      <Group>
        <For each={groups()} fallback={q().trim() && <Empty>No Matches</Empty>}>
          {(g) => (
            <RecordRow
              name={g.name}
              flags={[admin.data?.defaultGroup === g.id && "Default"]}
              facts={
                <Stats
                  layout="row"
                  stats={[
                    ["People", String(people(g.id))],
                    ["Models", g.allModels ? "All" : String(g.models?.length ?? 0)],
                    ["Features", String(offered().filter((f) => g.features?.[f.key]).length)],
                  ]}
                />
              }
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
  const models = useModels();
  // A copy taken once: a refresh while the form is open leaves its changes be.
  const [group, setGroup] = createStore<StoreGroup>(
    untrack(() => structuredClone(snapshot(props.group)) ?? blank(admin.data?.features)),
  );
  const form = createUniqueId();
  const local = () => (models.data ?? []).map(localModel);
  const groups = (q: string) => {
    const find = q.trim().toLowerCase();
    return modelGroups(local())
      .map(
        ([family, list]) =>
          [family, list.filter((m) => m.name.toLowerCase().includes(find))] as const,
      )
      .filter(([, list]) => list.length);
  };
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
      onOpenChange={(open) => !open && props.onDone()}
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
        <Group title="Features">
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
        </Group>
        <Group title="Models">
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
          <Reveal class="pt-3 pb-4" when={!group.allModels}>
            <ManyPicker
              label="Search Models"
              groups={groups}
              id={(m) => m.id}
              value={group.models ?? []}
              onChange={(picked) =>
                setGroup((g) => {
                  g.models = picked;
                })
              }
              empty={local().length ? "No Matches" : "No Models"}
            >
              {(m) => (
                <span class="flex items-center gap-2">
                  <Dot state={m().state} />
                  <span class="truncate">{m().name}</span>
                </span>
              )}
            </ManyPicker>
          </Reveal>
        </Group>
      </form>
    </Modal>
  );
}
