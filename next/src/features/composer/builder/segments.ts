// The prompt stays the one source of truth: builders read and write its comma-separated
// segments, so typing, Undo, Recent and presets keep working unchanged.
import { draft, updateDraft } from "../draft";
import { SECTIONS } from "./catalogue";

const norm = (s: string) => s.trim().toLowerCase();
const lookup = new Map(SECTIONS.flatMap((s, i) => s.phrases.map((p) => [norm(p), i] as const)));

/** A prompt's segments; a phrase with its own comma ("85mm lens, shallow …") stays one segment. */
export function segments(prompt: string) {
  const parts = prompt
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const pair = i + 1 < parts.length ? `${parts[i]}, ${parts[i + 1]}` : "";
    if (pair && lookup.has(norm(pair))) {
      out.push(pair);
      i++;
    } else out.push(parts[i]!);
  }
  return out;
}

/** The section a segment belongs to, or -1 for the user's own words. */
export const sectionOf = (segment: string) => lookup.get(norm(segment)) ?? -1;

export const has = (phrase: string) =>
  segments(draft().prompt).some((s) => norm(s) === norm(phrase));

/** The prompt's phrases in one section. */
export const inSection = (section: number) =>
  segments(draft().prompt).filter((s) => sectionOf(s) === section);

const write = (segs: string[]) => updateDraft({ prompt: segs.join(", ") });

/** Inserts a phrase after the last segment of its own or an earlier section, keeping section order. */
function insert(segs: string[], phrase: string) {
  const section = sectionOf(phrase);
  let at = 0;
  segs.forEach((s, j) => {
    if (sectionOf(s) <= section) at = j + 1;
  });
  segs.splice(at, 0, phrase);
}

export function toggle(phrase: string) {
  const segs = segments(draft().prompt);
  const i = segs.findIndex((s) => norm(s) === norm(phrase));
  if (i >= 0) segs.splice(i, 1);
  else insert(segs, phrase);
  write(segs);
}

/** Puts phrases in, replacing whatever their sections held before. */
export function replace(phrases: string[]) {
  const sections = new Set(phrases.map(sectionOf));
  const segs = segments(draft().prompt).filter((s) => !sections.has(sectionOf(s)));
  for (const p of phrases) insert(segs, p);
  write(segs);
}

const pick = <T>(xs: T[]) => xs[Math.floor(Math.random() * xs.length)]!;

/** One random phrase for a section, other than the ones it has now. */
export const shuffle = (section: number) => {
  const now = new Set(inSection(section).map(norm));
  replace([pick(SECTIONS[section]!.phrases.filter((p) => !now.has(norm(p))))]);
};

/** A random phrase in every section after Subject, keeping the user's own words. */
export const surprise = () => replace(SECTIONS.slice(1).map((s) => pick(s.phrases)));
