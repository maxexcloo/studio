import { useEffect, useState } from "react";

/**
 * A value that settles once it stops changing for a moment, such as a search while typing or
 * settings for an estimate. Values compare by their JSON, so a new but equal object is no change.
 */
export function useSettled<T>(value: T, ms = 300) {
  const [settled, setSettled] = useState(value);
  const text = JSON.stringify(value);
  useEffect(() => {
    // JSON.stringify gives undefined for undefined, such as before any model is chosen.
    const timer = setTimeout(() => setSettled(text === undefined ? text : JSON.parse(text)), ms);
    return () => clearTimeout(timer);
  }, [text, ms]);
  return settled;
}
