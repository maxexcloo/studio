import { Dynamic, type JSX } from "@solidjs/web";
import type { IconNode } from "lucide";
import { For } from "solid-js";

/** A Lucide icon from the framework-free `lucide` package (lucide-solid supports Solid 1 only). */
export function Icon(props: { of: IconNode; class?: JSX.ClassValue }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      class={["icon", props.class]}
    >
      <For each={props.of}>{([tag, attrs]) => <Dynamic component={tag} {...attrs} />}</For>
    </svg>
  );
}

/** Like and Dislike's icons everywhere (stored as star and hide). */
export { ThumbsDown as DISLIKE, ThumbsUp as LIKE } from "lucide";
