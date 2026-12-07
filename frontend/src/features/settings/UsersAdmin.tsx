import { Badge, Menu, Select, Stack, Text } from "@mantine/core";
import { useMutation, useQuery } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { api, keys, queries, settingsQueries } from "studio-web";
import type { StoreAdminAccount, StoreAdminState, StoreOwnerStats } from "studio-web/types";

import { iconSizes } from "../../theme";
import { formatBytes } from "../../ui/bytes";
import { copyText } from "../../ui/clipboard";
import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { DataTable } from "../../ui/DataTable";
import { icons } from "../../ui/icons";
import { LoadFailed } from "../../ui/LoadFailed";
import { LoadingState } from "../../ui/LoadingState";
import { ChosenMark } from "../../ui/NameWithFlags";
import { PhoneModal } from "../../ui/PhoneModal";
import { plural } from "../../ui/plural";
import { SectionHeader, SectionToolbar, ToolbarAction } from "../../ui/SectionToolbar";
import { TableRecord } from "../../ui/TableRecord";
import { useLastWhileClosing } from "../../ui/useLastWhileClosing";
import { useListFilters } from "../../ui/useListFilters";
import { usePhone } from "../../ui/usePhone";
import { useAccount, usePlugin } from "../auth/AccountGate";
import { type UserAction as Action, NewUser, RenameUser, UserMenu } from "./UserDialogs";
import { useSave } from "./useSave";

type Account = StoreAdminAccount;

/**
 * The last 30 days in brief: only what the account made, with its GPU minutes. Phones fold it under
 * the name, away from its heading, so there nothing made says so in full.
 */
const recentLine = (owner?: StoreOwnerStats, phone = false) =>
  [
    owner?.recent.images && plural(owner.recent.images, "Image"),
    owner?.recent.videos && plural(owner.recent.videos, "Video"),
    owner?.recent.cloudJobs && plural(owner.recent.cloudJobs, "Cloud Job"),
    owner?.recent.gpuMilliseconds &&
      `${Math.max(1, Math.round(owner.recent.gpuMilliseconds / 60_000)).toLocaleString()} GPU min`,
  ]
    .filter(Boolean)
    .join(" · ") || (phone ? "Nothing in 30 Days" : "None");

/** Settings › Users: every account, its group and storage, and what an administrator may do to it. */
export function UsersAdmin({ heading }: { heading: ReactNode }) {
  const self = useAccount().data?.id;
  const taste = usePlugin("taste");
  const phone = usePhone();
  const admin = useQuery(queries.admin());
  const owners = useQuery(settingsQueries.owners()).data ?? [];
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const [acting, setActing] = useState<{ action: Action; account: Account } | null>(null);
  const renaming = useLastWhileClosing(acting?.action === "rename" ? acting.account : null);
  const done = () => setActing(null);
  // Changes show at once; access events bring the saved state.
  const change = useSave<StoreAdminState, { id: number; patch: Partial<Account> }>({
    queryKey: keys.admin,
    run: async ({ id, patch }) => {
      await api.request("PATCH /api/admin/accounts/{id}", {
        body: patch,
        params: { id: String(id) },
      });
    },
    apply: (data, { id, patch }) => ({
      ...data,
      accounts: (data.accounts ?? []).map((each) =>
        each.id === id ? { ...each, ...patch } : each,
      ),
    }),
  });
  const remove = useMutation({
    mutationFn: (id: number) =>
      api.request("DELETE /api/admin/accounts/{id}", { params: { id: String(id) } }),
    onSuccess: done,
  });
  const resetTaste = useMutation({
    meta: { inlineError: true },
    mutationFn: (id: number) =>
      api.request("POST /api/plugins/taste/accounts/{id}/reset", { params: { id: String(id) } }),
    onSuccess: done,
  });
  const removeGallery = useMutation({
    mutationFn: (id: number) =>
      api.request("DELETE /api/admin/accounts/{id}/gallery", { params: { id: String(id) } }),
    onSuccess: done,
  });
  const groupName = (account: Account) =>
    admin.data?.groups?.find((group) => group.id === account.groupId)?.name;
  const { rows, toolbar } = useListFilters(admin.data?.accounts ?? [], {
    "Access Group": (account) =>
      account.role === "administrator" ? "All Groups" : (groupName(account) ?? "No Group"),
  });
  const data = admin.data;
  if (!data)
    return admin.error ? (
      <LoadFailed error={admin.error}>Couldn't load Users.</LoadFailed>
    ) : (
      <LoadingState fill label="Loading Users" />
    );
  const ownerOf = (account: Account) => owners.find((owner) => owner.accountId === account.id);
  const items = (account: Account) => ownerOf(account)?.items ?? 0;
  // Administrators reach every group, so theirs reads All Groups in the same field, locked.
  const groupCell = (account: Account) => (
    <Select
      aria-label={`Access Group for ${account.name}`}
      size="xs"
      value={account.role === "administrator" ? null : account.groupId}
      placeholder={account.role === "administrator" ? "All Groups" : "Choose Group"}
      data={(data.groups ?? []).map((group) => ({ value: group.id, label: group.name }))}
      disabled={account.role === "administrator"}
      allowDeselect={false}
      w={{ base: 140, sm: 200 }}
      flex="none"
      onChange={(groupId) => groupId && change.mutate({ id: account.id, patch: { groupId } })}
    />
  );
  const target = acting?.account;
  const promote = target?.role !== "administrator";
  const defaultGroup = data.groups?.find((group) => group.id === data.defaultGroup)?.name;
  const confirm = (action: Action, title: string, verb: string, run: () => void, text: string) => (
    <ConfirmDialog
      opened={acting?.action === action}
      title={title}
      action={verb}
      pending={
        change.isPending || remove.isPending || resetTaste.isPending || removeGallery.isPending
      }
      error={action === "taste" ? resetTaste.error?.message : undefined}
      onConfirm={run}
      onClose={done}
    >
      {text}
    </ConfirmDialog>
  );
  return (
    <Stack gap="md">
      <SectionHeader heading={heading}>
        <SectionToolbar
          label="Users"
          query={query}
          onQueryChange={setQuery}
          {...toolbar}
          actions={
            <ToolbarAction label="New User" icon={icons.add} onClick={() => setCreating(true)} />
          }
        />
      </SectionHeader>
      <DataTable
        label="User Accounts"
        rows={rows}
        rowKey={(account) => String(account.id)}
        rowName={(account) => account.name}
        query={query}
        searchText={(account) => [account.name, account.identity]}
        initialSort={{ key: "account", descending: false }}
        empty="No users."
        columns={[
          {
            key: "account",
            header: "Name",
            main: true,
            sortValue: (account) => account.name,
            // Phones keep the sign-in identity and the group in the row's menu.
            cell: (account) => (
              <TableRecord
                name={account.name}
                flags={
                  (account.disabled || account.role === "administrator") && (
                    <Badge color={account.disabled ? "red" : "gray"}>
                      {account.disabled ? "Disabled" : "Administrator"}
                    </Badge>
                  )
                }
                detail={phone ? undefined : account.identity}
              />
            ),
          },
          {
            key: "group",
            header: "Access Group",
            hideOnPhone: true,
            sortValue: (account) =>
              account.role === "administrator" ? "All Groups" : groupName(account),
            cell: groupCell,
          },
          {
            key: "usage",
            header: "Last 30 Days",
            sortValue: (account) =>
              (ownerOf(account)?.recent.images ?? 0) + (ownerOf(account)?.recent.videos ?? 0),
            cell: (account) => (
              <Text size="xs" c="dimmed">
                {recentLine(ownerOf(account), phone)}
              </Text>
            ),
          },
          {
            key: "storage",
            header: "Storage",
            sortValue: (account) => ownerOf(account)?.bytes,
            cell: (account) => (
              <Text size="xs" c="dimmed" style={{ whiteSpace: "nowrap" }}>
                {formatBytes(ownerOf(account)?.bytes) || (phone ? "No Storage" : "None")}
              </Text>
            ),
          },
        ]}
        rowActions={(account) => (
          <>
            {phone && account.role !== "administrator" && (
              <>
                <Menu.Label>Access Group</Menu.Label>
                {(data.groups ?? []).map((group) => (
                  <Menu.Item
                    key={group.id}
                    rightSection={<ChosenMark chosen={group.id === account.groupId} />}
                    onClick={() =>
                      group.id !== account.groupId &&
                      change.mutate({ id: account.id, patch: { groupId: group.id } })
                    }
                  >
                    {group.name}
                  </Menu.Item>
                ))}
                <Menu.Divider />
              </>
            )}
            {phone && (
              <Menu.Item
                leftSection={<icons.copy size={iconSizes.md} />}
                onClick={() => void copyText(account.identity, "Sign-In ID")}
              >
                Copy Sign-In ID
              </Menu.Item>
            )}
            <UserMenu
              account={account}
              own={account.id === self}
              taste={taste}
              items={items(account)}
              onAct={(action) => setActing({ action, account })}
              onEnable={() => change.mutate({ id: account.id, patch: { disabled: false } })}
            />
          </>
        )}
      />
      <PhoneModal opened={creating} onClose={() => setCreating(false)} title="New User">
        {creating && <NewUser admin={data} onClose={() => setCreating(false)} />}
      </PhoneModal>
      <PhoneModal opened={acting?.action === "rename"} onClose={done} title="Rename User">
        {renaming && <RenameUser key={renaming.id} account={renaming} onClose={done} />}
      </PhoneModal>
      {confirm(
        "role",
        promote ? "Make Administrator" : "Make User",
        promote ? "Make Administrator" : "Make User",
        () =>
          target &&
          change.mutate(
            { id: target.id, patch: { role: promote ? "administrator" : "user" } },
            { onSuccess: done },
          ),
        promote
          ? `Make ${target?.name} an administrator? They can use and change everything, including other accounts.`
          : `Make ${target?.name} an ordinary user? They join ${defaultGroup ?? "the default group"} and lose administration.`,
      )}
      {confirm(
        "taste",
        "Reset Learnt Taste",
        "Reset",
        () => target && resetTaste.mutate(target.id),
        `Reset ${target?.name}'s learnt taste? Studio forgets what it learnt and learns again from their likes, comparisons and other signals. Their preferences, favourites and exclusions stay.`,
      )}
      {confirm(
        "disable",
        "Disable User",
        "Disable",
        () =>
          target &&
          change.mutate({ id: target.id, patch: { disabled: true } }, { onSuccess: done }),
        `Disable ${target?.name}? They are signed out everywhere and can't sign in until you enable them again.`,
      )}
      {confirm(
        "gallery",
        "Delete Gallery",
        "Delete",
        () => target && removeGallery.mutate(target.id),
        `Delete all ${target ? items(target) : 0} of ${target?.name}'s gallery items? Their images and videos are deleted for good, as if they deleted them themselves.`,
      )}
      {confirm(
        "delete",
        "Delete User",
        "Delete",
        () => target && remove.mutate(target.id),
        `Delete ${target?.name}? Their account, sign-ins and MCP tokens are removed for good. Use Delete Gallery first to remove their images and videos.`,
      )}
    </Stack>
  );
}
