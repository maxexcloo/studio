import {
  ImageOff,
  KeyRound,
  Pencil,
  RotateCcw,
  Shield,
  SlidersHorizontal,
  Trash2,
  UserCheck,
  Users as UsersIcon,
  UserX,
} from "lucide";
import { createMemo, createSignal, For, Match, Show, Switch } from "solid-js";

import type { StoreAdminAccount, StoreOwnerStats } from "../../../api/types.gen";
import { bytes, count, long } from "../../../lib/format";
import { persisted } from "../../../lib/persisted";
import { matches } from "../../../lib/search";
import { sortedBy } from "../../../lib/sort";
import { useAdmin, useAdminChange, useOwners } from "../../../queries/admin";
import { hasPlugin, useMe } from "../../../queries/settings";
import { Button } from "../../../ui/button";
import { Confirm } from "../../../ui/confirm";
import { Empty } from "../../../ui/empty";
import { Group, ListFooter, PageControls, RecordRow } from "../../../ui/group";
import { Icon } from "../../../ui/icon";
import { SortMenu, type SortChoice } from "../../../ui/sort-menu";
import { SearchField } from "../../../ui/text-field";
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
        o.recent.gpuMilliseconds && `${long(o.recent.gpuMilliseconds)} GPU`,
      ]
        .filter(Boolean)
        .join(" · ")
    : "";

type Sort = "group" | "name" | "recent" | "storage";
const SORTS: SortChoice<Sort>[][] = [
  [{ value: "name", label: "Name" }],
  [{ value: "group", label: "Group" }],
  [{ value: "recent", label: "Last 30 Days", order: ["Most First", "Fewest First"] }],
  [{ value: "storage", label: "Storage", order: ["Largest First", "Smallest First"] }],
];
const [sorting, setSorting] = persisted("settings-users-sort", {
  by: "name" as Sort,
  descending: false,
});

/** The account actions that ask first. */
const confirmations = (
  a: StoreAdminAccount,
  change: ReturnType<typeof useAdminChange>,
  items: number,
) => ({
  gallery: {
    title: "Delete Gallery",
    body: `${count(items, "item")} ${a.name} made ${items === 1 ? "is" : "are"} permanently deleted. The account stays.`,
    run: () => change.mutate({ op: "gallery", id: a.id }),
  },
  delete: {
    title: "Delete User",
    body: `${a.name}'s account and gallery are permanently deleted.`,
    run: () => change.mutate({ op: "delete", id: a.id }),
  },
  disable: {
    title: "Disable User",
    body: `${a.name} can't sign in until you enable the account again. Their gallery stays.`,
    run: () => change.mutate({ op: "update", id: a.id, account: { disabled: true } }),
  },
  role:
    a.role === "administrator"
      ? {
          title: "Make User",
          body: `${a.name} can no longer change Studio's settings or manage accounts.`,
          run: () => change.mutate({ op: "update", id: a.id, account: { role: "user" } }),
        }
      : {
          title: "Make Administrator",
          body: `${a.name} can change Studio's settings and manage every account.`,
          run: () => change.mutate({ op: "update", id: a.id, account: { role: "administrator" } }),
        },
  taste: {
    title: "Reset Learnt Taste",
    body: `What Studio has learnt of ${a.name}'s taste is cleared.`,
    run: () => change.mutate({ op: "taste", id: a.id }),
  },
});
type Confirmations = ReturnType<typeof confirmations>;

/** Users: everyone with an account, their group and role. */
export default function Users() {
  const admin = useAdmin();
  const change = useAdminChange();
  const owners = useOwners();
  const me = useMe();
  const stats = (id: number) => owners.data?.find((o) => o.accountId === id);
  const items = (id: number) => (stats(id)?.images ?? 0) + (stats(id)?.videos ?? 0);
  const [dialog, setDialog] = createSignal<Dialog>();
  const settings = (a: StoreAdminAccount) => ({
    label: "Settings…",
    description: `Their ${new Intl.ListFormat("en-AU").format([
      "generation settings",
      ...["Dream", "Taste"].filter((name) => hasPlugin(me, name.toLowerCase())),
    ])}.`,
    icon: <Icon of={SlidersHorizontal} />,
    onSelect: () => setDialog({ kind: "settings", account: a }),
  });
  const [q, setQ] = createSignal("");
  const groupName = (id: string | null) =>
    admin.data?.groups?.find((g) => g.id === id)?.name ?? "No Group";
  const access = (a: StoreAdminAccount) =>
    a.role === "administrator" ? "Administrator" : groupName(a.groupId);
  const accounts = createMemo(() => {
    const words = q().trim().toLowerCase();
    const by = sorting.by;
    const amount = (a: StoreAdminAccount) => {
      const o = stats(a.id);
      return by === "storage" ? (o?.bytes ?? 0) : (o?.recent.images ?? 0) + (o?.recent.videos ?? 0);
    };
    const list = sortedBy(admin.data?.accounts, (a) => a.name)
      .filter((a) => matches(`${a.name} ${a.identity} ${access(a)}`, words))
      .sort((a, b) =>
        by === "name"
          ? 0
          : by === "group"
            ? access(a).localeCompare(access(b))
            : amount(b) - amount(a),
      );
    return sorting.descending ? list.reverse() : list;
  });
  const close = () => setDialog(undefined);
  // Kept while its dialog closes.
  const shown = createMemo((prev?: Dialog) => dialog() ?? prev);
  const confirmation = (d: Dialog) =>
    d.account &&
    confirmations(d.account, change, items(d.account.id))[d.kind as keyof Confirmations];
  return (
    <>
      <PageControls>
        <SearchField class="min-w-0 flex-1" label="Search Users" value={q()} onChange={setQ} />
        <SortMenu
          labelled
          groups={SORTS}
          value={sorting.by}
          onChange={(by) => setSorting({ by })}
          descending={sorting.descending}
          onDescending={(descending) => setSorting({ descending })}
          fallback="name"
        />
      </PageControls>
      <Group title={count(admin.data?.accounts?.length ?? 0, "User")}>
        <For each={accounts()} fallback={q().trim() && <Empty>No users match.</Empty>}>
          {(a) => (
            <RecordRow
              name={a.name}
              flags={[a.disabled && "Disabled"]}
              lead={<span class="avatar">{a.name.slice(0, 1)}</span>}
              meta={
                <>
                  {a.identity} · {access(a)}
                  <Show when={usage(stats(a.id))}>
                    {(line) => <span class="block truncate">{line()}</span>}
                  </Show>
                </>
              }
              menu={
                // Studio refuses changes to your own account here; You holds those.
                a.id === me.data?.id
                  ? [settings(a)]
                  : [
                      {
                        label: "Group",
                        icon: <Icon of={UsersIcon} />,
                        items: sortedBy(admin.data?.groups ?? [], (g) => g.name).map((g) => ({
                          label: g.name,
                          checked: a.groupId === g.id,
                          onSelect: () =>
                            change.mutate({ op: "update", id: a.id, account: { groupId: g.id } }),
                        })),
                      },
                      {
                        label: a.role === "administrator" ? "Make User" : "Make Administrator",
                        description:
                          a.role === "administrator"
                            ? "Takes away Studio's settings and accounts."
                            : "Gives full access, settings and accounts included.",
                        icon: <Icon of={Shield} />,
                        onSelect: () => setDialog({ kind: "role", account: a }),
                      },
                      {
                        label: "Rename…",
                        icon: <Icon of={Pencil} />,
                        onSelect: () => setDialog({ kind: "rename", account: a }),
                      },
                      ...(a.password
                        ? [
                            {
                              label: "Set Password…",
                              description: "Signs them out everywhere.",
                              icon: <Icon of={KeyRound} />,
                              onSelect: () => setDialog({ kind: "password", account: a }),
                            },
                          ]
                        : []),
                      settings(a),
                      {
                        label: a.disabled ? "Enable" : "Disable",
                        description: a.disabled
                          ? "Lets them sign in again."
                          : "Blocks sign-in and keeps their gallery.",
                        icon: <Icon of={a.disabled ? UserCheck : UserX} />,
                        divider: true,
                        onSelect: () =>
                          a.disabled
                            ? change.mutate({
                                op: "update",
                                id: a.id,
                                account: { disabled: false },
                              })
                            : setDialog({ kind: "disable", account: a }),
                      },
                      ...(hasPlugin(me, "taste")
                        ? [
                            {
                              label: "Reset Learnt Taste",
                              description: "Forgets what Studio learnt of their taste.",
                              icon: <Icon of={RotateCcw} />,
                              onSelect: () => setDialog({ kind: "taste", account: a }),
                            },
                          ]
                        : []),
                      {
                        label: "Delete",
                        icon: <Icon of={Trash2} />,
                        danger: true,
                        divider: true,
                        onSelect: () => setDialog({ kind: "delete", account: a }),
                      },
                      ...(items(a.id)
                        ? [
                            {
                              label: "Delete Gallery",
                              description: "Deletes what they made and keeps the account.",
                              icon: <Icon of={ImageOff} />,
                              danger: true,
                              onSelect: () => setDialog({ kind: "gallery", account: a }),
                            },
                          ]
                        : []),
                    ]
              }
            />
          )}
        </For>
        <ListFooter
          action={
            <Button size="sm" variant="secondary" onClick={() => setDialog({ kind: "new" })}>
              New User
            </Button>
          }
        />
      </Group>
      <Show when={shown()} keyed>
        {(d) => (
          <Switch>
            <Match when={d.kind === "new" || d.kind === "rename" || d.kind === "password"}>
              <AccountForm
                open={!!dialog()}
                dialog={d}
                groups={sortedBy(admin.data?.groups ?? [], (g) => g.name).map((g) => g.name)}
                groupId={(name) => admin.data?.groups?.find((g) => g.name === name)?.id ?? ""}
                defaultGroup={groupName(admin.data?.defaultGroup ?? null)}
                onDone={close}
              />
            </Match>
            <Match when={d.kind === "settings"}>
              <PersonSettings open={!!dialog()} account={d.account!} onClose={close} />
            </Match>
            <Match when={confirmation(d)}>
              {(c) => (
                <Confirm
                  open={!!dialog()}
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
        )}
      </Show>
    </>
  );
}
