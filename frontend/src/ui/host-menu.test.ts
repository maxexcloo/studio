import { createRoot, createSignal, flush } from "solid-js";
import { afterAll, expect, test, vi } from "vitest";

import type { MenuItem } from "./menu";

const tell = vi.fn();
vi.mock("../lib/host-bars", () => ({ iconIn: () => undefined, tell }));
vi.stubGlobal("Element", class {});
// Files share their timers, which another may have left faked.
vi.useRealTimers();
afterAll(() => vi.unstubAllGlobals());
const { menus, useHostMenu } = await import("./host-menu");

const mounted = (items: () => MenuItem[], onOpen?: () => void) =>
  createRoot((dispose) => ({ id: useHostMenu(items, onOpen), dispose }));

test("The app reads a menu's rows as it opens, and its pick runs the row's own action", async () => {
  const kept = vi.fn();
  const deep = vi.fn();
  const { id, dispose } = mounted(() => [
    { label: "Delete", danger: true },
    { label: "Keep", onSelect: kept, checked: true },
    { label: "More", items: [{ label: "Deep", onSelect: deep }] },
  ]);
  const rows = await menus.get(id)!.read();
  expect(rows.map((r) => [r.label, !!r.checked, !!r.danger])).toEqual([
    ["Keep", true, false],
    ["More", false, false],
    ["Delete", false, true],
  ]);
  menus.get(id)!.pick(rows[0]!.id);
  menus.get(id)!.pick(rows[1]!.rows![0]!.id);
  expect(kept).toHaveBeenCalledOnce();
  expect(deep).toHaveBeenCalledOnce();
  dispose();
  expect(menus.has(id)).toBe(false);
});

test("A submenu that loads its rows as it opens waits for them", async () => {
  const [names, setNames] = createSignal<string[]>();
  // oxlint-disable-next-line solid/reactivity -- the menu reads it in an effect of its own.
  const { id } = mounted(() => [
    {
      label: "Add To",
      onOpen: () => setTimeout(() => (setNames(["Coast"]), flush())),
      items: names()?.map((label) => ({ label, onSelect: () => {} })) ?? [
        { label: "Loading…", disabled: true },
      ],
    },
  ]);
  const [more] = await menus.get(id)!.read();
  expect(more!.lazy).toBe(true);
  expect((await menus.get(id)!.rows(more!.id)).map((r) => r.label)).toEqual(["Coast"]);
});
