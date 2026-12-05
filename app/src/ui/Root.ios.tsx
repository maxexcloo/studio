import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { KeyboardProvider } from "react-native-keyboard-controller";

import { rememberTouch } from "./feedback.ios";

export function Root({ children }: { children: ReactNode }) {
  return (
    <KeyboardProvider>
      <View onStartShouldSetResponderCapture={rememberTouch} style={styles.root}>
        {children}
      </View>
    </KeyboardProvider>
  );
}

const styles = StyleSheet.create({ root: { flex: 1 } });
