import { Suspense, useState } from "react";

import { FormGroup, FormRow, Icon, Sheet, Stack, State } from "@/kit";

import type { Section, SettingsGroup } from "./plugin";
import { renderSection, useRegistry } from "./registry";

type Group = { sections: Section[]; title?: string };

type SectionSheetProps = {
  groups: Group[];
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
};

/** A sheet listing sections; choosing one navigates into it, with Back to the list. */
function SectionSheet({ groups, isOpen, onOpenChange, title }: SectionSheetProps) {
  const [open, setOpen] = useState<string>();
  const section = groups
    .flatMap((group) => group.sections)
    .find((candidate) => candidate.id === open);

  return (
    <Sheet
      isOpen={isOpen}
      onBack={section && (() => setOpen(undefined))}
      onOpenChange={(next) => {
        if (!next) setOpen(undefined);
        onOpenChange(next);
      }}
      title={section?.title ?? title}
    >
      {section ? (
        <Suspense
          fallback={<State description="Loading this section." kind="loading" title="Opening" />}
        >
          {renderSection(section)}
        </Suspense>
      ) : (
        <Stack gap={6}>
          {groups
            .filter((group) => group.sections.length > 0)
            .map((group) => (
              <FormGroup key={group.title ?? "sections"} title={group.title}>
                {group.sections.map((candidate) => (
                  <FormRow
                    key={candidate.id}
                    label={candidate.title}
                    leading={candidate.icon && <Icon name={candidate.icon} />}
                    onPress={() => setOpen(candidate.id)}
                  />
                ))}
              </FormGroup>
            ))}
        </Stack>
      )}
    </Sheet>
  );
}

const GROUPS: { id: SettingsGroup; title: string }[] = [
  { id: "personal", title: "Personal" },
  { id: "administration", title: "Administration" },
  { id: "about", title: "About" },
];

type SheetProps = { isOpen: boolean; onOpenChange: (open: boolean) => void };

/** Settings: every plugin's sections by group, one step away from any space. */
export function SettingsSheet(props: SheetProps) {
  const { settings } = useRegistry();
  const groups = GROUPS.map((group) => ({
    sections: settings.filter((section) => section.group === group.id),
    title: group.title,
  }));
  return <SectionSheet {...props} groups={groups} title="Settings" />;
}

/** The Library: every plugin's sections (models, styles, LoRAs, guides). */
export function LibrarySheet(props: SheetProps) {
  const { library } = useRegistry();
  return <SectionSheet {...props} groups={[{ sections: library }]} title="Library" />;
}
