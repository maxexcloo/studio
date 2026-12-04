// A section page's chrome comes from the shell around it (a Surface in a pane, or a sheet), so
// one section renders the same in every concept. Sections only say title, back and actions.
import { createContext, type ReactNode, use } from "react";

import { Button, IconButton, Stack } from "@/kit";

export type FrameProps = {
  actions?: ReactNode;
  /** Back to the previous page in the section; at a section's root the shell supplies its own. */
  back?: { label: string; onPress: () => void };
  children: ReactNode;
  /** Replaces back, e.g. Cancel while editing. */
  leading?: ReactNode;
  title: string;
};

export const FrameContext = createContext<((props: FrameProps) => ReactNode) | null>(null);

export function Frame(props: FrameProps) {
  const shell = use(FrameContext);
  if (!shell) throw new Error("Frame needs a FrameContext from the concept's shell");
  return shell(props);
}

/** The standard leading control for a frame: Cancel, back or nothing. */
export function leadingFor({ back, leading }: FrameProps, rootBack?: FrameProps["back"]) {
  if (leading) return leading;
  const target = back ?? rootBack;
  return target && <IconButton icon="back" label={target.label} onPress={target.onPress} />;
}

/** Whether pages pad themselves; a sheet already pads its body. */
export const PageInset = createContext<0 | 4>(4);

/** Standard page content: the reading measure with iOS Settings spacing. */
export function Page({ children }: { children: ReactNode }) {
  return (
    <Stack gap={6} measure padding={use(PageInset)}>
      {children}
    </Stack>
  );
}

/** Cancel and Save for a text edit; Save stays disabled until something changed. */
export function editActions(dirty: boolean, onCancel: () => void, onSave: () => void) {
  return {
    actions: (
      <Button isDisabled={!dirty} onPress={onSave} variant="primary">
        Save
      </Button>
    ),
    leading: (
      <Button onPress={onCancel} variant="plain">
        Cancel
      </Button>
    ),
  };
}
