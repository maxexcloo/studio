// An account's own sign-in, sessions, stats and saved settings.
import { useMutation, useQuery } from "@tanstack/solid-query";

import { api } from "../../../api/client";
import { keys } from "../../../data/cache/queries";
import { settingsQueries } from "../../../data/cache/settings";
import { queryClient } from "../../../queries/client/client";

export const useSessions = () =>
  useQuery(() => ({
    ...settingsQueries.sessions(),
    select: (list) => list ?? [],
  }));

export const useStats = () => useQuery(() => settingsQueries.stats());

/** Puts the account's own settings back to their defaults. */
export const useResetPreferences = () =>
  useMutation(() => ({
    mutationFn: () => api.request("DELETE /api/preferences"),
    onSuccess: (prefs) => queryClient.setQueryData(keys.preferences, prefs),
  }));

// Forms that show their own error in place call these directly, outside the mutation cache's toast.
export const changePassword = (body: { current: string; password: string }) =>
  api.request("PUT /api/me/password", { body });

export const changeUsername = (body: { current: string; username: string }) =>
  api.request("PUT /api/me/username", { body });

export const useSignOutSession = () =>
  useMutation(() => ({
    mutationFn: (id?: string): Promise<unknown> =>
      id
        ? api.request("DELETE /api/sessions/{id}", { params: { id } })
        : api.request("DELETE /api/sessions"),
  }));
