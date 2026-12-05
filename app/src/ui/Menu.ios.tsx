// A SwiftUI Menu (UIMenu), opened by tap: status dots stay dots, a checkmark marks the choice and
// destructive items come last after a divider.
import {
  Button,
  Divider,
  HStack,
  Host,
  Image,
  Picker,
  Menu as SwiftUIMenu,
  Text,
  VStack,
} from "@expo/ui/swift-ui";
import {
  buttonBorderShape,
  buttonStyle,
  controlSize,
  disabled,
  foregroundStyle,
  labelStyle,
  pickerStyle,
  tag,
  tint,
} from "@expo/ui/swift-ui/modifiers";
import { useContext } from "react";
import type { ColorValue } from "react-native";

import { colours, primary } from "@/theme";

import { useTints } from "./Button";
import { symbols } from "./icons";
import { ForcedScheme } from "./Stage";
import type { Action, MenuProps, Tone } from "./types";

const DOTS: Record<Tone, ColorValue> = { bad: colours.bad, ok: colours.ok, warn: colours.warn };

/** A title with its detail as the system's subtitle line. */
const Titled = ({ action }: { action: Action }) => (
  <VStack>
    <Text>{action.title}</Text>
    <Text>{action.detail ?? ""}</Text>
  </VStack>
);

export function MenuAction({ action }: { action: Action }) {
  const role = action.destructive ? "destructive" : "default";
  const modifiers = action.disabled ? [disabled(true)] : [];
  return action.detail ? (
    <Button modifiers={modifiers} onPress={action.onPress} role={role}>
      <Titled action={action} />
    </Button>
  ) : (
    <Button
      label={action.title}
      modifiers={modifiers}
      onPress={action.onPress}
      role={role}
      systemImage={action.selected ? "checkmark" : action.icon && symbols[action.icon]}
    />
  );
}

/** One choice: a native Picker, whose checkmark column stays put, with details as subtitles. */
function MenuPicker({ actions, label }: { actions: Action[]; label: string }) {
  return (
    <Picker
      label={label}
      modifiers={[pickerStyle("inline")]}
      onSelectionChange={(key: string) => actions.find((action) => action.key === key)?.onPress()}
      selection={actions.find((action) => action.selected)?.key ?? ""}
    >
      {actions.map((action) => (
        <VStack key={action.key} modifiers={[tag(action.key)]}>
          <Text>{action.title}</Text>
          {action.detail ? <Text>{action.detail}</Text> : null}
        </VStack>
      ))}
    </Picker>
  );
}

export function MenuItems({ actions }: { actions: Action[] }) {
  const safe = actions.filter((action) => !action.destructive);
  const risky = actions.filter((action) => action.destructive);
  return (
    <>
      {safe.map((action) => (
        <MenuAction key={action.key} action={action} />
      ))}
      {risky.length > 0 && safe.length > 0 && <Divider />}
      {risky.map((action) => (
        <MenuAction key={action.key} action={action} />
      ))}
    </>
  );
}

export function Menu({
  actions,
  icon,
  iconOnly,
  label,
  picker,
  size,
  tone,
  variant = "icon",
}: MenuProps) {
  const tints = useTints();
  const scheme = useContext(ForcedScheme);
  const chip = variant === "chip";
  return (
    <Host colorScheme={scheme} matchContents>
      <SwiftUIMenu
        label={
          chip && tone && !iconOnly ? (
            <HStack spacing={6}>
              <Image color={DOTS[tone]} size={7} systemName="circle.fill" />
              <Text>{label}</Text>
            </HStack>
          ) : (
            label
          )
        }
        modifiers={
          variant === "icon"
            ? [
                labelStyle("iconOnly"),
                tint(tints.accent),
                ...(size === "lg" ? [controlSize("large")] : []),
              ]
            : chip
              ? [
                  labelStyle(iconOnly ? "iconOnly" : tone ? "titleOnly" : "titleAndIcon"),
                  buttonStyle("glass"),
                  buttonBorderShape("capsule"),
                  controlSize("small"),
                ]
              : [
                  buttonStyle("glassProminent"),
                  buttonBorderShape("capsule"),
                  tint(primary.fill),
                  foregroundStyle(primary.label),
                ]
        }
        systemImage={chip && (tone || !icon) ? undefined : symbols[icon ?? "more"]}
      >
        {picker ? <MenuPicker actions={actions} label={label} /> : <MenuItems actions={actions} />}
      </SwiftUIMenu>
    </Host>
  );
}
