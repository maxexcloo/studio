import type { IconNode } from "lucide";
import {
  createEffect,
  createRoot,
  createUniqueId,
  flush,
  getOwner,
  onCleanup,
  runWithOwner,
} from "solid-js";

import type { HostRow } from "../lib/host";
import { iconIn, tell } from "../lib/host-bars";
import type { MenuItem } from "./menu";
import { redLast } from "./menu-items";

/** Each icon's SF Symbol, loaded only inside the app. */
let symbolFor: ((icon: IconNode) => string | undefined) | undefined;
export const loadSymbols = () =>
  import("../lib/host-symbols").then((m) => void (symbolFor = m.symbolFor));

export const symbolIn = (el: unknown) => {
  const icon = el instanceof Element ? iconIn(el) : undefined;
  return icon && symbolFor?.(icon);
};

type Read = () => MenuItem[];
type Menu = {
  read: () => Promise<HostRow[]>;
  rows: (item: number) => Promise<HostRow[]>;
  pick: (item: number) => void;
};
/** Each mounted menu, by the id its trigger carries. */
export const menus = new Map<string, Menu>();

const key = (m: MenuItem) => `${m.section ?? ""}\n${m.label}`;

/** Registers a menu for the app to open, and returns its id. Its rows are read only as it opens. */
export function useHostMenu(items: Read, onOpen?: () => void): string {
  const id = createUniqueId();
  const owner = getOwner();
  let picks: MenuItem[] = [];
  let latest: MenuItem[] = [];
  let changed: (() => void) | undefined;
  let stop: (() => void) | undefined;
  const row = (m: MenuItem, deep = true): HostRow => ({
    id: picks.push(m) - 1,
    label: m.label,
    detail: m.description,
    hint: m.hint,
    symbol: symbolIn(m.icon),
    section: m.section,
    divider: m.divider,
    checked: m.checked,
    danger: m.danger,
    disabled: m.disabled,
    stays: m.keepOpen ?? m.toggle,
    split: !!m.split && !!m.onSelect,
    lazy: !!m.items && !!m.onOpen,
    rows: m.items && !m.onOpen && deep ? redLast(m.items).map((r) => row(r)) : m.items && [],
  });
  const read = () =>
    new Promise<HostRow[]>((resolve) => {
      onOpen?.();
      stop?.();
      picks = [];
      runWithOwner(owner, () =>
        createRoot((dispose) => {
          stop = dispose;
          createEffect(
            () => redLast(items()),
            (list) => {
              latest = list;
              changed?.();
              // Read once; later changes only serve what opens from it.
              if (!picks.length) resolve(list.map((m) => row(m)));
            },
          );
        }),
      );
      flush();
    });
  menus.set(id, {
    read,
    // A submenu that reads its rows as it opens: its first, or what replaces them within a moment.
    rows: async (n) => {
      const item = picks[n];
      if (!item) return [];
      const now = () => latest.find((m) => key(m) === key(item)) ?? item;
      const waiting = () => now().items?.every((m) => m.disabled && !m.onSelect) ?? false;
      item.onOpen?.();
      flush();
      for (let tries = 0; waiting() && tries < 40; tries++)
        await new Promise<void>((next) => {
          const timer = setTimeout(next, 100);
          changed = () => (clearTimeout(timer), next());
        });
      changed = undefined;
      return redLast(now().items ?? []).map((m) => row(m));
    },
    pick: (n) => {
      picks[n]?.onSelect?.();
      flush();
    },
  });
  onCleanup(() => {
    stop?.();
    menus.delete(id);
  });
  return id;
}

/** Opens a menu in the app at an element, or where a right click was. */
export async function openHostMenu(id: string, at: Element | { x: number; y: number }) {
  const { x, y, width, height } =
    at instanceof Element ? at.getBoundingClientRect() : new DOMRect(at.x, at.y, 1, 1);
  const rows = await menus.get(id)?.read();
  if (rows?.length) void tell("menu", { id, rect: { x, y, width, height }, rows });
}

/** What the finger is on, and the menu of the area that took its hold. */
let held: { target: Element; x: number; y: number; menu?: string } | undefined;
export const takeHeld = (id: string) => held && (held.menu = id);
/** Tells the app what a finger just touched, which it lifts should the finger stay. */
export function touchHeld(e: PointerEvent) {
  const target = e.target as Element;
  held = { target, x: e.clientX, y: e.clientY };
  const lifted = target.closest("[data-id], a, button, li, article") ?? target;
  const { x, y, width, height } = lifted.getBoundingClientRect();
  const radius = Number.parseFloat(getComputedStyle(lifted).borderTopLeftRadius) || 0;
  void tell("touch", { rect: { x, y, width, height }, radius });
}
/** The rows for what is held, or none where it declines a menu. */
export async function heldRows() {
  if (!held) return { id: "", rows: [] };
  const { target, x, y } = held;
  held.menu = undefined;
  const at = { bubbles: true, cancelable: true, clientX: x, clientY: y };
  target.dispatchEvent(new MouseEvent("contextmenu", at));
  flush();
  const id = held.menu ?? "";
  return { id, rows: (await menus.get(id)?.read()) ?? [] };
}
