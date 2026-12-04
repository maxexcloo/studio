// One sheet for everything you manage: account first, then Library, Sources, Personal,
// Administration and About, pushing pages inside the sheet. Sources open full screen instead.
import { useSectionPages } from "@/core";
import { FormGroup, FormRow, Icon, Sheet, Stack } from "@/kit";

import { SOURCES } from "../plugins";
import { SectionList, useGroups } from "../sections";

type HubProps = {
  isOpen: boolean;
  onBrowse: (section: string) => void;
  onOpenChange: (open: boolean) => void;
};

export function Hub({ isOpen, onBrowse, onOpenChange }: HubProps) {
  const { library, settings } = useGroups();
  const groups = [...library, ...settings];
  const sections = groups.flatMap((group) => group.sections);
  const { body, open, sheet, show } = useSectionPages("Studio");
  const select = (id: string) => {
    const next = sections.find((candidate) => candidate.id === id);
    if (next && SOURCES.has(next)) {
      onOpenChange(false);
      onBrowse(id);
      return;
    }
    show(next);
  };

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
          <FormGroup>
            <FormRow
              detail="max@example.com · Admins"
              label="Max"
              leading={<Icon name="person" />}
              onPress={() => select("account")}
            />
          </FormGroup>
          <SectionList
            groups={groups.map((group) => ({
              ...group,
              sections: group.sections.filter((each) => each.id !== "account"),
            }))}
            onSelect={select}
          />
        </Stack>
      )}
    </Sheet>
  );
}
