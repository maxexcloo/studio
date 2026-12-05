import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { KeyboardProvider } from "react-native-keyboard-controller";

import { rememberTouch } from "./feedback.ios";
import { UndoBar } from "./UndoBar.ios";

export function Root({ children }: { children: ReactNode }) {
  return (
    <KeyboardProvider>
      <View onStartShouldSetResponderCapture={rememberTouch} style={styles.root}>
        {children}
        <UndoBar />
      </View>
    </KeyboardProvider>
  );
}

const styles = StyleSheet.create({ root: { flex: 1 } });
