// UISegmentedControl (a SwiftUI segmented Picker): a glass capsule with a sliding selection on
// iOS 26.
import { Host, Image, Picker, Text } from "@expo/ui/swift-ui";
import { pickerStyle, tag, tint } from "@expo/ui/swift-ui/modifiers";

import { useTints } from "./Button";
import { tap } from "./feedback";
import { symbols } from "./icons";
import type { SegmentedProps } from "./types";

export function Segmented({ compact, label, onChange, options, value }: SegmentedProps) {
  const tints = useTints();
  return (
    <Host matchContents>
      <Picker
        label={label}
        modifiers={[pickerStyle("segmented"), tint(tints.accent)]}
        onSelectionChange={(next: string) => {
          tap();
          onChange(next);
        }}
        selection={value ?? ""}
      >
        {options.map((option) =>
          compact && option.icon ? (
            <Image
              key={option.value}
              modifiers={[tag(option.value)]}
              systemName={symbols[option.icon]}
            />
          ) : (
            <Text key={option.value} modifiers={[tag(option.value)]}>
              {option.label}
            </Text>
          ),
        )}
      </Picker>
    </Host>
  );
}
