// Base UI's menus load after the first paint. Until they arrive a dropdown shows its trigger and a
// context menu its target, so nothing on screen moves when they do.
import {
  cloneElement,
  type ComponentType,
  lazy,
  type ReactElement,
  type ReactNode,
  Suspense,
} from "react";

export type MenuItemProps = {
  children: ReactNode;
  disabled?: boolean;
  onClick: () => void;
  variant: "default" | "destructive";
};

/** The item parts a menu's contents are built from, which differ between dropdown and context. */
export type MenuParts = {
  Item: ComponentType<MenuItemProps>;
  Separator: ComponentType;
  Submenu: ComponentType<{ children: ReactNode; disabled?: boolean; label: ReactNode }>;
};

export type DropdownProps = {
  align?: "end" | "start";
  /** The trigger's contents. */
  children: ReactNode;
  className?: string;
  content: (parts: MenuParts) => ReactNode;
  onOpenChange?: (open: boolean) => void;
  sideOffset?: number;
  /** The trigger element, such as a Button, which renders `children`. */
  trigger: ReactElement;
};

export type ContextMenuProps = {
  /** The element the menu opens on. */
  children: ReactNode;
  content: (parts: MenuParts) => ReactNode;
  triggerClassName?: string;
  zoom?: string;
};

const load = () => import("./menus-base");
const DropdownBase = lazy(() => load().then((module) => ({ default: module.Dropdown })));
const ContextBase = lazy(() => load().then((module) => ({ default: module.ContextMenu })));

export function Dropdown(props: DropdownProps) {
  return (
    <Suspense fallback={cloneElement(props.trigger, undefined, props.children)}>
      <DropdownBase {...props} />
    </Suspense>
  );
}

export function ContextMenu(props: ContextMenuProps) {
  return (
    <Suspense
      fallback={
        <div className={`select-none ${props.triggerClassName ?? ""}`} data-zoom={props.zoom}>
          {props.children}
        </div>
      }
    >
      <ContextBase {...props} />
    </Suspense>
  );
}
