import { Button, ComboboxPopover, SegmentedControl, Tooltip } from "@mantine/core";
import { ChevronDown } from "lucide-react";
import { type ReactNode, memo } from "react";

import { isCloudVideoProfile } from "../../../../shared/profiles";
import type { GenerationInput, Profile } from "../../types";
import { icons } from "../../ui/icons";
import { chipProps, iconChipProps } from "./chip";
import { GenerationSettings } from "./GenerationSettings";
import { lengthChoices } from "./length";
import { LoraPicker, type LoraPickerState, type LoraSuggestions } from "./LoraPicker";
import {
  backendInputPatch,
  backendLabel,
  generationCountLimit,
  profileForBackend,
  profileForLoras,
} from "./payload";
import { ProfilePicker } from "./ProfilePicker";
import { SizePicker } from "./SizePicker";
import { SongGuide } from "./SongGuide";

import classes from "./GenerationInputControls.module.css";

/** A chip's dropdown of a few fixed choices, such as Count or Reference Role. */
function ChoiceChip({
  label,
  value,
  data,
  onChange,
}: {
  label: string;
  value: string;
  data: { value: string; label: string; disabled?: boolean }[];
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
          {data.find((item) => item.value === value)?.label}
        </Button>
      </ComboboxPopover.Target>
    </ComboboxPopover>
  );
}

interface MaskControl {
  painted: boolean;
  /** The painter is open, so Paint shows chosen while the mask is being painted. */
  painting: boolean;
  disabled: boolean;
  onPaint: () => void;
}

/**
 * How the placed references are used, choosing exactly one: Edit the image, use it as a
 * Reference, or Paint a mask on the first one to edit only that area. Choosing Paint opens the
 * painter; choosing Edit or Reference drops the mask. Shown only once a reference is placed.
 */
function ReferenceRole({
  input,
  onChange,
  mask,
}: {
  input: GenerationInput;
  onChange: (patch: Partial<GenerationInput>) => void;
  mask?: MaskControl;
}) {
  const role =
    mask && (mask.painting || input.inpaint)
      ? "paint"
      : input.referenceRole === "reference"
        ? "reference"
        : "edit";
  return (
    <>
      <SegmentedControl
        aria-label="Reference Role"
        size="sm"
        radius="xl"
        className={classes.roles}
        value={role}
        onChange={(value) =>
          value === "paint" ? mask?.onPaint() : onChange({ referenceRole: value, inpaint: null })
        }
        data={[
          { value: "edit", label: "Edit" },
          { value: "reference", label: "Reference" },
          ...(mask ? [{ value: "paint", label: "Paint", disabled: mask.disabled }] : []),
        ]}
      />
      {mask?.painted && (
        <Tooltip label="Edit Mask">
          <Button {...iconChipProps} aria-label="Edit Mask" onClick={mask.onPaint}>
            <icons.mask size={15} />
          </Button>
        </Tooltip>
      )}
    </>
  );
}

/** A composer's row of chips, wrapping onto as many lines as they need except in the phone sheet. */
function ChipRail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className={classes.rail} role="group" aria-label={label}>
      {children}
    </div>
  );
}

/**
 * The chip rail shared by the gallery composer and timeline cards, in one order on
 * every breakpoint: what runs (Profile, and its Backend when it has several), what it starts from
 * (References, then their role and mask as one group), what shapes it (LoRAs), what comes out
 * (Aspect, Count, a video's Length, a set Seed), then Settings, Compare and Presets.
 */
export const GenerationInputControls = memo(function GenerationInputControls({
  input,
  profile,
  onChange,
  references,
  hasReferences = false,
  mask,
  presets,
  compare,
  loraPicker,
  loraSuggestions,
  settings,
}: {
  input: GenerationInput;
  profile?: Profile;
  onChange: (patch: Partial<GenerationInput>) => void;
  references?: ReactNode;
  /** Whether references are placed, which enables the Reference Role choice. */
  hasReferences?: boolean;
  /** Painting a mask on the first reference, for profiles that can inpaint. */
  mask?: MaskControl;
  /** The Presets chip (`PresetPicker`). */
  presets?: ReactNode;
  /** The gallery composer's Compare menu. */
  compare?: ReactNode;
  loraPicker: LoraPickerState;
  loraSuggestions?: LoraSuggestions;
  settings: { opened: boolean; onOpenedChange: (opened: boolean) => void };
}) {
  const countMax = generationCountLimit(profile, input.kind);
  const backends = profile?.backendOptions || [];
  const seed = input.seed === "" || input.seed == null ? "" : String(input.seed);
  const length = lengthChoices(input, profile);
  const guideAvailable = Boolean(
    profileForBackend(profile, input.profileBackend, hasReferences)?.capabilities.audioGuide,
  );
  return (
    <ChipRail label="Generation Inputs">
      <ProfilePicker value={input} onChange={onChange} startParked />
      {profile?.backend && backends.length > 1 && (
        <ChoiceChip
          label="Backend"
          value={input.profileBackend || profile.backend}
          onChange={(profileBackend) => onChange(backendInputPatch(input, profile, profileBackend))}
          data={backends.map((option) => ({
            value: option.id,
            label: option.label || backendLabel(option.id),
          }))}
        />
      )}
      {references}
      {references && hasReferences && !isCloudVideoProfile(profile) && (
        <ReferenceRole input={input} onChange={onChange} mask={mask} />
      )}
      {(input.loras.length > 0 ||
        profileForLoras(profile, input.profileBackend, hasReferences)?.capabilities.lora) && (
        <LoraPicker
          value={input}
          onChange={onChange}
          picker={loraPicker}
          suggestions={loraSuggestions}
        />
      )}
      <SizePicker input={input} profile={profile} onChange={onChange} />
      {countMax > 1 && (
        <ChoiceChip
          label="Count"
          value={String(input.count || 1)}
          onChange={(count) => onChange({ count: Number(count) })}
          data={Array.from({ length: countMax }, (_, index) => ({
            value: String(index + 1),
            label: `${index + 1} ${input.kind === "video" ? "Video" : "Image"}${index ? "s" : ""}`,
          }))}
        />
      )}
      {length && length.data.length > 1 && (
        <ChoiceChip
          label="Length"
          value={length.value}
          onChange={(value) => onChange({ [length.key]: Number(value) })}
          data={length.data}
        />
      )}
      {input.kind === "video" && (guideAvailable || input.audioGuide) && (
        <SongGuide
          guide={input.audioGuide}
          frames={input.frames}
          available={guideAvailable}
          onChange={(audioGuide) => onChange({ audioGuide })}
        />
      )}
      {seed && profile?.capabilities.seed !== false && (
        <Tooltip label={`Seed ${seed}`}>
          <Button
            {...chipProps}
            aria-label={`Clear Seed ${seed}`}
            rightSection={<icons.clear size={14} />}
            onClick={() => onChange({ seed: "" })}
          >
            Seed
          </Button>
        </Tooltip>
      )}
      <GenerationSettings input={input} profile={profile} onChange={onChange} {...settings} />
      {compare}
      {presets}
    </ChipRail>
  );
});
