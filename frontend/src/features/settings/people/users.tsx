import {
  Copy,
  ImageOff,
  KeyRound,
  Pencil,
  Plus,
  RotateCcw,
  Settings,
  Shield,
  Trash2,
  UserCheck,
  Users as UsersIcon,
  UserX,
} from "lucide";
import { createMemo, createSignal, For, Match, Show, Switch } from "solid-js";

import type { StoreAdminAccount, StoreOwnerStats } from "../../../api/types.gen";
import { matches } from "../../../lib/lists/search";
import { collate, sortedBy } from "../../../lib/lists/sort";
import { persisted } from "../../../lib/saved/persisted";
import { bytes, count, long } from "../../../lib/values/format";
import { useAdmin } from "../../../queries/account/admin";
import { hasPlugin, useMe } from "../../../queries/account/settings";
import { Toolbar } from "../../../ui/bars/toolbar";
import { Button } from "../../../ui/buttons/button";
import { Confirm } from "../../../ui/dialogs/confirm";
import { Empty } from "../../../ui/marks/empty";
import { Icon } from "../../../ui/marks/icon";
import { SortMenu, type SortChoice } from "../../../ui/menus/sort-menu";
import { copy } from "../../../ui/notices/clipboard";
import { Group, RecordRow } from "../../../ui/rows/group";
import { type Stat, Stats } from "../../../ui/rows/stat-table";
import { wholeOver } from "../monitoring/measures";
import { AccountForm, type Dialog } from "./account-form";
import { PersonSettings } from "./person";
import { useAdminChange, useOwners } from "./queries";

/** The gallery's size and the last 30 days' work. */
const usage = (o?: StoreOwnerStats): Stat[] =>
  o
    ? [
        ["Images", wholeOver(o.images)],
        ["Videos", wholeOver(o.videos)],
        ["Storage", o.bytes ? bytes(o.bytes) : undefined],
        ["Last 30 Days", wholeOver(o.recent.images + o.recent.videos)],
        ["Cloud Jobs", wholeOver(o.recent.cloudJobs)],
        ["GPU Time", o.recent.gpuMilliseconds ? long(o.recent.gpuMilliseconds) : undefined],
      ]
    : [];

type Sort = "group" | "name" | "recent" | "storage";
const SORTS: SortChoice<Sort>[][] = [
  [{ value: "name", label: "Name" }],
  [{ value: "group", label: "Group" }],
  [{ value: "recent", label: "Last 30 Days", order: ["Most Active", "Least Active"] }],
  [{ value: "storage", label: "Storage", order: ["Most Storage", "Least Storage"] }],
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
  erased: string[],
) => ({
  gallery: {
    title: "Delete Gallery",
    body: `${count(items, "item")} ${a.name} made ${items === 1 ? "is" : "are"} permanently deleted. The account stays.`,
    run: () => change.mutate({ op: "gallery", id: a.id }),
  },
  delete: {
    title: "Delete User",
    body: `${a.name} is signed out for good and everything of theirs is permanently deleted:`,
    list: erased,
    after:
      "What they added to the shared Library stays, and backups of Studio keep their copies. Studio can't undo this.",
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
type Confirmation = {
  title: string;
  body: string;
  list?: string[];
  after?: string;
  run: () => void;
};

/** What deleting an account erases, naming only what this Studio has. */
const erasedWith = (items: number, on: (plugin: string) => boolean) =>
  [
    items ? `Gallery and files (${count(items, "item")})` : "Gallery and files",
    "Prompts, characters, collections and their own Library",
    on("chat") && "Chats and the files in them",
    on("taste") && "Taste",
    on("dream") && "Dream projects and history",
    on("compare") && "Comparisons",
    on("shares") && "Share links",
    on("storyboard") && "Storyboards",
    on("civitai") && "Civitai key, bookmarks and lists",
    on("reddit") && "Reddit feeds and bookmarks",
    on("mcp") && "Connected agents and MCP servers, including those shared with everyone",
    "Settings, queue and signed-in devices",
  ].filter((line) => typeof line === "string");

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
    icon: <Icon of={Settings} />,
    onSelect: () => setDialog({ kind: "settings", account: a }),
  });
  // Long and rarely read, so it is copied from here rather than shown on the row.
  const copyIdentity = (a: StoreAdminAccount) => ({
    label: "Copy Sign-In ID",
    description: "What sign-in knows them by.",
    icon: <Icon of={Copy} />,
    divider: true,
    onSelect: () => void copy(a.identity),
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
        by === "name" ? 0 : by === "group" ? collate(access(a), access(b)) : amount(b) - amount(a),
      );
    return sorting.descending ? list.reverse() : list;
  });
  const close = () => setDialog(undefined);
  // Kept while its dialog closes.
  const shown = createMemo((prev?: Dialog) => dialog() ?? prev);
  const confirmation = (d: Dialog) =>
    d.account &&
    (
      confirmations(
        d.account,
        change,
        items(d.account.id),
        erasedWith(items(d.account.id), (plugin) => hasPlugin(me, plugin)),
      ) as Record<string, Confirmation>
    )[d.kind];
  return (
    <>
      <Toolbar
        noun="Users"
        q={q()}
        onQ={setQ}
        count={accounts().length ? count(accounts().length, "User") : undefined}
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
        primary={
          <Button variant="secondary" onClick={() => setDialog({ kind: "new" })}>
            <Icon of={Plus} />
            New User
          </Button>
        }
      />
      <Group>
        <For each={accounts()} fallback={q().trim() && <Empty>No Matches</Empty>}>
          {(a) => (
            <RecordRow
              name={a.name}
              flags={[access(a), a.disabled && "Disabled"]}
              lead={<span class="avatar">{a.name.slice(0, 1)}</span>}
              facts={<Stats layout="row" stats={usage(stats(a.id))} />}
              menu={
                // Studio refuses changes to your own account here; You holds those.
                a.id === me.data?.id
                  ? [settings(a), copyIdentity(a)]
                  : [
                      // An administrator has everything, whatever the group.
                      ...(a.role === "administrator"
                        ? []
                        : [
                            {
                              label: "Group",
                              icon: <Icon of={UsersIcon} />,
                              items: sortedBy(admin.data?.groups ?? [], (g) => g.name).map((g) => ({
                                label: g.name,
                                checked: a.groupId === g.id,
                                onSelect: () =>
                                  change.mutate({
                                    op: "update",
                                    id: a.id,
                                    account: { groupId: g.id },
                                  }),
                              })),
                            },
                          ]),
                      {
                        label: a.role === "administrator" ? "Make User" : "Make Administrator",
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
                      copyIdentity(a),
                      {
                        label: a.disabled ? "Enable" : "Disable",
                        description: a.disabled
                          ? "Lets them sign in again."
                          : "Blocks sign-in; gallery stays.",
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
                              icon: <Icon of={RotateCcw} />,
                              onSelect: () => setDialog({ kind: "taste", account: a }),
                            },
                          ]
                        : []),
                      ...(items(a.id)
                        ? [
                            {
                              label: "Delete Gallery",
                              description: "Deletes their work only.",
                              icon: <Icon of={ImageOff} />,
                              danger: true,
                              divider: true,
                              onSelect: () => setDialog({ kind: "gallery", account: a }),
                            },
                          ]
                        : []),
                      {
                        label: "Delete",
                        icon: <Icon of={Trash2} />,
                        danger: true,
                        divider: !items(a.id),
                        onSelect: () => setDialog({ kind: "delete", account: a }),
                      },
                    ]
              }
            />
          )}
        </For>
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
                  onOpenChange={(open) => !open && close()}
                  title={c().title}
                  action={c().title}
                  danger
                  onConfirm={c().run}
                >
                  <p>{c().body}</p>
                  <Show when={c().list}>
                    {(list) => (
                      <ul class="my-2 list-disc space-y-0.5 pl-5">
                        <For each={list()}>{(line) => <li>{line}</li>}</For>
                      </ul>
                    )}
                  </Show>
                  <Show when={c().after}>{(after) => <p>{after()}</p>}</Show>
                </Confirm>
              )}
            </Match>
          </Switch>
        )}
      </Show>
    </>
  );
}
