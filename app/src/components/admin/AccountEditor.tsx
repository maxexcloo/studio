// One account. Your own account shows read-only, so an administrator cannot lock themselves out;
// a saved change signs the account's sessions out.
import { useQuery } from "@tanstack/react-query";
import { router } from "expo-router";
import { queries } from "studio-web";

import { readOnly } from "@/components/readOnly";
import { useAdminState, useDeleteAccount, useDraft, useSaveAccount } from "@/data/admin";
import { useAccountData } from "@/data/studioAdmin";
import { confirm, notify } from "@/ui/feedback";
import type { FormSection } from "@/ui/types";

import { accountFields, inputOf } from "./accounts";
import { Editor } from "./Editor";
import { useStorage } from "./storage";

export function AccountEditor({ id }: { id: string }) {
  const fresh = id === "new";
  const state = useAdminState();
  const me = useQuery(queries.me()).data;
  const account = state.data?.accounts?.find((each) => String(each.id) === id);
  const draft = useDraft(inputOf(account));
  const save = useSaveAccount();
  const remove = useDeleteAccount();
  const { deleteGallery, resetTaste } = useAccountData();
  const taste = !!me?.enabledPlugins?.includes("taste");
  const storage = useStorage(account?.id);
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

  const wipe = async () => {
    if (!account) return;
    const message = `Every image and video ${account.name} has, Trash included, and their files.`;
    if (await confirm({ confirm: "Delete", message, title: "Delete Gallery" }))
      deleteGallery.mutate(account.id, {
        onSuccess: (result) =>
          notify(`Deleted ${result.removed} ${result.removed === 1 ? "Item" : "Items"}`, "success"),
      });
  };
  const forgetTaste = async () => {
    if (!account) return;
    const message = `${account.name}'s ratings stay; what Studio learnt from them starts again.`;
    if (await confirm({ confirm: "Reset", message, title: "Reset Taste" }))
      resetTaste.mutate(account.id, { onSuccess: () => notify("Taste Reset", "success") });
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
    ...(storage ? [storage] : []),
    ...(account && !own
      ? [
          {
            danger: true,
            fields: [
              {
                action: {
                  destructive: true,
                  disabled: deleteGallery.isPending,
                  key: "delete-gallery",
                  onPress: () => void wipe(),
                  title: "Delete",
                },
                id: "delete-gallery",
                kind: "button" as const,
                label: "Delete Gallery",
              },
              ...(taste
                ? [
                    {
                      action: {
                        destructive: true,
                        disabled: resetTaste.isPending,
                        key: "reset-taste",
                        onPress: () => void forgetTaste(),
                        title: "Reset",
                      },
                      id: "reset-taste",
                      kind: "button" as const,
                      label: "Reset Taste",
                    },
                  ]
                : []),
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
