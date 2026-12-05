// A Liquid Glass prompt bar that rides the keyboard frame by frame (keyboard-controller's sticky
// view, on the UI thread). The composer's chips scroll in one row above it; the AI wand menu sits
// in the bar beside a prominent amber send button.
import { Button, Host, HStack } from "@expo/ui/swift-ui";
import {
  buttonBorderShape,
  buttonStyle,
  controlSize,
  disabled,
  foregroundStyle,
  labelStyle,
  tint,
} from "@expo/ui/swift-ui/modifiers";
import { GlassView } from "expo-glass-effect";
import { PlatformColor, ScrollView, StyleSheet, TextInput } from "react-native";
import { KeyboardStickyView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { colours, primary, type } from "@/theme";

import { Caption } from "./Caption";
import { Menu } from "./Menu";
import { Segmented } from "./Segmented";
import type { PromptBarProps } from "./types";

export function PromptBar({
  accessory,
  bottomOffset,
  history,
  mode,
  notice,
  status,
  onChange,
  onClear,
  onLayout,
  onSubmit,
  placeholder,
  suggestions,
  tools,
  value,
}: PromptBarProps) {
  const insets = useSafeAreaInsets();
  const below = bottomOffset ?? insets.bottom;
  const empty = !value.trim();
  const blocked = empty || Boolean(notice);
  const submit = () => {
    if (!blocked) onSubmit(value.trim());
  };
  const wand = tools && {
    ...tools,
    actions: [
      ...tools.actions,
      ...(onClear && !empty
        ? [
            {
              destructive: true,
              icon: "trash" as const,
              key: "clear",
              onPress: onClear,
              title: "Clear",
            },
          ]
        : []),
    ],
  };
  return (
    <KeyboardStickyView
      offset={{ opened: below }}
      onLayout={onLayout}
      style={[styles.dock, { paddingBottom: below + 8 }]}
    >
      {suggestions && suggestions.length > 0 && (
        <ScrollView
          contentContainerStyle={styles.chips}
          horizontal
          keyboardShouldPersistTaps="always"
          showsHorizontalScrollIndicator={false}
          style={styles.chipRow}
        >
          <Host matchContents>
            <HStack spacing={6}>
              {suggestions.map((action) => (
                <Button
                  key={action.key}
                  label={action.title}
                  modifiers={[
                    buttonStyle("glass"),
                    buttonBorderShape("capsule"),
                    controlSize("small"),
                  ]}
                  onPress={action.onPress}
                />
              ))}
            </HStack>
          </Host>
        </ScrollView>
      )}
      {(accessory || mode) && (
        <ScrollView
          contentContainerStyle={styles.chips}
          horizontal
          keyboardShouldPersistTaps="always"
          showsHorizontalScrollIndicator={false}
          style={styles.chipRow}
        >
          {mode && <Segmented {...mode} compact />}
          {accessory}
          {history && <Menu {...history} iconOnly variant="chip" />}
        </ScrollView>
      )}
      <GlassView isInteractive style={styles.bar}>
        <TextInput
          enterKeyHint="send"
          multiline
          onChangeText={onChange}
          onSubmitEditing={submit}
          placeholder={placeholder}
          placeholderTextColor={PlatformColor("placeholderText")}
          submitBehavior="submit"
          style={styles.input}
          value={value}
        />
        {wand && <Menu {...wand} variant="icon" />}
        <Host matchContents>
          <Button
            label="Send"
            modifiers={[
              buttonStyle("glassProminent"),
              buttonBorderShape("circle"),
              controlSize("large"),
              labelStyle("iconOnly"),
              tint(primary.fill),
              foregroundStyle(primary.label),
              disabled(blocked),
            ]}
            onPress={submit}
            systemImage="arrow.up"
          />
        </Host>
      </GlassView>
      {notice ? <Caption text={notice} tone="danger" /> : status && <Caption text={status} />}
    </KeyboardStickyView>
  );
}

const styles = StyleSheet.create({
  bar: {
    alignItems: "center",
    borderCurve: "continuous",
    borderRadius: 26,
    flexDirection: "row",
    gap: 6,
    marginHorizontal: 12,
    minHeight: 52,
    paddingLeft: 16,
    paddingRight: 6,
    paddingVertical: 4,
  },
  chipRow: { flexGrow: 0 },
  chips: { alignItems: "center", gap: 6, paddingHorizontal: 12 },
  dock: { bottom: 0, gap: 8, left: 0, position: "absolute", right: 0 },
  input: { ...type.body, color: colours.text, flex: 1, maxHeight: 120, paddingVertical: 8 },
});
