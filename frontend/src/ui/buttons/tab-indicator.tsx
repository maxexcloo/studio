import type { JSX } from "@solidjs/web";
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

/** A tab in a top-bar pill: as wide as it is tall, so the selected one is a circle. */
export const NAV_TAB = "size-9.5 pointer-coarse:size-11 pointer-coarse:max-[359px]:size-9";
/** Narrower on small phones when five tabs sit between the mark and the buttons. */
export const NAV_TAB_CROWDED =
  "size-9.5 pointer-coarse:size-11 pointer-coarse:max-[389px]:size-10 pointer-coarse:max-[359px]:size-9";

/** The top bar's centred tab pill with its sliding circular indicator. */
export function NavPill(props: {
  label: string;
  index: number;
  crowded?: boolean;
  indicatorRef?: (el: HTMLElement) => void;
  children: JSX.Element;
}) {
  const size = () => (props.crowded ? NAV_TAB_CROWDED : NAV_TAB);
  return (
    <nav aria-label={props.label} class="justify-self-center">
      <div class="tabs__list-container [--nest-inset:3px] [--nest-radius:9999px]">
        <div class="tabs__list" data-orientation="horizontal">
          <span
            ref={(el) => props.indicatorRef?.(el)}
            class={`tabs__indicator top-(--nest-inset) start-(--nest-inset) transition-transform duration-(--duration-settle) ease-(--ease-spring) ${size()}`}
            style={{ transform: `translateX(${props.index * 100}%)` }}
          />
          {props.children}
        </div>
      </div>
    </nav>
  );
}
