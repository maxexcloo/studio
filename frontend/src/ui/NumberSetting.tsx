import { NumberInput } from "@mantine/core";
import { useState } from "react";

/**
 * A setting row's whole-number control, saved on blur or Enter; an out-of-range entry snaps back.
 * The row shows `label`, which names the input. It shows `value` except while being edited, so a
 * save or refresh landing mid-edit keeps the typing.
 */
export function NumberSetting({
  label,
  value,
  min,
  max,
  disabled,
  onSave,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  disabled?: boolean;
  onSave: (value: number) => void;
}) {
  const [draft, setDraft] = useState<string | number | null>(null);
  const commit = () => {
    const next = Number(draft);
    if (Number.isInteger(next) && next >= min && next <= max && next !== value) onSave(next);
    setDraft(null);
  };
  return (
    <NumberInput
      aria-label={label}
      value={draft ?? value}
      min={min}
      max={max}
      w={80}
      allowDecimal={false}
      clampBehavior="strict"
      disabled={disabled}
      onChange={setDraft}
      onFocus={() => setDraft(value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key !== "Enter") return;
        event.preventDefault();
        event.currentTarget.blur();
      }}
    />
  );
}
