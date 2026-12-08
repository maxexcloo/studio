import { Badge, Text } from "@mantine/core";
import { memo } from "react";

import { plural } from "../../../ui/plural";
import { ChipOption, ChipSelect, type ChipSelectProps } from "../ChipSelect";
import { useAccess } from "./access";
import { type Profile, useCloudFallbacks, useCloudUsage } from "./models";
import { usePersonModel } from "./people";
import { pickerGroups } from "./pickerGroups";
import { selectModel, useComposerProfile } from "./profile";
import { maxSize } from "./size";

/** A shared name gains the part of the ID that differs, such as "· fp8". */
export function modelLabel(profile: Profile, profiles: Profile[]) {
  const twins = profiles.filter((other) => other.name === profile.name);
  if (twins.length < 2) return profile.name;
  const words = (other: Profile) => other.id.split("-");
  const own = words(profile);
  const others = twins.map(words);
  const shared = (at: (parts: string[]) => string | undefined) =>
    others.every((parts) => at(parts) === at(own));
  let start = 0;
  while (start < own.length - 1 && shared((parts) => parts[start])) start++;
  let end = own.length;
  while (end - 1 > start && shared((parts) => parts.at(end - own.length - 1))) end--;
  return `${profile.name} · ${own.slice(start, end).join("-")}`;
}

/** What sets a model apart: a build, its steps, what it takes and the largest image it makes. */
function abilities(profile: Profile, label: string) {
  const steps = Number(profile.defaults.num_inference_steps) || 0;
  return [
    profile.unknown && "Capabilities unknown until first use",
    profile.build && "Build",
    steps > 0 && !label.includes(`${steps} Steps`) && plural(steps, "Step"),
    profile.references > 0 && plural(profile.references, "Reference"),
    profile.edit && "Edit",
    profile.inpaint && "Inpaint",
    profile.loras && "LoRAs",
    profile.maxPixels && maxSize(profile.maxPixels),
    profile.frames.end ? "Start & End Frames" : profile.frames.start && "Start Frame",
    profile.videoReferences > 0 && plural(profile.videoReferences, "Reference"),
    profile.audio && "Sound",
  ].filter(Boolean);
}

/**
 * Every model choice: the composer's chip, or a `field` in a Settings row, grouped by family
 * (`pickerGroups`), each with its abilities and a green dot when it is ready.
 */
export function ModelSelect({
  name,
  profiles,
  value,
  onChange,
  onClear,
  ...trigger
}: {
  name: string;
  profiles: Profile[];
  value: string | null;
  onChange: (profile: Profile) => void;
  /** Makes a `field` clearable, back to the default its `label` then names. */
  onClear?: () => void;
} & Partial<Pick<ChipSelectProps, "field" | "disabled" | "target" | "label" | "title">>) {
  const access = useAccess();
  const usage = useCloudUsage(access.cloud);
  const fallbacks = useCloudFallbacks(access.cloud);
  const selected = profiles.find((profile) => profile.id === value);
  const atLimit = Boolean(usage && usage.limit > 0 && usage.used >= usage.limit);
  const cloudNote = (profile: Profile) => {
    const fallback = fallbacks?.find((each) => each.kind === `cloud.${profile.kind}`)?.model;
    const local = fallback && profiles.find((each) => each.id === fallback)?.name;
    return [
      usage && usage.limit > 0 && `${usage.used} of ${usage.limit} Today`,
      local && (atLimit ? `Runs on ${local} until the limit resets` : `Falls back to ${local}`),
    ].filter(Boolean);
  };
  const statusOf = (profile: Profile) =>
    profile.cloud && atLimit ? { color: "yellow", status: "Limit Reached" } : profile;
  const label = selected && modelLabel(selected, profiles);
  const status = selected && statusOf(selected);
  return (
    <ChipSelect
      name={name}
      searchable
      nothingFoundMessage="No matches."
      data={pickerGroups(profiles).map(({ group, items }) => ({
        group,
        items: items.map((profile) => ({
          label: modelLabel(profile, profiles),
          value: profile.id,
        })),
      }))}
      value={selected?.id ?? null}
      renderOption={({ option, checked }) => {
        const profile = profiles.find((each) => each.id === option.value);
        const shown = profile && statusOf(profile);
        return (
          <ChipOption
            label={option.label}
            description={
              profile &&
              (profile.cloud ? cloudNote(profile) : abilities(profile, option.label)).join(" · ")
            }
            checked={checked}
            swatch={shown?.status === "Ready" ? shown.color : undefined}
            // A model loads on use unless a badge says otherwise.
            badges={
              shown &&
              !["Cloud", "Loads on Use", "Ready"].includes(shown.status) && (
                <Badge color={shown.color}>{shown.status}</Badge>
              )
            }
          />
        );
      }}
      clearable={!!onClear}
      onChange={(id) => {
        if (id === null) return onClear?.();
        const profile = profiles.find((each) => each.id === id);
        if (profile) onChange(profile);
      }}
      swatch={status?.color}
      title={label && [label, status?.status].join(" · ")}
      label={label || "Choose a Model"}
      {...trigger}
    />
  );
}

/** The composer's Model chip: the draft's output's models, and the one a run naming people moves to. */
export const ModelPicker = memo(function ModelPicker() {
  const { ofKind, profile, work } = useComposerProfile();
  const person = usePersonModel();
  return (
    <ModelSelect
      name="Model"
      target={{ "data-profile-picker": true }}
      profiles={ofKind}
      value={profile?.id ?? null}
      onChange={(next) => selectModel(next, work?.videoSeconds)}
      {...(person && {
        label: (
          <>
            {modelLabel(person.profile, ofKind)}
            <Text span size="xs" c="green" ml="xs">
              {person.note}
            </Text>
          </>
        ),
        title: person.why,
      })}
    />
  );
});
