import { type QueryClient, useMutation, useQueryClient } from "@tanstack/react-query";

import type { ImportRecord } from "../../../../shared/library";
import { post } from "../../api";
import { inspirationQuery } from "../generation/inspiration";
import { catalogueQuery, downloadsQuery, importsQuery } from "./queries";

export function refreshLibraryImports(client: QueryClient) {
  for (const query of [importsQuery, inspirationQuery, catalogueQuery, downloadsQuery])
    void client.invalidateQueries({ queryKey: query.queryKey });
}

export function useImportLink(onOpen?: (id: string) => void) {
  const client = useQueryClient();
  return useMutation({
    meta: { inlineError: true },
    mutationFn: (url: string) => post<{ import: ImportRecord }>("/api/library/imports", { url }),
    onSuccess: ({ import: record }) => {
      refreshLibraryImports(client);
      onOpen?.(record.id);
    },
  });
}
