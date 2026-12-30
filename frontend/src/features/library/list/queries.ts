// What every Library list asks of Studio.
import { useMutation } from "@tanstack/solid-query";

import { api } from "../../../api/client";
import type { LibraryEntry } from "../../../api/types.gen";
import { refresh } from "../../../queries/library/library";

/** Marks a record reviewed by whoever asks. */
export const useMarkReviewed = () =>
  useMutation(() => ({
    mutationFn: (item: Pick<LibraryEntry, "kind" | "id">) =>
      api.request("POST /api/library/reviewed/{kind}/{id...}", {
        params: { kind: item.kind, id: item.id },
      }),
    onSuccess: refresh,
  }));
