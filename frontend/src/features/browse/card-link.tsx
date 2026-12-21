import type { JSX } from "@solidjs/web";

/**
 * A card's link to its page on Civitai or Reddit, pressed as a gallery tile is: a click opens it
 * here, or while selecting (or with Shift, Cmd or Ctrl) selects it, and a middle click opens the
 * page in a new tab. `stretch` reaches over the whole card, so its title and details press as its
 * picture does; what sits above it (`z-2`) keeps its own press.
 */
export function CardLink(props: {
  href: string;
  label?: string;
  selecting: boolean;
  selected?: boolean;
  stretch?: boolean;
  class?: string;
  onPress: (e: MouseEvent) => void;
  children?: JSX.Element;
}) {
  return (
    <a
      data-card
      href={props.href}
      target="_blank"
      rel="noreferrer"
      draggable={false}
      role={props.selecting ? "button" : undefined}
      aria-label={props.label}
      aria-pressed={props.selecting ? (props.selected ? "true" : "false") : undefined}
      onClick={(e: MouseEvent) => {
        e.preventDefault();
        props.onPress(e);
      }}
      onKeyDown={(e: KeyboardEvent) => {
        if (e.key !== " ") return;
        e.preventDefault();
        (e.currentTarget as HTMLElement).click();
      }}
      class={[
        "block cursor-pointer no-callout outline-none select-none",
        { "after:absolute after:inset-0 after:z-1": props.stretch },
        props.class,
      ]}
    >
      {props.children}
    </a>
  );
}
