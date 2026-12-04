// One sheet for everything you manage: account first, then Library, Sources, Personal,
// Administration and About, pushing pages inside the sheet. Sources open full screen instead.
import { Suspense, useLayoutEffect, useState } from "react";

import { renderSection } from "@/core";
import { FormGroup, FormRow, Icon, Sheet, Stack, State } from "@/kit";
import { FrameContext, type FrameProps, InlineFrame } from "@/plugins/library/frame";

import { SOURCES } from "../plugins";
import { SectionList, useGroups } from "../sections";

/** A page inside the sheet: its title becomes the sheet's title. */
function SheetPage({ frame, onTitle }: { frame: FrameProps; onTitle: (title: string) => void }) {
  useLayoutEffect(() => onTitle(frame.title), [frame.title, onTitle]);
  return <InlineFrame {...frame} />;
}

type HubProps = {
  isOpen: boolean;
  onBrowse: (section: string) => void;
  onOpenChange: (open: boolean) => void;
};

export function Hub({ isOpen, onBrowse, onOpenChange }: HubProps) {
  const { library, settings } = useGroups();
  const groups = [...library, ...settings];
  const [open, setOpen] = useState<string>();
  const [title, setTitle] = useState<string>();
  const sections = groups.flatMap((group) => group.sections);
  const section = sections.find((candidate) => candidate.id === open);
  const select = (id: string) => {
    const next = sections.find((candidate) => candidate.id === id);
    if (next && SOURCES.has(next)) {
      onOpenChange(false);
      onBrowse(id);
      return;
    }
    setTitle(undefined);
    setOpen(id);
  };

  return (
    <Sheet
      isOpen={isOpen}
      onBack={section && (() => setOpen(undefined))}
      onOpenChange={(next) => {
        if (!next) setOpen(undefined);
        onOpenChange(next);
      }}
      title={section ? (title ?? section.title) : "Studio"}
    >
      {section ? (
        <FrameContext
          value={(frame) => <SheetPage frame={frame} key={frame.title} onTitle={setTitle} />}
        >
          <Suspense
            fallback={<State description="Loading this section." kind="loading" title="Opening" />}
          >
            {renderSection(section)}
          </Suspense>
        </FrameContext>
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
