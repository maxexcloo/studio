// How an account arranges Activity: what it folded and the order it gave sections and headings.
import { persisted } from "../../lib/persisted";
import type { MoveActions } from "../../ui/reorder";
import { SECTIONS, type Bucket, type Section } from "./model";

export const [view, saveView] = persisted("activity", {
  /** Folded sections ("Failed"), headings ("Failed dream") and runs ("Failed 12"). */
  folded: [] as string[],
  sections: [...SECTIONS] as Section[],
  /** The headings' order in each section but Waiting, whose order is the queue's. */
  buckets: {} as Partial<Record<Section, Bucket[]>>,
});

/** `items` in the given order of their keys, any it leaves out after the rest. */
export function arranged<T>(items: T[], key: (item: T) => string, order: readonly string[] = []) {
  const at = (item: T) => (order.includes(key(item)) ? order.indexOf(key(item)) : order.length);
  return [...items].sort((a, b) => at(a) - at(b));
}

/** `all` with the keys that show in the order `shown`, in their own slots; the rest stay put. */
export function reslotted<T extends string>(all: readonly T[], shown: readonly T[]) {
  const next = [...shown];
  return all.map((k) => (shown.includes(k) ? next.shift()! : k));
}

/** The moves of one of `keys` a place up or down, dropped as a drag is. */
export function stepMoves(
  keys: string[],
  key: string,
  drop: (order: string[], key: string) => void,
): MoveActions | undefined {
  const at = keys.indexOf(key);
  if (at < 0 || keys.length < 2) return undefined;
  const go = (to: number) => {
    const next = [...keys];
    next.splice(to, 0, ...next.splice(at, 1));
    drop(next, key);
  };
  return {
    canUp: at > 0,
    canDown: at < keys.length - 1,
    onUp: () => go(at - 1),
    onDown: () => go(at + 1),
  };
}

export const sameKeys = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((k, i) => k === b[i]);
