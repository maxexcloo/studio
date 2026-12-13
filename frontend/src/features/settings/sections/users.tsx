import { Ellipsis } from "lucide";
import { createSignal, For, Match, Show, Switch } from "solid-js";

import type { StoreAdminAccount, StoreOwnerStats } from "../../../api/types.gen";
import { bytes, count } from "../../../lib/format";
import { useAdmin, useAdminChange, useOwners } from "../../../queries/admin";
import { Button } from "../../../ui/button";
import { Confirm } from "../../../ui/confirm";
import { Icon } from "../../../ui/icon";
import { Menu } from "../../../ui/menu";
import { DialogFooter, Modal } from "../../../ui/modal";
import { Select } from "../../../ui/select";
import { TextField } from "../../../ui/text-field";
import { CopyButton, Group } from "../form";
import { AccountDefaults } from "./work-overrides";

type Dialog = {
  kind: "new" | "rename" | "password" | "defaults" | "gallery" | "delete";
  account?: StoreAdminAccount;
};
/** A readable generated password, shown once. */
const generate = () =>
  Array.from(crypto.getRandomValues(new Uint32Array(3)), (n) => n.toString(36).slice(0, 5)).join(
    "-",
  );

/** The gallery's size and the last 30 days' work, for a line under the name. */
const usage = (o?: StoreOwnerStats) =>
  o
    ? [
        o.images && count(o.images, "Image"),
        o.videos && count(o.videos, "Video"),
        o.bytes && bytes(o.bytes),
        o.recent.images + o.recent.videos && `${o.recent.images + o.recent.videos} in 30 days`,
        o.recent.cloudJobs && count(o.recent.cloudJobs, "Cloud Job"),
        o.recent.gpuMilliseconds &&
          `${Math.max(1, Math.round(o.recent.gpuMilliseconds / 60_000))} GPU min`,
      ]
        .filter(Boolean)
        .join(" · ")
    : "";

/** Users: everyone with an account, their group and role. */
export default function Users() {
  const admin = useAdmin();
  const change = useAdminChange();
  const owners = useOwners();
  const [dialog, setDialog] = createSignal<Dialog>();
  const groupName = (id: string | null) =>
    admin.data?.groups?.find((g) => g.id === id)?.name ?? "No Group";
  const close = () => setDialog(undefined);
  return (
    <>
      <Group
        title={count(admin.data?.accounts?.length ?? 0, "Person", "People")}
        action={
          <Button size="sm" variant="tertiary" onClick={() => setDialog({ kind: "new" })}>
            New User
          </Button>
        }
      >
        <For each={admin.data?.accounts}>
          {(a) => (
            <div class="flex min-h-14 items-center gap-3 py-2">
              <span class="avatar avatar--sm shrink-0">
                <span class="avatar__fallback">{a.name.slice(0, 1)}</span>
              </span>
              <div class="min-w-0 flex-1">
                <p class="truncate text-base md:text-sm">
                  {a.name}
                  <Show when={a.disabled}>
                    <span class="ml-2 text-xs text-muted">Disabled</span>
                  </Show>
                </p>
                <p class="truncate text-xs text-muted">
                  {a.identity} ·{" "}
                  {a.role === "administrator" ? "Administrator" : groupName(a.groupId)}
                </p>
                <Show when={usage(owners.data?.find((o) => o.accountId === a.id))}>
                  {(line) => <p class="truncate text-xs text-muted">{line()}</p>}
                </Show>
              </div>
              <Menu
                label={`${a.name}'s actions`}
                trigger={(p) => (
                  <Button {...p} variant="ghost" label={`More for ${a.name}`}>
                    <Icon of={Ellipsis} />
                  </Button>
                )}
                items={[
                  { label: "Rename…", onSelect: () => setDialog({ kind: "rename", account: a }) },
                  {
                    label: "Set Password…",
                    onSelect: () => setDialog({ kind: "password", account: a }),
                  },
                  {
                    label: "Defaults…",
                    onSelect: () => setDialog({ kind: "defaults", account: a }),
                  },
                  {
                    label: "Group",
                    items: (admin.data?.groups ?? []).map((g) => ({
                      label: g.name,
                      checked: a.groupId === g.id,
                      onSelect: () =>
                        change.mutate({ op: "update", id: a.id, account: { groupId: g.id } }),
                    })),
                  },
                  {
                    label: a.role === "administrator" ? "Make User" : "Make Administrator",
                    onSelect: () =>
                      change.mutate({
                        op: "update",
                        id: a.id,
                        account: { role: a.role === "administrator" ? "user" : "administrator" },
                      }),
                  },
                  {
                    label: "Reset Taste",
                    divider: true,
                    onSelect: () => change.mutate({ op: "taste", id: a.id }),
                  },
                  {
                    label: "Delete Gallery",
                    danger: true,
                    onSelect: () => setDialog({ kind: "gallery", account: a }),
                  },
                  {
                    label: a.disabled ? "Enable" : "Disable",
                    onSelect: () =>
                      change.mutate({ op: "update", id: a.id, account: { disabled: !a.disabled } }),
                  },
                  {
                    label: "Delete",
                    danger: true,
                    onSelect: () => setDialog({ kind: "delete", account: a }),
                  },
                ]}
              />
            </div>
          )}
        </For>
      </Group>
      <Switch>
        <Match
          when={
            dialog()?.kind === "new" || dialog()?.kind === "rename" || dialog()?.kind === "password"
          }
        >
          <Modal
            open
            onOpenChange={close}
            title={
              { new: "New User", rename: "Rename", password: "Set Password" }[
                dialog()!.kind as "new"
              ]
            }
            size="md"
          >
            <AccountForm
              dialog={dialog()!}
              groups={(admin.data?.groups ?? []).map((g) => g.name)}
              groupId={(name) => admin.data?.groups?.find((g) => g.name === name)?.id ?? ""}
              defaultGroup={groupName(admin.data?.defaultGroup ?? null)}
              onDone={close}
            />
          </Modal>
        </Match>
        <Match when={dialog()?.kind === "defaults"}>
          <AccountDefaults account={dialog()!.account!} onClose={close} />
        </Match>
        <Match when={dialog()?.kind === "gallery"}>
          <Confirm
            open
            onOpenChange={close}
            title="Delete Gallery"
            action="Delete Gallery"
            danger
            onConfirm={() => change.mutate({ op: "gallery", id: dialog()!.account!.id })}
          >
            <p>
              Every image and video {dialog()!.account!.name} made goes, and can't come back. The
              account stays.
            </p>
          </Confirm>
        </Match>
        <Match when={dialog()?.kind === "delete"}>
          <Confirm
            open
            onOpenChange={close}
            title="Delete User"
            action="Delete User"
            danger
            onConfirm={() => change.mutate({ op: "delete", id: dialog()!.account!.id })}
          >
            <p>
              {dialog()!.account!.name} can no longer sign in, and their gallery goes with the
              account.
            </p>
          </Confirm>
        </Match>
      </Switch>
    </>
  );
}

function AccountForm(props: {
  dialog: Dialog;
  groups: string[];
  groupId: (name: string) => string;
  defaultGroup: string;
  onDone: () => void;
}) {
  const change = useAdminChange();
  const [name, setName] = createSignal(() => props.dialog.account?.name ?? "");
  const [group, setGroup] = createSignal(() => props.defaultGroup);
  const [password, setPassword] = createSignal<string>();
  const submit = (e: SubmitEvent) => {
    e.preventDefault();
    const d = props.dialog,
      generated = d.kind === "rename" ? undefined : generate();
    const done = () => (generated ? setPassword(generated) : props.onDone());
    if (d.kind === "new")
      change.mutate({
        op: "create",
        account: {
          name: name(),
          groupId: props.groupId(group()),
          role: "user",
          password: generated,
        },
      });
    else
      change.mutate({
        op: "update",
        id: d.account!.id,
        account: d.kind === "rename" ? { name: name() } : { password: generated },
      });
    done();
  };
  return (
    <div class="space-y-4 px-6 pb-5">
      <Show
        when={password()}
        fallback={
          <form class="space-y-4" onSubmit={submit}>
            <Show when={props.dialog.kind !== "password"}>
              <TextField label="Name" value={name()} onChange={setName} />
            </Show>
            <Show when={props.dialog.kind === "new"}>
              <div class="space-y-1.5">
                <p class="label">Group</p>
                <Select label="Group" value={group()} options={props.groups} onChange={setGroup} />
              </div>
            </Show>
            <Show when={props.dialog.kind === "password"}>
              <p class="text-sm text-muted">
                Studio makes a new password for {props.dialog.account!.name} and shows it once.
                Their other sessions end.
              </p>
            </Show>
            <DialogFooter>
              <Button variant="tertiary" onClick={() => props.onDone()}>
                Cancel
              </Button>
              <Button type="submit" disabled={props.dialog.kind !== "password" && !name().trim()}>
                {
                  { new: "Create User", rename: "Rename", password: "Set Password" }[
                    props.dialog.kind as "new"
                  ]
                }
              </Button>
            </DialogFooter>
          </form>
        }
      >
        {(p) => (
          <>
            <p class="text-sm text-muted">
              Give this password to {name() || props.dialog.account?.name}. Studio shows it only
              once.
            </p>
            <div class="flex items-center gap-2 rounded-md bg-default px-3 py-2">
              <code class="min-w-0 flex-1 truncate text-base">{p()}</code>
              <CopyButton text={p()} />
            </div>
            <DialogFooter>
              <Button onClick={() => props.onDone()}>Done</Button>
            </DialogFooter>
          </>
        )}
      </Show>
    </div>
  );
}
