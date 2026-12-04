import {
  type CSSProperties,
  type PointerEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

import { useKey } from "@/gesture/hooks";

import { actionProps } from "./actions";
import { IconButton } from "./Button";
import { Icon } from "./Icon";
import { Menu, type MenuAction } from "./Menu";
import { useScheme } from "./scheme";

import styles from "./RadialMenu.module.css";

const HOLD_MS = 380;
const SLOP = 8;
const RADIUS = 92;
const DEAD_ZONE = 28;

type Open = { pointer: boolean; x: number; y: number };

type RadialMenuProps = {
  /** Up to six actions, clockwise from the top; destructive ones are placed last, apart. */
  actions: MenuAction[];
  children: ReactNode;
  label: string;
  onAction: (id: string) => void;
};

/**
 * A long-press radial menu: hold, slide to an action and release. Releasing near the centre
 * keeps it open for a tap. Right-click and the context-menu key open it too; Escape closes.
 * Every action is labelled just outside the ring; the one under the finger is also named in
 * the centre. Keyboard and assistive tech get
 * the same actions as a standard menu through a More button that shows when focused.
 */
export function RadialMenu({ actions: given, children, label, onAction }: RadialMenuProps) {
  const actions = given.toSorted(
    (a, b) => Number(Boolean(a.destructive)) - Number(Boolean(b.destructive)),
  );
  const scheme = useScheme();
  const trigger = useRef<HTMLDivElement>(null);
  const press = useRef({ timer: 0, x: 0, y: 0 });
  const [open, setOpen] = useState<Open>();
  const [hover, setHover] = useState<number>();

  const place = (x: number, y: number) => {
    const margin = RADIUS + 32;
    return {
      x: Math.min(Math.max(x, margin), innerWidth - margin),
      y: Math.min(Math.max(y, margin), innerHeight - margin),
    };
  };
  const close = () => {
    setOpen(undefined);
    setHover(undefined);
  };
  const choose = (index: number | undefined) => {
    const action = index === undefined ? undefined : actions[index];
    close();
    if (action) onAction(action.id);
  };
  const aim = (x: number, y: number) => {
    if (!open) return undefined;
    const dx = x - open.x;
    const dy = y - open.y;
    if (Math.hypot(dx, dy) < DEAD_ZONE) return undefined;
    const turn = (Math.atan2(dx, -dy) / (2 * Math.PI) + 1) % 1;
    return Math.round(turn * actions.length) % actions.length;
  };

  // While open from a touch, the finger aims instead of scrolling the page.
  useEffect(() => {
    const element = trigger.current;
    if (!element || !open?.pointer) return;
    const block = (event: TouchEvent) => event.preventDefault();
    element.addEventListener("touchmove", block, { passive: false });
    return () => element.removeEventListener("touchmove", block);
  }, [open]);
  useKey("Escape", close, Boolean(open));

  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0) return;
    press.current = { timer: 0, x: event.clientX, y: event.clientY };
    press.current.timer = window.setTimeout(() => {
      trigger.current?.setPointerCapture(event.pointerId);
      setOpen({ pointer: true, ...place(press.current.x, press.current.y) });
    }, HOLD_MS);
  };
  const onPointerMove = (event: PointerEvent) => {
    if (!open) {
      if (Math.hypot(event.clientX - press.current.x, event.clientY - press.current.y) > SLOP) {
        clearTimeout(press.current.timer);
      }
      return;
    }
    if (open.pointer) setHover(aim(event.clientX, event.clientY));
  };
  const onPointerUp = (event: PointerEvent) => {
    clearTimeout(press.current.timer);
    if (!open?.pointer) return;
    const target = aim(event.clientX, event.clientY);
    if (target === undefined) setOpen({ ...open, pointer: false });
    else choose(target);
  };

  return (
    <>
      <div
        aria-haspopup="menu"
        aria-label={label}
        className={styles.trigger}
        onContextMenu={(event) => {
          event.preventDefault();
          setOpen({ pointer: false, ...place(event.clientX, event.clientY) });
        }}
        onKeyDown={(event) => {
          if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
          event.preventDefault();
          const box = event.currentTarget.getBoundingClientRect();
          setOpen({ pointer: false, ...place(box.left + box.width / 2, box.top + box.height / 2) });
        }}
        onPointerCancel={() => clearTimeout(press.current.timer)}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        ref={trigger}
        role="group"
      >
        {children}
        <span className={styles.access}>
          <Menu actions={actions} onAction={onAction}>
            <IconButton {...actionProps("more")} tone="media" />
          </Menu>
        </span>
      </div>
      {open &&
        createPortal(
          <div className={styles.layer} data-scheme={scheme} onClick={close}>
            <div
              aria-label={label}
              className={styles.ring}
              role="menu"
              style={{ "--x": `${open.x}px`, "--y": `${open.y}px` } as CSSProperties}
            >
              {hover !== undefined && (
                <span aria-hidden="true" className={styles.caption}>
                  {actions[hover]?.label}
                </span>
              )}
              {actions.map((action, index) => {
                const angle = (index / actions.length) * 2 * Math.PI;
                return (
                  <button
                    aria-label={action.label}
                    autoFocus={index === 0 && !open.pointer}
                    className={styles.item}
                    data-destructive={action.destructive || undefined}
                    data-hover={hover === index || undefined}
                    key={action.id}
                    onBlur={() => setHover(undefined)}
                    onClick={(event) => {
                      event.stopPropagation();
                      choose(index);
                    }}
                    onFocus={() => setHover(index)}
                    onPointerEnter={() => setHover(index)}
                    role="menuitem"
                    style={
                      {
                        "--dx": Math.sin(angle) * RADIUS,
                        "--dy": -Math.cos(angle) * RADIUS,
                      } as CSSProperties
                    }
                    type="button"
                  >
                    {action.icon && <Icon name={action.icon} />}
                    <span aria-hidden="true" className={styles.label}>
                      {action.label}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
