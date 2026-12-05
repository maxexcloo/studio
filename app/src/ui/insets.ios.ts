import { useHeaderHeight } from "expo-router/react-navigation";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import type { Insets } from "./types";

/** Spaces scroll under the shared transparent navigation bar, which the pager hides from UIKit's
 * automatic insets. */
export function useInsets(): Insets {
  const top = useHeaderHeight();
  return { bottom: useSafeAreaInsets().bottom, top };
}
