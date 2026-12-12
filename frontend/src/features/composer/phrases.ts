// The Build chip's model. The prompt stays the one source of truth: Build reads and writes its
// comma-separated segments, keeping Library phrases in section order, so typing, Recent and presets
// work unchanged.
import type { LibraryEntry } from "../../api/types.gen";
import { dataOf } from "../library/parts";
import { draft, updateDraft } from "./draft";

/** The sections, in the order their phrases take in the prompt; Library names them by ID. */
export const SECTIONS = [
  { id: "subject", name: "Subject" },
  { id: "action", name: "Action" },
  { id: "setting", name: "Setting" },
  { id: "style", name: "Style" },
  { id: "light", name: "Light" },
  { id: "camera", name: "Camera" },
];

export type Phrase = { label: string; phrase: string; section: number };
export type Pack = { name: string; parts: Phrase[] };
export type Catalogue = ReturnType<typeof catalogue>;

const norm = (s: string) => s.trim().toLowerCase();
const order = (id?: string) => SECTIONS.findIndex((s) => s.id === id);

/** Library's phrases and packs, with each known phrase's section. */
export function catalogue(phrases: LibraryEntry[], packs: LibraryEntry[]) {
  const listed = phrases
    .map((e) => ({
      label: e.name,
      phrase: dataOf(e).phrase ?? "",
      section: order(dataOf(e).section),
    }))
    .filter((p) => p.section >= 0 && p.phrase.trim());
  const sets = packs
    .map((e) => ({
      name: e.name,
      parts: SECTIONS.flatMap((s, section) => {
        const phrase = dataOf(e).phrases?.[s.id]?.trim();
        return phrase ? [{ label: phrase, phrase, section }] : [];
      }),
    }))
    .filter((p) => p.parts.length);
  const known = [...listed, ...sets.flatMap((p) => p.parts)];
  return {
    phrases: listed,
    packs: sets,
    section: new Map(known.map((p) => [norm(p.phrase), p.section])),
    label: new Map(listed.map((p) => [norm(p.phrase), p.label])),
    /** The most commas a known phrase spans, plus one. */
    span: Math.max(1, ...known.map((p) => p.phrase.split(",").length)),
  };
}

/** The prompt's segments; a known phrase with its own commas stays one segment. */
export function segments(c: Catalogue, prompt: string) {
  const parts = prompt
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i < parts.length;) {
    let n = Math.min(c.span, parts.length - i);
    while (n > 1 && !c.section.has(norm(parts.slice(i, i + n).join(", ")))) n--;
    out.push(parts.slice(i, i + n).join(", "));
    i += n;
  }
  return out;
}

/** The section a segment belongs to, or -1 for the person's own words. */
export const sectionOf = (c: Catalogue, segment: string) => c.section.get(norm(segment)) ?? -1;

const write = (segs: string[]) => updateDraft({ prompt: segs.join(", ") });

/** Inserts a phrase after the last segment of its own or an earlier section. */
function insert(c: Catalogue, segs: string[], phrase: Phrase) {
  let at = 0;
  segs.forEach((s, i) => {
    if (sectionOf(c, s) <= phrase.section) at = i + 1;
  });
  segs.splice(at, 0, phrase.phrase);
}

/** Adds a phrase, or takes it out when the prompt has it. */
export function toggle(c: Catalogue, phrase: Phrase) {
  const segs = segments(c, draft().prompt);
  const i = segs.findIndex((s) => norm(s) === norm(phrase.phrase));
  if (i >= 0) segs.splice(i, 1);
  else insert(c, segs, phrase);
  write(segs);
}

/** Puts phrases in, replacing whatever their sections held. */
export function replace(c: Catalogue, phrases: Phrase[]) {
  const sections = new Set(phrases.map((p) => p.section));
  const segs = segments(c, draft().prompt).filter((s) => !sections.has(sectionOf(c, s)));
  for (const p of phrases) insert(c, segs, p);
  write(segs);
}

/** A random phrase in every section after Subject, keeping the person's own words. */
export function surprise(c: Catalogue) {
  const picks = SECTIONS.slice(1).flatMap((_, i) => {
    const options = c.phrases.filter((p) => p.section === i + 1);
    return options.length ? [options[Math.floor(Math.random() * options.length)]!] : [];
  });
  replace(c, picks);
}
