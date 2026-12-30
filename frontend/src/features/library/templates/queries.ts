// What only the template list asks.
import { useMutation } from "@tanstack/solid-query";

import { api } from "../../../api/client";
import type { LibraryEntry } from "../../../api/types.gen";
import { keptReviewed, refresh } from "../../../queries/library/library";

/** Puts a built-in template's wording back on its record, keeping whether it is enabled. */
export const useRestoreStyle = () =>
  useMutation(() => ({
    mutationFn: (item: Pick<LibraryEntry, "id" | "reviewed" | "version">) =>
      api.request("POST /api/library/templates/restore/{id}", {
        params: { id: item.id },
        body: { version: item.version, review: keptReviewed(item) },
      }),
    onSuccess: refresh,
  }));
