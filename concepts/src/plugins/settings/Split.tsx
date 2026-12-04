// Sections in a sidebar and the open section beside it from tablet width; on phones the sidebar
// is the root page and a section pushes over it. Used by concept A's spaces and concept C.
import { Fragment, type ReactNode } from "react";

import { FormGroup, FormRow, Icon, IconButton, Surface, TopBar } from "@/kit";
import { FrameContext, type FrameProps, Page } from "@/plugins/library/frame";
import { type Place, PLACES, type Section } from "@/plugins/library/sections";
import { useAllRecords } from "@/plugins/library/store";

import { useSections } from "./sections";

import styles from "./Split.module.css";

export type Selection = { open?: string; section: string };

type SplitProps = {
  actions?: ReactNode;
  bottom?: ReactNode;
  /** Above the section list, e.g. an account row or a search field. */
  header?: ReactNode;
  leading?: ReactNode;
  /** Replaces the section list, e.g. with search results. */
  list?: ReactNode;
  onSelect: (selection?: Selection) => void;
  places: Place[];
  selection?: Selection;
  title: string;
};

/**
 * The standard frame for a section page inside a pane: one Surface per page, so scroll resets.
 * In a split, the root back hides once the sidebar is beside the section.
 */
export function paneShell(rootBack?: FrameProps["back"], split = false) {
  return function shell(frame: FrameProps) {
    const back = frame.back ?? rootBack;
    const leading =
      frame.leading ??
      (back && (
        <span className={split && !frame.back ? styles.rootBack : undefined}>
          <IconButton icon="back" label={back.label} onPress={back.onPress} />
        </span>
      ));
    return (
      <Surface
        key={frame.title}
        label={frame.title}
        top={<TopBar actions={frame.actions} leading={leading} title={frame.title} />}
      >
        {frame.children}
      </Surface>
    );
  };
}

/** Section rows grouped by place, with record counts and the open section marked. */
export function SectionList({
  current,
  onSelect,
  sections,
}: {
  current?: string;
  onSelect: (id: string) => void;
  sections: Section[];
}) {
  const records = useAllRecords();
  return PLACES.map((place) => {
    const group = sections.filter((section) => section.place === place.id);
    return (
      group.length > 0 && (
        <FormGroup key={place.id} title={place.title}>
          {group.map((section) => (
            <FormRow key={section.id} label={section.title} onPress={() => onSelect(section.id)}>
              {section.list && String(records[section.list]?.length ?? 0)}
              {section.id === current && (
                <span className={styles.mark}>
                  <Icon name="check" size="small" />
                </span>
              )}
            </FormRow>
          ))}
        </FormGroup>
      )
    );
  });
}

export function Split({
  actions,
  bottom,
  header,
  leading,
  list,
  onSelect,
  places,
  selection,
  title,
}: SplitProps) {
  const sections = useSections().filter((section) => places.includes(section.place));
  const current = sections.find((section) => section.id === selection?.section) ?? sections[0];
  return (
    <div className={styles.split} data-open={selection ? "" : undefined}>
      <div className={styles.sidebar}>
        <Surface
          bottom={bottom}
          label={title}
          top={<TopBar actions={actions} leading={leading} title={title} />}
        >
          <Page>
            {header}
            {list ?? (
              <SectionList
                current={current?.id}
                onSelect={(section) => onSelect({ section })}
                sections={sections}
              />
            )}
          </Page>
        </Surface>
      </div>
      <div className={styles.detail}>
        <FrameContext value={paneShell({ label: title, onPress: () => onSelect(undefined) }, true)}>
          {current && (
            <Fragment key={`${current.id}:${selection?.open ?? ""}`}>
              {current.render(selection?.open)}
            </Fragment>
          )}
        </FrameContext>
      </div>
    </div>
  );
}
