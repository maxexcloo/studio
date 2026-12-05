// Saved people a prompt names with @Name. Studio expands each mention as the run starts: an
// editing model keeps the person's face from their references, any other reads their description.
import { useInfiniteQuery } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import { libraryQueries } from "studio-web/library";

import type { MentionOption } from "../../../ui/MentionList";
import { useAccess } from "./access";
import { object } from "./models";

export function usePeopleMentions(): MentionOption[] {
  const { characters } = useAccess();
  const list = useInfiniteQuery({ ...libraryQueries.items("people"), enabled: characters });
  const { fetchNextPage, hasNextPage, isFetchingNextPage } = list;
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [fetchNextPage, hasNextPage, isFetchingNextPage]);
  return useMemo(
    () =>
      (list.data?.pages ?? []).flatMap((page) =>
        (page.items ?? []).map((person) => {
          const [first] = (object(person.data).referenceIds as number[] | undefined) ?? [];
          return {
            description: person.description,
            name: person.name,
            ...(first && { image: `/api/media/${first}/thumb` }),
          };
        }),
      ),
    [list.data],
  );
}
