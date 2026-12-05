// UIContextMenu on long press with a live preview, and the iOS 18 zoom transition on tap.
// Destructive items come last.
import { Link } from "expo-router";
import { Pressable, StyleSheet } from "react-native";

import { symbols } from "./icons";
import { splitActions } from "./splitActions";
import type { LinkMenuProps, ZoomTargetProps } from "./types";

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
        {[...splitActions(actions).safe, ...splitActions(actions).risky].map((action) => (
          <Link.MenuAction
            key={action.key}
            destructive={action.destructive}
            icon={action.icon && symbols[action.icon]}
            isOn={action.selected}
            onPress={action.onPress}
            title={action.title}
          />
        ))}
      </Link.Menu>
    </Link>
  );
}

export function ZoomTarget({ children }: ZoomTargetProps) {
  return <Link.AppleZoomTarget>{children}</Link.AppleZoomTarget>;
}
