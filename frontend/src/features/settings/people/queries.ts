// Users and Groups: every change to them, and what an administrator sets for one account.
import { useMutation, useQuery } from "@tanstack/solid-query";

import { api } from "../../../api/client";
import type {
  HttpapiAccountWorkFormInput,
  StoreGroupInput,
  TastePreferenceEditInput,
} from "../../../api/types.gen";
import { keys } from "../../../data/cache/queries";
import { settingsKeys, settingsQueries } from "../../../data/cache/settings";
import { queryClient } from "../../../queries/client/client";

export const useOwners = () =>
  useQuery(() => ({ ...settingsQueries.owners(), select: (owners) => owners ?? [] }));

/** A person's Defaults, Taste and Dream, which an administrator reads and sets from People. */
export function useAccountPreferences(
  id: () => number,
  plugins: { taste: boolean; dream: boolean },
) {
  const params = () => ({ id: String(id()) });
  const key = (name: string) => settingsKeys.account(id(), name);
  const work = useQuery(() => ({
    queryKey: key("work"),
    queryFn: () => api.request("GET /api/admin/accounts/{id}/work", { params: params() }),
    // Private account records leave the cache once the dialog closes.
    gcTime: 0,
  }));
  const taste = useQuery(() => ({
    enabled: plugins.taste,
    queryKey: key("taste"),
    queryFn: () =>
      api.request("GET /api/plugins/taste/accounts/{id}/profile", { params: params() }),
    gcTime: 0,
  }));
  const dream = useQuery(() => ({
    enabled: plugins.dream,
    queryKey: key("dream"),
    queryFn: () => api.request("GET /api/plugins/dream/accounts/{id}/state", { params: params() }),
    gcTime: 0,
  }));
  const saveWork = useMutation(() => ({
    mutationFn: (body: HttpapiAccountWorkFormInput) =>
      api.request("PATCH /api/admin/accounts/{id}/work", { params: params(), body }),
    gcTime: 0,
    onSuccess: (saved) => queryClient.setQueryData(key("work"), saved),
  }));
  const saveTaste = useMutation(() => ({
    mutationFn: (body: TastePreferenceEditInput) =>
      api.request("PATCH /api/plugins/taste/accounts/{id}/profile", { params: params(), body }),
    gcTime: 0,
    onSuccess: (saved) => queryClient.setQueryData(key("taste"), saved),
  }));
  const setDream = useMutation(() => ({
    mutationFn: (on: boolean) =>
      api.request(
        on
          ? "POST /api/plugins/dream/accounts/{id}/resume"
          : "POST /api/plugins/dream/accounts/{id}/pause",
        { params: params() },
      ),
    gcTime: 0,
    onSuccess: (state) => queryClient.setQueryData(key("dream"), { paused: state.paused }),
  }));
  return { dream, saveTaste, saveWork, setDream, taste, work };
}

type AccountPatch = {
  name?: string;
  subject?: string;
  role?: string;
  groupId?: string;
  disabled?: boolean;
  password?: string;
};

/** Every Users and Groups change; each refetches the admin state. */
export const useAdminChange = () =>
  useMutation(() => ({
    mutationFn: (
      change:
        | { op: "create"; account: AccountPatch }
        | { op: "update"; id: number; account: AccountPatch }
        | { op: "delete" | "gallery" | "taste"; id: number }
        | { op: "group"; group: StoreGroupInput; isNew: boolean }
        | { op: "deleteGroup" | "defaultGroup"; group: string },
    ): Promise<unknown> => {
      switch (change.op) {
        case "create":
          return api.request("POST /api/admin/accounts", { body: change.account });
        case "update":
          return api.request("PATCH /api/admin/accounts/{id}", {
            params: { id: String(change.id) },
            body: change.account,
          });
        case "delete":
          return api.request("DELETE /api/admin/accounts/{id}", {
            params: { id: String(change.id) },
          });
        case "gallery":
          return api.request("DELETE /api/admin/accounts/{id}/gallery", {
            params: { id: String(change.id) },
          });
        case "taste":
          return api.request("POST /api/plugins/taste/accounts/{id}/reset", {
            params: { id: String(change.id) },
          });
        case "group":
          return change.isNew
            ? api.request("POST /api/admin/groups", { body: change.group })
            : api.request("PUT /api/admin/groups/{group}", {
                params: { group: change.group.id },
                body: change.group,
              });
        case "deleteGroup":
          return api.request("DELETE /api/admin/groups/{group}", {
            params: { group: change.group },
          });
        case "defaultGroup":
          return api.request("PUT /api/admin/default-group", { body: { groupId: change.group } });
      }
    },
    // Passwords leave the mutation cache once the dialog closes.
    gcTime: 0,
    onSettled: () => queryClient.invalidateQueries({ queryKey: keys.admin }),
  }));
