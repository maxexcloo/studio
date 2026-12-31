/** What the gallery's audio counts hold, wherever its view menu lists it. */
type Counts = { all: number; archived: number; disliked: number; imported: number };

/**
 * Whether Videos has anything for its Audio choice: some audio, or a model that makes it. Undefined until
 * the counts and models read so far can tell.
 */
export function audioShows(counts: Counts | undefined, models: number, settled: boolean) {
  if (models || (counts && counts.all + counts.archived + counts.disliked + counts.imported))
    return true;
  return counts && settled ? false : undefined;
}
