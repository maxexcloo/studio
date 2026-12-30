import type { MenuItem } from "../menus/menu";
import { choice, menuSection } from "../menus/menu-items";

/** How a part of a tile shows: always, while the tile is hovered or focused, or never. */
export type Shown = "always" | "hover" | "never";
/**
 * What a View menu's Show section chooses for every tile.
 * Differences (what sets a tile apart from its run, under its picture) is Always or Never.
 */
export type TileShow = { actions: Shown; badges: Shown; captions: Shown; differences: Shown };

const hovers = matchMedia("(hover: hover)").matches;

/**
 * What tiles show from an account's choices: unset, everything shows but Differences, and On Hover
 * is Never without a pointer that hovers.
 */
export function tileShown(chosen: Partial<TileShow>): TileShow {
  const as = (v: Shown): Shown => (v === "hover" && !hovers ? "never" : v);
  return {
    actions: as(chosen.actions ?? "always"),
    badges: as(chosen.badges ?? "always"),
    captions: as(chosen.captions ?? "always"),
    differences: chosen.differences ?? "never",
  };
}

/** Classes for a part shown as `v`: On Hover fades it in while its tile (`group`) is hovered or focused. */
export const reveal = (v: Shown) =>
  v === "never"
    ? "hidden"
    : v === "hover"
      ? "opacity-0 transition-opacity duration-(--duration-fast) group-hover:opacity-100 group-focus-within:opacity-100"
      : "";

/** How a view lays out its tiles: Default's masonry, one column of them, or even squares. */
export type Layout = "masonry" | "feed" | "grid";
const LAYOUTS: { value: Layout; label: string }[] = [
  { value: "masonry", label: "Default" },
  { value: "feed", label: "Feed" },
  { value: "grid", label: "Grid" },
];

/** A View menu's Layout section, the same in every view of tiles. */
export const layoutRows = (current: Layout, set: (layout: Layout) => void): MenuItem[] =>
  LAYOUTS.map((l, i) => ({
    section: i ? undefined : "Layout",
    label: l.label,
    checked: current === l.value,
    onSelect: () => set(l.value),
  }));

const PARTS = {
  actions: { label: "Actions", description: "Each tile's menu and buttons." },
  badges: { label: "Badges", description: "Marks in each tile's corner." },
  captions: { label: "Captions", description: "Each tile's title and details." },
  differences: { label: "Differences", description: "What sets it apart from its run." },
};

/**
 * A View menu's one Show section, the same in every view of tiles: Actions, Badges and Captions,
 * Differences where tiles have them, and the view's own `more`, those with choices above the
 * checkboxes and each A–Z.
 */
export const showRows = (
  shown: TileShow,
  set: (patch: Partial<TileShow>) => void,
  parts: (keyof TileShow)[] = ["actions", "badges", "captions"],
  more: MenuItem[] = [],
): MenuItem[] => {
  const rows = parts.map((part) => ({
    // With nothing between Always and Never, it is a checkbox.
    ...(hovers && part !== "differences"
      ? choice(
          PARTS[part].label,
          undefined,
          [
            { label: "Always", value: "always" as Shown },
            { label: "On Hover", value: "hover" as Shown },
            { label: "Never", value: "never" as Shown },
          ],
          shown[part],
          (v) => set({ [part]: v }),
        )
      : {
          label: PARTS[part].label,
          toggle: true,
          checked: shown[part] !== "never",
          onSelect: () => set({ [part]: shown[part] === "never" ? "always" : "never" }),
        }),
    description: PARTS[part].description,
  }));
  return menuSection([...rows, ...more]).map((row, i) => (i ? row : { ...row, section: "Show" }));
};
