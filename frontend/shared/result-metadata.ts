import { isComparisonSet } from "./compare.ts";
import { promptDescription, promptWords } from "./titles.ts";

/** The account's own title and notes for one saved result. */
export interface ResultMetadata {
  title: string;
  notes: string;
}

export const resultMetadataLimits = { title: 120, notes: 2_000 } as const;

/** The visible result title. Comparison variant labels name what varied. */
export function resultDisplayTitle(item: {
  resultMetadata?: Partial<ResultMetadata>;
  resultSet?: { title?: string; source?: string; variation?: string };
  title?: string;
  prompt?: string;
  source?: { title?: string };
  uploaded?: boolean;
  filename?: string;
}) {
  return (
    item.resultMetadata?.title ||
    (!isComparisonSet(item.resultSet) && item.resultSet?.variation) ||
    promptDescription(item.title) ||
    item.source?.title?.trim() ||
    promptWords(item.prompt) ||
    (item.uploaded ? item.filename || "Upload" : "Untitled Generation")
  );
}
