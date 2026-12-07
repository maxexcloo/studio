import { ActionIcon, Alert, Group, ScrollArea, Stack, Tooltip } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { dreamQueries, keepRateMinimum } from "studio-web";

import { compareNames } from "../../../ui/compareNames";
import { EmptyState } from "../../../ui/EmptyState";
import { FilterChoices } from "../../../ui/FilterChoices";
import { icons } from "../../../ui/icons";
import { LoadingState } from "../../../ui/LoadingState";
import { nameSortLabels, SortMenu } from "../../../ui/SortMenu";
import { usePlugin } from "../../auth/AccountGate";
import { PickerHeader } from "../Picker";
import { PickerGrid } from "../PickerGrid";
import { PickerTile } from "../PickerTile";
import { setDraft, useDraft } from "./draft";
import { fitsFamily, newLora, useRateLora } from "./loraActions";
import { type LoraInfo, useLoraUsage } from "./loraData";
import { modelName, useFamilyLabel } from "./models";
import { mediaThumb } from "./referenceMedia";

import classes from "./Loras.module.css";

export type LoraSort = "disliked" | "least-used" | "name-asc" | "name-desc" | "rating" | "used";
const sortGroups = [
  { used: "Most Used", "least-used": "Least Used" },
  { disliked: "Disliked First", rating: "Liked First" },
  nameSortLabels,
];

/** The picker's browsing, kept by the chip while mounted; the family null shows the model's. */
export type LoraBrowsing = { query: string; family: string | null; sort: LoraSort };

export const loraTitle = (name: string, info: LoraInfo | undefined) =>
  info?.name || modelName(name);

/** A LoRA's Like and Dislike; tapping the pressed one clears it. */
function LoraRatings({ name, title, rating }: { name: string; title: string; rating?: string }) {
  const rate = useRateLora();
  return (
    <Group gap={4} wrap="nowrap">
      {(
        [
          ["like", "Like", icons.like, "var(--mantine-primary-color-filled)"],
          ["dislike", "Dislike", icons.dislike, "var(--mantine-color-red-filled)"],
        ] as const
      ).map(([value, label, Icon, color]) => (
        <Tooltip key={value} label={`${label} ${title}`}>
          <ActionIcon
            variant="subtle"
            color="gray"
            aria-label={`${label} ${title}`}
            aria-pressed={rating === value}
            onClick={() => rate.mutate({ name, rating: rating === value ? null : value })}
          >
            <Icon size={16} color={rating === value ? color : "currentColor"} />
          </ActionIcon>
        </Tooltip>
      ))}
    </Group>
  );
}

/** "Kept 63%" by LoRA, from recent Dream verdicts that back it enough to mean something. */
function useKeptLabels() {
  const rates = useQuery({ ...dreamQueries.keepRates(), enabled: usePlugin("dream") }).data;
  return new Map(
    (rates?.loras ?? []).flatMap((rate) =>
      rate.decided >= keepRateMinimum
        ? [[rate.name, `Kept ${Math.round((100 * rate.kept) / rate.decided)}%`] as const]
        : [],
    ),
  );
}

/**
 * The LoRAs the model offers to choose from, searched by name, file and trigger words and
 * filtered by family, the model's own by default. Clicking a row adds or removes it.
 */
export function LoraChoices({
  model,
  family: modelFamily,
  offered,
  catalogue,
  ratings,
  pending,
  error,
  browsing,
  onBrowse,
}: {
  model?: string;
  family?: string;
  offered: { id: string; family?: string }[];
  catalogue: Map<string, LoraInfo>;
  ratings: Map<string, string>;
  pending: boolean;
  error: Error | null;
  browsing: LoraBrowsing;
  onBrowse: (patch: Partial<LoraBrowsing>) => void;
}) {
  const familyLabel = useFamilyLabel();
  const kept = useKeptLabels();
  const usage = useLoraUsage();
  const uses = (id: string) => usage.get(id)?.uses ?? 0;
  const loras = useDraft((draft) => draft.loras);
  const chosen = new Set(loras.map((lora) => lora.name));
  const familyOf = (id: string) =>
    offered.find((each) => each.id === id)?.family ?? catalogue.get(id)?.family;
  // A LoRA the Library hides, or a speed LoRA, isn't offered.
  const available = offered
    .filter(({ id }) => !catalogue.get(id)?.hidden && !catalogue.get(id)?.speed)
    .map(({ id }) => id);
  const families = [...new Set(available.flatMap((id) => familyOf(id) ?? []))].sort((a, b) =>
    compareNames(familyLabel(a), familyLabel(b)),
  );
  // Without a family to leave out, the filter would not narrow the list.
  const narrowing = families.some((value) =>
    available.some((id) => !fitsFamily(familyOf(id), value)),
  );
  const own = modelFamily && families.find((value) => fitsFamily(value, modelFamily));
  const fallback = own ?? "all";
  const family =
    browsing.family === "all" || (browsing.family && families.includes(browsing.family))
      ? browsing.family
      : fallback;
  const terms = browsing.query.trim().toLowerCase();
  const title = (id: string) => loraTitle(id, catalogue.get(id));
  const rank = (id: string) => (ratings.get(id) === "like" ? 0 : ratings.get(id) ? 2 : 1);
  const shown = available
    .filter(
      (id) =>
        (family === "all" || fitsFamily(familyOf(id), family)) &&
        (!terms ||
          [title(id), id, ...(catalogue.get(id)?.triggers ?? [])]
            .join(" ")
            .toLowerCase()
            .includes(terms)),
    )
    .sort((a, b) => {
      const byName = compareNames(title(a), title(b));
      switch (browsing.sort) {
        case "used":
          return uses(b) - uses(a) || byName;
        case "least-used":
          return uses(a) - uses(b) || byName;
        case "rating":
          return rank(a) - rank(b) || byName;
        case "disliked":
          return rank(b) - rank(a) || byName;
        case "name-desc":
          return -byName;
        default:
          return byName;
      }
    });
  const toggle = (id: string) =>
    setDraft((draft) => ({
      ...draft,
      loras: chosen.has(id)
        ? draft.loras.filter((lora) => lora.name !== id)
        : [...draft.loras, newLora(id, catalogue.get(id))],
    }));
  const state = pending ? (
    <LoadingState fill label="Loading LoRAs" />
  ) : error ? (
    <Alert color="red">{error.message}</Alert>
  ) : (
    !shown.length && (
      <EmptyState fill>{terms || family !== "all" ? "No matches." : "No LoRAs."}</EmptyState>
    )
  );
  return (
    <div className={classes.choices}>
      <PickerHeader
        label="LoRAs"
        query={browsing.query}
        onQueryChange={(query) => onBrowse({ query })}
        filters={
          narrowing ? (
            <FilterChoices
              label="Family"
              data={families.map((value) => ({ label: familyLabel(value), value }))}
              value={family === "all" ? null : family}
              onChange={(value) => onBrowse({ family: value ?? "all" })}
            />
          ) : undefined
        }
        filterCount={Number(family !== fallback)}
        onClearFilters={() => onBrowse({ family: null })}
        actions={
          <SortMenu
            label="Sort LoRAs"
            groups={sortGroups}
            value={browsing.sort}
            onChange={(sort) => onBrowse({ sort })}
          />
        }
      />
      {state || !model ? (
        <Stack flex={1} mih={0}>
          {state}
        </Stack>
      ) : (
        <ScrollArea flex={1}>
          <PickerGrid label="LoRA Choices" rows>
            {shown.map((id) => {
              const info = catalogue.get(id);
              const lora = familyOf(id);
              return (
                <PickerTile
                  key={id}
                  label={title(id)}
                  title={title(id)}
                  detail={
                    [
                      ...(!lora && modelFamily
                        ? ["Unknown family: set it in Library › LoRAs"]
                        : [
                            lora && familyLabel(lora),
                            info && !info.triggers.length ? "" : info?.triggers.join(", "),
                          ]),
                      kept.get(id),
                    ]
                      .filter(Boolean)
                      .join(" · ") || undefined
                  }
                  image={usage.has(id) ? mediaThumb(usage.get(id)!.latest) : undefined}
                  placeholder={icons.loras}
                  selected={chosen.has(id)}
                  row
                  onToggle={() => toggle(id)}
                  action={<LoraRatings name={id} title={title(id)} rating={ratings.get(id)} />}
                />
              );
            })}
          </PickerGrid>
        </ScrollArea>
      )}
    </div>
  );
}
