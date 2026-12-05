// One account. Your own account shows read-only, so an administrator cannot lock themselves out;
// a saved change signs the account's sessions out.
import { useQuery } from "@tanstack/react-query";
import { router } from "expo-router";
import { queries } from "studio-web";

import { readOnly } from "@/components/readOnly";
import { useAdminState, useDeleteAccount, useDraft, useSaveAccount } from "@/data/admin";
import { confirm, notify } from "@/ui/feedback";
import type { FormSection } from "@/ui/types";

import { accountFields, inputOf } from "./accounts";
import { Editor } from "./Editor";

export function AccountEditor({ id }: { id: string }) {
  const fresh = id === "new";
  const state = useAdminState();
  const me = useQuery(queries.me()).data;
  const account = state.data?.accounts?.find((each) => String(each.id) === id);
  const draft = useDraft(inputOf(account));
  const save = useSaveAccount();
  const remove = useDeleteAccount();
  const own = !fresh && me?.id === account?.id;
  const groups = (state.data?.groups ?? []).map((group) => ({
    label: group.name,
    value: group.id,
  }));

  const submit = () =>
    save.mutate(fresh ? draft.value : { ...draft.value, id: account?.id }, {
      onSuccess: () => {
        draft.reset();
        notify("Saved", "success");
        if (fresh) router.back();
      },
    });
  const destroy = async () => {
    if (!account) return;
    const message = `${account.name} is signed out and can no longer sign in.`;
    if (await confirm({ confirm: "Delete", message, title: "Delete Account" }))
      remove.mutate(account.id, { onSuccess: () => router.back() });
  };

  const sections: FormSection[] = [
    {
      fields: accountFields(draft.value, draft.change, groups, fresh),
      footer: fresh
        ? "Pocket ID signs the account in by this subject."
        : own
          ? "Your own account changes only from another administrator's."
          : account?.identity,
      id: "account",
    },
    ...(account && !own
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
                label: "Delete Account",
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
      failed={state.isError || (!fresh && state.isSuccess && !account)}
      loading={state.isPending}
      onRetry={() => void state.refetch()}
      onSave={!own && (fresh || draft.dirty) ? submit : undefined}
      sections={own ? readOnly(sections) : sections}
      title={fresh ? "New Account" : (account?.name ?? "Account")}
    />
  );
}
