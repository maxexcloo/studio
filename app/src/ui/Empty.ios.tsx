// ContentUnavailableView: a symbol, one line and at most one bordered button.
import { Button, ContentUnavailableView, Host } from "@expo/ui/swift-ui";
import { buttonStyle } from "@expo/ui/swift-ui/modifiers";

import { symbols } from "./icons";
import type { EmptyProps } from "./types";

export function Empty({ action, failed, icon, title }: EmptyProps) {
  return (
    <Host style={{ flex: 1, minHeight: 280 }}>
      <ContentUnavailableView
        actions={
          action && (
            <Button
              label={action.title}
              modifiers={[buttonStyle("bordered")]}
              onPress={action.onPress}
            />
          )
        }
        systemImage={failed ? "exclamationmark.triangle" : icon && symbols[icon]}
        title={title}
      />
    </Host>
  );
}
