import type { ReactNode } from "react";

import { dataOf, textOf, useAllEntries, useDrafts } from "./entries";
import { InstructionFields } from "./fields";
import type { KindSpec } from "./RecordEditor";
import { RecordSection, UncensoredFlag, versionColumn } from "./RecordSection";
import { type Row, useRecords, withDrafts } from "./useRecords";

// Prompt writers' instructions are kept as `templates`, where the writers read them; a built-in no
// record replaces arrives unsaved (version 0). `instructions` records are listed beside them.
const specs: Record<string, KindSpec> = {
  instructions: {
    Fields: InstructionFields,
    initial: { instruction: "" },
    kind: "instructions",
    noun: "Instruction",
    roomy: true,
  },
  templates: {
    Fields: InstructionFields,
    initial: { instruction: "" },
    kind: "templates",
    noun: "Instruction",
    roomy: true,
  },
};

/** Library › Instructions: what prompt writers follow, each with its saved versions. */
export function InstructionsSection({ heading }: { heading: ReactNode }) {
  const templates = useAllEntries("templates");
  const instructions = useAllEntries("instructions");
  const drafts = [...useDrafts("templates", true), ...useDrafts("instructions", true)];
  const saved = templates.items.filter(({ version }) => version > 0);
  const builtins: Row[] = templates.items
    .filter(({ id, version }) => !version && !drafts.some(({ entry }) => entry.id === id))
    .map((entry) => ({ entry, saved: false }));
  const rows = [...withDrafts([...saved, ...instructions.items], drafts), ...builtins];
  const ids = rows.map(({ entry }) => entry.id);
  const main = useRecords(specs.templates!, { canEdit: true, ids });
  const other = useRecords(specs.instructions!, { canEdit: true, ids });
  const records = (kind: string) => (kind === "instructions" ? other : main);
  return (
    <>
      <RecordSection
        heading={heading}
        label="Instructions"
        noun="Instruction"
        rows={rows}
        loading={templates.isPending || instructions.isPending}
        error={templates.error || instructions.error}
        flags={(row) => row.entry.uncensored && <UncensoredFlag />}
        searchText={(row) => [textOf(dataOf(row.entry).instruction)]}
        columns={[versionColumn]}
        onCreate={() => main.create()}
        onOpen={(row) => records(row.entry.kind).open(row)}
        menu={(row) => records(row.entry.kind).menu(row)}
      />
      {main.dialogs}
      {other.dialogs}
    </>
  );
}
