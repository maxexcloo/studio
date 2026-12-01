import { promptWords, titleCase } from "./titles.ts";

/** How many variants one compare set holds, up to one per letter from A to Z. */
export const compareVariants = { min: 2, max: 26 };

/** The legacy title of a compare run's result set; new runs use `comparisonTitle` ("Compare: …"). */
export const comparisonSetTitle = "Comparison";

/** A descriptive result-set title for a comparison run ("Compare Steps: Amber Bird", "Compare: Amber Bird"). */
export function comparisonTitle(prompt?: unknown, axis?: string) {
  const subject = promptWords(typeof prompt === "string" ? prompt : "");
  const cleanAxis = String(axis || "").trim();
  const prefix = cleanAxis ? `Compare ${titleCase(cleanAxis)}` : "Compare";
  return subject ? `${prefix}: ${subject}`.slice(0, 80) : cleanAxis ? prefix : comparisonSetTitle;
}

/** Whether a result set belongs to a comparison (legacy "Comparison" or "Compare…" title). */
export const isComparisonSet = (set?: { title?: string; source?: string }) =>
  Boolean(
    set?.source === "compare" ||
    set?.title === comparisonSetTitle ||
    (set?.title && /^Compare(?: |:)/.test(set.title)),
  );

export function comparisonMemberIds(records: { jobIds: string[]; itemIds?: string[] }[]) {
  const items = new Set<string>();
  const jobs = new Set<string>();
  for (const { itemIds, jobIds } of records)
    for (const [index, jobId] of jobIds.entries()) {
      const itemId = itemIds?.[index];
      if (itemId) items.add(itemId);
      else if (jobId) jobs.add(jobId);
    }
  return { items, jobs };
}

/** A variant's letter by its index: A, B, C… */
export const letter = (index: number) => String.fromCharCode(65 + index);

export type ComparisonRating = "liked" | "disliked";
