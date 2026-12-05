import type { ReactNode } from "react";
import { KeyboardProvider } from "react-native-keyboard-controller";

export function Root({ children }: { children: ReactNode }) {
  return <KeyboardProvider>{children}</KeyboardProvider>;
}
