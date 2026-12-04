// A section page's chrome comes from the shell around it, so one section renders the same in a
// concept's pane and in a sheet. Sections only say title, back and actions.
import { createContext, type ReactNode, use } from "react";

import { Button, navigate, Stack } from "@/kit";

export type FrameProps = {
  actions?: ReactNode;
  /** Back to the previous page inside the section; the shell supplies the way out of it. */
  back?: () => void;
  children: ReactNode;
  /** Replaces back where the shell has a leading slot, e.g. Cancel while editing. */
  leading?: ReactNode;
  title: string;
};

/** Inside a sheet whose header owns the title and the one Back, so a page adds only its controls. */
export function InlineFrame({ actions, children, leading }: FrameProps) {
  return (
    <Stack gap={4}>
      {(leading || actions) && (
        <Stack direction="row" gap={2}>
          {leading}
          {actions}
        </Stack>
      )}
      <Stack gap={6} measure>
        {children}
      </Stack>
    </Stack>
  );
}

export const FrameContext = createContext<(frame: FrameProps) => ReactNode>((frame) => (
  <InlineFrame {...frame} />
));

export function Frame(props: FrameProps) {
  return use(FrameContext)(props);
}

/** Cancel and Save for a text edit; Save stays disabled until something changed. */
export function editActions(dirty: boolean, onCancel: () => void, onSave: () => void) {
  return {
    actions: (
      <Button isDisabled={!dirty} onPress={onSave} variant="primary">
        Save
      </Button>
    ),
    back: onCancel,
    leading: (
      <Button onPress={onCancel} variant="plain">
        Cancel
      </Button>
    ),
  };
}

/** Replaces the given query keys (undefined removes one) on the URL as it is now. */
export function setParams(next: Record<string, string | undefined>) {
  const query = new URLSearchParams(location.search);
  for (const [key, value] of Object.entries(next)) {
    if (value === undefined) query.delete(key);
    else query.set(key, value);
  }
  const search = query.toString();
  navigate(search ? `${location.pathname}?${search}` : location.pathname, { replace: true });
}
