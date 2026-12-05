import { useEffect, useState } from "react";

/**
 * A value once it stops changing for a moment, such as a run's settings before Studio checks them.
 * Values compare by their JSON, so a new but equal object is no change.
 */
export function useSettled<T>(value: T, ms = 400) {
  const [settled, setSettled] = useState(value);
  const text = JSON.stringify(value);
  useEffect(() => {
    // JSON.stringify gives undefined for undefined, such as before a model is known.
    const timer = setTimeout(() => setSettled(text === undefined ? text : JSON.parse(text)), ms);
    return () => clearTimeout(timer);
  }, [text, ms]);
  return settled;
}

/** Mutation keys other parts of the composer wait on before a run is sent. */
export const composerMutations = {
  assistant: ["prompt-assistance"],
  galleryReference: ["gallery-reference"],
  upload: ["reference-upload"],
} as const;
