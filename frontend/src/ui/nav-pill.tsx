import type { JSX } from "@solidjs/web";

/** A tab in a top-bar pill: as wide as it is tall, so the selected one is a circle. */
export const NAV_TAB = "size-9.5 pointer-coarse:size-11 pointer-coarse:max-[359px]:size-9";
/** Narrower on small phones when six tabs sit between the mark and the buttons. */
export const NAV_TAB_CROWDED =
  "size-9.5 pointer-coarse:size-11 pointer-coarse:max-[499px]:size-10 pointer-coarse:max-[359px]:size-9";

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
    <nav aria-label={props.label} data-host="segments" class="justify-self-center">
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
