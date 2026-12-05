import { Select, Text } from "@mantine/core";

import { SettingGroup, SettingRow } from "../../ui/SettingRows";
import { useAccess } from "../generation/composer/access";
import { useAllEntries } from "../library/entries";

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
  const { characters } = useAccess();
  const {
    error,
    isPending: pending,
    items: people,
  } = useAllEntries("people", characters && Boolean(onChange || person));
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
