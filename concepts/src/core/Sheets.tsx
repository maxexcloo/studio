import { FormGroup, FormRow, Icon, Sheet, Stack } from "@/kit";

import { useSectionPages } from "./frame";
import { type Section, SETTINGS_GROUPS } from "./plugin";
import { useRegistry } from "./registry";

type Group = { sections: Section[]; title?: string };

type SectionSheetProps = {
  groups: Group[];
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
};

/** A sheet listing sections; choosing one pushes it, and its own pages push within it. */
function SectionSheet({ groups, isOpen, onOpenChange, title }: SectionSheetProps) {
  const { body, open, sheet, show } = useSectionPages(title);
  return (
    <Sheet
      {...sheet}
      isOpen={isOpen}
      onOpenChange={(next) => {
        if (!next) show();
        onOpenChange(next);
      }}
    >
      {open ? (
        body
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
                    onPress={() => show(candidate)}
                  />
                ))}
              </FormGroup>
            ))}
        </Stack>
      )}
    </Sheet>
  );
}

type SheetProps = { isOpen: boolean; onOpenChange: (open: boolean) => void };

/** Settings: every plugin's sections by group, one step away from any space. */
export function SettingsSheet(props: SheetProps) {
  const { settings } = useRegistry();
  const groups = SETTINGS_GROUPS.map((group) => ({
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
