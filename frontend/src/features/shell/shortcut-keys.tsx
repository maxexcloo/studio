import { For } from "solid-js";

const mac = navigator.platform.startsWith("Mac");
const NAMES: Record<string, string> = {
  Alt: mac ? "⌥" : "Alt",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
  ArrowUp: "↑",
  Escape: "Esc",
  Mod: mac ? "⌘" : "Ctrl",
};
/** A key combination as its caps read, such as Ctrl+Enter. */
export const keyName = (key: string) =>
  key
    .split("+")
    .map((part) => NAMES[part] ?? (part.length === 1 ? part.toUpperCase() : part))
    .join("+");

/** One key cap per alternative of a registered shortcut's keys. */
export const Keys = (props: { keys: string }) => (
  <span class="flex gap-1">
    <For
      each={props.keys
        .replace("1 or 2 or 3 or 4 or 5 or 6 or 7 or 8 or 9", "1 – 9")
        .split(/(?<=\S) or /)}
    >
      {(k) => (
        <kbd class="inline-flex h-6 items-center rounded-lg bg-default px-2 text-sm font-medium whitespace-nowrap text-muted">
          {k === " " ? "Space" : keyName(k)}
        </kbd>
      )}
    </For>
  </span>
);
