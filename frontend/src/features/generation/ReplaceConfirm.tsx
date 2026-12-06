import { Button, Group, Text } from "@mantine/core";

import classes from "./Picker.module.css";

/** Asks in place before a saved record replaces the draft. */
export function ReplaceConfirm({
  message,
  onCancel,
  onReplace,
}: {
  message: string;
  onCancel: () => void;
  onReplace: () => void;
}) {
  return (
    <Group
      className={`${classes.reveal} ${classes.confirm}`}
      justify="space-between"
      gap="xs"
      p="xs"
    >
      <Text size="sm">{message}</Text>
      <Group gap="xs">
        <Button variant="default" onClick={onCancel}>
          Cancel
        </Button>
        <Button onClick={onReplace}>Replace</Button>
      </Group>
    </Group>
  );
}
