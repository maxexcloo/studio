// Session state for the sample data, so edits, switches and plugin toggles survive navigation.
// Each plugin seeds its own lists; the enabled set stands in for the core registry.
import { useSyncExternalStore } from "react";

import type { Rec } from "./data";

const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

let records: Record<string, Rec[]> = {};

/** Adds a plugin's sample lists at load, before anything subscribes. */
export function seedRecords(lists: Record<string, Rec[]>) {
  records = { ...records, ...lists };
}
/** Optional plugins switched on in Administration › Plugins. */
let plugins = new Set(["chat", "civitai", "dream", "gallery", "mcp", "reddit"]);

function emit() {
  for (const listener of listeners) listener();
}

export function useRecords(list: string) {
  return useSyncExternalStore(subscribe, () => records[list] ?? []);
}

export function saveRecord(list: string, record: Rec) {
  const current = records[list] ?? [];
  const exists = current.some((candidate) => candidate.id === record.id);
  records = {
    ...records,
    [list]: exists
      ? current.map((candidate) => (candidate.id === record.id ? record : candidate))
      : [record, ...current],
  };
  emit();
}

export function deleteRecord(list: string, id: string) {
  records = { ...records, [list]: (records[list] ?? []).filter((record) => record.id !== id) };
  emit();
}

export function useAllRecords() {
  return useSyncExternalStore(subscribe, () => records);
}

export function usePlugins() {
  return useSyncExternalStore(subscribe, () => plugins);
}

export function setPlugin(id: string, on: boolean) {
  plugins = new Set(plugins);
  if (on) plugins.add(id);
  else plugins.delete(id);
  emit();
}
