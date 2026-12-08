import { Badge, Input, SegmentedControl, Stack, Switch } from "@mantine/core";
import { type ReactNode, useState } from "react";

import { usePhone } from "../../ui/usePhone";
import {
  type LibraryEntry,
  dataOf,
  textOf,
  useAllEntries,
  useDrafts,
  useSaveEntry,
  wordsOf,
} from "./entries";
import { TextField, withValue } from "./fields";
import type { FieldsProps, KindSpec } from "./RecordEditor";
import {
  RecordSection,
  Secondary,
  UncensoredFlag,
  updatedColumn,
  versionColumn,
} from "./RecordSection";
import { useRecords, withDrafts } from "./useRecords";

const types = [
  { value: "animate", label: "Animate" },
  { value: "change", label: "Edit & Recreate" },
  { value: "improve", label: "Improve Prompt" },
];
const menus = [
  { value: "animate", label: "Animate" },
  { value: "edit", label: "Edit" },
  { value: "improve", label: "Improve Prompt" },
  { value: "recreate", label: "Recreate" },
];

/** The menus a template shows in: a change template's actions (both by default), else its type. */
function usedIn(entry: LibraryEntry) {
  const data = dataOf(entry);
  const kind = textOf(data.kind) || "improve";
  if (kind !== "change") return [kind];
  const actions = wordsOf(data.actions);
  return actions.length ? actions : ["edit", "recreate"];
}
const usedInLabel = (entry: LibraryEntry) =>
  menus
    .filter(({ value }) => usedIn(entry).includes(value))
    .map(({ label }) => label)
    .join(" & ");

function TemplateFields({ data, onChange }: FieldsProps) {
  const kind = textOf(data.kind) || "improve";
  const actions = wordsOf(data.actions);
  const shown = actions.length === 1 ? actions[0]! : "both";
  return (
    <Stack gap="md">
      <Input.Wrapper label="Template Type">
        <SegmentedControl
          fullWidth
          aria-label="Template Type"
          data={types}
          value={kind}
          onChange={(value) => onChange({ ...withValue(data, "actions", undefined), kind: value })}
        />
      </Input.Wrapper>
      {kind === "change" && (
        <Input.Wrapper label="Show In">
          <SegmentedControl
            fullWidth
            aria-label="Show In"
            data={[
              { value: "both", label: "Edit & Recreate" },
              { value: "edit", label: "Edit" },
              { value: "recreate", label: "Recreate" },
            ]}
            value={shown}
            onChange={(value) =>
              onChange(withValue(data, "actions", value === "both" ? undefined : [value]))
            }
          />
        </Input.Wrapper>
      )}
      {kind === "animate" && (
        <Switch
          label="Modifier"
          description="Applies alongside the chosen theme."
          checked={data.modifier === true}
          onChange={(event) =>
            onChange(withValue(data, "modifier", event.currentTarget.checked || undefined))
          }
        />
      )}
      <TextField
        data={data}
        onChange={onChange}
        field="instruction"
        label="Instruction"
        description="Written for the text model, in American English."
        multiline
        fill
        required
      />
    </Stack>
  );
}

const spec: KindSpec = {
  Fields: TemplateFields,
  description: "Brief",
  initial: { instruction: "", kind: "improve" },
  kind: "styles",
  noun: "Template",
};

/** Library › Templates: the Animate, Edit & Recreate and Improve Prompt templates. */
export function TemplatesSection({ heading }: { heading: ReactNode }) {
  const phone = usePhone();
  const styles = useAllEntries("styles");
  const drafts = useDrafts("styles", true);
  const rows = withDrafts(styles.items, drafts);
  const records = useRecords(spec, { canEdit: true, ids: styles.items.map(({ id }) => id) });
  const save = useSaveEntry(false);
  // A switched template shows its new state until its saved version arrives or the save fails.
  const [switched, setSwitched] = useState<Record<string, boolean>>({});
  const keyOf = (entry: LibraryEntry) => `${entry.id}:${entry.version}`;
  const enabled = (entry: LibraryEntry) =>
    switched[keyOf(entry)] ?? dataOf(entry).enabled !== false;
  const toggle = (entry: LibraryEntry, on: boolean) => {
    const key = keyOf(entry);
    setSwitched((previous) => ({ ...previous, [key]: on }));
    save.mutate(
      { ...entry, data: withValue(dataOf(entry), "enabled", on ? undefined : false) },
      {
        onError: () => setSwitched(({ [key]: _, ...rest }) => rest),
      },
    );
  };
  return (
    <>
      <RecordSection
        heading={heading}
        label="Templates"
        noun="Template"
        rows={rows}
        loading={styles.isPending}
        error={styles.error}
        filters={{
          Enabled: (row) => (enabled(row.entry) ? "Enabled" : "Disabled"),
          "Used By": (row) =>
            menus
              .filter(({ value }) => usedIn(row.entry).includes(value))
              .map(({ label }) => label),
        }}
        flags={(row) => (
          <>
            {dataOf(row.entry).modifier === true && <Badge color="gray">Modifier</Badge>}
            {row.entry.uncensored && <UncensoredFlag />}
          </>
        )}
        detail={(row) => row.entry.description}
        searchText={(row) => [usedInLabel(row.entry), textOf(dataOf(row.entry).instruction)]}
        columns={[
          {
            key: "enabled",
            header: "Enabled",
            before: true,
            sortValue: (row) => (enabled(row.entry) ? 0 : 1),
            cell: (row) =>
              row.saved && (
                <Switch
                  aria-label={`Enable ${row.entry.name}`}
                  label={phone ? "Enabled" : undefined}
                  checked={enabled(row.entry)}
                  disabled={save.isPending}
                  onChange={(event) => toggle(row.entry, event.currentTarget.checked)}
                />
              ),
          },
          {
            key: "used",
            header: "Used By",
            sortValue: (row) => usedInLabel(row.entry),
            cell: (row) => <Secondary>{usedInLabel(row.entry)}</Secondary>,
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
