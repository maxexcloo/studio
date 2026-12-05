// A SwiftUI Form (inset grouped): native pickers, sliders, steppers, toggles, text fields, menus,
// disclosure groups and navigation rows. Section headers come from the schema in Title Case.
import {
  Button,
  DisclosureGroup,
  Form,
  Host,
  HStack,
  Image as Symbol,
  LabeledContent,
  Menu,
  Picker,
  RNHostView,
  Section,
  Slider,
  Spacer,
  Stepper,
  Text,
  TextField,
  Toggle,
  useNativeState,
  VStack,
} from "@expo/ui/swift-ui";
import {
  accessibilityLabel,
  disabled,
  foregroundStyle,
  keyboardType,
  labelStyle,
  lineLimit,
  multilineTextAlignment,
  pickerStyle,
  tag,
  tint,
} from "@expo/ui/swift-ui/modifiers";
import { Image } from "expo-image";
import { useEffect, useState } from "react";
import { type ColorValue, Pressable, View } from "react-native";
import { mediaSource } from "studio-web";

import { colours } from "@/theme";

import { useTints } from "./Button";
import { symbols } from "./icons";
import { MenuAction, MenuItems } from "./Menu";
import type { Field, FormSection, FormViewProps, Tone } from "./types";
import { useNumberText } from "./useNumberText";

/** Status dots in the system colours, as beside a model's state. */
const DOTS: Record<Tone, ColorValue> = { bad: colours.bad, ok: colours.ok, warn: colours.warn };

const secondary = foregroundStyle({ style: "secondary", type: "hierarchical" });

function TextRow({ field }: { field: Extract<Field, { kind: "text" }> }) {
  const text = useNativeState(field.value);
  useEffect(() => {
    if (text.get() !== field.value) text.set(field.value);
  }, [field.value, text]);
  return (
    <TextField
      axis={field.multiline ? "vertical" : "horizontal"}
      modifiers={[
        accessibilityLabel(field.label),
        ...(field.multiline ? [lineLimit({ max: 6, min: 2 })] : []),
      ]}
      onTextChange={field.onChange}
      placeholder={field.placeholder}
      text={text}
    />
  );
}

/** Numbers keep their text while typed, with a keyboard that has a minus sign and a point. */
function NumberRow({ field }: { field: Extract<Field, { kind: "text" }> }) {
  const number = useNumberText(field.value, field.onChange);
  const text = useNativeState(number.text);
  useEffect(() => {
    if (text.get() !== number.text) text.set(number.text);
  }, [number.text, text]);
  return (
    <TextField
      modifiers={[
        accessibilityLabel(field.label),
        keyboardType("numbers-and-punctuation"),
        multilineTextAlignment("trailing"),
      ]}
      onFocusChange={(focused) => !focused && number.blur()}
      onTextChange={number.change}
      placeholder={field.placeholder}
      text={text}
    />
  );
}

/** A labelled text row, as SwiftUI forms show them; long text sits under its label. */
function LabelledText({ field }: { field: Extract<Field, { kind: "text" }> }) {
  if (field.multiline)
    return (
      <VStack alignment="leading" spacing={6}>
        <Text modifiers={[secondary]}>{field.label}</Text>
        <TextRow field={field} />
      </VStack>
    );
  return (
    <LabeledContent label={field.label}>
      {field.numeric ? <NumberRow field={field} /> : <TextRow field={field} />}
    </LabeledContent>
  );
}

function Row({ field }: { field: Field }) {
  switch (field.kind) {
    case "choice":
      return (
        <Picker
          label={field.label}
          modifiers={[pickerStyle(field.style === "segmented" ? "segmented" : "menu")]}
          onSelectionChange={(value: string) => field.onChange(value)}
          selection={field.value}
        >
          {field.options.map((option) => (
            <Text key={option.value} modifiers={[tag(option.value)]}>
              {option.label}
            </Text>
          ))}
        </Picker>
      );
    case "number":
      return field.style === "stepper" ? (
        <Stepper
          label={`${field.label}: ${field.value}`}
          max={field.max}
          min={field.min}
          onValueChange={field.onChange}
          step={field.step}
          value={field.value}
        />
      ) : (
        <>
          <LabeledContent label={field.label}>
            <Text modifiers={[secondary]}>
              {field.format ? field.format(field.value) : String(field.value)}
            </Text>
          </LabeledContent>
          <Slider
            max={field.max}
            min={field.min}
            onValueChange={field.onChange}
            step={field.step}
            value={field.value}
          />
        </>
      );
    case "toggle":
      return (
        <Toggle
          isOn={field.value}
          label={field.label}
          modifiers={field.disabled ? [disabled(true)] : []}
          onIsOnChange={field.onChange}
        />
      );
    case "text":
      return <LabelledText field={field} />;
    case "menu":
      // The row names the item; the menu is a plain trailing ⋯, so the label isn't repeated.
      return (
        <LabeledContent label={field.label}>
          <Menu
            label={`${field.label} Actions`}
            modifiers={[labelStyle("iconOnly")]}
            systemImage="ellipsis"
          >
            <MenuItems actions={field.actions} />
          </Menu>
        </LabeledContent>
      );
    case "button":
      return field.label ? (
        <LabeledContent label={field.label}>
          <MenuAction action={field.action} />
        </LabeledContent>
      ) : (
        <MenuAction action={field.action} />
      );
    case "media":
      return (
        <>
          {field.items.length > 0 && (
            <RNHostView matchContents>
              <View style={{ flexDirection: "row", gap: 8, paddingVertical: 4 }}>
                {field.items.map((item) => (
                  <Pressable
                    key={item.id}
                    accessibilityLabel={`Remove ${item.title}`}
                    onPress={() => field.onRemove(item.id)}
                  >
                    <Image
                      source={mediaSource(item.thumb)}
                      style={{ borderCurve: "continuous", borderRadius: 8, height: 56, width: 56 }}
                    />
                  </Pressable>
                ))}
              </View>
            </RNHostView>
          )}
          {field.items.length < field.slots && (
            <Menu label="Add…" systemImage="plus">
              <MenuItems actions={field.actions} />
            </Menu>
          )}
        </>
      );
    case "note":
      return <Text modifiers={[secondary]}>{field.text}</Text>;
    case "value":
      return (
        <LabeledContent label={field.label}>
          <HStack spacing={6}>
            {field.tone && <Symbol color={DOTS[field.tone]} size={7} systemName="circle.fill" />}
            <Text modifiers={[secondary]}>{field.badge ?? field.value ?? ""}</Text>
          </HStack>
        </LabeledContent>
      );
    case "check":
      return (
        <Button onPress={() => field.onChange(!field.value)}>
          <HStack spacing={12}>
            <VStack alignment="leading" spacing={2}>
              <Text modifiers={[lineLimit(2)]}>{field.label}</Text>
              {field.description && (
                <Text modifiers={[secondary, lineLimit(1)]}>{field.description}</Text>
              )}
            </VStack>
            <Spacer />
            {field.value && <Symbol systemName="checkmark" />}
          </HStack>
        </Button>
      );
    case "link":
      return (
        <Button onPress={field.onPress}>
          <HStack spacing={12}>
            {field.icon && <Symbol systemName={symbols[field.icon]} />}
            <Text>{field.label}</Text>
            <Spacer />
            {field.tone && <Symbol color={DOTS[field.tone]} size={7} systemName="circle.fill" />}
            {field.detail && <Text modifiers={[secondary]}>{field.detail}</Text>}
            <Symbol modifiers={[secondary]} size={13} systemName="chevron.right" />
          </HStack>
        </Button>
      );
  }
}

function FormSectionView({ section }: { section: FormSection }) {
  const [open, setOpen] = useState(!section.collapsed);
  const rows = section.fields.map((field) => <Row key={field.id} field={field} />);
  return (
    <Section
      footer={section.footer ? <Text>{section.footer}</Text> : undefined}
      title={section.collapsed ? undefined : section.title}
    >
      {section.collapsed ? (
        <DisclosureGroup isExpanded={open} label={section.title ?? ""} onIsExpandedChange={setOpen}>
          {rows}
        </DisclosureGroup>
      ) : (
        rows
      )}
    </Section>
  );
}

/** The rows alone, for a sheet that brings its own Form. */
export function Sections({ sections }: FormViewProps) {
  return sections.map((section) => <FormSectionView key={section.id} section={section} />);
}

export function FormView({ sections }: FormViewProps) {
  const tints = useTints();
  return (
    <Host style={{ flex: 1 }}>
      <Form modifiers={[tint(tints.accent)]}>
        <Sections sections={sections} />
      </Form>
    </Host>
  );
}
