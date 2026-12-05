// A link with a shadcn (Base UI) context menu: right click on desktop, long press on touch, with the
// same items in the same order as the tile's ⋯ and the viewer.
import { Link } from "expo-router";

import { MenuItems } from "./Menu";
import type { LinkMenuProps, ZoomTargetProps } from "./types";
import { ContextMenu } from "./web/menus";

export function LinkMenu({ actions, children, href, label, style, zoom }: LinkMenuProps) {
  return (
    <ContextMenu
      content={(parts) => <MenuItems actions={actions} parts={parts} />}
      triggerClassName="contents"
      zoom={zoom}
    >
      <Link aria-label={label} href={href} style={style}>
        {children}
      </Link>
    </ContextMenu>
  );
}

export function ZoomTarget({ children }: ZoomTargetProps) {
  return children;
}
