import { Button, Stack } from "@mantine/core";
import { type ReactNode, useState } from "react";

const previewCount = 3;

/**
 * A short list's first rows and Show More (frontend/AGENTS.md › Theme & Layout). The control stays
 * in place as it toggles, so it keeps focus.
 */
export function PreviewList<T>({
  items,
  inline = false,
  children,
}: {
  items: T[];
  inline?: boolean;
  children: (shown: T[]) => ReactNode;
}) {
  const [all, setAll] = useState(false);
  const more = items.length - previewCount;
  return (
    <Stack component={inline ? "span" : "div"} gap={4}>
      {children(all ? items : items.slice(0, previewCount))}
      {more > 0 && (
        <Button
          variant="subtle"
          size="compact-sm"
          aria-expanded={all}
          style={{ alignSelf: "flex-start" }}
          onClick={() => setAll(!all)}
        >
          {all ? "Show Less" : `Show More (${more})`}
        </Button>
      )}
    </Stack>
  );
}
