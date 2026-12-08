import { Alert, Button, Menu, PasswordInput, Select, Stack, Text, TextInput } from "@mantine/core";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "studio-web";
import type { StoreAdminAccount, StoreAdminState } from "studio-web/types";

import { iconSizes } from "../../theme";
import { DialogFooter } from "../../ui/ConfirmDialog";
import { icons } from "../../ui/icons";
import { PhoneModal } from "../../ui/PhoneModal";
import { useLastWhileClosing } from "../../ui/useLastWhileClosing";
import { useLocalSignIn } from "../auth/AccountGate";
import { SetPasswordDialog } from "./PasswordDialogs";

/**
 * New User: a name, what it signs in as (a username and password, or a single sign-on identity)
 * and its access group.
 */
export function NewUser({ admin, onClose }: { admin: StoreAdminState; onClose: () => void }) {
  const local = useLocalSignIn();
  const [name, setName] = useState("");
  const [subject, setSubject] = useState("");
  const [password, setPassword] = useState("");
  const [groupId, setGroupId] = useState<string | null>(admin.defaultGroup);
  const create = useMutation({
    meta: { inlineError: true },
    mutationFn: () =>
      api.request("POST /api/admin/accounts", {
        body: {
          groupId,
          name: name.trim(),
          role: "user",
          subject: subject.trim(),
          ...(local && { password }),
        },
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
          label={local ? "Username" : "Sign-In Identity"}
          description={
            local
              ? "Letters, digits, dots, dashes or underscores."
              : "The single sign-on subject this account signs in as."
          }
          required
          autoCapitalize="none"
          value={subject}
          onChange={(event) => setSubject(event.currentTarget.value)}
        />
        {local && (
          <PasswordInput
            label="Password"
            description="At least 8 characters; they can change it in Settings › Account."
            required
            autoComplete="new-password"
            value={password}
            onChange={(event) => setPassword(event.currentTarget.value)}
          />
        )}
        <Select
          label="Access Group"
          allowDeselect={false}
          data={(admin.groups ?? []).map((group) => ({ value: group.id, label: group.name }))}
          value={groupId}
          onChange={setGroupId}
        />
        {create.error && <Alert color="red">{create.error.message}</Alert>}
        <DialogFooter pending={create.isPending} onCancel={onClose}>
          <Button
            type="submit"
            disabled={!name.trim() || !subject.trim() || (local && !password) || create.isPending}
          >
            Create
          </Button>
        </DialogFooter>
      </Stack>
    </form>
  );
}

/** The row menu's dialogs, Rename User and Set Password…, for the account being acted on. */
export function ActionDialogs({
  acting,
  onClose,
}: {
  acting: { action: UserAction; account: StoreAdminAccount } | null;
  onClose: () => void;
}) {
  const renaming = useLastWhileClosing(acting?.action === "rename" ? acting.account : null);
  return (
    <>
      <PhoneModal opened={acting?.action === "rename"} onClose={onClose} title="Rename User">
        {renaming && <RenameUser key={renaming.id} account={renaming} onClose={onClose} />}
      </PhoneModal>
      <SetPasswordDialog
        account={acting?.action === "password" ? acting.account : null}
        onClose={onClose}
      />
    </>
  );
}

/** Rename…: the account's name as Studio shows it. */
function RenameUser({ account, onClose }: { account: StoreAdminAccount; onClose: () => void }) {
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

export type UserAction =
  | "delete"
  | "disable"
  | "gallery"
  | "password"
  | "rename"
  | "role"
  | "taste";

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
  const local = useLocalSignIn();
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
      {local && (
        <Menu.Item
          leftSection={<icons.password size={iconSizes.md} />}
          onClick={() => onAct("password")}
        >
          Set Password…
        </Menu.Item>
      )}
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
