import {
  Button,
  type ComboboxData,
  ComboboxPopover,
  getOptionsLockup,
  getParsedComboboxData,
} from "@mantine/core";
import { ChevronDown } from "lucide-react";
import { useState } from "react";

import { menuWidth } from "../theme";

/**
 * A heading that picks what it names: its text and ▾, ending in an ellipsis only when the row has
 * no room left. A button target, so iOS cannot open text AutoFill.
 */
export function TitleSelect({
  "aria-label": label,
  data,
  value,
  onChange,
  withinPortal,
}: {
  "aria-label": string;
  data: ComboboxData;
  value: string;
  onChange: (value: string) => void;
  withinPortal?: boolean;
}) {
  const [opened, setOpened] = useState(false);
  const selected = getOptionsLockup(getParsedComboboxData(data))[value]?.label;
  return (
    <ComboboxPopover
      comboboxProps={{
        withinPortal,
        position: "bottom-start",
        returnFocus: false,
        width: menuWidth,
      }}
      allowDeselect={false}
      checkIconPosition="right"
      data={data}
      dropdownOpened={opened}
      onDropdownOpen={() => setOpened(true)}
      onDropdownClose={() => setOpened(false)}
      maxDropdownHeight="min(640px, 75dvh)"
      value={value}
      onChange={(next) => {
        if (next !== null && next !== value) onChange(next);
      }}
    >
      <ComboboxPopover.Target>
        <Button
          variant="subtle"
          color="gray"
          c="var(--mantine-color-text)"
          aria-label={label}
          size="compact-lg"
          fz="inherit"
          fw="inherit"
          px={6}
          ml={-6}
          maw="calc(100% + 6px)"
          rightSection={<ChevronDown size={18} />}
          onBlur={() => setOpened(false)}
        >
          {selected}
        </Button>
      </ComboboxPopover.Target>
    </ComboboxPopover>
  );
}
