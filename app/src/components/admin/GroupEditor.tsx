// One group: its features and model grants. Studio refuses to delete a group that has members or
// is the default.
import { router } from "expo-router";

import { useAdminState, useDeleteGroup, useDraft, useSaveGroup } from "@/data/admin";
import { useModels } from "@/data/library";
import { confirm, notify } from "@/ui/feedback";
import type { FormSection } from "@/ui/types";

import { Editor } from "./Editor";
import { blank, groupFields } from "./groups";

export function GroupEditor({ id }: { id: string }) {
  const fresh = id === "new";
  const state = useAdminState();
  const models = useModels().rows.map((row) => row.id);
  const saved = state.data?.groups?.find((group) => group.id === id);
  const draft = useDraft(saved ?? blank);
  const save = useSaveGroup();
  const remove = useDeleteGroup();

  const submit = () =>
    save.mutate(draft.value, {
      onSuccess: () => {
        draft.reset();
        notify("Saved", "success");
        if (fresh) router.back();
      },
    });
  const destroy = async () => {
    if (!saved) return;
    const message = `${saved.name}. Studio refuses while it has members or is the default.`;
    if (await confirm({ confirm: "Delete", message, title: "Delete Group" }))
      remove.mutate(saved.id, { onSuccess: () => router.back() });
  };

  const sections: FormSection[] = [
    { fields: groupFields(draft.value, draft.change, models), id: "group" },
    ...(saved
      ? [
          {
            danger: true,
            fields: [
              {
                action: {
                  destructive: true,
                  key: "delete",
                  onPress: () => void destroy(),
                  title: "Delete",
                },
                id: "delete",
                kind: "button" as const,
                label: "Delete Group",
              },
            ],
            id: "danger",
            title: "Danger Zone",
          },
        ]
      : []),
  ];
  return (
    <Editor
      failed={state.isError || (!fresh && state.isSuccess && !saved)}
      loading={state.isPending}
      onRetry={() => void state.refetch()}
      onSave={fresh || draft.dirty ? submit : undefined}
      sections={sections}
      title={fresh ? "New Group" : (saved?.name ?? "Group")}
    />
  );
}
