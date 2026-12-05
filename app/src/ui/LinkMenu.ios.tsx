// UIContextMenu on long press with a live preview, and the iOS 18 zoom transition on tap.
// Destructive items come last; nested actions become submenus, or titled sections when inline.
import { Link } from "expo-router";
import { Pressable, StyleSheet } from "react-native";

import { symbols } from "./icons";
import { splitActions } from "./splitActions";
import type { Action, LinkMenuProps, ZoomTargetProps } from "./types";

function Items({ actions }: { actions: Action[] }) {
  const { risky, safe } = splitActions(actions);
  return [...safe, ...risky].map((action) =>
    action.menu ? (
      <Link.Menu
        key={action.key}
        icon={action.icon && symbols[action.icon]}
        inline={action.inline}
        title={action.title}
      >
        <Items actions={action.menu} />
      </Link.Menu>
    ) : (
      <Link.MenuAction
        key={action.key}
        destructive={action.destructive}
        disabled={action.disabled}
        icon={action.icon && symbols[action.icon]}
        isOn={action.selected}
        onPress={action.onPress}
        subtitle={action.detail}
        title={action.title}
      />
    ),
  );
}

export function LinkMenu({ actions, children, href, label, style, zoom }: LinkMenuProps) {
  return (
    <Link asChild href={href}>
      <Link.Trigger withAppleZoom={zoom !== undefined}>
        <Pressable accessibilityLabel={label} style={StyleSheet.flatten(style)}>
          {children}
        </Pressable>
      </Link.Trigger>
      <Link.Preview />
      <Link.Menu>
        <Items actions={actions} />
      </Link.Menu>
    </Link>
  );
}

export function ZoomTarget({ children }: ZoomTargetProps) {
  return <Link.AppleZoomTarget>{children}</Link.AppleZoomTarget>;
}
