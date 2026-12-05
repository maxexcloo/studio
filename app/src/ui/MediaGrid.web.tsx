// Legacy's gallery grid: day headers, square tiles 8 px apart (4 px on phones), five columns on
// desktop, three below 1200 px and two on phones.
import { Fragment, useEffect, useEffectEvent, useRef, useState } from "react";
import { useWindowDimensions } from "react-native";

import type { Density, MediaGridProps } from "./types";
import { usePhone } from "./useWide";

/** The grid's columns, which the toolbar's density control changes. */
export function useDensity(): Density {
  const { width } = useWindowDimensions();
  const { fallback, max, min } = usePhone()
    ? { fallback: 2, max: 4, min: 1 }
    : { fallback: width < 1200 ? 3 : 5, max: 8, min: 2 };
  const [chosen, setChosen] = useState<number>();
  return { max, min, onChange: setChosen, value: Math.min(max, Math.max(min, chosen ?? fallback)) };
}

/**
 * Calls `reached` when the end comes within a screen of view. Observing again whenever the item
 * count changes asks once more if a new page still leaves the end in view.
 */
function useEnd(count: number, reached?: () => void) {
  const end = useRef<HTMLDivElement>(null);
  const onReach = useEffectEvent(() => reached?.());
  useEffect(() => {
    const target = end.current;
    if (!target) return;
    const observer = new IntersectionObserver(([entry]) => entry?.isIntersecting && onReach(), {
      rootMargin: "100% 0px",
    });
    observer.observe(target);
    return () => observer.disconnect();
  }, [count]);
  return end;
}

export function MediaGrid<T>({
  columns,
  empty,
  header,
  keyOf,
  onEndReached,
  renderItem,
  sections,
}: MediaGridProps<T>) {
  const end = useEnd(
    sections.reduce((total, section) => total + section.items.length, 0),
    onEndReached,
  );
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      {header}
      {sections.length === 0 ? (
        empty
      ) : (
        <div className="mx-auto max-w-[1600px] px-3 pb-24 sm:px-5">
          {sections.map((section) => (
            <Fragment key={section.key}>
              <h2 className="flex h-12 items-end pb-2 text-base font-semibold">{section.title}</h2>
              <div
                className="grid gap-1 sm:gap-2"
                style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
              >
                {section.items.map((item) => (
                  <div key={keyOf(item)} className="relative aspect-square">
                    {renderItem(item)}
                  </div>
                ))}
              </div>
            </Fragment>
          ))}
        </div>
      )}
      <div ref={end} />
    </div>
  );
}
