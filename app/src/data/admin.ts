// Administration: accounts, groups, the default group and which models count as uncensored. The
// access events (account.changed, group.changed, group.default) refresh the admin state.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, keys, queries } from "studio-web";
import type { StoreAdminAccount, StoreGroup, StudioRequest } from "studio-web/types";

export type Account = StoreAdminAccount;
export type Group = StoreGroup;
export type AccountInput = StudioRequest<"POST /api/admin/accounts">;
/** An account as its form edits it; every field is set, unlike the partial update Studio takes. */
export type AccountForm = {
  disabled: boolean;
  groupId: string | null;
  name: string;
  role: string;
  subject?: string;
};

/** The group features an administrator can grant (internal/httpapi/admin.go). */
export const FEATURES: [string, string][] = [
  ["characters", "People"],
  ["cloudModels", "Cloud Models"],
  ["dream", "Dream"],
  ["loras", "LoRAs"],
  ["promptAssistant", "Prompt Assistant"],
  ["uncensoredModels", "Uncensored Models"],
];

export const useAdminState = (enabled = true) => useQuery({ ...queries.admin(), enabled });

/**
 * Unsaved edits over a record: the record with the edits applied, whether anything changed, and
 * a reset once Studio has saved them.
 */
export function useDraft<T extends object>(base: T) {
  const [edits, setEdits] = useState<Partial<T>>({});
  return {
    change: (patch: Partial<T>) => setEdits((previous) => ({ ...previous, ...patch })),
    dirty: Object.keys(edits).length > 0,
    reset: () => setEdits({}),
    value: { ...base, ...edits },
  };
}

/** Each change refetches the admin state once it settles, events or not. */
function useAdminMutation<T>(run: (input: T) => Promise<unknown>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: run,
    onSettled: () => client.invalidateQueries({ queryKey: keys.admin }),
  });
}

export const useSaveAccount = () =>
  useAdminMutation(({ id, ...body }: AccountInput & { id?: number }) =>
    id
      ? api.request("PATCH /api/admin/accounts/{id}", { body, params: { id: String(id) } })
      : api.request("POST /api/admin/accounts", { body }),
  );

export const useDeleteAccount = () =>
  useAdminMutation((id: number) =>
    api.request("DELETE /api/admin/accounts/{id}", { params: { id: String(id) } }),
  );

/** A group without an ID is new; Studio assigns one. */
export const useSaveGroup = () =>
  useAdminMutation((group: Group) =>
    group.id
      ? api.request("PUT /api/admin/groups/{group}", { body: group, params: { group: group.id } })
      : api.request("POST /api/admin/groups", { body: group }),
  );

export const useDeleteGroup = () =>
  useAdminMutation((group: string) =>
    api.request("DELETE /api/admin/groups/{group}", { params: { group } }),
  );

export const useDefaultGroup = () =>
  useAdminMutation((groupId: string) =>
    api.request("PUT /api/admin/default-group", { body: { groupId } }),
  );

export const useModelPolicy = () =>
  useAdminMutation((body: { model: string; uncensored: boolean }) =>
    api.request("PUT /api/admin/model-policy", { body }),
  );
