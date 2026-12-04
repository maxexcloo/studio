// A section page's chrome comes from the shell around it, so one section renders the same in a
// concept's pane and in a sheet. Sections only say title, back and actions.
import { createContext, type ReactNode, use } from "react";

import { Button, IconButton, navigate, Stack, useRoute } from "@/kit";

export type FrameProps = {
  actions?: ReactNode;
  /** Back to the previous page inside the section; the shell supplies the way out of it. */
  back?: () => void;
  children: ReactNode;
  /** Replaces back, e.g. Cancel while editing. */
  leading?: ReactNode;
  title: string;
};

/** The leading control a page asks for: Cancel, Back or nothing. */
export function frameLeading({ back, leading }: FrameProps) {
  return leading ?? (back && <IconButton icon="back" label="Back" onPress={back} />);
}

/** Inside a sheet, whose header already has the title and the way back to the section list. */
export function InlineFrame(frame: FrameProps) {
  const leading = frameLeading(frame);
  return (
    <Stack gap={4}>
      {(leading || frame.actions) && (
        <Stack direction="row" gap={2}>
          {leading}
          {frame.actions}
        </Stack>
      )}
      <Stack gap={6} measure>
        {frame.children}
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
    leading: (
      <Button onPress={onCancel} variant="plain">
        Cancel
      </Button>
    ),
  };
}

/** The query, and a setter that replaces the given keys (undefined removes one). */
export function useParams() {
  const { params, path } = useRoute();
  const setParams = (next: Record<string, string | undefined>) => {
    const query = new URLSearchParams(params);
    for (const [key, value] of Object.entries(next)) {
      if (value === undefined) query.delete(key);
      else query.set(key, value);
    }
    const search = query.toString();
    navigate(search ? `${path}?${search}` : path, { replace: true });
  };
  return [params, setParams] as const;
}
