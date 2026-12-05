// Groups: the group new accounts join, applied at once, then each group in its own editor.
import { router } from "expo-router";

import { useAdminState, useDefaultGroup } from "@/data/admin";
import { FormView } from "@/ui/Form";

const open = (id: string) => router.push({ params: { id }, pathname: "/settings/groups/[id]" });

export default function GroupList() {
  const state = useAdminState();
  const setDefault = useDefaultGroup();
  const groups = state.data?.groups ?? [];
  return (
    <FormView
      sections={[
        {
          fields: [
            {
              id: "default",
              kind: "choice",
              label: "New Accounts Join",
              onChange: (id) => setDefault.mutate(id),
              options: groups.map((group) => ({ label: group.name, value: group.id })),
              style: "menu",
              value: state.data?.defaultGroup ?? "",
            },
          ],
          footer: state.isError ? "Groups could not load." : undefined,
          id: "default",
        },
        {
          fields: groups.map((group) => ({
            detail: group.id === state.data?.defaultGroup ? "Default" : undefined,
            id: group.id,
            kind: "link" as const,
            label: group.name,
            onPress: () => open(group.id),
          })),
          id: "groups",
        },
        {
          fields: [
            {
              action: { icon: "add", key: "new", onPress: () => open("new"), title: "Add Group" },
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
