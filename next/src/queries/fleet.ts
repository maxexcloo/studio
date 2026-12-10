import { useMutation, useQuery } from "@tanstack/solid-query";
import { libraryKeys, libraryQueries } from "studio-web/library";
import type { LibraryFleetChangeInput } from "studio-web/types";

import { api } from "../api/client";
import { queryClient } from "./client";
import { gated } from "./gate";
import { isAdmin, useDeployment, useMe } from "./settings";

/** Radiance's fleet file entries; answers empty without an administrator or a fleet file to edit. */
export const useFleet = () => {
  const me = useMe();
  const deployment = useDeployment();
  const options = libraryQueries.fleet();
  return useQuery(() =>
    gated(
      {
        queryKey: options.queryKey,
        queryFn: async (context) => {
          try {
            return await options.queryFn!(context);
          } catch {
            return null;
          }
        },
      },
      isAdmin(me) && !!deployment.data?.agent,
      null,
    ),
  );
};
/** Radiance checks and reloads the file on save, and a refusal leaves it as it was. */
export const useSaveFleetModel = () =>
  useMutation(() => ({
    mutationFn: (body: LibraryFleetChangeInput) =>
      api.request("PUT /api/plugins/library/fleet/models/{name}", {
        params: { name: body.name },
        body,
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: libraryKeys.all }),
  }));
/** Renames a file or moves a LoRA into a folder, keeping its metadata with it. */
export const useRenameFile = () =>
  useMutation(() => ({
    mutationFn: (p: { directory: string; name: string; to: string }) =>
      api.request("PATCH /api/plugins/library/files/{directory}/{name...}", {
        params: { directory: p.directory, name: p.name },
        body: { name: p.to },
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: libraryKeys.files }),
  }));
export const useVerifyFile = () =>
  useMutation(() => ({
    mutationFn: (f: { directory: string; name: string }) =>
      api.request("POST /api/plugins/library/checksums", { body: f }),
  }));
