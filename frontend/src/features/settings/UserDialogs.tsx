import { Alert, Button, Menu, Select, Stack, Text, TextInput } from "@mantine/core";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "studio-web";
import type { StoreAdminAccount, StoreAdminState } from "studio-web/types";

import { iconSizes } from "../../theme";
import { DialogFooter } from "../../ui/ConfirmDialog";
import { icons } from "../../ui/icons";

/** New User: a name, the single sign-on identity it signs in as and its access group. */
export function NewUser({ admin, onClose }: { admin: StoreAdminState; onClose: () => void }) {
  const [name, setName] = useState("");
  const [subject, setSubject] = useState("");
  const [groupId, setGroupId] = useState<string | null>(admin.defaultGroup);
  const create = useMutation({
    meta: { inlineError: true },
    mutationFn: () =>
      api.request("POST /api/admin/accounts", {
        body: { groupId, name: name.trim(), role: "user", subject: subject.trim() },
      }),
    onSuccess: onClose,
  });
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        create.mutate();
      }}
    >
      <Stack>
        <TextInput
          label="Name"
          required
          data-autofocus
          value={name}
          onChange={(event) => setName(event.currentTarget.value)}
        />
        <TextInput
          label="Sign-In Identity"
          description="The single sign-on subject this account signs in as."
          required
          value={subject}
          onChange={(event) => setSubject(event.currentTarget.value)}
        />
        <Select
          label="Access Group"
          allowDeselect={false}
          data={(admin.groups ?? []).map((group) => ({ value: group.id, label: group.name }))}
          value={groupId}
          onChange={setGroupId}
        />
        {create.error && <Alert color="red">{create.error.message}</Alert>}
        <DialogFooter pending={create.isPending} onCancel={onClose}>
          <Button type="submit" disabled={!name.trim() || !subject.trim() || create.isPending}>
            Create
          </Button>
        </DialogFooter>
      </Stack>
    </form>
  );
}

/** Rename…: the account's name as Studio shows it. */
export function RenameUser({
  account,
  onClose,
}: {
  account: StoreAdminAccount;
  onClose: () => void;
}) {
  const [name, setName] = useState(account.name);
  const rename = useMutation({
    meta: { inlineError: true },
    mutationFn: () =>
      api.request("PATCH /api/admin/accounts/{id}", {
        body: { name: name.trim() },
        params: { id: String(account.id) },
      }),
    onSuccess: onClose,
  });
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        rename.mutate();
      }}
    >
      <Stack>
        <TextInput
          aria-label="Name"
          data-autofocus
          value={name}
          error={rename.error?.message}
          onChange={(event) => setName(event.currentTarget.value)}
        />
        <DialogFooter pending={rename.isPending} onCancel={onClose}>
          <Button
            type="submit"
            disabled={!name.trim() || name.trim() === account.name || rename.isPending}
          >
            Save
          </Button>
        </DialogFooter>
      </Stack>
    </form>
  );
}

export type UserAction = "delete" | "disable" | "gallery" | "rename" | "role" | "taste";

/** A user's row menu; your own account changes only its name, through you. */
export function UserMenu({
  account,
  own,
  taste,
  items,
  onAct,
  onEnable,
}: {
  account: StoreAdminAccount;
  own: boolean;
  taste: boolean;
  items: number;
  onAct: (action: UserAction) => void;
  onEnable: () => void;
}) {
  return (
    <>
      {account.disabled && (
        <Menu.Item leftSection={<icons.enableAccount size={iconSizes.md} />} onClick={onEnable}>
          Enable
        </Menu.Item>
      )}
      {!own && (
        <Menu.Item
          leftSection={
            account.role === "administrator" ? (
              <icons.account size={iconSizes.md} />
            ) : (
              <icons.administrator size={iconSizes.md} />
            )
          }
          onClick={() => onAct("role")}
        >
          {account.role === "administrator" ? "Make User" : "Make Administrator"}
        </Menu.Item>
      )}
      <Menu.Item leftSection={<icons.rename size={iconSizes.md} />} onClick={() => onAct("rename")}>
        Rename…
      </Menu.Item>
      {!own && taste && (
        <Menu.Item leftSection={<icons.reset size={iconSizes.md} />} onClick={() => onAct("taste")}>
          Reset Learnt Taste
        </Menu.Item>
      )}
      {!own && (
        <>
          <Menu.Divider />
          {items > 0 && (
            <Menu.Item
              color="red"
              leftSection={<icons.deleteGallery size={iconSizes.md} />}
              rightSection={
                <Text size="xs" c="dimmed">
                  {items}
                </Text>
              }
              onClick={() => onAct("gallery")}
            >
              Delete Gallery
            </Menu.Item>
          )}
          {!account.disabled && (
            <Menu.Item
              color="red"
              leftSection={<icons.disableAccount size={iconSizes.md} />}
              onClick={() => onAct("disable")}
            >
              Disable
            </Menu.Item>
          )}
          <Menu.Item
            color="red"
            leftSection={<icons.delete size={iconSizes.md} />}
            onClick={() => onAct("delete")}
          >
            Delete
          </Menu.Item>
        </>
      )}
    </>
  );
}
