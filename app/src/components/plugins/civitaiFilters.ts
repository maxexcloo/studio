// Civitai's browse filters as chips: what to show, sort, period, type, base model and, for accounts
// that may see mature work, rating. Each chip is one choice with a check on the current value.
import type { CivitaiFilters, CivitaiShow } from "@/data/civitai";
import type { MenuProps } from "@/ui/types";

type Choice = [value: string, title: string];

const SORTS: Record<CivitaiShow, Choice[]> = {
  media: [
    ["Most Reactions", "Most Reactions"],
    ["Most Comments", "Most Comments"],
    ["Newest", "Newest"],
  ],
  models: [
    ["Highest Rated", "Highest Rated"],
    ["Most Downloaded", "Most Downloaded"],
    ["Newest", "Newest"],
  ],
  saved: [],
};

const PERIODS: Choice[] = [
  ["AllTime", "All Time"],
  ["Year", "This Year"],
  ["Month", "This Month"],
  ["Week", "This Week"],
  ["Day", "Today"],
];

const KINDS: Record<CivitaiShow, Choice[]> = {
  media: [
    ["", "Images & Videos"],
    ["image", "Images"],
    ["video", "Videos"],
  ],
  models: [
    ["", "All Types"],
    ["model", "Checkpoints"],
    ["lora", "LoRAs"],
    ["locon", "LoCons"],
    ["vae", "VAEs"],
  ],
  saved: [],
};

/** Civitai's levels add up: PG 1, PG-13 2, R 4, X 8, XXX 16. */
const RATINGS: [number, string][] = [
  [0, "All Ratings"],
  [3, "Safe"],
  [7, "Up to R"],
  [15, "Up to X"],
];

/** The first sort of a view, for switching between models and media. */
export const firstSort = (show: CivitaiShow) => SORTS[show][0]?.[0] ?? "";

function chip<T extends number | string>(
  label: string,
  choices: [T, string][],
  value: T,
  pick: (value: T) => void,
): MenuProps {
  const chosen = choices.find(([each]) => each === value);
  return {
    actions: choices.map(([each, title]) => ({
      key: String(each),
      onPress: () => pick(each),
      selected: each === value,
      title,
    })),
    label: chosen?.[1] ?? label,
    picker: true,
    variant: "chip",
  };
}

export function civitaiChips(
  filters: CivitaiFilters,
  change: (next: Partial<CivitaiFilters>) => void,
  bases: string[],
  mature: boolean,
): MenuProps[] {
  const { show } = filters;
  if (show === "saved") return [];
  return [
    chip("Sort", SORTS[show], filters.sort, (sort) => change({ sort })),
    chip("Period", PERIODS, filters.period, (period) => change({ period })),
    chip("Type", KINDS[show], filters.kind, (kind) => change({ kind })),
    chip(
      "Base Model",
      [["", "Any Base Model"], ...bases.map((base): Choice => [base, base])],
      filters.base,
      (base) => change({ base }),
    ),
    ...(mature ? [chip("Rating", RATINGS, filters.rating, (rating) => change({ rating }))] : []),
  ];
}
