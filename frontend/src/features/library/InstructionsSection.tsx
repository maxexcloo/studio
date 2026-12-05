import type { ReactNode } from "react";

import { dataOf, textOf, useAllEntries, useDrafts } from "./entries";
import { InstructionFields } from "./fields";
import type { KindSpec } from "./RecordEditor";
import { RecordSection, UncensoredFlag, versionColumn } from "./RecordSection";
import { useRecords, withDrafts } from "./useRecords";

// Prompt writers' instructions are kept as `templates`, as the seeds and the legacy import save
// them; `instructions` records are listed beside them.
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
  const rows = withDrafts([...templates.items, ...instructions.items], drafts);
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
