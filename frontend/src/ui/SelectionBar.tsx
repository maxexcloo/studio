import { Group, Text } from "@mantine/core";
import type { ReactNode } from "react";

/**
 * The selected count and bulk actions below a list's toolbar.
 */
export function SelectionBar({
  label,
  count,
  busy = false,
  children,
}: {
  label: string;
  count: number;
  busy?: boolean;
  children: ReactNode;
}) {
  return (
    <Group gap="xs" justify="space-between" role="group" aria-label={label} aria-busy={busy}>
      <Text size="sm" c="dimmed" aria-live="polite">
        {count} selected
      </Text>
      <Group gap="xs">{children}</Group>
    </Group>
  );
}
