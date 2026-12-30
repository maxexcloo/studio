// Radiance's fleet file, `radiance.yaml`: its entries, its text and having Radiance read it again.
import { useMutation, useQuery } from "@tanstack/solid-query";

import { api } from "../../../api/client";
import type {
  LibraryFleetChangeInput,
  LibraryFleetConfigChangeInput,
} from "../../../api/types.gen";
import { libraryQueries } from "../../../data/library/library";
import { libraryKeys } from "../../../data/library/library-keys";
import { isAdmin, useDeployment, useMe } from "../../../queries/account/settings";
import { queryClient, ready } from "../../../queries/client/client";
import { gated } from "../../../queries/client/gate";

/** Radiance's fleet file entries: none without an administrator or a fleet file to edit, or while it can't be read. */
export const useFleet = () => {
  const me = useMe();
  const deployment = useDeployment();
  const fleet = useQuery(() =>
    gated(libraryQueries.fleet(), isAdmin(me) && !!ready(deployment)?.agent, null),
  );
  return () => (fleet.isSuccess ? fleet.data : null);
};
/** The fleet entry Studio works out for a model file, from its size and the cards; while `path` is set. */
export const useFleetSuggestion = (path: () => string | undefined) =>
  useQuery(() =>
    gated(
      {
        queryKey: [...libraryKeys.fleet, "suggest", path()],
        queryFn: () => api.request("GET /api/library/fleet/suggest", { query: { path: path() } }),
      },
      !!path(),
      null,
    ),
  );
/** Radiance checks and reloads the file on save, and a refusal leaves it as it was. */
export const useSaveFleetModel = () =>
  useMutation(() => ({
    mutationFn: (body: LibraryFleetChangeInput) =>
      api.request("PUT /api/library/fleet/models/{name}", {
        params: { name: body.name },
        body,
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: libraryKeys.all }),
  }));
export const useRemoveFleetModel = () =>
  useMutation(() => ({
    mutationFn: (p: { name: string; version: string }) =>
      api.request("DELETE /api/library/fleet/models/{name}", {
        params: { name: p.name },
        query: { version: p.version },
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: libraryKeys.all }),
  }));
/** Radiance's raw fleet file (`radiance.yaml`); only fetched while the editor is open. */
export const useFleetConfig = (open: () => boolean) => {
  const me = useMe();
  const deployment = useDeployment();
  // Always read afresh, as saving over an old copy is refused.
  return useQuery(() => ({
    ...gated(
      libraryQueries.fleetConfig(),
      open() && isAdmin(me) && !!ready(deployment)?.agent,
      null,
    ),
    staleTime: 0,
  }));
};
/** Validates, writes and reloads `radiance.yaml`; a refusal leaves it as it was. */
export const useSaveFleetConfig = () =>
  useMutation(() => ({
    meta: { inlineError: true },
    mutationFn: (body: LibraryFleetConfigChangeInput) =>
      api.request("PUT /api/library/fleet/config", { body }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: libraryKeys.all }),
  }));
/** Asks Radiance to re-read `radiance.yaml`; refuses an invalid file without changing the running fleet. */
export const useReloadRadiance = () =>
  useMutation(() => ({
    mutationFn: () => api.request("POST /api/library/radiance/reload"),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: libraryKeys.all }),
  }));
