// Push: what an account hears of, this browser's subscription and its other devices.
import { useMutation, useQuery } from "@tanstack/solid-query";

import { api } from "../../../api/client";
import type { PushPreferences, PushPreferencesReply } from "../../../api/types.gen";
import { keys, queries } from "../../../data/cache/queries";
import { settingsKeys } from "../../../data/cache/settings";
import { disablePush, enablePush, pushStatus } from "../../../pwa/push";
import { patchCached } from "../../../queries/account/settings";
import { optimistic, queryClient } from "../../../queries/client/client";

export const useNotifications = () => useQuery(() => queries.notifications());

export const useDevices = () =>
  useQuery(() => ({ ...queries.pushDevices(), select: (push) => push.devices ?? [] }));

export const useSaveNotifications = () => {
  const save = useMutation(() => ({
    // Studio saves every event's choice together, so a change goes with the rest as they stand.
    mutationFn: (patch: Partial<PushPreferences>) => {
      const { defaults: _, ...current } =
        queryClient.getQueryData<PushPreferencesReply>(keys.notifications) ?? {};
      return api.request("PUT /api/plugins/push/preferences", {
        body: { ...current, ...patch } as PushPreferences,
      });
    },
  }));
  return {
    mutate: optimistic(
      save,
      (patch) =>
        patchCached<PushPreferencesReply>(keys.notifications, (p) => ({ ...p, ...patch })).rollBack,
    ),
  };
};

export const usePushStatus = () =>
  useQuery(() => ({ queryKey: settingsKeys.pushStatus, queryFn: pushStatus }));

const settle = () =>
  Promise.all([
    queryClient.invalidateQueries({ queryKey: settingsKeys.pushStatus }),
    queryClient.invalidateQueries({ queryKey: keys.pushDevices }),
  ]);

/** Subscribes this browser to Web Push; run from a tap. */
export const useEnablePush = () =>
  useMutation(() => ({ mutationFn: enablePush, onSettled: settle }));

export const useDisablePush = () =>
  useMutation(() => ({ mutationFn: disablePush, onSettled: settle }));

/** Removes another device. */
export const useRemoveDevice = () =>
  useMutation(() => ({
    mutationFn: (id: string) =>
      api.request("DELETE /api/plugins/push/subscriptions/{id}", { params: { id } }),
    onSettled: settle,
  }));
