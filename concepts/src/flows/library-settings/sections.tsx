// Section lists, section pages and the split pane the Library & Settings concepts share.
import { type ReactNode, Suspense } from "react";

import {
  Frame,
  FrameContext,
  type FrameProps,
  type LibraryContribution,
  renderSection,
  SETTINGS_GROUPS,
  type SettingsContribution,
  useRegistry,
} from "@/core";
import {
  FormGroup,
  FormRow,
  Icon,
  SplitView,
  Stack,
  State,
  Surface,
  TopBar,
  useRoute,
} from "@/kit";
import { setParams } from "@/plugins/library/frame";
import { useAllRecords } from "@/plugins/library/store";

import { FRAMED, SOURCES } from "./plugins";

export type Section = LibraryContribution | SettingsContribution;
export type Group = { id: string; sections: Section[]; title: string };

/** The sections of every plugin that is on, grouped as Library and Settings. */
export function useGroups(): { library: Group[]; settings: Group[] } {
  const { library, settings } = useRegistry();
  return {
    library: [
      { id: "library", sections: library.filter((each) => !SOURCES.has(each)), title: "Library" },
      { id: "sources", sections: library.filter((each) => SOURCES.has(each)), title: "Sources" },
    ],
    settings: SETTINGS_GROUPS.map(({ id, title }) => ({
      id,
      sections: settings.filter((each) => each.group === id),
      title,
    })),
  };
}

/** Section rows by group, with record counts and the open section checked. */
export function SectionList({
  current,
  groups,
  onSelect,
}: {
  current?: string | null;
  groups: Group[];
  onSelect: (id: string) => void;
}) {
  const records = useAllRecords();
  return groups
    .filter((group) => group.sections.length > 0)
    .map((group) => (
      <FormGroup key={group.id} title={group.title}>
        {group.sections.map((section) => (
          <FormRow
            isSelected={section.id === current || undefined}
            key={section.id}
            label={section.title}
            leading={section.icon && <Icon name={section.icon} />}
            onPress={() => onSelect(section.id)}
          >
            {records[section.id] && String(records[section.id]?.length)}
          </FormRow>
        ))}
      </FormGroup>
    ));
}

/**
 * Pages in a pane: one Surface each, so scroll starts at the top. A section's first page leaves
 * it through `exit` once it was pushed.
 */
function paneFrame(exit?: () => void) {
  return function shell({ actions, back, children, leading, title }: FrameProps) {
    // Inner pages go back within the section; the first page leaves it. Both are pushed pages,
    // so a swipe right goes Back. An edit page leads with Cancel instead.
    return (
      <Surface
        key={title}
        label={title}
        top={
          <TopBar
            actions={actions}
            leading={leading}
            leavesDetail={!back}
            onBack={leading ? undefined : (back ?? exit)}
            title={title}
          />
        }
      >
        <Stack gap={6} measure padding={4}>
          {children}
        </Stack>
      </Surface>
    );
  };
}

/** A section filling a pane; sections that draw no pages of their own get one. */
export function SectionPage({ exit, section }: { exit?: () => void; section: Section }) {
  const content = (
    <Suspense
      fallback={<State description="Loading this section." kind="loading" title="Opening" />}
    >
      {renderSection(section)}
    </Suspense>
  );
  return (
    <FrameContext value={paneFrame(exit)}>
      {FRAMED.has(section) ? content : <Frame title={section.title}>{content}</Frame>}
    </FrameContext>
  );
}

type SectionPaneProps = {
  bottom?: ReactNode;
  groups: Group[];
  /** Above the section list, e.g. a search field. */
  header?: ReactNode;
  leading?: ReactNode;
  /** Replaces the section list, e.g. with search results. */
  list?: ReactNode;
  /** The query key holding the open section. */
  param: string;
  title: string;
};

/** Sections in a sidebar beside the open one; on phones a section pushes over the list. */
export function SectionPane({
  bottom,
  groups,
  header,
  leading,
  list,
  param,
  title,
}: SectionPaneProps) {
  const selected = useRoute().params.get(param);
  const sections = groups.flatMap((group) => group.sections);
  const current = sections.find((section) => section.id === selected);
  // Wide screens show the first section beside the list; it counts as pushed only once chosen.
  const shown = current ?? sections[0];
  return (
    <SplitView
      detail={
        shown && (
          <SectionPage
            exit={current && (() => setParams({ [param]: undefined }))}
            key={shown.id}
            section={shown}
          />
        )
      }
      showDetail={current !== undefined}
      sidebar={
        <Surface bottom={bottom} label={title} top={<TopBar leading={leading} title={title} />}>
          <Stack gap={6} measure padding={4}>
            {header}
            {list ?? (
              <SectionList
                current={selected}
                groups={groups}
                onSelect={(id) => setParams({ [param]: id })}
              />
            )}
          </Stack>
        </Surface>
      }
    />
  );
}
