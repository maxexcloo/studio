import { Button, ComboboxPopover, Tooltip } from "@mantine/core";
import { ChevronDown } from "lucide-react";
import { memo } from "react";

import { icons } from "../../../ui/icons";
import { chipProps } from "../chip";
import { CompareChip } from "./CompareChip";
import { setSettings, useDraft, valueOf } from "./draft";
import { LorasChip } from "./LorasChip";
import { MaskChip } from "./MaskChip";
import { ModelPicker } from "./ModelPicker";
import type { Kind } from "./models";
import { PresetsChip } from "./PresetsChip";
import { useComposerProfile } from "./profile";
import { ReferencesChip } from "./ReferencesChip";
import { SettingsPicker } from "./SettingsPicker";
import { SizePicker } from "./SizePicker";
import { videoLengths } from "./videoLengths";

import classes from "../GenerationInputControls.module.css";

/** A chip's dropdown of a few fixed choices, such as Count or Length. */
function ChoiceChip({
  label,
  value,
  data,
  onChange,
}: {
  label: string;
  value: string;
  data: { value: string; label: string }[];
  onChange: (value: string) => void;
}) {
  return (
    <ComboboxPopover
      allowDeselect={false}
      comboboxProps={{ width: 160, position: "top-start", withinPortal: true }}
      data={data}
      value={value}
      onChange={(next) => next && onChange(next)}
    >
      <ComboboxPopover.Target>
        <Button {...chipProps} aria-label={label} rightSection={<ChevronDown size={14} />}>
          {data.find((item) => item.value === value)?.label ?? value}
        </Button>
      </ComboboxPopover.Target>
    </ComboboxPopover>
  );
}

/** Radiance publishes no result limit, so images offer legacy's one to eight; cloud makes one. */
const maxCount = 8;
const secondsLabel = (seconds: number) => `${Number(seconds.toFixed(1))}s`;

/** Count for images and Length for videos. */
function OutputChips() {
  const { profile } = useComposerProfile();
  const kind = useDraft((draft) => draft.kind);
  const n = useDraft((draft) => draft.settings.n);
  const chosen = useDraft((draft) => draft.settings.seconds);
  if (!profile) return null;
  if (kind === "image")
    return profile.cloud ? null : (
      <ChoiceChip
        label="Count"
        value={String(valueOf({ n }, profile, "n") ?? 1)}
        onChange={(count) => setSettings({ n: Number(count) })}
        data={Array.from({ length: maxCount }, (_, index) => ({
          label: `${index + 1} Image${index ? "s" : ""}`,
          value: String(index + 1),
        }))}
      />
    );
  const seconds = valueOf({ seconds: chosen }, profile, "seconds");
  const choices = [
    ...new Set([...videoLengths(profile.length), ...(seconds ? [Number(seconds)] : [])]),
  ].sort((a, b) => a - b);
  return (
    <ChoiceChip
      label="Length"
      value={seconds ? String(Number(seconds)) : ""}
      onChange={(value) => setSettings({ seconds: Number(value) })}
      data={[
        ...(seconds ? [] : [{ label: "Default Length", value: "" }]),
        ...choices.map((each) => ({ label: secondsLabel(each), value: String(each) })),
      ]}
    />
  );
}

/** A set seed shows as a chip that clears it back to random. */
function SeedChip() {
  const seed = useDraft((draft) => draft.settings.seed);
  if (seed === undefined) return null;
  return (
    <Tooltip label={`Seed ${seed}`}>
      <Button
        {...chipProps}
        aria-label={`Clear Seed ${seed}`}
        rightSection={<icons.clear size={14} />}
        onClick={() => setSettings({ seed: undefined })}
      >
        Seed
      </Button>
    </Tooltip>
  );
}

/**
 * The composer's chips in one order on every breakpoint, wrapping as they need: what runs
 * (Model), what it starts from (References and any Mask), what shapes it (LoRAs), what comes out (Aspect,
 * Count or Length, a set Seed), then Settings, Compare and Presets.
 */
export const ChipRail = memo(function ChipRail({
  onKindChange,
}: {
  onKindChange: (kind: Kind) => void;
}) {
  const kind = useDraft((draft) => draft.kind);
  return (
    <div className={classes.rail} role="group" aria-label="Generation Inputs">
      <ModelPicker />
      <ReferencesChip />
      <MaskChip />
      <LorasChip />
      <SizePicker />
      <OutputChips />
      <SeedChip />
      <SettingsPicker />
      {kind === "image" && <CompareChip />}
      <PresetsChip onKindChange={onKindChange} />
    </div>
  );
});
