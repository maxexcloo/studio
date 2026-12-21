import { createSignal } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { fetchItem } from "../../queries/media";
import { Spinner } from "../../ui/empty";
import type { MenuItem } from "../../ui/menu";
import { toast } from "../../ui/toast";
import { useItemActions } from "../gallery/actions";
import type { ExternalAction } from "./external-viewer";

/** An outside image or video Studio's actions can run on once it is imported. */
export type Imports = {
  key: string;
  kind: "image" | "video";
  /** The prompt the source gives, which its imported copy carries too. */
  prompt?: string;
  /** Its copy in the gallery, when already imported. */
  imported?: number;
  /** Imports it, or takes the copy already imported. */
  take: () => Promise<StoreMedia>;
  /** Readies what a chosen row needs beyond the item, and returns what to do after it runs. */
  after?: (row: string) => Promise<(() => void) | undefined> | undefined;
};

/** Stands in for the copy not yet imported, so the menus show what they would for it. */
const standIn = (s: Imports): StoreMedia => ({
  caption: "",
  createdAt: 0,
  duration: 0,
  height: 0,
  id: 0,
  kind: s.kind,
  loraNames: null,
  mime: "",
  model: "",
  modelName: "",
  notes: "",
  origin: "",
  prompt: s.prompt ?? "",
  review: "",
  settings: {},
  tags: null,
  title: "",
  verdict: "",
  width: 0,
});

type Menu = keyof ReturnType<typeof useItemActions>["menus"];

/** A setting's row (a choice or toggle) changes nothing of the item, so it runs without importing. */
const setting = (row: MenuItem) => row.checked !== undefined || !!row.toggle;

/**
 * The gallery viewer's create and discover actions for an outside image or video: the same menus,
 * each row importing the item first (or taking its copy already imported), then running on it as the
 * gallery would. The menu used shows Importing… meanwhile, and a failed import says why.
 */
export function useStudioActions() {
  const actions = useItemActions();
  const [known, setKnown] = createSignal<ReadonlyMap<string, StoreMedia>>(new Map());
  const [importing, setImporting] = createSignal<{ key: string; menu: string }>();
  const stands = new Map<string, StoreMedia>();
  const asked = new Set<number>();
  const keep = (key: string, m: StoreMedia) => setKnown((all) => new Map(all).set(key, m));

  const resolve = async (s: Imports, menu: string) => {
    const have = known().get(s.key);
    if (have) return have;
    setImporting({ key: s.key, menu });
    try {
      // A copy deleted since is imported again.
      const m = await (s.imported ? fetchItem(s.imported).catch(s.take) : s.take());
      keep(s.key, m);
      return m;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't import");
    } finally {
      setImporting(undefined);
    }
  };
  // The rows of a menu built on `m`, each action importing before it runs.
  const rows = (s: Imports, menu: string, m: StoreMedia, list: MenuItem[]): MenuItem[] =>
    list.map((row) => ({
      ...row,
      items: row.items && rows(s, menu, m, row.items),
      onSelect:
        row.onSelect && !setting(row)
          ? () =>
              void (async () => {
                const real = await resolve(s, menu);
                if (!real) return;
                // The rows hold the stand-in, which becomes the imported copy.
                if (m !== real) Object.assign(m, real);
                const then = await s.after?.(row.label);
                row.onSelect!();
                then?.();
              })()
          : row.onSelect,
    }));

  return (s: Imports): ExternalAction[] => {
    const held = known().get(s.key);
    // A copy already imported is read, so its menus show for it.
    if (!held && s.imported && !asked.has(s.imported)) {
      asked.add(s.imported);
      void fetchItem(s.imported).then(
        (item) => keep(s.key, item),
        () => {},
      );
    }
    const real = !!held;
    if (!stands.has(s.key)) stands.set(s.key, standIn(s));
    const m = held ?? stands.get(s.key)!;
    const busy = importing();
    return actions
      .all(m)
      .filter((a) => a.group === "create" || a.group === "discover")
      .map((a) => {
        const working = busy?.key === s.key && busy.menu === a.id;
        return {
          label: working ? "Importing…" : a.label,
          icon: working ? <Spinner /> : a.icon,
          group: a.group === "create" ? "create" : "studio",
          busy: !!busy,
          // Suggestions are asked only for an item Studio holds.
          onOpen: real ? a.onOpen : undefined,
          // Menus built on the stand-in ask no suggestions about it.
          items:
            a.id in actions.menus
              ? () => rows(s, a.id, m, actions.menus[a.id as Menu](m, real))
              : undefined,
          run: () => rows(s, a.id, m, [a])[0]!.onSelect?.(),
        };
      });
  };
}
