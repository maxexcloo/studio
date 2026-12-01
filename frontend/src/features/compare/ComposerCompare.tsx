import {
  Badge,
  Button,
  Checkbox,
  Chip,
  Fieldset,
  Group,
  NumberInput,
  Select,
  Stack,
  Text,
} from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import { useState } from "react";

import { compareVariants, letter } from "../../../../shared/compare";
import { plural } from "../../../../shared/plural";
import {
  activeLora,
  loraDefaultStrength,
  loraName,
  loraStrengthChoices,
  loraStrengthRange,
  loraStrengthSweep,
} from "../../../../shared/profiles";
import { availableResolutions } from "../../../../shared/resolution";
import { ChipPopup } from "../../ui/ChipPopup";
import { compareNames } from "../../ui/DataTable";
import { EmptyState } from "../../ui/EmptyState";
import { icons } from "../../ui/icons";
import { SelectionList } from "../../ui/SelectionList";
import { TextBox } from "../../ui/TextBox";
import { useRemembered } from "../auth/useRemembered";
import { chipProps } from "../generation/chip";
import {
  type CompareAxis,
  type Comparing,
  type Draft,
  type LoraComparison,
  useDraft,
  useGeneration,
} from "../generation/GenerationProvider";
import { compatibleLoras, loraInfoQuery } from "../generation/LoraPicker";
import { profileForBackend, profileForLoras, profileName } from "../generation/payload";
import { profileOptions } from "../generation/ProfilePicker";
import { loraVariantCount, moreSeeds, ownSeed, randomSeed } from "./inputs";
import { removeVariant } from "./variants";

const noChoices: string[] = [];
const noLoraSetups: Partial<Record<LoraComparison["axis"], LoraComparison>> = {};
const axes: CompareAxis[] = ["LoRA", "Model", "Prompt", "Resolution", "Seed"];

const modelName = (name: string) =>
  name
    .split(" · ")
    .filter((part) => !/^\d+\s*(?:steps?|refs?|references?)$/i.test(part))
    .join(" · ");

/**
 * Compare ▾: what to vary and its values, applied as they are chosen. Every variant runs on the
 * composer's settings, changing only what is compared.
 */
export function CompareMenu({ labels }: { labels: string[] }) {
  const { setDraft, profiles, profile } = useGeneration();
  const draft = useDraft();
  const metadata = useQuery(loraInfoQuery);
  const info = metadata.data?.loras ?? {};
  const [opened, setOpened] = useState(false);
  const [models, setModels] = useRemembered("compare-models", noChoices);
  const [loraSetups, setLoraSetups] = useRemembered("compare-lora-options", noLoraSetups);
  const [sizes, setSizes] = useRemembered("compare-resolutions", noChoices);
  const [seeds, setSeeds] = useRemembered("compare-seeds", "4");
  const { input, compare } = draft;
  const axis = compare?.axis ?? null;
  const effective = profileForBackend(profile, input.profileBackend, draft.references.length > 0);
  const available = profiles.filter((each) => each.kind === "image" && each.ready !== false);
  const others = available.filter((each) => each.id !== profile?.id);
  const modelIds = compare?.axis === "Model" ? compare.profileIds : models;
  const chosen = others.filter((each) => modelIds.includes(each.id));
  const modelOptions = profileOptions(
    others.map((each) => ({
      ...each,
      displayName: modelName(profileName(each)),
    })),
  );
  const loraProfile = profileForLoras(profile, input.profileBackend, draft.references.length > 0);
  const compatible = loraProfile?.capabilities.lora ? compatibleLoras(loraProfile, info) : [];
  const loraOptions = compatible
    .map((file) => ({ value: file, label: loraName(file, info[file]) }))
    .sort((a, b) => compareNames(a.label, b.label));
  const loraCompare =
    compare?.axis === "LoRA" || compare?.axis === "LoRA Strength" ? compare : null;
  const variantCount = loraCompare ? loraVariantCount(loraCompare) : labels.length;
  const native = effective?.options?.resolutions ?? [];
  const sizeOptions = (native.length ? native : availableResolutions(effective, input)).map(
    (value) => ({ value, label: value.toUpperCase() }),
  );
  const selectedSizes = (compare?.axis === "Resolution" ? compare.sizes : sizes).filter((value) =>
    sizeOptions.some((option) => option.value === value),
  );
  const seedCount = compare?.axis === "Seed" ? compare.seeds.length + 1 : Number(seeds);
  const initialStrengths = (name: string, axis: LoraComparison["axis"]) => {
    const sweep = loraStrengthSweep(info[name]).filter(Boolean);
    if (axis === "LoRA Strength") return sweep;
    const strength =
      input.loras.find((lora) => lora.name === name && activeLora(lora))?.strength ??
      loraDefaultStrength(info[name]);
    return strength ? [strength] : sweep.slice(0, 1);
  };
  // Each axis as its values now stand.
  const comparing = (next: CompareAxis): Comparing => {
    if (next === "Model") return { axis: next, profileIds: chosen.map((each) => each.id) };
    if (next === "LoRA" || next === "LoRA Strength") {
      const saved = loraSetups[next];
      return {
        axis: next,
        without: saved?.without ?? true,
        mix: saved?.mix,
        loras: saved?.loras.filter(({ name }) => compatible.includes(name)) ?? [],
      };
    }
    if (next === "Resolution") return { axis: next, sizes: selectedSizes, native: !!native.length };
    if (next === "Seed")
      return {
        axis: next,
        seeds: moreSeeds(compare?.axis === "Seed" ? compare.seeds : [], seedCount - 1),
      };
    return { axis: next };
  };
  const apply = (next: Comparing | undefined) =>
    setDraft((previous: Draft) => ({
      ...previous,
      // A seed comparison starts from the draft's own seed, choosing one if it has none.
      input:
        next?.axis === "Seed" && !ownSeed(previous.input.seed)
          ? { ...previous.input, seed: randomSeed() }
          : previous.input,
      compare: next,
    }));
  // A changed value applies at once to the comparison running on it.
  const change = (patch: Partial<Comparing>) =>
    compare?.axis && apply({ ...compare, ...patch } as Comparing);
  const changeLoras = (compare: LoraComparison, patch: Partial<Omit<LoraComparison, "axis">>) => {
    const next = { ...compare, ...patch };
    setLoraSetups((value) => ({ ...value, [next.axis]: next }));
    apply(next);
  };
  const set = compare && !compare.axis;
  return (
    <ChipPopup
      title="Compare"
      name={
        <Select
          size="sm"
          flex="1 1 0"
          miw={0}
          aria-label="What to Vary"
          placeholder={set ? "These Variants" : "What to Vary"}
          data={axes}
          value={axis === "LoRA Strength" ? "LoRA" : axis}
          allowDeselect={false}
          comboboxProps={{ withinPortal: false }}
          onChange={(value) => {
            if (value) apply(comparing(value as CompareAxis));
          }}
        />
      }
      opened={opened}
      onOpenedChange={setOpened}
      target={
        <Button
          {...chipProps}
          aria-expanded={opened}
          variant={compare ? "light" : "default"}
          onClick={() => setOpened(!opened)}
          leftSection={<icons.compare size={15} />}
          rightSection={<ChevronDown size={14} />}
        >
          {compare ? `Compare · ${variantCount}` : "Compare"}
        </Button>
      }
      onClear={compare ? () => apply(undefined) : undefined}
      spacious
    >
      {!compare && <EmptyState fill>Choose what to vary.</EmptyState>}
      <Stack gap="sm" display={compare ? undefined : "none"}>
        {set && opened && <VariantOverview labels={labels} />}
        {axis === "Model" && (
          <SelectionList
            label="Models"
            groups={modelOptions}
            value={chosen.map((each) => each.id)}
            onChange={(value) => {
              setModels(value);
              change({ profileIds: value });
            }}
            max={compareVariants.max - 1}
            searchable
            empty="No other models available."
          />
        )}
        {loraCompare && (
          <>
            <SelectionList
              label="LoRAs"
              groups={[{ items: loraOptions }]}
              value={loraCompare.loras.map(({ name }) => name)}
              onChange={(value) =>
                changeLoras(loraCompare, {
                  loras: value.map(
                    (name) =>
                      loraCompare.loras.find((lora) => lora.name === name) ?? {
                        name,
                        strengths: initialStrengths(name, loraCompare.axis),
                      },
                  ),
                })
              }
              max={compareVariants.max}
              searchable
              empty="No compatible LoRAs."
            />
            <Checkbox
              label="Include Without Selected LoRAs"
              checked={loraCompare.without}
              onChange={(event) =>
                changeLoras(loraCompare, { without: event.currentTarget.checked })
              }
            />
            {loraCompare.loras.length > 1 && (
              <Checkbox
                label="Mix Selected LoRAs"
                description="Run every combination of the selected strengths."
                checked={Boolean(loraCompare.mix)}
                onChange={(event) => changeLoras(loraCompare, { mix: event.currentTarget.checked })}
              />
            )}
            {loraCompare.loras.map(({ name, strengths }) => {
              const title = loraName(name, info[name]);
              const choices = [...new Set([...loraStrengthChoices(info[name]), ...strengths])].sort(
                (a, b) => a - b,
              );
              const { min, max } = loraStrengthRange(info[name]);
              const select = (values: number[]) =>
                changeLoras(loraCompare, {
                  loras: loraCompare.loras.map((lora) =>
                    lora.name === name ? { name, strengths: values } : lora,
                  ),
                });
              const all = strengths.length === choices.length;
              return (
                <Fieldset key={name} legend={title} p="sm">
                  <Stack gap="xs">
                    <Text size="xs" c="dimmed">
                      Supports {min} to {max}.
                    </Text>
                    <Checkbox
                      label="Select All Strengths"
                      checked={all}
                      indeterminate={!all && strengths.length > 0}
                      onChange={(event) => select(event.currentTarget.checked ? choices : [])}
                    />
                    <Chip.Group
                      multiple
                      value={strengths.map(String)}
                      onChange={(values) => select(values.map(Number).sort((a, b) => a - b))}
                    >
                      <Group gap="xs" role="group" aria-label={`${title} Strengths`}>
                        {choices.map((strength) => (
                          <Chip key={strength} value={String(strength)} size="xs" variant="light">
                            {strength}
                          </Chip>
                        ))}
                      </Group>
                    </Chip.Group>
                  </Stack>
                </Fieldset>
              );
            })}
          </>
        )}
        {axis === "Resolution" && (
          <SelectionList
            label="Resolutions"
            groups={[{ items: sizeOptions }]}
            value={selectedSizes}
            onChange={(value) => {
              setSizes(value);
              change({ sizes: value });
            }}
            max={compareVariants.max}
            empty="No resolutions available."
          />
        )}
        {axis === "Seed" && (
          <NumberInput
            label="Seeds"
            min={compareVariants.min}
            max={compareVariants.max}
            allowDecimal={false}
            value={seedCount}
            onChange={(value) => {
              const count = Number(value);
              if (count < compareVariants.min || count > compareVariants.max) return;
              setSeeds(String(count));
              if (compare?.axis === "Seed") change({ seeds: moreSeeds(compare.seeds, count - 1) });
            }}
          />
        )}
        {axis === "Prompt" && <PromptLines />}
        {axis && (
          <Text size="xs" c={variantCount > compareVariants.max ? "red" : "dimmed"}>
            {axis === "Model" &&
              profile &&
              `Includes the current model, ${modelName(profileName(profile))}. `}
            {plural(variantCount, "variant")} · choose {compareVariants.min}–{compareVariants.max}.
            Everything else follows the composer.
          </Text>
        )}
      </Stack>
    </ChipPopup>
  );
}

/** The composer's own prompt, one variant per line; it follows typing, as the prompt box does. */
function PromptLines() {
  const { update } = useGeneration();
  const { prompt } = useDraft(true).input;
  return (
    <TextBox
      label="Prompts"
      description="One variant per line of the prompt."
      autosize
      minRows={3}
      maxRows={6}
      inline
      tools={[]}
      value={prompt}
      onChange={(value) => update({ prompt: value })}
    />
  );
}

/** Set variants, such as Compare Again's, each named by what sets it apart. */
function VariantOverview({ labels }: { labels: string[] }) {
  const { setDraft, profiles } = useGeneration();
  return (
    <Stack component="ol" aria-label="Variants" gap="xs" m={0} p={0}>
      {labels.map((label, index) => (
        <Group component="li" key={index} gap="xs" align="baseline" wrap="nowrap">
          <Badge variant="default" size="sm">
            {letter(index)}
          </Badge>
          <Text size="sm" flex={1}>
            {label}
          </Text>
          {/* Fewer than the minimum ends the comparison, so Clear does that. */}
          {labels.length > compareVariants.min && (
            <Button
              size="compact-sm"
              variant="subtle"
              aria-label={`Remove Variant ${letter(index)}`}
              onClick={(event) => {
                // Rows are keyed by position, so only the last row's button goes; focus stays in the popup.
                if (index === labels.length - 1)
                  event.currentTarget
                    .closest("li")
                    ?.previousElementSibling?.querySelector("button")
                    ?.focus();
                setDraft((draft) => removeVariant(draft, profiles, index));
              }}
            >
              Remove
            </Button>
          )}
        </Group>
      ))}
    </Stack>
  );
}
