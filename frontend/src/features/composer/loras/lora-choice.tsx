import { Layers } from "lucide";
import { Show } from "solid-js";

import { thumbUrl } from "../../../api/media";
import type { Lora } from "../../../queries/library/library";
import { Icon } from "../../../ui/marks/icon";
import { Choice } from "../../../ui/pickers/picker-chip";
import { LoraRating } from "./lora-rating";

/** The newest picture made with a LoRA, or its icon. */
const Thumb = (props: { lora: Lora }) => (
  <span class="relative grid size-10 shrink-0 place-items-center overflow-hidden rounded-md bg-default text-muted">
    <Icon of={Layers} />
    <Show when={props.lora.latest}>
      {(id) => (
        <img
          src={thumbUrl({ id: id() })}
          alt=""
          loading="lazy"
          decoding="async"
          onError={(e) => (e.currentTarget.hidden = true)}
          class="absolute inset-0 size-full object-cover"
        />
      )}
    </Show>
  </span>
);

/** One LoRA in a picker: its picture, name and a line about it, then its rating. */
export function LoraChoice(props: {
  lora: Lora;
  title: string;
  detail: string;
  on: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <li class={["flex items-center gap-1 rounded-md", { "bg-default/60": props.on }]}>
      <Choice
        on={props.on}
        disabled={props.disabled}
        onClick={() => props.onClick()}
        lead={<Thumb lora={props.lora} />}
      >
        <span class="block truncate">{props.title}</span>
        <Show when={props.detail}>
          <span title={props.detail} class="block truncate text-xs text-muted">
            {props.detail}
          </span>
        </Show>
      </Choice>
      <LoraRating name={props.lora.name} />
    </li>
  );
}
