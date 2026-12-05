import { useState } from "react";

/**
 * The text of a number field while it is edited. Typing keeps exactly what was typed, such as
 * "-" or "1."; only a change from outside, such as a reset or a loaded record, replaces it, and
 * leaving the field shows the value as stored.
 */
export function useNumberText(value: string, onChange: (text: string) => void) {
  const [text, setText] = useState(value);
  const [seen, setSeen] = useState(value);
  if (value !== seen) {
    setSeen(value);
    const same = value.trim() === "" ? text.trim() === "" : Number(value) === Number(text);
    if (!same) setText(value);
  }
  return {
    blur: () => setText(value),
    change: (next: string) => {
      setText(next);
      onChange(next);
    },
    text,
  };
}
