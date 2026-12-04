import {
  Alert,
  Badge,
  Button,
  FocusTrap,
  Group,
  Menu,
  Modal,
  PasswordInput,
  Select,
  Stack,
  Text,
  TextInput,
} from "@mantine/core";
import { useForm } from "@mantine/form";
import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useRef, useState } from "react";

import { plural } from "../../../../shared/plural";
import { api, post } from "../../api";
import type { Account } from "../../types";
import { formatBytes } from "../../ui/bytes";
import { ConfirmDialog, DialogFooter } from "../../ui/ConfirmDialog";
import { CopyButton } from "../../ui/CopyButton";
import { DataTable } from "../../ui/DataTable";
import { icons } from "../../ui/icons";
import { LoadingState } from "../../ui/LoadingState";
import { NameWithFlags } from "../../ui/NameWithFlags";
import { SectionHeader, SectionToolbar, ToolbarAction } from "../../ui/SectionToolbar";
import { useFailureBanner } from "../../ui/useFailureBanner";
import { useLastWhileClosing } from "../../ui/useLastWhileClosing";
import { useListFilters } from "../../ui/useListFilters";
import { usePhone } from "../../ui/usePhone";
import { useAccount } from "../auth/AccountGate";
import { type Administration, accountAdminQuery, useAdministration } from "./accounts";
import { ChatGateway, useGatewayChange } from "./ChatGatewayAccounts";

function NewAccount({
  admin,
  saved,
  onCancel,
}: {
  admin: Administration;
  saved: () => void;
  onCancel: () => void;
}) {
  const form = useForm({
    initialValues: {
      username: "",
      password: "",
      accessProfileId: admin.defaultAccessProfileId,
    },
  });
  const create = useMutation({
    meta: { inlineError: true },
    mutationFn: () => post("/api/accounts/users", form.values),
    onSuccess: () => {
      form.reset();
      saved();
    },
  });
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        create.mutate();
      }}
    >
      <Stack>
        <Stack>
          <TextInput
            label="Email"
            type="email"
            autoComplete="off"
            required
            {...form.getInputProps("username")}
          />
          <PasswordInput
            label="Initial Password"
            description="Leave blank for single sign-on only."
            autoComplete="new-password"
            {...form.getInputProps("password")}
          />
          <Select
            label="Access Group"
            data={admin.accessProfiles.map((group) => ({ value: group.id, label: group.name }))}
            required
            allowDeselect={false}
            {...form.getInputProps("accessProfileId")}
          />
        </Stack>
        {create.error && <Alert color="red">{create.error.message}</Alert>}
        <DialogFooter pending={create.isPending} onCancel={onCancel}>
          <Button type="submit" disabled={create.isPending}>
            Create
          </Button>
        </DialogFooter>
      </Stack>
    </form>
  );
}

type UserAction = "delete" | "disable" | "gallery" | "password" | "role" | "taste";

/** An account's visible gallery items and stored bytes, and what it made in the last 30 days. */
interface GalleryOwner {
  items: number;
  images: number;
  videos: number;
  cloudJobs: number;
  gpuMs: number;
  bytes: number;
}
/** Each account's gallery and usage, by account ID (administrators only). */
export const galleryOwnersQuery = queryOptions({
  queryKey: ["gallery-owners"],
  queryFn: ({ signal }) =>
    api<{ owners: Record<string, GalleryOwner> }>("/api/gallery/owners", { signal }),
  gcTime: Infinity,
  staleTime: 60_000,
  refetchInterval: 60_000,
});
/** The last 30 days in brief: only what the account made, with its GPU minutes. */
const usageLine = (usage?: GalleryOwner) =>
  [
    usage?.images && plural(usage.images, "Image"),
    usage?.videos && plural(usage.videos, "Video"),
    usage?.cloudJobs && plural(usage.cloudJobs, "Cloud Job"),
    usage?.gpuMs && `${Math.max(1, Math.round(usage.gpuMs / 60_000)).toLocaleString()} GPU min`,
  ]
    .filter(Boolean)
    .join(" · ") || "None";

/** 16 random URL-safe characters. */
const generatedPassword = () =>
  btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(12))))
    .replace(/\+/g, "-")
    .replace(/\//g, "_");

/**
 * Reset Password: an administrator types a new one or generates one, which ends the account's
 * sessions. A generated password shows once, after the reset, only while the dialog stays open.
 */
function ResetPassword({
  account,
  saved,
  onCancel,
}: {
  account: Account;
  saved: () => void;
  onCancel: () => void;
}) {
  const [password, setPassword] = useState("");
  const [generated, setGenerated] = useState("");
  // Passwords stay in this dialog, never in the mutation cache's variables.
  const issuing = useRef("");
  const reset = useMutation({
    meta: { inlineError: true },
    mutationFn: (generate: boolean) =>
      api(`/api/accounts/users/${encodeURIComponent(account.id)}`, {
        method: "PATCH",
        body: JSON.stringify({ password: generate ? issuing.current : password }),
      }),
    onSuccess: (_result, generate) => (generate ? setGenerated(issuing.current) : saved()),
  });
  if (generated)
    return (
      <Stack>
        <Text size="sm">
          {account.username} now signs in with this password. It isn't shown again; give it to them
          yourself.
        </Text>
        <TextInput
          aria-label="Generated Password"
          value={generated}
          readOnly
          autoComplete="off"
          onFocus={(event) => event.currentTarget.select()}
        />
        <DialogFooter>
          <CopyButton text={generated} label="Copy Password" />
          <Button onClick={saved}>Done</Button>
        </DialogFooter>
      </Stack>
    );
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        reset.mutate(false);
      }}
    >
      <Stack>
        <Text size="sm">
          Set a new password for {account.username}, or generate one. It signs them out everywhere;
          tell them the new one yourself.
        </Text>
        <PasswordInput
          aria-label="New Password"
          autoComplete="new-password"
          minLength={8}
          required
          value={password}
          onChange={(event) => setPassword(event.currentTarget.value)}
        />
        <Group>
          <Button
            variant="default"
            size="compact-sm"
            disabled={reset.isPending}
            onClick={() => {
              issuing.current = generatedPassword();
              reset.mutate(true);
            }}
          >
            Generate Password
          </Button>
        </Group>
        {reset.error && <Alert color="red">{reset.error.message}</Alert>}
        <DialogFooter pending={reset.isPending} onCancel={onCancel}>
          <Button type="submit" disabled={password.length < 8 || reset.isPending}>
            Reset Password
          </Button>
        </DialogFooter>
      </Stack>
    </form>
  );
}

/** Settings › Users: accounts, their roles and groups, and linked chat identities. */
export function UsersAdmin({ heading }: { heading: ReactNode }) {
  const client = useQueryClient();
  const self = useAccount().data?.account?.id;
  const { admin, refresh } = useAdministration();
  const gatewayChange = useGatewayChange();
  const phone = usePhone();
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const [acting, setActing] = useState<{ action: UserAction; account: Account } | null>(null);
  const resetting = useLastWhileClosing(acting?.action === "password" ? acting.account : null);
  // Changes show at once; the saved list (or, after a failure, the refetched one) settles them.
  const optimistic = (apply: (data: Administration) => Administration) => {
    void client.cancelQueries({ queryKey: accountAdminQuery.queryKey });
    client.setQueryData<Administration>(accountAdminQuery.queryKey, (data) => data && apply(data));
  };
  const change = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: Partial<Account> }) =>
      api(`/api/accounts/users/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify(patch),
      }),
    onMutate: ({ id, patch }) =>
      optimistic((data) => ({
        ...data,
        accounts: data.accounts.map((account) =>
          account.id === id ? { ...account, ...patch } : account,
        ),
      })),
    onSuccess: () => setActing(null),
    onSettled: refresh,
  });
  const remove = useMutation({
    mutationFn: (id: string) =>
      api(`/api/accounts/users/${encodeURIComponent(id)}`, { method: "DELETE" }),
    onSuccess: () => setActing(null),
    onSettled: refresh,
  });
  const resetTaste = useMutation({
    meta: { inlineError: true },
    mutationFn: (id: string) => post(`/api/taste/owners/${encodeURIComponent(id)}/reset`),
    onSuccess: () => setActing(null),
  });
  const galleries = useQuery(galleryOwnersQuery);
  useFailureBanner(galleries.error);
  useFailureBanner(admin.data ? admin.error : null);
  const ownerOf = (account: Account) => galleries.data?.owners[account.id];
  const galleryOf = (account: Account) => ownerOf(account)?.items || 0;
  const removeGallery = useMutation({
    mutationFn: (id: string) =>
      api(`/api/gallery/owners/${encodeURIComponent(id)}`, { method: "DELETE" }),
    onSuccess: () => setActing(null),
    onSettled: () => client.invalidateQueries({ queryKey: galleryOwnersQuery.queryKey }),
  });
  const { rows, toolbar } = useListFilters(admin.data?.accounts ?? [], {
    "Access Group": (account) => {
      if (account.role !== "user") return "All Groups";
      const group = admin.data?.accessProfiles.find(({ id }) => id === account.accessProfileId);
      return group ? { value: `group:${group.id}`, label: group.name } : "No Group";
    },
  });
  if (admin.isPending) return <LoadingState label="Loading Users" fill />;
  const data = admin.data;
  if (!data) return <Alert color="red">{admin.error?.message}</Alert>;
  const groups = data.accessProfiles.map((group) => ({ value: group.id, label: group.name }));
  const groupOf = (account: Account) =>
    data.accessProfiles.find((group) => group.id === account.accessProfileId);
  const identitiesOf = (account: Account) =>
    (data.gateway?.links || []).filter((link) => link.accountId === account.id);
  const signIns = (account: Account) =>
    [account.signInLinked && "Single Sign-On", identitiesOf(account).length > 0 && "Chat Gateway"]
      .filter(Boolean)
      .join(" · ");
  const defaultGroup = data.accessProfiles.find(
    (group) => group.id === data.defaultAccessProfileId,
  );
  // Administrators reach every group, so theirs reads All Groups in the same field, locked.
  const groupCell = (account: Account) => (
    <Select
      aria-label={`Access Group for ${account.username}`}
      size="xs"
      value={account.role === "user" ? account.accessProfileId || null : null}
      placeholder={account.role === "user" ? "Choose Group" : "All Groups"}
      data={groups}
      disabled={account.role !== "user"}
      allowDeselect={false}
      w={{ base: 140, sm: 200 }}
      flex="none"
      onChange={(accessProfileId) =>
        accessProfileId && change.mutate({ id: account.id, patch: { accessProfileId } })
      }
    />
  );
  const target = acting?.account;
  const promote = target?.role === "user";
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
        rowKey={(account) => account.id}
        rowName={(account) => account.username}
        query={query}
        searchText={(account) => [account.username]}
        initialSort={{ key: "account", descending: false }}
        empty="No users."
        columns={[
          {
            key: "account",
            header: "Name",
            main: true,
            sortValue: (account) => account.username,
            cell: (account) => (
              <>
                {/* Its flags follow the name; phones keep the group on the same line. */}
                <Group gap="xs" wrap="nowrap" justify="space-between">
                  <NameWithFlags
                    name={
                      <Text size="sm" fw={500} truncate miw={0}>
                        {account.username}
                      </Text>
                    }
                    flags={
                      (account.disabled || account.role === "administrator") && (
                        <Badge color={account.disabled ? "red" : "gray"}>
                          {account.disabled ? "Disabled" : "Administrator"}
                        </Badge>
                      )
                    }
                  />
                  {phone && groupCell(account)}
                </Group>
                {signIns(account) && (
                  <Text size="xs" c="dimmed">
                    {signIns(account)}
                  </Text>
                )}
              </>
            ),
          },
          {
            key: "group",
            header: "Access Group",
            hideOnPhone: true,
            sortValue: (account) =>
              account.role === "user" ? groupOf(account)?.name : "All Groups",
            cell: groupCell,
          },
          {
            key: "usage",
            header: "Last 30 Days",
            sortValue: (account) =>
              (ownerOf(account)?.images || 0) + (ownerOf(account)?.videos || 0),
            cell: (account) => (
              <Text size="xs" c="dimmed">
                {galleries.data && usageLine(ownerOf(account))}
              </Text>
            ),
          },
          {
            key: "storage",
            header: "Storage",
            sortValue: (account) => ownerOf(account)?.bytes,
            cell: (account) => (
              <Text size="xs" c="dimmed" style={{ whiteSpace: "nowrap" }}>
                {galleries.data && (formatBytes(ownerOf(account)?.bytes) || "None")}
              </Text>
            ),
          },
        ]}
        rowActions={(account) => {
          const act = (action: UserAction) => () => setActing({ action, account });
          const own = account.id === self;
          // Your own role, status and record change only through another administrator.
          if (own && !identitiesOf(account).length && !account.passwordSignIn) return null;
          return (
            <>
              {account.disabled && (
                <Menu.Item
                  leftSection={<icons.enableAccount size={16} />}
                  onClick={() => change.mutate({ id: account.id, patch: { disabled: false } })}
                >
                  Enable
                </Menu.Item>
              )}
              {!own && (
                <Menu.Item
                  leftSection={
                    account.role === "user" ? (
                      <icons.administrator size={16} />
                    ) : (
                      <icons.account size={16} />
                    )
                  }
                  onClick={act("role")}
                >
                  {account.role === "user" ? "Make Administrator" : "Make User"}
                </Menu.Item>
              )}
              {account.passwordSignIn && (
                <Menu.Item leftSection={<icons.password size={16} />} onClick={act("password")}>
                  Reset Password…
                </Menu.Item>
              )}
              {!own && (
                <Menu.Item leftSection={<icons.reset size={16} />} onClick={act("taste")}>
                  Reset Learnt Taste
                </Menu.Item>
              )}
              {identitiesOf(account).map(({ identity }, _, links) => (
                <Menu.Item
                  key={identity}
                  leftSection={<icons.unlink size={16} />}
                  disabled={gatewayChange.isPending}
                  onClick={() => gatewayChange.mutate({ kind: "link", identity })}
                >
                  Unlink Chat Gateway
                  {/* The raw identity tells several links apart. */}
                  {links.length > 1 && (
                    <Text size="xs" c="dimmed" style={{ wordBreak: "break-all" }}>
                      {identity}
                    </Text>
                  )}
                </Menu.Item>
              ))}
              {!own && (
                <>
                  <Menu.Divider />
                  {galleryOf(account) > 0 && (
                    <Menu.Item
                      color="red"
                      leftSection={<icons.deleteGallery size={16} />}
                      rightSection={
                        <Text size="xs" c="dimmed">
                          {galleryOf(account)}
                        </Text>
                      }
                      onClick={act("gallery")}
                    >
                      Delete Gallery
                    </Menu.Item>
                  )}
                  {!account.disabled && (
                    <Menu.Item
                      color="red"
                      leftSection={<icons.disableAccount size={16} />}
                      onClick={act("disable")}
                    >
                      Disable
                    </Menu.Item>
                  )}
                  <Menu.Item
                    color="red"
                    leftSection={<icons.delete size={16} />}
                    onClick={act("delete")}
                  >
                    Delete
                  </Menu.Item>
                </>
              )}
            </>
          );
        }}
      />
      <ChatGateway gateway={data.gateway} accounts={data.accounts} change={gatewayChange} />
      <Modal opened={creating} onClose={() => setCreating(false)} title="New User">
        <FocusTrap.InitialFocus />
        <NewAccount
          admin={data}
          onCancel={() => setCreating(false)}
          saved={() => {
            setCreating(false);
            refresh();
          }}
        />
      </Modal>
      <Modal
        opened={acting?.action === "password"}
        onClose={() => setActing(null)}
        title="Reset Password"
      >
        <FocusTrap.InitialFocus />
        {resetting && (
          <ResetPassword
            key={resetting.id}
            account={resetting}
            saved={() => setActing(null)}
            onCancel={() => setActing(null)}
          />
        )}
      </Modal>
      <ConfirmDialog
        opened={acting?.action === "role"}
        title={promote ? "Make Administrator" : "Make User"}
        action={promote ? "Make Administrator" : "Make User"}
        pending={change.isPending}
        onConfirm={() =>
          target &&
          change.mutate({
            id: target.id,
            patch: { role: promote ? "administrator" : "user" },
          })
        }
        onClose={() => setActing(null)}
      >
        {promote
          ? `Make ${target?.username} an administrator? They can use and change everything, including other accounts.`
          : `Make ${target?.username} an ordinary user? They join ${defaultGroup?.name || "the default group"} and lose administration.`}
      </ConfirmDialog>
      <ConfirmDialog
        opened={acting?.action === "taste"}
        title="Reset Learnt Taste"
        action="Reset"
        pending={resetTaste.isPending}
        error={resetTaste.error?.message}
        onConfirm={() => target && resetTaste.mutate(target.id)}
        onClose={() => {
          setActing(null);
          resetTaste.reset();
        }}
      >
        Reset {target?.username}'s learnt taste? Studio forgets the note, likes, styles and leanings
        it learnt and learns them again from their likes, comparisons and other signals. Their
        preferences, favourites and exclusions stay.
      </ConfirmDialog>
      <ConfirmDialog
        opened={acting?.action === "disable"}
        title="Disable User"
        action="Disable"
        pending={change.isPending}
        onConfirm={() => target && change.mutate({ id: target.id, patch: { disabled: true } })}
        onClose={() => setActing(null)}
      >
        Disable {target?.username}? They are signed out everywhere and can't sign in until you
        enable them again.
      </ConfirmDialog>
      <ConfirmDialog
        opened={acting?.action === "gallery"}
        title="Delete Gallery"
        action="Delete"
        pending={removeGallery.isPending}
        onConfirm={() => target && removeGallery.mutate(target.id)}
        onClose={() => setActing(null)}
      >
        Delete all {target && galleryOf(target)} of {target?.username}'s gallery items? Their images
        and videos are deleted for good, as if they deleted them themselves.
      </ConfirmDialog>
      <ConfirmDialog
        opened={acting?.action === "delete"}
        title="Delete User"
        action="Delete"
        pending={remove.isPending}
        onConfirm={() => target && remove.mutate(target.id)}
        onClose={() => setActing(null)}
      >
        Delete {target?.username}? Their account, sign-ins and MCP token are removed for good. Their
        images and videos stay on disk but no longer show in Studio; use Delete Gallery first to
        remove them.
      </ConfirmDialog>
    </Stack>
  );
}
