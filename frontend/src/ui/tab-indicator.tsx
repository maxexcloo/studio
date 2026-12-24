import { createEffect } from "solid-js";

/**
 * The pill behind the selected option, sliding to it as the choice changes. It comes first in the
 * list, whose options follow in `values` order. Its first place, and any that a resize gives it,
 * it takes at once.
 */
export function TabIndicator(props: { value: string; values: string[] }) {
  let el!: HTMLSpanElement,
    index = -1,
    at = "",
    // Each option's place, measured as a resize observer reports it: a choice never reads layout,
    // which would lay out at once the page it shows.
    boxes: { left: number; width: number }[] = [];
  const place = (slide: boolean) => {
    const box = index < 0 ? { left: 0, width: 0 } : boxes[index];
    if (!box) return;
    const next = box.width ? `${box.left} ${box.width}` : "";
    if (next === at) return;
    el.style.transition = slide && at && next ? "" : "none";
    at = next;
    el.style.width = `${box.width}px`;
    el.style.transform = `translateX(${box.left}px)`;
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
      const tabs = [...el.parentElement!.children].filter((child) => child !== el) as HTMLElement[];
      const watch = new ResizeObserver(() => {
        boxes = tabs.map((tab) => ({ left: tab.offsetLeft, width: tab.offsetWidth }));
        place(false);
      });
      for (const tab of tabs) watch.observe(tab);
      return () => watch.disconnect();
    },
  );
  return <span ref={el} class="tabs__indicator" />;
}
