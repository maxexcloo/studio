import { ActionIcon, Menu } from "@mantine/core";
import type { ReactNode } from "react";

import { menuWidth } from "../theme";
import { icons } from "./icons";
import { PopupTooltip } from "./PopupTooltip";

/** A table row's ⋯ menu, named by its record. */
export function RowActions({ name, children }: { name: string; children: ReactNode }) {
  return (
    <Menu position="bottom-end" width={menuWidth}>
      <PopupTooltip label="Actions">
        <Menu.Target>
          <ActionIcon variant="subtle" color="gray" aria-label={`Actions for ${name}`}>
            <icons.more size={18} />
          </ActionIcon>
        </Menu.Target>
      </PopupTooltip>
      <Menu.Dropdown>{children}</Menu.Dropdown>
    </Menu>
  );
}
