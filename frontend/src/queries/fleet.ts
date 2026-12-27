import { useMutation, useQuery } from "@tanstack/solid-query";
import { createSignal } from "solid-js";

import { api } from "../api/client";
import type {
  LibraryFleetChangeInput,
  LibraryFleetConfigChangeInput,
  LibraryFolderFileInput,
} from "../api/types.gen";
import { libraryKeys, libraryQueries } from "../data/cache/library";
import { queryClient, ready } from "./client";
import { gated } from "./gate";
import { isAdmin, useDeployment, useMe } from "./settings";

/** Set when a change needs Radiance reloaded to take effect; cleared once Radiance reloads. */
const [radianceReloadNeeded, setRadianceReloadNeeded] = createSignal(false);
export { radianceReloadNeeded };
export const markRadianceReloadNeeded = () => setRadianceReloadNeeded(true);
export const clearRadianceReloadNeeded = () => setRadianceReloadNeeded(false);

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
    onSuccess: () => {
      clearRadianceReloadNeeded();
      return queryClient.invalidateQueries({ queryKey: libraryKeys.all });
    },
  }));
export const useRemoveFleetModel = () =>
  useMutation(() => ({
    mutationFn: (p: { name: string; version: string }) =>
      api.request("DELETE /api/library/fleet/models/{name}", {
        params: { name: p.name },
        query: { version: p.version },
      }),
    onSuccess: () => {
      clearRadianceReloadNeeded();
      return queryClient.invalidateQueries({ queryKey: libraryKeys.all });
    },
  }));
/** Radiance's raw fleet file (`radiance.yaml`); only fetched while the editor is open. */
export const useFleetConfig = (open: () => boolean) => {
  const me = useMe();
  const deployment = useDeployment();
  return useQuery(() =>
    gated(libraryQueries.fleetConfig(), open() && isAdmin(me) && !!ready(deployment)?.agent, null),
  );
};
/** Validates, writes and reloads `radiance.yaml`; a refusal leaves it as it was. */
export const useSaveFleetConfig = () =>
  useMutation(() => ({
    meta: { inlineError: true },
    mutationFn: (body: LibraryFleetConfigChangeInput) =>
      api.request("PUT /api/library/fleet/config", { body }),
    onSuccess: () => {
      clearRadianceReloadNeeded();
      return queryClient.invalidateQueries({ queryKey: libraryKeys.all });
    },
  }));
/** Asks Radiance to re-read `radiance.yaml`; refuses an invalid file without changing the running fleet. */
export const useReloadRadiance = () =>
  useMutation(() => ({
    mutationFn: () => api.request("POST /api/library/radiance/reload"),
    onSuccess: () => {
      clearRadianceReloadNeeded();
      return queryClient.invalidateQueries({ queryKey: libraryKeys.all });
    },
  }));
/** Renames a file or moves a LoRA into a folder, keeping its metadata with it. */
export const useRenameFile = () =>
  useMutation(() => ({
    mutationFn: (p: { directory: string; modelDir?: string; name: string; to: string }) =>
      api.request("PATCH /api/library/files/{directory}/{name...}", {
        params: { directory: p.directory, name: p.name },
        query: { modelDir: p.modelDir },
        body: { name: p.to },
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: libraryKeys.files }),
  }));
export const useVerifyFile = () =>
  useMutation(() => ({
    mutationFn: (f: LibraryFolderFileInput) =>
      api.request("POST /api/library/checksums", { body: f }),
  }));
