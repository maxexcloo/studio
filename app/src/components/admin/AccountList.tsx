// Accounts: each opens its own editor, as Library records do, and Add Account opens a new one.
import { router } from "expo-router";

import { useAdminState } from "@/data/admin";
import { FormView } from "@/ui/Form";

const open = (id: string) => router.push({ params: { id }, pathname: "/settings/accounts/[id]" });

export default function AccountList() {
  const state = useAdminState();
  return (
    <FormView
      sections={[
        {
          fields: (state.data?.accounts ?? []).map((account) => ({
            detail: account.disabled
              ? "Disabled"
              : account.role === "administrator"
                ? "Administrator"
                : undefined,
            id: String(account.id),
            kind: "link" as const,
            label: account.name,
            onPress: () => open(String(account.id)),
          })),
          footer: state.isError ? "Accounts could not load." : undefined,
          id: "accounts",
        },
        {
          fields: [
            {
              action: { icon: "add", key: "new", onPress: () => open("new"), title: "Add Account" },
              id: "new",
              kind: "button",
            },
          ],
          id: "new",
        },
      ]}
    />
  );
}
