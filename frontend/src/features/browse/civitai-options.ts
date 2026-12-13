export const MODEL_SORTS = ["Highest Rated", "Most Downloaded", "Newest"];
export const MEDIA_SORTS = ["Most Reactions", "Most Comments", "Newest"];
export const PERIODS: Record<string, string> = {
  "All Time": "AllTime",
  "This Year": "Year",
  "This Month": "Month",
  "This Week": "Week",
  Today: "Day",
};
export const KINDS: Record<string, string | undefined> = {
  "All Types": undefined,
  Checkpoints: "model",
  LoRAs: "lora",
  LoCons: "locon",
  VAEs: "vae",
};
export const ALL = "All Bases";
