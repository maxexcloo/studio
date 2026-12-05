import { type KeyboardEvent, type MouseEvent, useEffect, useMemo, useRef, useState } from "react";

import { failure } from "../../ui/notify";
import type { GalleryEntry } from "./galleryData";

export type QuickSelect = "all" | "failed";

/**
 * The gallery's selection of entries by key. Tile, range and hold selection act on what is
 * loaded; Select All first loads every page (`loadAll`), so it covers every match. A change of
 * `scope` (search, filters, order, output) empties the selection without ending it.
 */
export function useGallerySelection(
  entries: GalleryEntry[],
  scope: string,
  loadAll: (signal: AbortSignal) => Promise<void>,
) {
  const [selected, setSelected] = useState<Set<string> | null>(null);
  const [pending, setPending] = useState<QuickSelect | null>(null);
  const request = useRef<AbortController | null>(null);
  const anchor = useRef<string | null>(null);
  useEffect(() => {
    setSelected((current) => current && new Set());
    setPending(null);
    anchor.current = null;
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [scope]);
  // The actions read the latest entries, so they keep one identity and memoised tiles skip renders.
  const latest = useRef({ entries, loadAll, selected });
  latest.current = { entries, loadAll, selected };
  const actions = useMemo(() => {
    function cancelQuick() {
      request.current?.abort();
      request.current = null;
      setPending(null);
    }
    function toggle(keys: string[]) {
      cancelQuick();
      anchor.current = keys.at(-1) ?? null;
      setSelected((current) => {
        const next = new Set(current ?? []);
        const on = !keys.every((key) => next.has(key));
        for (const key of keys) {
          if (on) next.add(key);
          else next.delete(key);
        }
        return next;
      });
    }
    const pick = (match: QuickSelect) =>
      setSelected(
        new Set(
          latest.current.entries
            .filter(
              (entry) =>
                match === "all" || (entry.type === "work" && entry.job.status === "failed"),
            )
            .map((entry) => entry.key),
        ),
      );
    return {
      start: () => setSelected((current) => current ?? new Set()),
      end: () => {
        cancelQuick();
        setSelected(null);
        anchor.current = null;
      },
      toggle,
      /** Select None: empties the selection without ending it. */
      clear: () => {
        cancelQuick();
        setSelected(new Set());
        anchor.current = null;
      },
      /** Keeps selected only these, such as the items an action failed for. */
      retain: (keys: string[]) => setSelected(new Set(keys)),
      quick: async (match: QuickSelect) => {
        if (request.current) return;
        setSelected((current) => current ?? new Set());
        if (match === "failed") return pick(match);
        const controller = new AbortController();
        request.current = controller;
        setPending(match);
        try {
          await latest.current.loadAll(controller.signal);
          if (!controller.signal.aborted) pick(match);
        } catch (error) {
          if (!controller.signal.aborted) failure(error);
        } finally {
          if (request.current === controller) cancelQuick();
        }
      },
      /** A tile click: true when it selected, false when the tile should open instead. */
      click: (key: string, event: MouseEvent | KeyboardEvent) => {
        const modified = event.ctrlKey || event.metaKey || event.shiftKey;
        if (!latest.current.selected && !modified) {
          anchor.current = key;
          return false;
        }
        const keys = latest.current.entries.map((entry) => entry.key);
        const from = anchor.current === null ? -1 : keys.indexOf(anchor.current);
        if (!event.shiftKey || from < 0) {
          toggle([key]);
          return true;
        }
        const to = keys.indexOf(key);
        const range = keys.slice(Math.min(from, to), Math.max(from, to) + 1);
        const adding = event.ctrlKey || event.metaKey;
        cancelQuick();
        setSelected((value) => new Set([...(adding ? (value ?? []) : []), ...range]));
        return true;
      },
    };
  }, []);
  return useMemo(() => {
    const chosen = selected ? entries.filter((entry) => selected.has(entry.key)) : [];
    return {
      ...actions,
      actions,
      scope,
      selecting: selected !== null,
      selected: selected ?? new Set<string>(),
      entries: chosen,
      items: chosen.flatMap((entry) => (entry.type === "media" ? [entry.item] : [])),
      jobs: chosen.flatMap((entry) => (entry.type === "work" ? [entry.job] : [])),
      all: entries.length > 0 && entries.every((entry) => selected?.has(entry.key)),
      failed: entries.some((entry) => entry.type === "work" && entry.job.status === "failed"),
      pending,
    };
  }, [actions, entries, selected, pending, scope]);
}
export type GallerySelection = ReturnType<typeof useGallerySelection>;
