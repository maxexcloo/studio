// The character being made or edited. It outlives its sheet, so its pictures keep coming while
// the sheet is closed; Cancel and saving end it.
import { createSignal } from "solid-js";

import type { StoreCharacter } from "../../api/types.gen";
import type { From } from "./open";

/** The pictures by role; each `stage` is made from those of the stages before it. */
export const ROLES = [
  { role: "face", label: "Face", stage: 0 },
  { role: "body", label: "Full Body", stage: 1 },
  { role: "turnaround", label: "Turnaround", stage: 1 },
  { role: "angle", label: "Three-Quarter", stage: 2 },
  { role: "expressions", label: "Expressions", stage: 2 },
  { role: "scene", label: "Scene", stage: 2 },
] as const;
export type Role = (typeof ROLES)[number]["role"];
export type Step = "start" | "details" | "pictures";

export type Making = {
  /** The saved character it changes, none for a new one. */
  id?: number;
  step: Step;
  /** What the person said to start from. */
  words: string;
  /** The picture it started from, 0 for none. */
  source: number;
  name: string;
  appearance: string;
  /** The image model picked for its pictures, empty on Automatic. */
  model: string;
  pictures: Partial<Record<Role, number>>;
  /** What each picture replaced, for its Undo. */
  before: Partial<Record<Role, number>>;
  /** The job making each picture, 0 while it is being asked for. */
  jobs: Partial<Record<Role, number>>;
  /** The pictures waiting for those they are made from. */
  queue: Role[];
  /** Gathers the pictures made for it into one set. */
  run: string;
  onSaved?: (c: StoreCharacter) => void;
  /** Writes the character and makes every picture as soon as the models are known. */
  build?: boolean;
  /** Saved or cancelled, so the next opening starts afresh. */
  ended?: boolean;
};

const [making, setMaking] = createSignal<Making>();
export { making };
export const change = (patch: Partial<Making>) => setMaking((m) => m && { ...m, ...patch });
/** Puts a picture in its place, keeping what it replaced, and its job is over; 0 empties it. */
export const place = (role: Role, id: number) =>
  setMaking(
    (m) =>
      m && {
        ...m,
        pictures: { ...m.pictures, [role]: id },
        before: { ...m.before, [role]: m.pictures[role] },
        jobs: { ...m.jobs, [role]: undefined },
        queue: m.queue.filter((r) => r !== role),
      },
  );
/** Empties the places of a picture deleted for good, leaving no Undo to it. */
export const forget = (id: number) =>
  setMaking((m) => {
    if (!m) return m;
    const without = (of: Making["pictures"]) =>
      Object.fromEntries(Object.entries(of).map(([role, was]) => [role, was === id ? 0 : was]));
    return {
      ...m,
      source: m.source === id ? 0 : m.source,
      pictures: without(m.pictures),
      before: without(m.before),
    };
  });
/**
 * Notes the job making a picture for the character of `run`, or that it ended without one, which
 * drops what waited.
 */
export const track = (run: string, role: Role, job?: number) =>
  setMaking((m) =>
    m?.run === run
      ? {
          ...m,
          jobs: { ...m.jobs, [role]: job },
          queue: job === undefined ? [] : m.queue.filter((r) => r !== role),
        }
      : m,
  );
/** The waiting pictures whose turn it is: the earliest stage's, once no stage before it is under way. */
export function nextUp(m: Making, running: (role: Role) => boolean): Role[] {
  if (m.ended) return [];
  const waiting = ROLES.filter(({ role }) => m.queue.includes(role));
  const stage = Math.min(...waiting.map((r) => r.stage));
  // A failed job without a picture still holds its place, as it may run again.
  const held = ROLES.some(
    ({ role, stage: s }) =>
      s < stage && (running(role) || (m.jobs[role] !== undefined && !m.pictures[role])),
  );
  return held ? [] : waiting.filter((r) => r.stage === stage).map((r) => r.role);
}

/** Starts on what was asked for; the same one left unfinished stays as it was. */
export function begin(from: From) {
  const c = from.character;
  const was = making();
  const same =
    !!was &&
    !was.ended &&
    was.id === c?.id &&
    (!from.source || was.source === from.source) &&
    (!from.build || was.words === from.build);
  setMaking(
    same
      ? { ...was, onSaved: from.onSaved }
      : {
          id: c?.id,
          step: c ? "details" : from.build ? "pictures" : "start",
          words: from.build ?? "",
          build: !!from.build,
          source: from.source ?? 0,
          name: c?.name ?? "",
          appearance: c?.appearance ?? "",
          model: "",
          pictures: c
            ? Object.fromEntries(ROLES.map(({ role }) => [role, c[role]]))
            : { face: from.source },
          before: {},
          jobs: {},
          queue: [],
          run: `character:${Date.now()}`,
          onSaved: from.onSaved,
        },
  );
}
