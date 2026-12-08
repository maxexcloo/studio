import { ActionIcon, Button, Tooltip } from "@mantine/core";
import type { ComponentPropsWithRef } from "react";

import { iconSizes } from "../theme";
import { icons } from "./icons";
import { usePhone } from "./usePhone";

/**
 * Select Items: starts a selection and, pressed while selecting, ends it. Named on desktop; on
 * phones its icon alone, unbordered like a toolbar's other actions unless it is a `chip` in a row
 * of chips. Other props, such as that chip look, pass to the button.
 */
export function SelectToggle({
  selecting,
  chip,
  ...props
}: { selecting: boolean; chip?: boolean } & Omit<
  ComponentPropsWithRef<typeof Button<"button">>,
  "children"
>) {
  const phone = usePhone();
  if (phone && !chip)
    return (
      <Tooltip label="Select Items">
        <ActionIcon
          variant={selecting ? "light" : "subtle"}
          color={selecting ? undefined : "gray"}
          {...(props as ComponentPropsWithRef<typeof ActionIcon<"button">>)}
          aria-label="Select Items"
          aria-pressed={selecting}
        >
          <icons.select />
        </ActionIcon>
      </Tooltip>
    );
  return (
    <Tooltip label="Select Items" disabled={!phone}>
      <Button
        size="compact-sm"
        variant={selecting ? "light" : "default"}
        {...props}
        aria-label="Select Items"
        aria-pressed={selecting}
        leftSection={phone ? undefined : <icons.select />}
      >
        {phone ? <icons.select size={iconSizes.md} /> : "Select"}
      </Button>
    </Tooltip>
  );
}
