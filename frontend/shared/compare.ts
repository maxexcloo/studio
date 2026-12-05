/** A compare run's result-set title when there is no prompt or axis to name it, as older runs all had. */
export const comparisonSetTitle = "Comparison";

/** Whether a result set belongs to a comparison ("Comparison" or "Compare…" title). */
export const isComparisonSet = (set?: { title?: string; source?: string }) =>
  Boolean(
    set?.source === "compare" ||
    set?.title === comparisonSetTitle ||
    (set?.title && /^Compare(?: |:)/.test(set.title)),
  );
