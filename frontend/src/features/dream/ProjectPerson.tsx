import { Select, Text } from "@mantine/core";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { libraryQueries } from "studio-web/library";

import { SettingGroup, SettingRow } from "../../ui/SettingRows";
import { useAccess } from "../generation/composer/access";

/** The account's saved people, every page; none without the characters feature. */
function usePeople(enabled: boolean) {
  const { characters } = useAccess();
  const list = useInfiniteQuery({
    ...libraryQueries.items("people"),
    enabled: enabled && characters,
  });
  const { fetchNextPage, hasNextPage, isFetchingNextPage } = list;
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [fetchNextPage, hasNextPage, isFetchingNextPage]);
  return {
    characters,
    pending: list.isPending,
    error: list.error,
    people: (list.data?.pages ?? []).flatMap((page) => page.items ?? []),
  };
}

/**
 * The project's pinned person, whose looks and references its ideas feature: shown, or chosen when
 * `onChange` is given. Hidden without the characters feature.
 */
export function ProjectPerson({
  person,
  onChange,
}: {
  person?: string;
  onChange?: (person: string | undefined) => void;
}) {
  const { characters, pending, error, people } = usePeople(Boolean(onChange || person));
  if (!characters || (!onChange && !person)) return null;
  const current = people.find((entry) => entry.id === person);
  const options = people.map((entry) => ({ value: entry.id, label: entry.name }));
  if (!pending && person && !current) options.push({ value: person, label: "Unavailable" });
  return (
    <SettingGroup title="Pinned">
      {onChange ? (
        <SettingRow label="Person" wide>
          <Select
            aria-label="Person"
            placeholder="Unpinned"
            value={person || null}
            data={options}
            disabled={pending}
            error={error?.message}
            clearable
            searchable
            comboboxProps={{ withinPortal: false }}
            nothingFoundMessage="No matches."
            onChange={(value) => onChange(value ?? undefined)}
            flex={1}
          />
        </SettingRow>
      ) : (
        <SettingRow label="Person">
          <Text size="sm">{current?.name || (pending ? "Loading…" : "Unavailable")}</Text>
        </SettingRow>
      )}
    </SettingGroup>
  );
}
