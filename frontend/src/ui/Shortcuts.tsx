import { ActionIcon, Kbd, Popover, type PopoverProps, Text } from "@mantine/core";
import { Fragment } from "react";

import { icons } from "./icons";
import { PopupTooltip } from "./PopupTooltip";

import classes from "./Shortcuts.module.css";

/** The platform's command key, as shortcut lists name it. */
export const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl";

/** A key or its alternatives, each a combination, and what it does. */
export interface Shortcut {
  keys: string[][];
  action: string;
}

export function ShortcutList({ shortcuts }: { shortcuts: Shortcut[] }) {
  return (
    <dl className={classes.shortcuts}>
      {shortcuts.map(({ keys, action }) => (
        <Fragment key={`${keys.join()}:${action}`}>
          <dt>
            {keys.map((combination, index) => (
              <Fragment key={combination.join("+")}>
                {index > 0 && " "}
                {combination.map((key) => (
                  <Kbd key={key} size="xs">
                    {key}
                  </Kbd>
                ))}
              </Fragment>
            ))}
          </dt>
          <Text component="dd" size="sm">
            {action}
          </Text>
        </Fragment>
      ))}
    </dl>
  );
}

/** A surface's Shortcuts button and popover, which `?` also toggles. */
export function ShortcutsPopover({
  id,
  shortcuts,
  opened,
  setOpened,
  position,
  variant = "subtle",
}: {
  id: string;
  shortcuts: Shortcut[];
  opened: boolean;
  setOpened: (opened: boolean) => void;
  position: PopoverProps["position"];
  variant?: "default" | "subtle";
}) {
  return (
    <Popover id={id} position={position} width={300} opened={opened} onChange={setOpened}>
      <PopupTooltip label="Shortcuts (?)">
        <Popover.Target>
          <ActionIcon
            variant={variant}
            color={variant === "subtle" ? "gray" : undefined}
            aria-label="Shortcuts"
            onClick={() => setOpened(!opened)}
          >
            <icons.shortcuts size={18} />
          </ActionIcon>
        </Popover.Target>
      </PopupTooltip>
      <Popover.Dropdown aria-label="Shortcuts">
        <ShortcutList shortcuts={shortcuts} />
      </Popover.Dropdown>
    </Popover>
  );
}
