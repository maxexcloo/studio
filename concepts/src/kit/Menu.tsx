import type { ReactNode } from "react";
import { Menu as AriaMenu, MenuItem, MenuTrigger, Popover, Separator } from "react-aria-components";

import { Icon, type IconName } from "./Icon";
import { useScheme } from "./scheme";

import styles from "./Menu.module.css";

export type MenuAction = {
  destructive?: boolean;
  icon?: IconName;
  id: string;
  label: string;
  /** Starts a new group with a separator above it. */
  section?: boolean;
};

type MenuProps = {
  actions: MenuAction[];
  onAction: (id: string) => void;
  /** The trigger: a Button or IconButton. */
  children: ReactNode;
};

/** A pull-down menu anchored to its trigger, on every screen size. */
export function Menu({ actions, children, onAction }: MenuProps) {
  const scheme = useScheme();
  return (
    <MenuTrigger>
      {children}
      <Popover className={styles.popover} data-scheme={scheme} offset={6} placement="bottom end">
        <AriaMenu className={styles.menu} onAction={(key) => onAction(String(key))}>
          {actions.flatMap((action) => [
            ...(action.section
              ? [<Separator className={styles.separator} key={`${action.id}-separator`} />]
              : []),
            <MenuItem
              className={styles.item}
              data-destructive={action.destructive || undefined}
              id={action.id}
              key={action.id}
              textValue={action.label}
            >
              <span>{action.label}</span>
              {action.icon && <Icon name={action.icon} size="small" />}
            </MenuItem>,
          ])}
        </AriaMenu>
      </Popover>
    </MenuTrigger>
  );
}
