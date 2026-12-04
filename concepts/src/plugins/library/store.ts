// Session state for the sample records, so edits and switches survive navigation.
import { useSyncExternalStore } from "react";

import { ADMIN_RECORDS } from "@/plugins/settings/admin-data";

import { type Rec, RECORDS } from "./data";

const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

let records: Record<string, Rec[]> = { ...RECORDS, ...ADMIN_RECORDS };

function emit() {
  for (const listener of listeners) listener();
}

export function useRecords(list: string) {
  return useSyncExternalStore(subscribe, () => records[list] ?? []);
}

/** Every list, keyed by its section id, for counts and search. */
export function useAllRecords() {
  return useSyncExternalStore(subscribe, () => records);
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
