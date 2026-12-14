import { createSignal, For, Match, Show, Switch } from "solid-js";

import type { StoreAdminAccount, StoreOwnerStats } from "../../../api/types.gen";
import { bytes, count } from "../../../lib/format";
import { useAdmin, useAdminChange, useOwners } from "../../../queries/admin";
import { Button } from "../../../ui/button";
import { Confirm } from "../../../ui/confirm";
import { Group, RecordRow } from "../../../ui/group";
import { Modal } from "../../../ui/modal";
import { byName } from "../form";
import { AccountForm, type Dialog } from "./account-form";
import { PersonSettings } from "./person";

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

/** The account actions that ask first. */
const confirmations = (a: StoreAdminAccount, change: ReturnType<typeof useAdminChange>) => ({
  gallery: {
    title: "Delete Gallery",
    body: `Every image and video ${a.name} made goes, and can't come back. The account stays.`,
    run: () => change.mutate({ op: "gallery", id: a.id }),
  },
  delete: {
    title: "Delete User",
    body: `${a.name} can no longer sign in, and their gallery goes with the account.`,
    run: () => change.mutate({ op: "delete", id: a.id }),
  },
  disable: {
    title: "Disable User",
    body: `${a.name} can no longer sign in until you enable the account again. Their gallery stays.`,
    run: () => change.mutate({ op: "update", id: a.id, account: { disabled: true } }),
  },
});
type Confirmations = ReturnType<typeof confirmations>;

/** Users: everyone with an account, their group and role. */
export default function Users() {
  const admin = useAdmin();
  const change = useAdminChange();
  const owners = useOwners();
  const [dialog, setDialog] = createSignal<Dialog>();
  const groupName = (id: string | null) =>
    admin.data?.groups?.find((g) => g.id === id)?.name ?? "No Group";
  const close = () => setDialog(undefined);
  const confirmation = () => {
    const d = dialog();
    return d?.account && confirmations(d.account, change)[d.kind as keyof Confirmations];
  };
  return (
    <>
      <Group
        title={count(admin.data?.accounts?.length ?? 0, "User")}
        action={
          <Button size="sm" variant="secondary" onClick={() => setDialog({ kind: "new" })}>
            New User
          </Button>
        }
      >
        <For each={byName(admin.data?.accounts, (a) => a.name)}>
          {(a) => (
            <RecordRow
              name={a.name}
              flags={[a.disabled && "Disabled"]}
              lead={
                <span class="avatar avatar--sm shrink-0">
                  <span class="avatar__fallback">{a.name.slice(0, 1)}</span>
                </span>
              }
              meta={
                <>
                  {a.identity} ·{" "}
                  {a.role === "administrator" ? "Administrator" : groupName(a.groupId)}
                  <Show when={usage(owners.data?.find((o) => o.accountId === a.id))}>
                    {(line) => <span class="block truncate">{line()}</span>}
                  </Show>
                </>
              }
              menu={[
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
                { label: "Rename…", onSelect: () => setDialog({ kind: "rename", account: a }) },
                {
                  label: "Set Password…",
                  onSelect: () => setDialog({ kind: "password", account: a }),
                },
                {
                  label: "Settings…",
                  onSelect: () => setDialog({ kind: "settings", account: a }),
                },
                {
                  label: "Delete Gallery",
                  danger: true,
                  divider: true,
                  onSelect: () => setDialog({ kind: "gallery", account: a }),
                },
                {
                  label: a.disabled ? "Enable" : "Disable",
                  onSelect: () =>
                    a.disabled
                      ? change.mutate({ op: "update", id: a.id, account: { disabled: false } })
                      : setDialog({ kind: "disable", account: a }),
                },
                {
                  label: "Reset Taste",
                  onSelect: () => change.mutate({ op: "taste", id: a.id }),
                },
                {
                  label: "Delete",
                  danger: true,
                  onSelect: () => setDialog({ kind: "delete", account: a }),
                },
              ]}
            />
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
        <Match when={dialog()?.kind === "settings"}>
          <PersonSettings account={dialog()!.account!} onClose={close} />
        </Match>
        <Match when={confirmation()}>
          {(c) => (
            <Confirm
              open
              onOpenChange={close}
              title={c().title}
              action={c().title}
              danger
              onConfirm={c().run}
            >
              <p>{c().body}</p>
            </Confirm>
          )}
        </Match>
      </Switch>
    </>
  );
}
