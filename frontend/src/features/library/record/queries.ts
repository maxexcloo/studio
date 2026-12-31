// One record of any kind: its versions, saving and deleting it, and the models its forms list.
import { useMutation, useQuery } from "@tanstack/solid-query";

import { api } from "../../../api/client";
import type { LibraryEntry } from "../../../api/types.gen";
import { libraryQueries } from "../../../data/library/library";
import { queryClient } from "../../../queries/client/client";
import { type LibraryKind, refresh, saveItem } from "../../../queries/library/library";
import { toast } from "../../../ui/notices/toast";

/** The IDs of a kind's records, as far as they have loaded. */
export const loadedIds = (kind: LibraryKind) =>
  new Set(
    queryClient
      .getQueryData(libraryQueries.items(kind).queryKey)
      ?.pages.flatMap((page) => (page.items ?? []).map((e) => e.id)),
  );

export const useRecordVersions = (kind: () => string, id: () => string) =>
  useQuery(() => ({
    ...libraryQueries.versions(kind(), id()),
    select: (r) => r.versions ?? [],
  }));

export const useLibraryModels = () =>
  useQuery(() => ({ ...libraryQueries.models(), select: (r) => r.data ?? [] }));

/** A form passes `inline` to show its own error. */
export const useSaveItem = (inline = false) =>
  useMutation(() => ({
    meta: { inlineError: inline },
    mutationFn: saveItem,
    onSuccess: refresh,
  }));

export const useDeleteItem = () =>
  useMutation(() => ({
    mutationFn: async (item: Pick<LibraryEntry, "kind" | "id" | "version">) => {
      // A LoRA file listed without a record has only the file to delete.
      if (item.kind === "loras" && !item.version)
        await api.request("DELETE /api/library/files/{directory}/{name...}", {
          params: { directory: "loras", name: `${item.id}.safetensors` },
        });
      else {
        const { warning } = await api.request("DELETE /api/library/items/{kind}/{id...}", {
          params: { kind: item.kind, id: item.id },
          query: { version: String(item.version) },
        });
        if (warning) toast.error(warning);
      }
    },
    onSuccess: refresh,
  }));
