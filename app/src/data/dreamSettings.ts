// The account's own Dream settings, its daily allocation and resetting a used allowance. Each
// change answers with what Studio now holds and publishes it, so the state query follows.
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, dreamKeys, type DreamKind, type DreamState } from "studio-web";
import type { DreamAllocationInput, DreamPersonal } from "studio-web/types";

export type { DreamPersonal };

export function useDreamSettings() {
  const client = useQueryClient();
  const settle = () => client.invalidateQueries({ queryKey: dreamKeys.state });
  // Each change shows at once, so a stepper tapped again counts from the value shown.
  const show = (change: (state: DreamState) => DreamState) =>
    client.setQueryData<DreamState>(dreamKeys.state, (state) => state && change(state));
  const save = useMutation({
    mutationFn: (change: Partial<DreamPersonal>) =>
      api.request("PUT /api/plugins/dream/settings", { body: change }),
    onMutate: (change) =>
      show((state) => ({ ...state, settings: { ...state.settings, ...change } })),
    onSettled: settle,
  });
  const allocate = useMutation({
    mutationFn: (allocation: DreamAllocationInput) =>
      api.request("PUT /api/plugins/dream/allocation", { body: allocation }),
    onMutate: (allocation) =>
      show((state) => ({ ...state, allocation: { ...state.allocation, ...allocation } })),
    onSettled: settle,
  });
  return { allocate, save };
}

/** Starts today's allowance of a kind again once it is used, below the administrator's ceiling. */
export function useResetLimit() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (kind: DreamKind) =>
      api.request("POST /api/plugins/dream/reset-limit", { body: { kind } }),
    onSettled: () => client.invalidateQueries({ queryKey: dreamKeys.state }),
  });
}
