import { useMutation, useQueryClient } from "@tanstack/react-query";

import type { DownloadState, ModelDownload } from "../../../shared/library";
import { post } from "../../api";
import { downloadsQuery } from "./queries";

/**
 * A download's actions: Stop keeps its partial file, Resume or Retry starts it again, and Discard
 * deletes the partial file. Starting or discarding needs the Model Library reachable.
 */
export function useDownloadAction() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({
      item,
      action,
    }: {
      item: Pick<ModelDownload, "id">;
      action: "stop" | "start" | "discard";
    }) =>
      post<DownloadState>(
        action === "start" ? "/api/models/downloads" : "/api/models/downloads/cancel",
        { id: item.id, ...(action === "discard" ? { discard: true } : {}) },
      ),
    onSuccess: (state) => {
      client.setQueryData(downloadsQuery.queryKey, state);
      void client.invalidateQueries({ queryKey: downloadsQuery.queryKey });
    },
  });
}
