// The character being made or edited. It outlives its sheet, so its pictures keep coming while
// the sheet is closed; Cancel and saving end it.
import { createSignal, lazy, Loading, Show } from "solid-js";

import type { StoreCharacter } from "../../api/types.gen";

const Wizard = lazy(() => import("./wizard"));

export const ROLES = [
  { role: "face", label: "Face" },
  { role: "body", label: "Full Body" },
  { role: "angle", label: "Three-Quarter" },
  { role: "expressions", label: "Expressions" },
  { role: "scene", label: "Scene" },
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
  pictures: Partial<Record<Role, number>>;
  /** What each picture replaced, for its Undo. */
  before: Partial<Record<Role, number>>;
  /** The job making each picture. */
  jobs: Partial<Record<Role, number>>;
  /** Gathers the pictures made for it into one set. */
  run: string;
  onSaved?: (c: StoreCharacter) => void;
  /** Saved or cancelled, so the next opening starts afresh. */
  ended?: boolean;
};

const [making, setMaking] = createSignal<Making>();
const [open, setOpen] = createSignal(false);
export { making };
export const change = (patch: Partial<Making>) => setMaking((m) => m && { ...m, ...patch });
/** Puts a picture in its place, keeping what it replaced; 0 empties it. */
export const place = (role: Role, id: number) =>
  setMaking(
    (m) =>
      m && {
        ...m,
        pictures: { ...m.pictures, [role]: id },
        before: { ...m.before, [role]: m.pictures[role] },
      },
  );
/** Notes the job making a picture for the character of `run`, or that it is over. */
export const track = (run: string, role: Role, job?: number) =>
  setMaking((m) => (m?.run === run ? { ...m, jobs: { ...m.jobs, [role]: job } } : m));

/**
 * Opens the character wizard: a saved `character` to change, or a new one, from `source` when
 * given. One left unfinished opens as it was.
 */
export function openCharacter(
  from: {
    character?: StoreCharacter;
    source?: number;
    onSaved?: (c: StoreCharacter) => void;
  } = {},
) {
  const c = from.character;
  const was = making();
  const same =
    !!was && !was.ended && was.id === c?.id && (!from.source || was.source === from.source);
  setMaking(
    same
      ? { ...was, onSaved: from.onSaved }
      : {
          id: c?.id,
          step: c ? "details" : "start",
          words: "",
          source: from.source ?? 0,
          name: c?.name ?? "",
          appearance: c?.appearance ?? "",
          pictures: c
            ? Object.fromEntries(ROLES.map(({ role }) => [role, c[role]]))
            : { face: from.source },
          before: {},
          jobs: {},
          run: `character:${Date.now()}`,
          onSaved: from.onSaved,
        },
  );
  setOpen(true);
}

/** Mounted once by the shell, so it outlives the menu or picker that opened it. */
export function CharacterWizard() {
  const close = (ended: boolean) => {
    if (ended) change({ ended });
    setOpen(false);
  };
  return (
    <Show when={making()}>
      {(m) => (
        <Loading fallback={null}>
          <Wizard making={m()} open={open()} onClose={close} />
        </Loading>
      )}
    </Show>
  );
}
