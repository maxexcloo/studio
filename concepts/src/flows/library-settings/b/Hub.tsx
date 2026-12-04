// One sheet for everything you manage: account first, then Library, Sources, Personal,
// Administration and About, pushing pages inside the sheet. Sources open full screen instead.
import { Suspense, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { renderSection } from "@/core";
import { FormGroup, FormRow, Icon, Sheet, Stack, State } from "@/kit";
import { FrameContext, type FrameProps } from "@/plugins/library/frame";

import { SOURCES } from "../plugins";
import { SectionList, useGroups } from "../sections";

import styles from "./Hub.module.css";

type SheetPageProps = {
  /** The sheet header's action slot, which takes the page's actions. */
  actions: HTMLElement | null;
  frame: FrameProps;
  onPage: (page: Pick<FrameProps, "back" | "title">) => void;
};

/** A page inside the sheet: its title, Back and actions become the sheet header's. */
function SheetPage({ actions, frame, onPage }: SheetPageProps) {
  useLayoutEffect(() => onPage(frame));
  return (
    <>
      {actions && createPortal(frame.actions, actions)}
      <Stack gap={6} measure>
        {frame.children}
      </Stack>
    </>
  );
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
  const [actions, setActions] = useState<HTMLElement | null>(null);
  // The current page's Back inside its section; without one, Back leaves the section.
  const pageBack = useRef<() => void>(undefined);
  const sections = groups.flatMap((group) => group.sections);
  const section = sections.find((candidate) => candidate.id === open);
  const show = (id?: string) => {
    pageBack.current = undefined;
    setTitle(undefined);
    setOpen(id);
  };
  const select = (id: string) => {
    const next = sections.find((candidate) => candidate.id === id);
    if (next && SOURCES.has(next)) {
      onOpenChange(false);
      onBrowse(id);
      return;
    }
    show(id);
  };

  return (
    <Sheet
      actions={section && <span className={styles.actions} ref={setActions} />}
      isOpen={isOpen}
      onBack={section && (() => (pageBack.current ?? show)())}
      onOpenChange={(next) => {
        if (!next) show();
        onOpenChange(next);
      }}
      title={section ? (title ?? section.title) : "Studio"}
    >
      {section ? (
        <FrameContext
          value={(frame) => (
            <SheetPage
              actions={actions}
              frame={frame}
              key={frame.title}
              onPage={(page) => {
                pageBack.current = page.back;
                setTitle(page.title);
              }}
            />
          )}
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
