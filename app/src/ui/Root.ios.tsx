import type { ReactNode } from "react";
import { View } from "react-native";
import { KeyboardProvider } from "react-native-keyboard-controller";

import { rememberTouch } from "./feedback.ios";

export function Root({ children }: { children: ReactNode }) {
  return (
    <KeyboardProvider>
      <View onStartShouldSetResponderCapture={rememberTouch} style={{ flex: 1 }}>
        {children}
      </View>
    </KeyboardProvider>
  );
}
