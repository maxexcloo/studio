// The rows of one account: name, role, group and Disabled, or a new account with its subject.
import type { Account, AccountInput } from "@/data/admin";
import type { Field, Option } from "@/ui/types";

const ROLES: Option[] = [
  { label: "Member", value: "user" },
  { label: "Administrator", value: "administrator" },
];

export const inputOf = (account?: Account): AccountInput => ({
  disabled: account?.disabled ?? false,
  groupId: account?.groupId ?? null,
  name: account?.name ?? "",
  role: account?.role ?? "user",
});

/** Name, role, group and Disabled for one account, or a new one with its subject. */
export function accountFields(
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
