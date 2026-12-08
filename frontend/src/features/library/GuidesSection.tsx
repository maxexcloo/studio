import { Button, HoverCard, Stack, Text } from "@mantine/core";
import { ChevronDown } from "lucide-react";
import type { ReactNode } from "react";

import { compareNames } from "../../ui/compareNames";
import { plural } from "../../ui/plural";
import { useModelName } from "../generation/composer/models";
import { useAllEntries, useDrafts, textOf, dataOf } from "./entries";
import { InstructionFields } from "./fields";
import type { KindSpec } from "./RecordEditor";
import { RecordSection, updatedColumn, versionColumn } from "./RecordSection";
import { useRecords, withDrafts } from "./useRecords";

const spec: KindSpec = {
  Fields: InstructionFields,
  initial: { instruction: "" },
  kind: "guides",
  noun: "Guide",
  roomy: true,
};

/** The models each guide is bound to, by guide ID, from Library guide bindings. */
export function useGuideUsers() {
  const bindings = useAllEntries("guide-bindings");
  const users = new Map<string, Set<string>>();
  for (const binding of bindings.items) {
    const data = dataOf(binding);
    const guide = textOf(data.guide);
    if (guide) users.set(guide, (users.get(guide) ?? new Set()).add(textOf(data.model)));
  }
  return { bindings, users };
}

/** A guide's model count, which reveals their names on hover, focus or tap. */
function UsedBy({ guide, models }: { guide: string; models: string[] }) {
  if (!models.length)
    return (
      <Text size="sm" c="dimmed">
        No Models
      </Text>
    );
  return (
    <HoverCard position="bottom-start" events={{ hover: true, focus: true, touch: true }}>
      <HoverCard.Target>
        <Button
          size="compact-sm"
          variant="subtle"
          color="gray"
          rightSection={<ChevronDown size={12} />}
        >
          {plural(models.length, "Model")}
        </Button>
      </HoverCard.Target>
      <HoverCard.Dropdown aria-label={`Models Using ${guide}`} p="sm" maw={320}>
        <Stack gap={4}>
          {[...models].sort(compareNames).map((name) => (
            <Text key={name} size="sm">
              {name}
            </Text>
          ))}
        </Stack>
      </HoverCard.Dropdown>
    </HoverCard>
  );
}

/** Library › Guides: the prompting guides bound to models, each with its saved versions. */
export function GuidesSection({ heading }: { heading: ReactNode }) {
  const guides = useAllEntries("guides");
  const drafts = useDrafts("guides", true);
  const { users } = useGuideUsers();
  const modelName = useModelName();
  const rows = withDrafts(guides.items, drafts);
  const usersOf = (id: string) => [...(users.get(id) ?? [])].map(modelName);
  const records = useRecords(spec, { canEdit: true, ids: guides.items.map(({ id }) => id) });
  return (
    <>
      <RecordSection
        heading={heading}
        label="Guides"
        noun="Guide"
        rows={rows}
        loading={guides.isPending}
        error={guides.error}
        filters={{
          "Used By": (row) => {
            const models = usersOf(row.entry.id);
            return models.length ? models : "No Models";
          },
        }}
        searchText={(row) => [textOf(dataOf(row.entry).instruction)]}
        columns={[
          {
            key: "users",
            header: "Used By",
            sortValue: (row) => usersOf(row.entry.id).length,
            cell: (row) => <UsedBy guide={row.entry.name} models={usersOf(row.entry.id)} />,
          },
          updatedColumn,
          versionColumn,
        ]}
        onCreate={() => records.create()}
        onOpen={records.open}
        menu={(row) => records.menu(row)}
      />
      {records.dialogs}
    </>
  );
}
