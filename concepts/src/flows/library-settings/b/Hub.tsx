// One sheet for everything you manage: account first, then Library, Sources, Settings,
// Administration and About, pushing pages inside the sheet. Sources open full screen instead.
import { useLayoutEffect, useState } from "react";

import { FormGroup, FormRow, Sheet, Stack } from "@/kit";
import {
  FrameContext,
  type FrameProps,
  leadingFor,
  Page,
  PageInset,
} from "@/plugins/library/frame";
import { useSections } from "@/plugins/settings/sections";
import { SectionList } from "@/plugins/settings/Split";

/** A section page inside the sheet: its title becomes the sheet's title. */
function SheetPage({
  frame,
  onTitle,
  rootBack,
}: {
  frame: FrameProps;
  onTitle: (title: string) => void;
  rootBack: FrameProps["back"];
}) {
  useLayoutEffect(() => onTitle(frame.title), [frame.title, onTitle]);
  return (
    <Stack gap={4}>
      <Stack direction="row" gap={2}>
        {leadingFor(frame, rootBack)}
        {frame.actions}
      </Stack>
      {frame.children}
    </Stack>
  );
}

type HubProps = {
  isOpen: boolean;
  onBrowse: (section: string) => void;
  onOpenChange: (open: boolean) => void;
};

export function Hub({ isOpen, onBrowse, onOpenChange }: HubProps) {
  const sections = useSections();
  const [open, setOpen] = useState<string>();
  const [title, setTitle] = useState("Studio");
  const section = sections.find((candidate) => candidate.id === open);
  const rootBack = { label: "Studio", onPress: () => setOpen(undefined) };
  const select = (id: string) => {
    if (sections.find((candidate) => candidate.id === id)?.browse) {
      onOpenChange(false);
      onBrowse(id);
    } else setOpen(id);
  };

  return (
    <Sheet
      isOpen={isOpen}
      onOpenChange={(next) => {
        if (!next) setOpen(undefined);
        onOpenChange(next);
      }}
      title={section ? title : "Studio"}
    >
      <PageInset value={0}>
        {section ? (
          <FrameContext
            value={(frame) => (
              <SheetPage frame={frame} key={frame.title} onTitle={setTitle} rootBack={rootBack} />
            )}
          >
            {section.render()}
          </FrameContext>
        ) : (
          <Page>
            <FormGroup>
              <FormRow
                detail="max@example.com · Admins"
                label="Max"
                onPress={() => select("account")}
              />
            </FormGroup>
            <SectionList
              onSelect={select}
              sections={sections.filter((candidate) => candidate.id !== "account")}
            />
          </Page>
        )}
      </PageInset>
    </Sheet>
  );
}
