/** The account's own title and notes for one saved result. */
export interface ResultMetadata {
  title: string;
  notes: string;
}

export const resultMetadataLimits = { title: 120, notes: 2_000 } as const;
