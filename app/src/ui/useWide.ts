import { useWindowDimensions } from "react-native";

/** The desktop layout: a docked details panel and wider grids. */
export const useWide = () => useWindowDimensions().width >= 1024;

/** The phone layout (Tailwind's `sm` breakpoint): icon toolbars, drawers and full-width actions. */
export const usePhone = () => useWindowDimensions().width < 640;
