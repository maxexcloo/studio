// Accounts: rename, change role and group, disable or delete each one, and add an account for a
// Pocket ID subject. Changes save per account; Studio signs a changed account's sessions out.
import { useState } from "react";

import {
  type Account,
  type AccountInput,
  useAdminState,
  useDeleteAccount,
  useSaveAccount,
} from "@/data/admin";
import { confirm } from "@/ui/feedback";
import { FormView } from "@/ui/Form";
import type { Field, FormSection, Option } from "@/ui/types";

const ROLES: Option[] = [
  { label: "Member", value: "user" },
  { label: "Administrator", value: "administrator" },
];

const inputOf = (account?: Account): AccountInput => ({
  disabled: account?.disabled ?? false,
  groupId: account?.groupId ?? null,
  name: account?.name ?? "",
  role: account?.role ?? "user",
});

/** Name, role, group and Disabled for one account, or a new one with its subject. */
function accountFields(
  input: AccountInput,
  change: (patch: Partial<AccountInput>) => void,
  groups: Option[],
  fresh: boolean,
): Field[] {
  return [
    {
      id: "name",
      kind: "text",
      label: "Name",
      onChange: (name) => change({ name }),
      placeholder: "Name",
      value: input.name,
    },
    ...(fresh
      ? [
          {
            id: "subject",
            kind: "text" as const,
            label: "Pocket ID Subject",
            onChange: (subject: string) => change({ subject }),
            placeholder: "The account's OIDC subject",
            value: input.subject ?? "",
          },
        ]
      : []),
    {
      id: "role",
      kind: "choice",
      label: "Role",
      onChange: (role) => change({ role }),
      options: ROLES,
      style: "segmented",
      value: input.role,
    },
    ...(input.role === "administrator"
      ? []
      : [
          {
            id: "group",
            kind: "choice" as const,
            label: "Group",
            onChange: (group: string) => change({ groupId: group || null }),
            options: [{ label: "Default Group", value: "" }, ...groups],
            style: "menu" as const,
            value: input.groupId ?? "",
          },
        ]),
    ...(fresh
      ? []
      : [
          {
            description: "Signs the account out and refuses sign-in",
            id: "disabled",
            kind: "toggle" as const,
            label: "Disabled",
            onChange: (disabled: boolean) => change({ disabled }),
            value: input.disabled ?? false,
          },
        ]),
  ];
}

export function AdminAccounts() {
  const state = useAdminState(true);
  const save = useSaveAccount();
  const remove = useDeleteAccount();
  const [drafts, setDrafts] = useState<Record<string, Partial<AccountInput>>>({});
  const groups = (state.data?.groups ?? []).map((group) => ({
    label: group.name,
    value: group.id,
  }));
  const edit = (key: string) => (patch: Partial<AccountInput>) =>
    setDrafts((previous) => ({ ...previous, [key]: { ...previous[key], ...patch } }));
  const done = (key: string) => () => setDrafts(({ [key]: _, ...rest }) => rest);
  const submit = (key: string, input: AccountInput & { id?: number }) =>
    save.mutate(input, {
      onSuccess: done(key),
    });

  const existing = (state.data?.accounts ?? []).map((account): FormSection => {
    const key = String(account.id);
    const input = { ...inputOf(account), ...drafts[key] };
    return {
      fields: [
        ...accountFields(input, edit(key), groups, false),
        ...(drafts[key]
          ? [
              {
                action: {
                  key: "save",
                  onPress: () => submit(key, { ...input, id: account.id }),
                  title: "Save",
                },
                id: "save",
                kind: "button" as const,
              },
            ]
          : []),
        {
          action: {
            destructive: true,
            key: "delete",
            onPress: async () => {
              const title = `Delete ${account.name}`;
              const message = "The account is signed out and can no longer sign in.";
              if (await confirm({ confirm: "Delete", message, title })) remove.mutate(account.id);
            },
            title: "Delete Account",
          },
          id: "delete",
          kind: "button",
        },
      ],
      footer: account.identity,
      id: key,
      title: account.name,
    };
  });

  const fresh = { ...inputOf(), ...drafts.new };
  return (
    <FormView
      sections={[
        ...existing,
        {
          fields: [
            ...accountFields(fresh, edit("new"), groups, true),
            {
              action: {
                icon: "add",
                key: "create",
                onPress: () => submit("new", fresh),
                title: "Add Account",
              },
              id: "create",
              kind: "button",
            },
          ],
          footer: state.isError
            ? "Accounts could not load."
            : "Pocket ID signs the account in by this subject.",
          id: "new",
          title: "New Account",
        },
      ]}
    />
  );
}
