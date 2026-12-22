// A picker's search field drives its list from the keyboard: typing highlights the first match,
// the arrows move the highlight and Enter picks it. Its options carry `data-option`.
type Within = { currentTarget: HTMLElement; target: EventTarget | null };

/** A picker's options, in order. */
export const options = (within: HTMLElement) => [
  ...within.querySelectorAll<HTMLElement>("[data-option]:not(:disabled)"),
];

/** Highlights one option, as the arrows do. */
export function highlight(list: HTMLElement[], at: number) {
  list.forEach((o, i) => o.toggleAttribute("data-highlighted", i === at));
  list[at]?.scrollIntoView({ block: "nearest" });
}

/** Spread on the element that holds a picker's search field and its options. */
export const pickerKeys = {
  onInput: (e: Within) => {
    const within = e.currentTarget;
    requestAnimationFrame(() => highlight(options(within), 0));
  },
  onKeyDown: (e: Within & KeyboardEvent) => {
    if (!(e.target instanceof HTMLInputElement)) return;
    const list = options(e.currentTarget);
    const at = list.findIndex((o) => o.hasAttribute("data-highlighted"));
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const by = e.key === "ArrowDown" ? 1 : -1;
      highlight(
        list,
        at < 0 ? (by > 0 ? 0 : list.length - 1) : (at + by + list.length) % list.length,
      );
    } else if (e.key === "Enter" && list.length) {
      e.preventDefault();
      list[Math.max(at, 0)]!.click();
    }
  },
};
