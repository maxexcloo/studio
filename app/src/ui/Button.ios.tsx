// A SwiftUI button: glass capsules, the prominent amber primary with a black label, and the Dream
// verdict circles.
import { Button as SwiftUIButton, Host } from "@expo/ui/swift-ui";
import {
  buttonBorderShape,
  buttonStyle,
  controlSize,
  disabled as disable,
  foregroundStyle,
  labelStyle,
  tint,
} from "@expo/ui/swift-ui/modifiers";
import { useContext } from "react";
import { useColorScheme } from "react-native";

import { primary } from "@/theme";

import { symbols } from "./icons";
import { ForcedScheme } from "./Stage";
import type { ButtonProps } from "./types";

const SIZES = { lg: "large", md: "regular", sm: "small", xl: "extraLarge" } as const;

/** Tints for SwiftUI, which takes plain colours: the accent darkens in light mode for contrast. */
export const useTints = () => {
  const forced = useContext(ForcedScheme);
  const system = useColorScheme();
  const dark = (forced ?? system) === "dark";
  // SwiftUI's tint takes plain colours, so these are systemRed and systemGreen in each scheme.
  return {
    accent: dark ? primary.fill : "#BD7D05",
    danger: dark ? "#FF453A" : "#FF3B30",
    success: dark ? "#30D158" : "#34C759",
  } as const;
};

export function Button({
  disabled,
  icon,
  iconOnly,
  label,
  onPress,
  shape = "capsule",
  size = "md",
  tone,
  variant = "bordered",
}: ButtonProps) {
  const tints = useTints();
  const scheme = useContext(ForcedScheme);
  const prominent = variant === "prominent";
  const colour = prominent && tone !== "success" ? primary.fill : tone && tints[tone];
  return (
    <Host colorScheme={scheme} matchContents>
      <SwiftUIButton
        label={label}
        modifiers={[
          buttonStyle(prominent ? "glassProminent" : variant === "plain" ? "borderless" : "glass"),
          buttonBorderShape(shape === "circle" ? "circle" : "capsule"),
          controlSize(SIZES[size]),
          ...(colour ? [tint(colour)] : []),
          ...(prominent ? [foregroundStyle(primary.label)] : []),
          ...(iconOnly || shape === "circle" ? [labelStyle("iconOnly")] : []),
          disable(Boolean(disabled)),
        ]}
        onPress={onPress}
        systemImage={icon && symbols[icon]}
      />
    </Host>
  );
}
