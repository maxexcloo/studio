// Every composer option behind one glass chip: a sheet with medium and large detents holding a
// SwiftUI Form, with its own navigation bar and Done.
import {
  BottomSheet,
  Button,
  Form,
  Group,
  Host,
  NavigationStack,
  Toolbar,
  ToolbarItem,
} from "@expo/ui/swift-ui";
import {
  buttonBorderShape,
  buttonStyle,
  controlSize,
  labelStyle,
  navigationBarTitleDisplayMode,
  navigationTitle,
  presentationDetents,
  presentationDragIndicator,
  tint,
} from "@expo/ui/swift-ui/modifiers";
import { useState } from "react";

import { useTints } from "./Button";
import { Sections } from "./Form";
import { symbols } from "./icons";
import type { OptionsFormProps } from "./types";

export function OptionsForm({ icon, label, sections, title }: OptionsFormProps) {
  const [open, setOpen] = useState(false);
  const tints = useTints();
  return (
    <Host matchContents>
      <Button
        label={label}
        modifiers={[
          buttonStyle("glass"),
          buttonBorderShape("capsule"),
          controlSize("small"),
          labelStyle("iconOnly"),
        ]}
        onPress={() => setOpen(true)}
        systemImage={symbols[icon]}
      />
      <BottomSheet isPresented={open} onIsPresentedChange={setOpen}>
        <Group
          modifiers={[
            presentationDetents(["medium", "large"]),
            presentationDragIndicator("visible"),
            tint(tints.accent),
          ]}
        >
          <NavigationStack>
            <Toolbar>
              <Form modifiers={[navigationTitle(title), navigationBarTitleDisplayMode("inline")]}>
                <Sections sections={sections} />
              </Form>
              <Toolbar.Content>
                <ToolbarItem placement="confirmationAction">
                  <Button label="Done" onPress={() => setOpen(false)} />
                </ToolbarItem>
              </Toolbar.Content>
            </Toolbar>
          </NavigationStack>
        </Group>
      </BottomSheet>
    </Host>
  );
}
