// The character being made or edited. It outlives its sheet, so its pictures keep coming while
// the sheet is closed; Cancel and saving end it.
import { createSignal } from "solid-js";

import type { StoreCharacter } from "../../api/types.gen";
import { type From, ROLES, type Role } from "../../app/openers/characters";
import { onAccountReset } from "../../lib/saved/account-reset";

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
  /** What a check found plainly wrong with a picture made for it, by the picture's ID. */
  faults: Record<number, string>;
  /** The job making each picture, 0 while it is being asked for. */
  jobs: Partial<Record<Role, number>>;
  /** The pictures waiting for those they are made from. */
  queue: Role[];
  /** Gathers the pictures made for it into one set. */
  run: string;
  onSaved?: (c: StoreCharacter) => void;
  /** The picture being added, where it is (nowhere while every place is taken) and what was there. */
  adding?: { id: number; role?: Role; was: number };
  /** The Dream card it was suggested by. */
  card?: number;
  /** Saved or cancelled, so the next opening starts afresh. */
  ended?: boolean;
};

const [making, setMaking] = createSignal<Making>();
export { making };
onAccountReset(() => setMaking(undefined));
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
/** Notes what is wrong with a picture made for the character of `run`. It keeps its place, as the person decides. */
export const fault = (run: string, id: number, found: string) =>
  setMaking((m) => (m?.run === run ? { ...m, faults: { ...m.faults, [id]: found } } : m));
/**
 * `m` as the picture of `role` is made from it: where its own has a fault, without any picture that has
 * one, which it would copy, so long as another picture or the words say who they are.
 */
export function without(m: Making, role: Role): Making {
  if (!m.faults[m.pictures[role] ?? 0]) return m;
  const sound = Object.fromEntries(
    Object.entries(m.pictures).map(([at, id]) => [at, m.faults[id] ? 0 : id]),
  );
  const known = m.source || sound.face || sound.body || m.appearance.trim();
  return known ? { ...m, pictures: sound } : m;
}
/** Empties the places of a picture deleted for good, leaving no Undo to it. */
export const forget = (id: number) =>
  setMaking((m) => {
    if (!m) return m;
    const without = (of: Making["pictures"]) =>
      Object.fromEntries(Object.entries(of).map(([role, was]) => [role, was === id ? 0 : was]));
    return {
      ...m,
      source: m.source === id ? 0 : m.source,
      adding: m.adding?.id === id ? undefined : m.adding,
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

/** `m` with the picture being added in `role`, and what that covered back in the place it leaves. */
export function moved(m: Making, role: Role): Making {
  const { adding } = m;
  if (!adding || (adding.role === role && m.pictures[role] === adding.id)) return m;
  const left = {
    ...m.pictures,
    // A place it left that has been given another picture since keeps that.
    ...(adding.role && m.pictures[adding.role] === adding.id && { [adding.role]: adding.was }),
  };
  return {
    ...m,
    adding: { id: adding.id, role, was: left[role] ?? 0 },
    pictures: { ...left, [role]: adding.id },
    jobs: { ...m.jobs, [role]: undefined },
    queue: m.queue.filter((r) => r !== role),
  };
}
/** Moves the picture being added to `role`. */
export const move = (role: Role) => setMaking((m) => m && moved(m, role));
/** `m` with a picture to add, in the first empty place unless one of its places has it already. */
export function added(m: Making, id: number): Making {
  const { adding } = m;
  // Left unfinished with the same picture, it carries on, still knowing what that covered.
  if (adding?.id === id && adding.role && m.pictures[adding.role] === id)
    return { ...m, step: "pictures" };
  const has = ROLES.find(({ role }) => m.pictures[role] === id);
  const empty = ROLES.find(({ role }) => !m.pictures[role] && m.jobs[role] === undefined);
  const next: Making = { ...m, step: "pictures", adding: { id, role: has?.role, was: 0 } };
  return has || !empty ? next : moved(next, empty.role);
}

/** Starts on what was asked for; the same one left unfinished stays as it was. */
export function begin(from: From) {
  const c = from.character;
  const id = c?.id || undefined;
  const was = making();
  const same =
    !!was &&
    !was.ended &&
    was.id === id &&
    was.card === from.card &&
    (!from.source || was.source === from.source);
  const next: Making = same
    ? { ...was, adding: from.picture ? was.adding : undefined, onSaved: from.onSaved }
    : {
        id,
        card: from.card,
        step: c ? "details" : "start",
        words: "",
        source: from.source ?? 0,
        name: c?.name ?? "",
        appearance: c?.appearance ?? "",
        model: "",
        pictures: c
          ? Object.fromEntries(ROLES.map(({ role }) => [role, c[role]]))
          : { face: from.source },
        before: {},
        faults: {},
        jobs: {},
        queue: [],
        run: `character:${Date.now()}`,
        onSaved: from.onSaved,
      };
  setMaking(from.picture ? added(next, from.picture) : next);
}
