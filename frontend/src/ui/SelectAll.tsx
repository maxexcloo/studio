import { ActionIcon, type ActionIconProps, Tooltip } from "@mantine/core";

import { iconSizes } from "../theme";
import { icons } from "./icons";

export function SelectAll({
  selected,
  ...props
}: ActionIconProps & { selected?: boolean | "mixed"; onClick: () => void }) {
  const all = selected === true;
  const label = all ? "Select None" : "Select All";
  const Icon = all ? icons.selectNone : icons.selectAll;
  return (
    <Tooltip label={label}>
      <ActionIcon
        type="button"
        size="sm"
        variant="subtle"
        color="gray"
        aria-label={label}
        aria-pressed={selected}
        {...props}
      >
        <Icon size={iconSizes.lg} />
      </ActionIcon>
    </Tooltip>
  );
}
