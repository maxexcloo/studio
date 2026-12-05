// Settings › Dream: the account's own Dream choices, its mix of sources and its daily allocation
// of images and videos within the administrator's limits. Loads when the page first opens.
import { useDreamState } from "@/data/dream";
import { type DreamPersonal, useDreamSettings, useResetLimit } from "@/data/dreamSettings";
import { Empty } from "@/ui/Empty";
import { FormView } from "@/ui/Form";
import { Loading } from "@/ui/Loading";
import type { Field, FormSection, Option } from "@/ui/types";

type Choice = keyof Pick<
  DreamPersonal,
  "comparisonSize" | "exploration" | "imageSeries" | "videoRemasters"
>;
const options = (pairs: [string, string][]): Option[] =>
  pairs.map(([value, label]) => ({ label, value }));

export default function DreamSettings() {
  const state = useDreamState();
  const { allocate, save } = useDreamSettings();
  const reset = useResetLimit();
  if (state.isPending) return <Loading />;
  if (state.isError)
    return (
      <Empty
        action={{ key: "retry", onPress: () => void state.refetch(), title: "Retry" }}
        failed
        title="Dream settings could not load."
      />
    );
  const { allocation, limits, locked, settings } = state.data;
  const set = (change: Partial<DreamPersonal>) => save.mutate(change);
  const toggle = (id: keyof DreamPersonal, label: string, description: string): Field => ({
    description,
    disabled: id === "enabled" && locked?.includes("enabled"),
    id,
    kind: "toggle",
    label,
    onChange: (on) => set({ [id]: on }),
    value: settings[id] as boolean,
  });
  const choice = (id: Choice, label: string, choices: Option[], segmented = false): Field => ({
    id,
    kind: "choice",
    label,
    onChange: (value) => set({ [id]: value }),
    options: choices,
    style: segmented ? "segmented" : "menu",
    value: settings[id],
  });
  const mix = (id: "mixComparisons" | "mixExisting" | "mixNew", label: string): Field => ({
    format: (value) => `${value}%`,
    id,
    kind: "number",
    label,
    max: 100,
    min: 0,
    onChange: (value) => set({ [id]: value }),
    step: 5,
    style: "stepper",
    value: settings[id],
  });
  const daily = (kind: "image" | "video"): Field[] => {
    const quota = state.data[kind];
    const key = kind === "image" ? "imageLimit" : "videoLimit";
    const resettable = quota.limit > 0 && quota.used >= quota.limit;
    return [
      {
        id: `${kind}-daily`,
        kind: "number",
        label: kind === "image" ? "Daily Images" : "Daily Videos",
        max: limits[key],
        min: 0,
        onChange: (value) => allocate.mutate({ ...allocation, [key]: value }),
        step: 1,
        style: "stepper",
        value: allocation[key] ?? limits[key],
      },
      resettable && !(quota.hard && quota.admitted >= quota.ceiling)
        ? {
            action: { key: "reset", onPress: () => reset.mutate(kind), title: "Reset Limit" },
            description: `${quota.used} of ${quota.limit} used today.`,
            id: `${kind}-used`,
            kind: "button",
            label: "Used Today",
          }
        : {
            id: `${kind}-used`,
            kind: "value",
            label: "Used Today",
            value: `${quota.used} of ${quota.limit}`,
          },
    ];
  };

  const sections: FormSection[] = [
    {
      fields: [
        toggle("enabled", "Dream", "Make new media while Studio is idle."),
        toggle("images", "Make Images", "Generate still images while Studio is idle."),
        toggle("videos", "Make Videos", "Animate images you keep or like."),
        limits.unseenLimit > 0
          ? {
              id: "pauseAfterUnseen",
              kind: "number",
              label: "Pause After Unseen",
              max: limits.unseenLimit,
              min: 1,
              onChange: (value) => set({ pauseAfterUnseen: value }),
              step: 1,
              style: "stepper",
              value: Math.min(settings.pauseAfterUnseen || limits.unseenLimit, limits.unseenLimit),
            }
          : { id: "pauseAfterUnseen", kind: "value", label: "Pause After Unseen", value: "Never" },
      ],
      footer: locked?.includes("enabled")
        ? "An administrator sets whether Dream is on."
        : undefined,
      id: "general",
      title: "General",
    },
    {
      fields: [
        mix("mixNew", "New Ideas"),
        mix("mixComparisons", "Comparisons"),
        mix("mixExisting", "Existing Work"),
        choice(
          "comparisonSize",
          "Comparison Size",
          options([
            ["auto", "Auto"],
            ["two", "Two Sides"],
            ["preferThree", "Prefer Three"],
          ]),
        ),
        choice(
          "exploration",
          "Exploration",
          options([
            ["adaptive", "Adaptive"],
            ["familiar", "Familiar"],
            ["adventurous", "Adventurous"],
          ]),
        ),
        choice(
          "imageSeries",
          "Image Series",
          options([
            ["off", "Off"],
            ["occasional", "Occasional"],
            ["moreOften", "More Often"],
          ]),
        ),
        choice(
          "videoRemasters",
          "Video Remasters",
          options([
            ["never", "Never"],
            ["whenEligible", "When Eligible"],
          ]),
        ),
      ],
      footer:
        "New Ideas, Comparisons and Existing Work share 100%. Set all three to 0 to stop Dream from starting new work.",
      id: "mix",
      title: "Mix",
    },
    {
      fields: daily("image"),
      id: "images",
      title: "Images",
    },
    {
      fields: daily("video"),
      id: "videos",
      title: "Videos",
    },
  ];
  return <FormView sections={sections} />;
}
