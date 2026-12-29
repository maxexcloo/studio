import type { JSONValue, LibraryEntry } from "../../api/types.gen";
import { noop } from "../../queries/client";
import { useSaveItem } from "../../queries/library";
import { blank } from "./editor";
import { dataOf } from "./parts";

/**
 * A model's record to change: its own, else a new one as its editor would make. A new one is
 * marked reviewed, as a model without a record counts as reviewed and would else leave the choosers.
 */
export const modelRecord = (
  saved: LibraryEntry | undefined,
  m: { id: string; kind: string; name: string },
): LibraryEntry =>
  saved ?? { ...blank("models"), id: m.id, name: m.name, data: { kind: m.kind }, review: true };

/** Whether a model is turned on: it is without a record, or with one that doesn't say otherwise. */
export const turnedOn = (e?: LibraryEntry) => !e || dataOf(e).enabled !== false;

/** Turns models on or off for everyone's choosers and Studio's own picks, saving those that change. */
export function useTurnModels() {
  const save = useSaveItem();
  return (records: LibraryEntry[], on: boolean) => {
    for (const e of records)
      if (turnedOn(e) !== on)
        void save
          .mutate({
            ...e,
            data: { ...(e.data as object), enabled: on ? undefined : false } as JSONValue,
          })
          .catch(noop);
  };
}
