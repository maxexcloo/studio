import {
  ContextMenu as ContextRoot,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "./context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./dropdown-menu";
// The Base UI menus behind web/menus.tsx, in their own chunk.
import type { ContextMenuProps, DropdownProps, MenuParts } from "./menus";
import { Submenu } from "./submenu";

const dropdownParts: MenuParts = {
  Item: DropdownMenuItem,
  Separator: DropdownMenuSeparator,
  Submenu,
};
const contextParts: MenuParts = { Item: ContextMenuItem, Separator: ContextMenuSeparator, Submenu };

export function Dropdown({
  align = "start",
  children,
  className = "w-55",
  content,
  onOpenChange,
  sideOffset = 8,
  trigger,
}: DropdownProps) {
  return (
    <DropdownMenu {...(onOpenChange ? { onOpenChange } : {})}>
      <DropdownMenuTrigger render={trigger}>{children}</DropdownMenuTrigger>
      <DropdownMenuContent align={align} className={className} sideOffset={sideOffset}>
        {content(dropdownParts)}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function ContextMenu({ children, content, triggerClassName, zoom }: ContextMenuProps) {
  return (
    <ContextRoot>
      <ContextMenuTrigger className={triggerClassName} data-zoom={zoom}>
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent className="w-55">{content(contextParts)}</ContextMenuContent>
    </ContextRoot>
  );
}
