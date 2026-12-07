import { Divider, type FloatingPosition, Paper, type PaperProps, Tooltip } from "@mantine/core";
import {
  type ComponentProps,
  Fragment,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { ActionControl, BarTooltip } from "./ActionControl";
import { type Action, type ActionGroups, shown } from "./actions";
import { usePhone } from "./usePhone";

import classes from "./ActionBar.module.css";

let lastFit = { key: "", room: 0, dropped: 0 };

/**
 * The action bar shared by the viewer and gallery selection: icon controls in divided groups; the
 * `labelled` ones show their names. Controls that overflow scroll sideways, or with `fit` stay on
 * one row by showing the last labelled ones as icons alone, then drawing their ▾ closer, and only
 * past that wrap onto another
 * row a whole group at a time, spaced apart rather than divided so no divider ends a row. Menus
 * open above it unless `menuPosition` says otherwise.
 */
export function ActionBarGroups({
  groups,
  labelled = [],
  menuPosition = "top",
  fit = false,
  stacked = false,
  scroll = false,
  equal = false,
}: {
  groups: ActionGroups;
  labelled?: string[];
  menuPosition?: FloatingPosition;
  fit?: boolean;
  /** Groups phone controls compactly, stacking any retained names. */
  stacked?: boolean;
  /** Keep controls at their touch width in a bar that scrolls as a whole. */
  scroll?: boolean;
  /** Give every named choice the same share of the row. */
  equal?: boolean;
}) {
  const phone = usePhone();
  const row = useRef<HTMLDivElement>(null);
  const actions = shown(groups).flat();
  const latest = useRef(new Map<string, Action>());
  latest.current = new Map(actions.map((action) => [action.id, action]));
  const named = actions.filter((action) => (!phone || equal) && labelled.includes(action.id));
  // Removing a label can shrink the bar. Try the full labels again when the room grows.
  const key = `${phone}:${named.map((action) => action.id).join()}:${actions.map((action) => `${action.id}:${action.label}`).join()}`;
  // A bar remounted with the same actions (the viewer's next item) starts from the last fit, rather
  // than laying out once per dropped name again.
  const [fitted, setFitted] = useState(() =>
    lastFit.key === key ? lastFit : { key, room: 0, dropped: 0 },
  );
  const dropped = fitted.key === key ? fitted.dropped : 0;
  const tight = fit && dropped >= named.length;
  const wrap = fit && dropped > named.length;
  const names = new Set(
    named.slice(0, Math.max(0, named.length - dropped)).map((action) => action.id),
  );
  useLayoutEffect(() => {
    if (!fit) return;
    const bar = row.current!;
    const room = bar.parentElement!.clientWidth;
    if (fitted.key !== key || fitted.room < room) setFitted({ key, room, dropped: 0 });
    else if (!wrap && bar.scrollWidth > bar.clientWidth)
      setFitted({ key, room, dropped: dropped + 1 });
    else if (fitted.room !== room) setFitted({ key, room, dropped });
    else lastFit = fitted;
  }, [fit, key, fitted, wrap, dropped, stacked, equal, scroll, menuPosition]);
  useEffect(() => {
    if (!fit) return;
    // Its first report is the size the layout effect has already fitted.
    let first = true;
    const observer = new ResizeObserver(() => {
      if (!first) setFitted((last) => ({ ...last }));
      first = false;
    });
    observer.observe(row.current!.parentElement!);
    // Names measured before the font loaded fit again with it.
    if (document.fonts.status !== "loaded")
      void document.fonts.ready.then(() => setFitted((last) => ({ ...last, room: 0 })));
    return () => observer.disconnect();
  }, [fit]);
  const setTipRef = useRef<SetTip>(() => {});
  const tooltip = useMemo(
    () => ({
      show: (target: HTMLElement, label: ReactNode) =>
        setTipRef.current({ target, label, opened: true }),
      hide: (target: HTMLElement) =>
        setTipRef.current((tip) => (tip?.target === target ? { ...tip, opened: false } : tip)),
    }),
    [],
  );
  return (
    <div
      ref={row}
      className={classes.actions}
      data-fit={fit || undefined}
      data-tight={tight || undefined}
      data-wrap={wrap || undefined}
      data-stacked={stacked || undefined}
      data-scroll-row={scroll || undefined}
      data-equal={equal || undefined}
    >
      <BarTooltip value={tooltip}>
        {shown(groups).map((group, index) => {
          const controls = group.map((action) => (
            <ActionControl
              key={action.id}
              action={action}
              latest={latest}
              labelled={names.has(action.id)}
              stacked={stacked}
              menuPosition={menuPosition}
            />
          ));
          return wrap ? (
            <div key={group[0].id} className={classes.group}>
              {controls}
            </div>
          ) : (
            <Fragment key={group[0].id}>
              {index > 0 && <Divider orientation="vertical" className={classes.divider} />}
              {controls}
            </Fragment>
          );
        })}
      </BarTooltip>
      <BarTip setTipRef={setTipRef} />
    </div>
  );
}

type Tip = { target: HTMLElement; label: ReactNode; opened: boolean } | undefined;
type SetTip = (tip: Tip | ((tip: Tip) => Tip)) => void;

/** The bar's one tooltip, held apart so showing it renders nothing else. */
function BarTip({ setTipRef }: { setTipRef: { current: SetTip } }) {
  const [tip, set] = useState<Tip>();
  useLayoutEffect(() => {
    setTipRef.current = set;
  }, [setTipRef]);
  return tip ? (
    <Tooltip target={tip.target} opened={tip.opened} label={tip.label} hideDetached />
  ) : null;
}

type BarProps = ComponentProps<"div"> & { "aria-label": string };

export function ActionBarRow({ className, ...props }: BarProps) {
  return <div role="group" className={`${classes.row} ${className ?? ""}`} {...props} />;
}

export function ActionBarSurface({
  className,
  dock,
  ...props
}: PaperProps & BarProps & { dock?: boolean }) {
  return (
    <Paper
      role="group"
      withBorder
      radius="xl"
      shadow="lg"
      data-dock={dock || undefined}
      className={`${classes.bar} ${className ?? ""}`}
      {...props}
    />
  );
}
