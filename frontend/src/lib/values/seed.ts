/** A seed's digits as a request takes them: a number, or text where a number would round it. */
export const seedOf = (digits: string) =>
  Number.isSafeInteger(Number(digits)) ? Number(digits) : digits;
