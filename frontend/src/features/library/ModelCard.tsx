import { Text } from "@mantine/core";
import type { JSONValue } from "studio-web/types";

import { plural } from "../../ui/plural";
import { SettingGroup, SettingRow } from "../../ui/SettingRows";
import { modelState, object } from "../generation/composer/models";

const made: Record<string, string> = { chat: "Text", image: "Images", video: "Videos" };
const number = (value: JSONValue | undefined) => (typeof value === "number" ? value : undefined);

/** What a model makes, from its card's capabilities. */
export function cardKind(card: Record<string, JSONValue> | undefined) {
  const can = object(card?.capabilities);
  return can.video_generation
    ? "video"
    : can.image_generation
      ? "image"
      : can.chat
        ? "chat"
        : undefined;
}

/** A card's facts as label and value, leaving out what it doesn't state. */
function facts(card: Record<string, JSONValue>): [string, string][] {
  const can = object(card.capabilities);
  const kind = cardKind(card);
  const rows: [string, string | undefined][] = [
    ["Makes", made[kind ?? ""]],
    ["State", modelState(card.state)[0]],
  ];
  if (kind === "image") {
    const fixed = number(can.image_fixed_steps);
    const steps = fixed || number(can.image_default_steps);
    const guidance = number(can.image_default_guidance);
    const refs = number(can.image_max_ref_images);
    rows.push(
      ["Edits", can.image_edit ? (refs ? `Up to ${plural(refs, "picture")}` : "Yes") : "No"],
      ["Steps", steps ? `${steps}${fixed ? " (fixed)" : ""}` : undefined],
      ["Guidance", guidance !== undefined ? String(guidance) : "None"],
      [
        "Negative Prompt",
        typeof can.image_negative_prompt === "boolean"
          ? can.image_negative_prompt
            ? "Yes"
            : "No"
          : undefined,
      ],
      ["Transparent Background", can.image_transparent ? "Yes" : undefined],
    );
  }
  if (kind === "video") {
    const [min, max] = [number(can.video_min_frames), number(can.video_max_frames)];
    const fps = (number(can.video_fps_num) ?? 0) / (number(can.video_fps_den) || 1);
    rows.push(
      [
        "Length",
        min && max && fps
          ? `${(min / fps).toFixed(1)}–${(max / fps).toFixed(1)} s at ${Math.round(fps)} fps`
          : undefined,
      ],
      [
        "Starts From a Picture",
        typeof can.video_image_cond === "boolean"
          ? can.video_image_cond
            ? "Yes"
            : "No"
          : undefined,
      ],
    );
  }
  if (kind === "chat")
    rows.push(
      ["Reads Images", can.image ? "Yes" : "No"],
      [
        "Context",
        number(card.max_model_len)
          ? `${number(card.max_model_len)!.toLocaleString()} tokens`
          : undefined,
      ],
    );
  return rows.filter((row): row is [string, string] => row[1] !== undefined);
}

/** Radiance's card for a model, read-only above the fields Studio keeps. */
export function ModelCard({ card }: { card: Record<string, JSONValue> }) {
  return (
    <SettingGroup title="Radiance">
      {facts(card).map(([label, value]) => (
        <SettingRow key={label} label={label}>
          <Text size="sm">{value}</Text>
        </SettingRow>
      ))}
    </SettingGroup>
  );
}
