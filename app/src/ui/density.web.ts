import { useWindowDimensions } from "react-native";

import { usePhone } from "./useWide";

/** Legacy's columns: 2 on phones (1–4), 3 below 1200px and 5 on desktops (2–8). */
export function useDensityRange() {
  const { width } = useWindowDimensions();
  const phone = usePhone();
  return phone
    ? { fallback: 2, max: 4, min: 1 }
    : { fallback: width < 1200 ? 3 : 5, max: 8, min: 2 };
}
