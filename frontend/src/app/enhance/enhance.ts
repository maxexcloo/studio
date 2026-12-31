// Enhance: the Improve Prompt levels Studio rewrites a prompt with before it runs, and the add-ons on
// top of them, as the composer, a chat and the account each choose them.
import { DEFAULT_ADD_ONS, DEFAULT_ENHANCE, type LibraryTemplate } from "../../api/types.gen";
import { sortedBy } from "../../lib/lists/sort";
import { usePreferences } from "../../queries/account/settings";
import { useTemplates } from "../../queries/library/library";
import { firstLine, recordLine } from "../library/record-line";

export const OFF = "off";
export const GUIDES = "guides";
export const NEGATIVE = "negative";
/** Studio's own levels, lightest first; any other Improve Prompt template also works as one, under Custom. */
const LEVELS = ["improve:tidy", "improve:enhance", "improve:creative"];
export type AddOn = { id: string; name: string; hint: string };
/** A level, under `section` where it starts one. */
export type Level = AddOn & { section?: string };
/** The add-ons that aren't Library templates. */
const BUILT_IN_ADD_ONS: AddOn[] = [
  { id: GUIDES, name: "Follow Guides", hint: "Follows the model's guide." },
  { id: NEGATIVE, name: "Negative Prompt", hint: "Writes what to keep out." },
];

/** What Off says of a chat, whose own model has written its prompts already. */
export const CHAT_OFF = "Chat already writes its prompts.";
/**
 * The add-ons a chat runs with: its own, else Follow Guides alone where the account has it. The
 * account's level and other add-ons are for prompts a person types.
 */
export const chatAddOns = (own?: string[] | null, account?: string[] | null) =>
  own ?? ((account?.includes(GUIDES) ?? true) ? [GUIDES] : []);
/** Whether two lists tick the same add-ons. */
export const sameAddOns = (a: string[], b: string[]) => a.toSorted().join() === b.toSorted().join();

const line = (s: LibraryTemplate) => ({
  id: s.id,
  name: s.name,
  hint: recordLine(s.description, firstLine(s.instruction)),
});

/** The account's default level and add-ons, and every choice of each. */
export function useEnhanceChoices() {
  const preferences = usePreferences(),
    styles = useTemplates("improve");
  const known = (id: string) => !styles.data || styles.data.some((s) => s.id === id);
  // A style that has gone counts as Off, or as an add-on left out.
  const level = (id: string) => (id === OFF || known(id) ? id : OFF);
  const kept = (ids: string[]) =>
    ids.filter((id) => id === GUIDES || id === NEGATIVE || known(id)).sort();
  /** Off sends the prompt as typed unless they chose add-ons. */
  const addOnsStandard = (at: string) => (at === OFF ? [GUIDES] : kept(DEFAULT_ADD_ONS.split(",")));
  const fallback = () => level(preferences.data?.enhance || DEFAULT_ENHANCE);
  const addOnsAt = (at: string) => kept(preferences.data?.enhanceAddOns ?? addOnsStandard(at));
  const custom = () => sortedBy(styles.data, (s) => s.name);
  return {
    /** A level, or Off for one that has gone. */
    known: level,
    /** Studio's own level and add-ons, for Use Default. */
    standard: () => level(DEFAULT_ENHANCE),
    addOnsStandard: () => addOnsStandard(fallback()),
    fallback,
    addOnsFallback: () => addOnsAt(fallback()),
    /** The account's add-ons beside a level. */
    addOnsAt,
    levels: (off = "Sends as typed."): Level[] => [
      { id: OFF, name: "Off", hint: off, section: undefined },
      ...LEVELS.flatMap((id) => (styles.data ?? []).filter((s) => s.id === id)).map((s) => ({
        ...line(s),
        section: undefined,
      })),
      ...custom()
        .filter((s) => !s.modifier && !LEVELS.includes(s.id))
        .map((s, i) => ({ ...line(s), section: i ? undefined : "Custom" })),
    ],
    addOns: (): AddOn[] =>
      sortedBy(
        [
          ...BUILT_IN_ADD_ONS,
          ...custom()
            .filter((s) => s.modifier)
            .map(line),
        ],
        (a) => a.name,
      ),
  };
}
