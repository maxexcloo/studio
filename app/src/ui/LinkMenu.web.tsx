// A link with a shadcn (Base UI) context menu: right click on desktop, long press on touch, with the
// same items in the same order as the tile's ⋯ and the viewer.
import { Link } from "expo-router";

import { MenuItems } from "./Menu";
import type { LinkMenuProps, ZoomTargetProps } from "./types";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "./web/context-menu";

export function LinkMenu({ actions, children, href, label, style, zoom }: LinkMenuProps) {
  return (
    <ContextMenu>
      <ContextMenuTrigger className="contents" data-zoom={zoom}>
        <Link aria-label={label} href={href} style={style}>
          {children}
        </Link>
      </ContextMenuTrigger>
      <ContextMenuContent className="w-55">
        <MenuItems actions={actions} Item={ContextMenuItem} Separator={ContextMenuSeparator} />
      </ContextMenuContent>
    </ContextMenu>
  );
}

export function ZoomTarget({ children }: ZoomTargetProps) {
  return children;
}
