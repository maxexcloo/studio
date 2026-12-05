import { filled, icons } from "./icons";
import type { IconProps } from "./types";

export function Icon({ color, name, size = 20 }: IconProps) {
  const Glyph = icons[name];
  const paint = String(color);
  return (
    <Glyph
      aria-hidden
      color={paint}
      fill={filled.has(name) ? paint : "none"}
      size={size}
      strokeWidth={1.75}
    />
  );
}
