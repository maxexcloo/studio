// Compare from the composer: one run that changes along one axis, which the Compare plugin turns
// into variants sharing a seed (so only the axis differs) and groups as one comparison. Without the
// plugin, other models still run the same prompt side by side as separate jobs.
import type { StudioRequest } from "studio-web/types";

import type { Profile } from "@/data/models";
import {
  type Axis,
  type Compose,
  jobBody,
  profileFor,
  setAxis,
  toggleCompare,
  valueOf,
} from "@/state/compose";
import type { Field } from "@/ui/types";

import { edgeOf, sizeLabel, sizeOf } from "./size";

type Comparison = StudioRequest<"POST /api/plugins/compare/comparisons">;

const AXES: { label: string; value: Axis }[] = [
  { label: "Model", value: "model" },
  { label: "Seed", value: "seed" },
  { label: "Size", value: "size" },
  { label: "LoRA Strength", value: "strength" },
  { label: "Prompt", value: "prompt" },
];
const SIZES = ["1:1", "2:3", "3:2", "16:9"];
const STRENGTHS = [0.4, 0.7, 1, 1.3];

/** Each line of the prompt is one variant on the Prompt axis. */
const lines = (prompt: string) =>
  prompt
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

function values(state: Compose, profile: Profile): (number | string)[] {
  switch (state.axis) {
    case "model":
      return [profile.id, ...state.compare];
    case "prompt":
      return lines(state.prompt);
    case "seed":
      return Array.from({ length: 4 }, () => Math.floor(Math.random() * 2 ** 31));
    case "size": {
      const edge = edgeOf(valueOf(state, profile, "size"));
      return SIZES.map((aspect) => sizeOf(aspect, edge));
    }
    case "strength":
      return STRENGTHS;
    default:
      return [];
  }
}

/** The Compare plugin's request for the composer's run, when it varies along an axis. */
export function comparison(state: Compose, profiles: Profile[]): Comparison | undefined {
  const profile = profileFor(state, profiles);
  if (!profile || !state.axis) return undefined;
  const chosen = values(state, profile);
  const lora = state.settings.loras?.[0]?.name;
  if (chosen.length < 2 || (state.axis === "strength" && !lora)) return undefined;
  const { kind, model, request } = jobBody(state, profile);
  const { prompt: _prompt, ...settings } = request;
  return {
    prompt: state.axis === "prompt" ? String(chosen[0]) : state.prompt,
    vary: {
      axis: state.axis,
      base: { kind, model, settings },
      values: chosen,
      ...(state.axis === "strength" && lora ? { lora } : {}),
    },
  };
}

const NOTES: Record<Axis, (state: Compose, profile: Profile) => string> = {
  model: () => "Runs the same prompt and seed on each model you pick.",
  prompt: () => "Each line of the prompt becomes one variant, all with one seed.",
  seed: () => "Four runs with different seeds and everything else the same.",
  size: (state, profile) =>
    `Runs at ${SIZES.map((aspect) => sizeLabel(sizeOf(aspect, edgeOf(valueOf(state, profile, "size"))))).join(", ")}.`,
  strength: (state) =>
    state.settings.loras?.length
      ? `Runs the first LoRA at strength ${STRENGTHS.join(", ")}.`
      : "Choose a LoRA first.",
};

/** The Compare section: what varies, then the models to compare on the Model axis. */
export function compareFields(
  state: Compose,
  profile: Profile,
  profiles: Profile[],
  plugin: boolean,
) {
  const axes = plugin ? AXES : AXES.filter((axis) => axis.value === "model");
  const fields: Field[] = [
    {
      id: "axis",
      kind: "choice",
      label: "Compare By",
      onChange: (value) => setAxis(value === "off" ? null : (value as Axis)),
      options: [{ label: "Off", value: "off" }, ...axes],
      style: "menu",
      value: state.axis ?? "off",
    },
  ];
  if (state.axis === "model")
    fields.push(
      ...profiles
        .filter((each) => each.kind === profile.kind && each.id !== profile.id)
        .map((other): Field => ({
          id: `compare-${other.id}`,
          kind: "toggle",
          label: other.name,
          onChange: () => toggleCompare(other.id),
          value: state.compare.includes(other.id),
        })),
    );
  return { fields, footer: state.axis ? NOTES[state.axis](state, profile) : undefined };
}
