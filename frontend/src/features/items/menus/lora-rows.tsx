import { Layers } from "lucide";
import { createSignal } from "solid-js";

import type { StoreLoRA, StoreMedia } from "../../../api/types.gen";
import { type Menu, useItemChoices } from "../../../app/items/item-choices";
import { collate } from "../../../lib/lists/sort";
import { ready } from "../../../queries/client/client";
import { useLoras, useLoraTitle } from "../../../queries/library/library";
import { Icon } from "../../../ui/marks/icon";
import type { MenuItem } from "../../../ui/menus/menu";
import { type Batch, shared } from "../../../ui/menus/menu-items";
import { MAX_LORAS } from "../../composer/draft/draft";
import { inOrder, toggledLora, tried } from "./lora-order";

/** A row for a LoRA, with what pressing it runs or sets. */
export type LoraRow = MenuItem & { run?: StoreLoRA };

/**
 * The one list of LoRAs an item's menus offer for a model: those the item was made with first, then
 * the rest, those not reviewed under a heading of their own, each group A–Z. `press` says what
 * a row does with a LoRA. `open` asks for a model's LoRAs as its list is about to open.
 */
export function useLoraRows() {
  // One hook serves a whole listing's menus, so it reads what the open one asks about.
  const [asked, setAsked] = createSignal<string | undefined>(undefined, { ownedWrite: true });
  const fits = useLoras(asked, () => !!asked()),
    title = useLoraTitle();
  const rows = (
    model: string,
    {
      editing,
      lead,
      names,
      press,
    }: {
      editing: boolean;
      /** The LoRAs the item was made with. */
      lead: StoreLoRA[];
      /** The item's own names for its LoRAs, which hold for one no longer installed. */
      names?: Record<string, string> | null;
      /** `side` is a slider's row for one of its words. */
      press: (run: StoreLoRA, side?: boolean) => Partial<MenuItem>;
    },
  ): LoraRow[] => {
    const all = asked() === model ? ready(fits) : undefined;
    if (!all) return [shared({ label: "Loading…", disabled: true })];
    const titleOf = (name: string) => names?.[name] ?? title(name);
    const own = lead
      .filter((l) => all.find((x) => x.name === l.name)?.role !== "speed")
      .sort((a, b) => collate(titleOf(a.name), titleOf(b.name)));
    const rest = inOrder(all, titleOf, editing).filter((l) => !own.some((o) => o.name === l.name));
    // Rows are told apart by their names, so a second LoRA of one name is numbered.
    const seen = new Map<string, number>();
    const label = (name: string) => {
      const n = (seen.get(titleOf(name)) ?? 0) + 1;
      seen.set(titleOf(name), n);
      return n > 1 ? `${titleOf(name)} (${n})` : titleOf(name);
    };
    const reviewed = rest.filter((l) => !l.unreviewed).length;
    const list: LoraRow[] = [
      ...own.map((l) => ({ label: label(l.name), run: l, ...press(l) })),
      ...rest.map((l, i): LoraRow => {
        const { run, sides } = tried(l);
        const toward = sides.find((s) => s.run.strength === run.strength);
        return {
          label: label(l.name),
          section: i === reviewed ? "Not Reviewed" : undefined,
          divider: !i && own.length > 0,
          // A slider starts at nothing, so its row says which way a press pulls it.
          description: toward && `Toward ${toward.word}.`,
          run,
          ...press(run),
          ...(sides.length > 1 && {
            split: true,
            items: sides.map((s) => ({ label: s.word, ...press(s.run, true) })),
          }),
        };
      }),
    ];
    return list.length ? list : [shared({ label: "None Fit This Model", disabled: true })];
  };
  return { open: (model: string) => void setAsked(model), rows };
}

/** The LoRAs setting of an item's Edit or Animate menu, left out where its model takes none. */
export function useLoraSetting({ open, rows }: ReturnType<typeof useLoraRows>) {
  const choices = useItemChoices();
  return (m: StoreMedia, menu: Menu): MenuItem[] => {
    const setting = (items: StoreMedia[]): MenuItem | undefined => {
      const model = choices.runsOn(m, menu),
        on = choices.loras(m, menu);
      if (!model || !on) return undefined;
      // Of several, those on another model keep their own, as its LoRAs are others.
      const same = items.filter((x) => choices.runsOn(x, menu) === model);
      return {
        label: "LoRAs",
        icon: <Icon of={Layers} />,
        hint: on.length ? String(on.length) : undefined,
        onOpen: () => open(model),
        items: rows(model, {
          editing: menu === "edit",
          lead: menu === "edit" && choices.carries(m) ? (m.settings.loras ?? []) : [],
          names: m.loraNames,
          press: (run, side) => {
            const now = on.find((l) => l.name === run.name);
            const checked = !!now && (!side || now.strength > 0 === run.strength > 0);
            return {
              checked,
              toggle: true,
              disabled: !now && on.length >= MAX_LORAS,
              onSelect: () =>
                choices.setLoras(
                  same,
                  menu,
                  // The other side of a slider that is on takes its place.
                  now && !checked ? on.map((l) => (l === now ? run : l)) : toggledLora(on, run),
                ),
            };
          },
        }),
      };
    };
    const row = setting([m]);
    return row ? [{ ...row, several: ({ items }: Batch) => setting(items)! }] : [];
  };
}
