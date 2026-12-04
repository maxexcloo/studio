// A section page says only its title, Back and actions; the shell around it supplies the chrome,
// so one section renders the same in a concept's pane and in a sheet.
import {
  createContext,
  type ReactNode,
  Suspense,
  use,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

import { Stack, State } from "@/kit";

import type { Section } from "./plugin";
import { renderSection } from "./registry";

import styles from "./frame.module.css";

export type FrameProps = {
  actions?: ReactNode;
  /** Back to the previous page inside the section; the shell supplies the way out of it. */
  back?: () => void;
  children: ReactNode;
  /** Replaces Back where the shell has a leading slot, e.g. Cancel while editing. */
  leading?: ReactNode;
  title: string;
};

/** How the surrounding shell draws a section page; panes and sheets provide their own. */
export const FrameContext = createContext<((frame: FrameProps) => ReactNode) | null>(null);

export function Frame(props: FrameProps) {
  const draw = use(FrameContext);
  if (!draw) throw new Error("Frame needs a FrameContext provider");
  return draw(props);
}

type SheetPageProps = {
  /** The sheet header's action slot, which takes the page's actions. */
  actions: HTMLElement | null;
  frame: FrameProps;
  onPage: (page: Pick<FrameProps, "back" | "title">) => void;
};

/** A page inside a sheet: its title, Back and actions become the sheet header's. */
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

/**
 * Section pages inside a Sheet: spread `sheet` onto the Sheet and render `body` as its content.
 * The header shows the current page's title, its actions, and one Back that goes up exactly one
 * level: page, then section, then the list.
 */
export function useSectionPages(rootTitle: string) {
  const [open, setOpen] = useState<Section>();
  const [title, setTitle] = useState<string>();
  const [actions, setActions] = useState<HTMLElement | null>(null);
  const pageBack = useRef<() => void>(undefined);
  const show = (section?: Section) => {
    pageBack.current = undefined;
    setTitle(undefined);
    setOpen(section);
  };

  const sheet = {
    actions: open && <span className={styles.actions} ref={setActions} />,
    onBack: open && (() => (pageBack.current ?? (() => show()))()),
    title: open ? (title ?? open.title) : rootTitle,
  };
  const body = open && (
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
        {renderSection(open)}
      </Suspense>
    </FrameContext>
  );
  return { body, open, sheet, show };
}
