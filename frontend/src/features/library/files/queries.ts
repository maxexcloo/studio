// Files beside Radiance: installing, uploading, renaming, checking and deleting them.
import { useMutation } from "@tanstack/solid-query";

import { api } from "../../../api/client";
import type { LibraryFolderFileInput } from "../../../api/types.gen";
import { libraryKeys } from "../../../data/library/library-keys";
import { queryClient } from "../../../queries/client/client";
import { sendUpload } from "../../../queries/jobs/uploads";

/** Installs a model or LoRA from its link, a Civitai one with its details; Activity follows it. */
export const useInstall = () =>
  useMutation(() => ({
    mutationFn: (body: { link: string; kind: "lora" | "model"; modelDir?: string }) =>
      api.request("POST /api/library/install", { body }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: libraryKeys.files }),
  }));

const uploadRoute = "PUT /api/library/files/{directory}/{name...}";

/** Sends a file from this device into a folder beside Radiance; Activity shows its progress and any failure. */
export const useUploadFile = () =>
  useMutation(() => ({
    meta: { inlineError: true },
    mutationFn: (u: { directory: string; modelDir?: string; name: string; file: File }) =>
      sendUpload(
        uploadRoute,
        api.url(uploadRoute, {
          params: { directory: u.directory, name: u.name },
          query: { modelDir: u.modelDir },
        }),
        u.file,
        u.name,
      ),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: libraryKeys.files }),
  }));

export const useDeleteFile = () =>
  useMutation(() => ({
    mutationFn: (f: { directory: string; modelDir?: string; name: string }) =>
      api.request("DELETE /api/library/files/{directory}/{name...}", {
        params: { directory: f.directory, name: f.name },
        query: { modelDir: f.modelDir },
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: libraryKeys.files }),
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
