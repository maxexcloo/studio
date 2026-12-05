import { useRef } from "react";

/**
 * `value` as it last was while `hold` was false. A rendered element held this way skips rendering
 * while something covers it, such as the page beneath the viewer as it steps.
 */
export function useHeldWhile<T>(value: T, hold: boolean) {
  const held = useRef(value);
  if (!hold) held.current = value;
  return held.current;
}
