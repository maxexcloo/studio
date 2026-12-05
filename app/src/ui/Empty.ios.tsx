// ContentUnavailableView: a symbol, one line, at most one bordered button and a plain way out.
import { Button, ContentUnavailableView, Host, HStack } from "@expo/ui/swift-ui";
import { buttonStyle } from "@expo/ui/swift-ui/modifiers";

import { symbols } from "./icons";
import type { EmptyProps } from "./types";

export function Empty({ action, failed, icon, secondary, title }: EmptyProps) {
  return (
    <Host style={{ flex: 1, minHeight: 280 }}>
      <ContentUnavailableView
        actions={
          (action || secondary) && (
            <HStack spacing={12}>
              {secondary && <Button label={secondary.title} onPress={secondary.onPress} />}
              {action && (
                <Button
                  label={action.title}
                  modifiers={[buttonStyle("bordered")]}
                  onPress={action.onPress}
                />
              )}
            </HStack>
          )
        }
        systemImage={failed ? "exclamationmark.triangle" : icon && symbols[icon]}
        title={title}
      />
    </Host>
  );
}
