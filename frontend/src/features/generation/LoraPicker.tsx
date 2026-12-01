import {
  ActionIcon,
  Alert,
  Button,
  Chip,
  Group,
  ScrollArea,
  Scroller,
  Stack,
  Switch,
  Text,
  Tooltip,
} from "@mantine/core";
import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";

import { keptLabel } from "../../../../shared/dream";
import { ratingSortLabels } from "../../../../shared/gallery-sort";
import {
  type LoraConstraints,
  activeLora,
  loraCompatibility,
  loraDefaultStrength,
  loraFamilyId,
  loraName,
  loraRejection,
  loraStrengthIssue,
  loraStrengthRange,
  loraTriggerWords,
} from "../../../../shared/profiles";
import { api, post } from "../../api";
import { likeColour } from "../../theme";
import type { GenerationInput, Profile, Rating } from "../../types";
import { ChipPopup, PopupHeading } from "../../ui/ChipPopup";
import { compareNames } from "../../ui/DataTable";
import { EmptyState } from "../../ui/EmptyState";
import { icons } from "../../ui/icons";
import { LoadingState } from "../../ui/LoadingState";
import { OrderedItems } from "../../ui/OrderedItems";
import { plural } from "../../ui/plural";
import { FilterChoices } from "../../ui/SectionToolbar";
import { SortMenu, nameSortLabels } from "../../ui/SortMenu";
import { usePhone } from "../../ui/usePhone";
import { useRemembered } from "../auth/useRemembered";
import { keepRatesQuery } from "../dream/queries";
import { chipProps } from "./chip";
import { useDraft, useGeneration } from "./GenerationProvider";
import { type LoraLibrary, loraLibraryQuery } from "./loraLibrary";
import { modelFamilyLabel } from "./modelFamily";
import { isProfile, loraFitsProfile, loraUnavailableReason, profileForLoras } from "./payload";
import {
  ChipContent,
  PickerGrid,
  PickerHeader,
  PickerTile,
  SavedName,
  StackCount,
  useNaming,
  usePickerChoices,
} from "./Picker";
import { usePresets } from "./PresetPicker";
import type { Preset } from "./presets";
import { StrengthControl } from "./StrengthControl";

import classes from "./LoraPicker.module.css";
interface LoraInfo {
  title?: string;
  unavailableReason?: string;
  sourceUrl?: string;
  families?: string[];
  type?: string;
  description?: string;
  role?: string;
  hidden?: boolean;
  triggers?: string[];
  strengthRange?: { min: number; max: number; step: number; default?: number };
  recommendedStrength?: number;
  compatibility?: LoraConstraints;
  rank?: number;
}

const loraRankWarning = (rank?: number, limit?: number) =>
  rank && limit && rank > limit ? `Rank ${rank} may reduce to ${limit}` : "";

type Lora = GenerationInput["loras"][number];
export const loraInfoQuery = queryOptions({
  queryKey: ["lora-info"],
  queryFn: () => api<{ loras: Record<string, LoraInfo> }>("/api/loras/info"),
});
/** By file name, the newest own image made with each LoRA and how many own images used it. */
const loraPreviewsQuery = queryOptions({
  queryKey: ["lora-previews"],
  queryFn: () =>
    api<{ previews: Record<string, string>; uses: Record<string, number> }>("/api/loras/previews"),
});
const typeNames: Record<string, string> = {
  slider: "Slider",
  style: "Style",
  character: "Character",
  concept: "Concept",
};
/** Whether a LoRA lists the family, however the profile spells it. */
const fitsFamily = (families: string[], family: string) =>
  families.some((value) => loraFamilyId(value) === loraFamilyId(family));
export const compatibleLoras = (profile: Profile | undefined, metadata: Record<string, LoraInfo>) =>
  (profile?.options?.loras ?? []).filter((file) => loraFitsProfile(file, profile, metadata[file]));
const ratingOrder = (rating?: Rating) => (rating === "liked" ? 0 : rating === "disliked" ? 2 : 1);
const usageSortLabels = {
  used: "Most Used",
  "least-used": "Least Used",
};
const loraSortGroups = [
  usageSortLabels,
  { rating: ratingSortLabels.liked, disliked: ratingSortLabels.disliked },
  nameSortLabels,
];
type LoraSort = keyof typeof usageSortLabels | "rating" | "disliked" | keyof typeof nameSortLabels;

export function useLoraPicker() {
  const [opened, setOpened] = useState(false);
  // The family the list shows; null shows the profile's.
  const [family, setFamily] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [loraSort, setLoraSort] = useRemembered<LoraSort>("lora-sort", "rating");
  // The preset the stack was loaded from or saved as, and its name field's state.
  const [presetId, setPresetId] = useState<string>();
  const naming = useNaming();
  return useMemo(
    () => ({
      opened,
      setOpened,
      family,
      setFamily,
      query,
      setQuery,
      loraSort,
      setLoraSort,
      presetId,
      setPresetId,
      naming,
    }),
    [opened, family, query, loraSort, setLoraSort, presetId, naming],
  );
}
export type LoraPickerState = ReturnType<typeof useLoraPicker>;
interface LoraPickerProps {
  value?: GenerationInput;
  onChange?: (input: GenerationInput) => void;
  picker: LoraPickerState;
}
export interface LoraSuggestions {
  disabled?: boolean;
  loading: boolean;
  feedback?: { message: string; error?: boolean };
  onClick: () => void;
}

export function LoraPicker({
  value,
  onChange,
  picker,
  suggestions,
}: LoraPickerProps & { suggestions?: LoraSuggestions }) {
  const { input, update, title, compatible } = useLoraDraft({ value, onChange });
  const phone = usePhone();
  const [adding, setAdding] = usePickerChoices(phone && picker.opened, !input.loras.length);
  const clear = { onClear: () => update([]), clearDisabled: !input.loras.length };
  // The picker's data loads with the chip, so its first frame is final.
  useQuery(loraLibraryQuery);
  const previews = useQuery(loraPreviewsQuery);
  const incompatible = input.loras.filter((lora) => !compatible.includes(lora.name));
  const chipLabel = incompatible.length ? `LoRAs · ${incompatible.length} Unavailable` : "LoRAs";
  // Warms the preview images on intent, so the grid paints them on open.
  const warm = () => {
    for (const url of Object.values(previews.data?.previews || {}).slice(0, 40))
      new window.Image().src = url;
  };
  const trigger = (
    <Button
      {...chipProps}
      aria-label="Choose LoRAs"
      aria-description={
        incompatible.length
          ? `Unavailable on this model: ${incompatible.map((lora) => title(lora.name)).join(", ")}`
          : undefined
      }
      aria-expanded={picker.opened}
      rightSection={<ChevronDown size={14} />}
      onPointerEnter={warm}
      onFocus={warm}
      onClick={() => picker.setOpened(!picker.opened)}
    >
      <ChipContent
        label={chipLabel}
        icon={icons.loras}
        items={input.loras.map((lora) => ({
          key: lora.name,
          label: title(lora.name),
          src: previews.data?.previews[lora.name],
          off: lora.enabled === false || !compatible.includes(lora.name),
        }))}
      />
    </Button>
  );
  const suggest = suggestions && (
    <ActionIcon
      variant="subtle"
      color="gray"
      aria-label="Suggest LoRAs"
      disabled={suggestions.disabled}
      loading={suggestions.loading}
      onClick={suggestions.onClick}
    >
      <icons.assistant size={18} />
    </ActionIcon>
  );
  const choices = (
    <LoraChoices value={value} onChange={onChange} picker={picker} suggest={suggest} />
  );
  const stack = <LoraStack value={value} onChange={onChange} picker={picker} />;
  const feedback = suggestions && (suggestions.loading || suggestions.feedback) && (
    <Text
      role={suggestions.feedback?.error ? "alert" : "status"}
      size="sm"
      c={suggestions.feedback?.error ? "red" : "dimmed"}
      mb={phone ? "xs" : undefined}
    >
      {suggestions.loading ? "Finding LoRAs…" : suggestions.feedback?.message}
    </Text>
  );
  if (phone)
    return (
      <ChipPopup
        title="LoRAs"
        opened={picker.opened}
        onOpenedChange={picker.setOpened}
        trap={!adding}
        target={trigger}
        name={<StackPreset value={value} onChange={onChange} picker={picker} />}
        {...clear}
        leading={
          <ChipPopup
            title="Add LoRAs"
            opened={picker.opened && adding}
            onOpenedChange={setAdding}
            target={
              <Button
                variant="default"
                aria-label="Add LoRAs"
                aria-expanded={picker.opened && adding}
                onClick={() => setAdding(true)}
              >
                Add
              </Button>
            }
          >
            {feedback}
            {choices}
          </ChipPopup>
        }
      >
        {!adding && feedback}
        {stack}
      </ChipPopup>
    );
  return (
    <ChipPopup
      title="LoRAs"
      wide
      opened={picker.opened}
      onOpenedChange={picker.setOpened}
      target={trigger}
      aside={stack}
      {...clear}
    >
      {feedback}
      {choices}
    </ChipPopup>
  );
}

function useRating() {
  const cache = useQueryClient();
  return useMutation({
    // Ratings are set, not toggled, and run in order, so the last tap wins.
    scope: { id: "lora-library" },
    mutationFn: ({ name, rating }: { name: string; rating: Rating | null }) =>
      post<{ library: LoraLibrary }>("/api/loras/library/ops", {
        ops: [{ op: "rating", name, rating }],
      }),
    onMutate: ({ name, rating }) =>
      cache.setQueryData(loraLibraryQuery.queryKey, (old) => {
        if (!old) return old;
        const { [name]: _, ...ratings } = old.library.ratings || {};
        return {
          ...old,
          library: { ...old.library, ratings: rating ? { ...ratings, [name]: rating } : ratings },
        };
      }),
    onSuccess: ({ library }) =>
      cache.setQueryData(loraLibraryQuery.queryKey, { found: true, library }),
    onError: () => cache.invalidateQueries({ queryKey: loraLibraryQuery.queryKey }),
  });
}
/** A LoRA's Like and Dislike for the account; tapping the pressed one clears it. */
export function LoraRatings({ file, title }: { file: string; title: string }) {
  const library = useQuery(loraLibraryQuery);
  const rate = useRating();
  const current = library.data?.library.ratings?.[file];
  return (
    <Group gap={4} wrap="nowrap">
      {(
        [
          ["liked", "Like", icons.like, likeColour],
          ["disliked", "Dislike", icons.dislike, "red"],
        ] as const
      ).map(([rating, label, Icon, color]) => (
        <Tooltip key={rating} label={`${label} ${title}`}>
          <ActionIcon
            variant="subtle"
            color="gray"
            aria-label={`${label} ${title}`}
            aria-pressed={current === rating}
            onClick={() => rate.mutate({ name: file, rating: current === rating ? null : rating })}
          >
            <Icon
              size={16}
              color={current === rating ? `var(--mantine-color-${color}-filled)` : "currentColor"}
            />
          </ActionIcon>
        </Tooltip>
      ))}
    </Group>
  );
}

/** The draft, profile and catalogue the LoRA choices and stack share. */
function useLoraDraft({ value, onChange }: Omit<LoraPickerProps, "picker">) {
  const context = useGeneration();
  const draft = useDraft();
  const input = value || draft.input;
  const profile = profileForLoras(
    value
      ? context.profiles.find((profile) => isProfile(profile, value.profileId))
      : context.profile,
    input.profileBackend,
    Boolean(input.referenceAssets?.length || input.referenceDetails?.length),
  );
  const update = (loras: Lora[]) =>
    onChange ? onChange({ ...input, loras }) : context.update({ loras });
  const info = useQuery(loraInfoQuery);
  const metadata = info.data?.loras || {};
  const title = (file: string) => loraName(file, metadata[file]);
  return {
    input,
    profile,
    update,
    info,
    metadata,
    title,
    compatible: compatibleLoras(profile, metadata),
  };
}

/** The LoRAs to choose from, with search and family filters. */
function LoraChoices({
  value,
  onChange,
  picker,
  suggest,
}: LoraPickerProps & { suggest?: ReactNode }) {
  const { input, profile, update, info, metadata, title, compatible } = useLoraDraft({
    value,
    onChange,
  });
  const library = useQuery(loraLibraryQuery);
  const previews = useQuery(loraPreviewsQuery);
  const keepRates = useQuery(keepRatesQuery);
  const typeOf = (file: string) => metadata[file]?.type || "";
  const familiesOf = (file: string) => metadata[file]?.families || [];
  const rankLimit = profile?.loraBase?.maxRank;
  // A LoRA the Library hides isn't offered; a stack that has one keeps it.
  const available = (profile?.options?.loras || []).filter(
    (file) =>
      !metadata[file]?.hidden &&
      !["acceleration", "supporting"].includes(metadata[file]?.role || ""),
  );
  const ratings = library.data?.library.ratings || {};
  const uses = previews.data?.uses || {};
  const families = [...new Set(available.flatMap(familiesOf).map(loraFamilyId))].sort((a, b) =>
    compareNames(modelFamilyLabel(a), modelFamilyLabel(b)),
  );
  // Without a family to leave out, the filter would not narrow the list.
  const narrowing = families.some((value) =>
    available.some((file) => !fitsFamily(familiesOf(file), value)),
  );
  // The profile's family until another is chosen; All Families when no LoRA lists it.
  const ownFamily = loraFamilyId(profile?.family || "");
  const family =
    picker.family === "all" || (picker.family && families.includes(picker.family))
      ? picker.family
      : families.includes(ownFamily)
        ? ownFamily
        : "all";
  const terms = picker.query.trim().toLowerCase();
  const shown = available
    .filter(
      (file) =>
        (family === "all" || fitsFamily(familiesOf(file), family)) &&
        (!terms ||
          [title(file), file, ...(metadata[file]?.triggers || [])]
            .join(" ")
            .toLowerCase()
            .includes(terms)),
    )
    .sort((a, b) => {
      const byName = compareNames(title(a), title(b));
      const usage = (uses[b] ?? 0) - (uses[a] ?? 0);
      const rating = ratingOrder(ratings[a]) - ratingOrder(ratings[b]);
      switch (picker.loraSort) {
        case "used":
          return usage || byName;
        case "least-used":
          return -usage || byName;
        case "rating":
          return rating || byName;
        case "disliked":
          return -rating || byName;
        case "name-desc":
          return -byName;
        default:
          return byName;
      }
    });
  const selected = new Set(input.loras.map((lora) => lora.name));
  const toggle = (file: string) =>
    update(
      selected.has(file)
        ? input.loras.filter((lora) => lora.name !== file)
        : [
            ...input.loras,
            {
              name: file,
              strength: loraDefaultStrength(metadata[file]),
              enabled: true,
              triggers: true,
            },
          ],
    );
  const empty = terms || family !== "all" ? "No matches." : "No LoRAs.";
  // Loading and empty states take the scroll pane's place, centred in its space.
  const state = info.isPending ? (
    <LoadingState fill label="Loading LoRAs" />
  ) : info.error ? (
    <Alert color="red">{info.error.message}</Alert>
  ) : (
    !shown.length && <EmptyState fill>{empty}</EmptyState>
  );
  const choices = shown.length > 0 && (
    // A list on every breakpoint, so names, families and types scan down one column; clicking a
    // row adds or removes its LoRA, and Like and Dislike beside it rate without toggling it.
    <PickerGrid label="LoRA Choices" rows>
      {shown.map((file) => {
        const rejection = loraRejection(metadata[file], profile);
        const reason =
          loraUnavailableReason(profile, metadata[file]) ||
          (rejection === "unknown"
            ? "Unknown family: set it in Library › LoRAs"
            : rejection === "other"
              ? "Doesn't fit this model"
              : "");
        return (
          <PickerTile
            key={file}
            label={title(file)}
            title={title(file)}
            detail={
              reason ||
              [
                loraRankWarning(metadata[file]?.rank, rankLimit),
                familiesOf(file)
                  .map((key) => modelFamilyLabel(key))
                  .join(", "),
                typeNames[typeOf(file)] || typeOf(file),
                loraCompatibility(metadata[file], profile) === "unknown" ? "Unverified" : "",
                keptLabel(keepRates.data?.loras[file]),
              ]
                .filter(Boolean)
                .join(" · ") ||
              undefined
            }
            image={previews.data?.previews[file]}
            placeholder={icons.loras}
            disabled={!compatible.includes(file) && !selected.has(file)}
            selected={selected.has(file)}
            row
            onToggle={() => toggle(file)}
            action={<LoraRatings file={file} title={title(file)} />}
          />
        );
      })}
    </PickerGrid>
  );
  const header = (
    <PickerHeader
      label="LoRAs"
      query={picker.query}
      onQueryChange={picker.setQuery}
      filters={
        narrowing ? (
          <FilterChoices
            label="Family"
            data={families.map((value) => ({ value, label: modelFamilyLabel(value) }))}
            value={family === "all" ? null : family}
            onChange={(value) => picker.setFamily(value ?? "all")}
          />
        ) : undefined
      }
      filterCount={Number(family !== "all")}
      onClearFilters={() => picker.setFamily("all")}
      actions={
        <>
          {suggest}
          <SortMenu
            label="Sort LoRAs"
            groups={loraSortGroups}
            value={picker.loraSort}
            onChange={picker.setLoraSort}
          />
        </>
      }
    />
  );
  return (
    <div className={classes.choices}>
      {header}
      {rankLimit && (
        <Text size="xs" c="dimmed">
          Radiance may approximate adapters above rank {rankLimit}.
        </Text>
      )}
      {state ? (
        <Stack flex={1} mih={0}>
          {state}
        </Stack>
      ) : (
        <ScrollArea flex={1}>{choices}</ScrollArea>
      )}
    </div>
  );
}

/** A LoRA as the server stores it, so a draft and a saved preset compare equal. */
const storedLora = (lora: Lora) => ({
  name: lora.name,
  enabled: lora.enabled !== false,
  strength: Number(lora.strength),
  triggers: Array.isArray(lora.triggers) ? lora.triggers : lora.triggers !== false,
});
const sameLoras = (a: Lora[], b: Lora[]) =>
  JSON.stringify(a.map(storedLora)) === JSON.stringify(b.map(storedLora));

/**
 * The draft with the presets holding LoRAs for its family: `current` is the preset whose LoRAs it
 * matches, else the one it last loaded or saved, which it now differs from (`edited`).
 */
function useStackDraft({ value, onChange, picker }: LoraPickerProps) {
  const context = useGeneration();
  const draft = useLoraDraft({ value, onChange });
  const presets = usePresets();
  const family = draft.profile?.family || "";
  const familyOf = (preset: Preset) =>
    preset.family ??
    context.profiles.find((profile) => isProfile(profile, preset.input.profileId))?.family;
  const records = presets.records
    .filter((preset) => preset.input.loras?.length && familyOf(preset) === family)
    .map((preset) => ({ ...preset, detail: plural(preset.input.loras.length, "LoRA") }));
  const loras = draft.input.loras;
  const loaded = records.find((preset) => preset.id === picker.presetId);
  const matched = !loras.length
    ? undefined
    : loaded && sameLoras(loaded.input.loras, loras)
      ? loaded
      : records.find((preset) => sameLoras(preset.input.loras, loras));
  const current = matched || (loras.length ? loaded : undefined);
  return { ...draft, presets, records, family, current, edited: !!current && !matched };
}

/**
 * The stack's preset, in its heading or the phone sheet's header: its name, the presets with LoRAs
 * for this family, and their edits.
 */
function StackPreset(props: LoraPickerProps) {
  const { picker } = props;
  const { input, update, presets, records, family, current, edited } = useStackDraft(props);
  const load = (preset: Preset) => {
    picker.setPresetId(preset.id);
    update(preset.input.loras.map((lora) => ({ ...lora })));
  };
  if (!input.loras.length && !records.length) return null;
  return (
    <SavedName
      noun="Preset"
      naming={picker.naming}
      records={records}
      current={current}
      edited={edited}
      canSave={input.loras.length > 0 && presets.isSuccess}
      // Only LoRAs no preset holds are lost by loading another, so only those ask first.
      replaces={(preset) =>
        input.loras.length && (!current || edited)
          ? `Replace the current LoRAs with “${preset.title}”?`
          : undefined
      }
      onLoad={load}
      onSave={(title) =>
        presets
          .save({
            title,
            input: { loras: input.loras } as GenerationInput,
            parts: ["loras"],
            family,
          })
          .then((preset) => picker.setPresetId(preset.id))
      }
      onUpdate={(preset) => presets.update(preset, { ...preset.input, loras: input.loras })}
      onRename={presets.rename}
      onDelete={presets.remove}
    />
  );
}

/**
 * The chosen LoRAs in order. Desktop heads its column Stack, with the preset; the phone sheet is
 * the stack itself, so its header carries the preset instead.
 */
function LoraStack(props: LoraPickerProps) {
  const phone = usePhone();
  const { input, profile, update, metadata, title, compatible } = useStackDraft(props);
  const rankLimit = profile?.loraBase?.maxRank;
  const enabledCount = input.loras.filter(
    (lora) => activeLora(lora) && compatible.includes(lora.name),
  ).length;
  return (
    <>
      {!phone && (
        <PopupHeading
          title="Stack"
          detail={<StackCount active={enabledCount} capacity={profile?.maxLoras} noun="LoRAs" />}
          name={<StackPreset {...props} />}
        />
      )}
      {/* With nothing chosen, the empty state centres in the pane. */}
      {!input.loras.length ? (
        <EmptyState fill>Choose LoRAs or a preset.</EmptyState>
      ) : (
        <ScrollArea className={classes.stack}>
          <Stack gap="xs">
            {rankLimit && enabledCount > 1 && (
              <Text size="xs" c="dimmed">
                Radiance may reduce combined adapters to rank {rankLimit}.
              </Text>
            )}
            {!!profile?.maxLoras && enabledCount > profile.maxLoras && (
              <Text size="xs" c="yellow">
                This model takes up to {profile.maxLoras} enabled LoRAs. Disable or remove the
                extras.
              </Text>
            )}
            <OrderedItems
              kind="loras"
              items={input.loras}
              identity={(lora) => lora.name}
              label={(lora) => title(lora.name)}
              onChange={update}
            >
              {(lora) => (
                <StackEntry
                  lora={lora}
                  title={title(lora.name)}
                  info={metadata[lora.name]}
                  compatible={compatible.includes(lora.name)}
                  rankLimit={rankLimit}
                  unavailable={loraUnavailableReason(profile, metadata[lora.name])}
                  onChange={(patch) =>
                    update(
                      input.loras.map((item) =>
                        item.name === lora.name ? { ...item, ...patch } : item,
                      ),
                    )
                  }
                  onRemove={() => update(input.loras.filter((item) => item.name !== lora.name))}
                />
              )}
            </OrderedItems>
          </Stack>
        </ScrollArea>
      )}
    </>
  );
}

function StackEntry({
  lora,
  title,
  info,
  compatible,
  rankLimit,
  unavailable,
  onChange,
  onRemove,
}: {
  lora: Lora;
  title: string;
  info?: LoraInfo;
  compatible: boolean;
  rankLimit?: number;
  unavailable?: string;
  onChange: (patch: Partial<Lora>) => void;
  onRemove: () => void;
}) {
  const range = info?.strengthRange;
  const { min, max, step } = loraStrengthRange(info);
  const enabled = compatible && lora.enabled !== false;
  const active = compatible && activeLora(lora);
  const strengthIssue = active && loraStrengthIssue(info, lora.strength, title);
  const rankWarning = active && loraRankWarning(info?.rank, rankLimit);
  // The trigger words switched on lead the prompt when the run is sent (backend/lora/prompts.js).
  const triggers = info?.triggers || [];
  const chosenTriggers = loraTriggerWords(lora, info);
  const automaticTriggers = loraTriggerWords({ ...lora, triggers: true }, info);
  return (
    <Stack gap={4} className={classes.entry} data-disabled={!enabled || undefined}>
      <Group gap="xs" wrap="nowrap">
        <Group gap={4} wrap="nowrap" className={classes.heading}>
          <Switch
            classNames={{
              root: classes.enable,
              body: classes.enable,
              labelWrapper: classes.enable,
            }}
            label={
              <Text size="sm" fw={500} truncate>
                {title}
              </Text>
            }
            aria-label={`Enable ${title}`}
            checked={enabled}
            disabled={!compatible}
            onChange={(event) => onChange({ enabled: event.currentTarget.checked })}
          />
          {info?.sourceUrl && (
            <Tooltip label="View Source">
              <ActionIcon
                component="a"
                href={info.sourceUrl}
                target="_blank"
                rel="noopener noreferrer"
                size="sm"
                variant="subtle"
                color="gray"
                aria-label={`View Source for ${title}`}
              >
                <icons.external size={14} />
              </ActionIcon>
            </Tooltip>
          )}
        </Group>
        <Tooltip label="Remove">
          <ActionIcon
            variant="subtle"
            color="gray"
            aria-label={`Remove ${title}`}
            onClick={onRemove}
          >
            <icons.clear size={16} />
          </ActionIcon>
        </Tooltip>
      </Group>
      {!compatible && (
        <Text size="xs" c="dimmed">
          {unavailable || "Unavailable on this model."}
        </Text>
      )}
      {rankWarning && (
        <Text size="xs" c="yellow">
          {rankWarning}.
        </Text>
      )}
      <Stack gap={4} className={classes.details}>
        <StrengthControl
          label={`${title} Strength`}
          value={lora.strength}
          min={min}
          max={max}
          step={step}
          mark={loraDefaultStrength(info)}
          disabled={!compatible}
          onChange={(strength) => onChange({ strength })}
        />
        {strengthIssue && (
          <Text size="xs" c="red">
            {strengthIssue}
          </Text>
        )}
        {!!triggers.length && (
          <Chip.Group
            multiple
            value={chosenTriggers}
            onChange={(words) => {
              if (!active) return;
              const next = triggers.filter((word) => words.includes(word));
              const automatic =
                next.length === automaticTriggers.length &&
                next.every((word) => automaticTriggers.includes(word));
              onChange({
                triggers: automatic ? true : next.length ? next : false,
              });
            }}
          >
            <Scroller controlSize={28} edgeGradientColor="transparent">
              <Group gap={6} wrap="nowrap" role="group" aria-label={`${title} Trigger Words`}>
                <Text size="xs" c="dimmed" style={{ whiteSpace: "nowrap" }}>
                  Trigger Words
                </Text>
                {triggers.map((word) => (
                  <Chip key={word} value={word} size="xs" variant="light" disabled={!active}>
                    {word}
                  </Chip>
                ))}
              </Group>
            </Scroller>
          </Chip.Group>
        )}
        {/* The suggested range leads the description's line. */}
        {(range || info?.description) && (
          <Text size="xs" c="dimmed" lineClamp={2}>
            {range && (
              <Text span inherit fw={500}>
                Suggested {range.min} to {range.max}
                {range.default !== undefined && `, default ${range.default}`}
              </Text>
            )}
            {range && info?.description && " · "}
            {info?.description}
          </Text>
        )}
      </Stack>
    </Stack>
  );
}
