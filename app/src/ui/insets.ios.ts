import { HeaderHeightContext } from "expo-router/react-navigation";
import { useContext } from "react";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import type { Insets } from "./types";

/** Spaces scroll under the shared transparent navigation bar, which the pager hides from UIKit's
 * automatic insets. Screens outside a navigator with a header (sign-in, the root) have none. */
export function useInsets(): Insets {
  const top = useContext(HeaderHeightContext) ?? 0;
  return { bottom: useSafeAreaInsets().bottom, top };
}
