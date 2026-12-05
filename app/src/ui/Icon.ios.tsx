import { SymbolView } from "expo-symbols";

import { symbols } from "./icons";
import type { IconProps } from "./types";

export function Icon({ color, name, size = 20 }: IconProps) {
  return <SymbolView name={symbols[name]} size={size} tintColor={color} />;
}
