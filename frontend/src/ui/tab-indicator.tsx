import { createEffect } from "solid-js";

/**
 * The pill behind the selected option, sliding to it as the choice changes. It comes first in the
 * list, whose options follow in `values` order. Its first place, and any that a resize gives it,
 * it takes at once.
 */
export function TabIndicator(props: { value: string; values: string[] }) {
  let el!: HTMLSpanElement,
    index = -1,
    at = "";
  const place = (slide: boolean) => {
    const tab = el.parentElement?.children[index + 1] as HTMLElement;
    const width = index < 0 ? 0 : tab.offsetWidth,
      left = tab.offsetLeft;
    const next = width ? `${left} ${width}` : "";
    if (next === at) return;
    el.style.transition = slide && at && next ? "" : "none";
    at = next;
    el.style.width = `${width}px`;
    el.style.transform = `translateX(${left}px)`;
  };
  createEffect(
    () => props.values.indexOf(props.value),
    (i) => {
      const moved = i !== index;
      index = i;
      place(moved);
    },
  );
  createEffect(
    () => props.values.join("\n"),
    () => {
      const watch = new ResizeObserver(() => place(false));
      for (const child of el.parentElement!.children) if (child !== el) watch.observe(child);
      return () => watch.disconnect();
    },
  );
  return <span ref={el} class="tabs__indicator" />;
}
