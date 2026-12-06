import { Image, Tooltip } from "@mantine/core";
import {
  type CSSProperties,
  type ReactNode,
  type Ref,
  createContext,
  useMemo,
  useState,
} from "react";

import classes from "./Picker.module.css";

interface Floating {
  target: HTMLElement;
  /** The picture to show larger beside a tile, rather than the Preview button's name. */
  peek?: { src: string; alt: string; aspect?: string };
}

/** A grid's one tooltip or picture beside a tile, so a tile carries no popup of its own. */
export const FloatingContext = createContext({
  show: (_floating: Floating) => {},
  hide: (_target: HTMLElement) => {},
});

/** Tiles in a responsive grid, or roomy rows on phones where each tile has text. */
export function PickerGrid({
  label,
  rows = false,
  ref,
  style,
  children,
}: {
  label: string;
  rows?: boolean;
  ref?: Ref<HTMLDivElement>;
  style?: CSSProperties;
  children: ReactNode;
}) {
  const [floating, setFloating] = useState<Floating & { opened: boolean }>();
  const float = useMemo(
    () => ({
      show: (next: Floating) => setFloating({ ...next, opened: true }),
      hide: (target: HTMLElement) =>
        setFloating((last) => (last?.target === target ? { ...last, opened: false } : last)),
    }),
    [],
  );
  const peek = floating?.peek;
  return (
    <div
      ref={ref}
      className={classes.grid}
      data-rows={rows || undefined}
      role="list"
      aria-label={label}
      style={style}
    >
      <FloatingContext value={float}>{children}</FloatingContext>
      {floating && (
        <Tooltip
          target={floating.target}
          opened={floating.opened}
          label={
            peek ? (
              <Image
                src={peek.src}
                alt={peek.alt}
                radius="sm"
                style={{ aspectRatio: peek.aspect }}
              />
            ) : (
              "Preview"
            )
          }
          {...(peek && {
            position: "right",
            w: 320,
            p: 4,
            className: classes.peek,
            "data-peek": true,
          })}
        />
      )}
    </div>
  );
}
